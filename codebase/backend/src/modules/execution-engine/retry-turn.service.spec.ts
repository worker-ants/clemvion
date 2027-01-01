import { RetryTurnService } from './retry-turn.service';
import { ExecutionContextService } from './context/execution-context.service';
import type { ExecutionEventEmitter } from './events/execution-event-emitter.service';
import type { GraphTraversalService } from './graph/graph-traversal.service';
import type { AiTurnOrchestrator } from './ai-turn-orchestrator.service';
import type { RetryEngineDriver } from './engine-driver.interface';
import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import {
  ExecutionCancelledError,
  ServerShutdownInterruptedError,
} from './workflow-errors';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import { mockGuardedUpdateBuilder } from './__test-utils__/update-query-builder.mock';
import { makeSopApprovalManager } from './__test-utils__/sop-approval-manager';

// ────────────────────────────────────────────────────────────────────────────
// C-1 step4 — RetryTurnService 단위 테스트.
//
// 엔진(god-class)에서 추출된 `execution.retry_last_turn` 생명주기 중, 외부 의존이
// 없는 순수 lookup/검증/atomic-consume/spawn 단계(`retryLastTurn`)를 격리 검증한다.
// 본 describe 블록은 옛 엔진 spec(`execution-engine.service.spec.ts`)에서 **그대로
// 이관**됐고, assertion 은 변경하지 않았다 — 하니스만 엔진 TestingModule 대신
// `RetryTurnService` 를 mocked deps 로 직접 생성하도록 적응했다.
//
// `retryLastTurn` 은 EngineDriver / orchestrator / eventEmitter 를 호출하지 않으므로
// `nodeExecutionRepository` (mock) 와 per-test 로 주입되는 `dataSource` (mock) 만으로
// 충분하다. 나머지 의존성은 생성자 만족을 위한 최소 mock 으로 채운다.
//
// ai-review CRITICAL #2 (2026-07-27, 3차 라운드) 정정 — 아래는 2계층 테스트
// 구조다. 재진입(`applyRetryLastTurn`) / downstream graph 진행
// (`resumeGraphAfterRetry`) describe 블록(`applyRetryLastTurn — early-exit
// guards` / `applyRetryLastTurn — re-entry outcome branches` / `종결 경로의
// terminal 가드`)은 본 spec 에 **이미 존재**하며, `mockDriver` /
// `mockAiTurnOrchestrator` 로 `runNodeDispatchLoop` / `rehydrateContext` /
// `processAiResumeTurn` 등을 mock 해 orchestration 로직(가드 순서·재조회 시점·
// 종결 이벤트 emit 조건)을 엔진과 독립적으로 격리 검증한다. 엔진 thin delegator
// 는 C-1 후속 ④ 로 이미 제거됐다 — 존재하지 않는 위임 경유를 전제할 수 없다.
// 엔진 spec(`execution-engine.service.retry.spec.ts`)은 같은 진입점을 real driver 로
// 구동해 실제 `runNodeDispatchLoop`/`rehydrateContext`/`processAiResumeTurn` 까지
// 포함한 full-integration 을 검증한다 — 두 spec 은 대체가 아니라 격리 단위 테스트
// 와 통합 테스트로 분업하는 관계다.
// ────────────────────────────────────────────────────────────────────────────

// 파사드는 `type`('completed'…)을 받고 wire enum 은 emitter 가 파생한다. 이 파일의
// 단언들은 "어떤 종결 이벤트가 나갔나" 를 묻는 것이므로 되매핑해 기존 의미를 보존한다
// (wire 형태 자체는 `execution-event-emitter.service.spec.ts` 가 고정한다).
// **한 곳에만 둔다** — 두 describe 에 복제했더니 한쪽만 갱신될 위험이 지적됐다
// (`17_54_32` maintainability W5).
const TYPE_TO_EVENT = {
  completed: ExecutionEventType.EXECUTION_COMPLETED,
  failed: ExecutionEventType.EXECUTION_FAILED,
  cancelled: ExecutionEventType.EXECUTION_CANCELLED,
} as const;

describe('RetryTurnService', () => {
  let service: RetryTurnService;
  let mockNodeExecutionRepo: Record<string, jest.Mock>;
  // 재진입(`applyRetryLastTurn`) 계열 테스트(W-5/W-6/W-7)가 per-test 로 반환값을
  // override 하기 위해 describe 스코프로 노출한다. `retryLastTurn` 테스트는 이들을
  // 참조하지 않으므로 기존 어서션 영향 없음.
  let mockExecutionRepo: Record<string, jest.Mock>;
  let mockNodeRepo: Record<string, jest.Mock>;
  let mockEventEmitter: ExecutionEventEmitter;
  let mockGraphTraversal: GraphTraversalService;
  let mockAiTurnOrchestrator: AiTurnOrchestrator;
  let mockDriver: jest.Mocked<RetryEngineDriver>;
  let contextService: ExecutionContextService;

  beforeEach(() => {
    mockNodeExecutionRepo = {
      findOneBy: jest.fn().mockResolvedValue(null),
      save: jest.fn().mockImplementation((e: unknown) => Promise.resolve(e)),
      // `applyRetryLastTurn` 재진입 원자 claim 용 기본 mock — 기본값은 "claim 성공".
      // claim 실패(affected=0) 시나리오는 각 테스트가 재무장한다.
      createQueryBuilder: mockGuardedUpdateBuilder(),
    };
    mockExecutionRepo = {
      findOneBy: jest.fn().mockResolvedValue(null),
      save: jest.fn().mockImplementation((e: unknown) => Promise.resolve(e)),
      // 멱등 분기의 lifecycle 컬럼 guarded UPDATE 용 기본 mock.
      // `setParameter`/`returning` 까지 갖춘 **완전한** 체인이다 — 프로덕션이 체인
      // 메서드를 하나 추가할 때마다 불완전한 mock 은 TypeError 를 던지고, 그 호출이
      // try/catch 안이면 **테스트가 조용히 vacuous 해진다**(#1171 에서 실제로 겪었다).
      createQueryBuilder: mockGuardedUpdateBuilder(),
    };
    mockNodeRepo = {
      findOneBy: jest.fn().mockResolvedValue(null),
      findBy: jest.fn().mockResolvedValue([]),
    };
    mockEventEmitter = {
      emitExecution: jest.fn().mockResolvedValue(undefined),
      // 종결 3종은 이제 타입 파사드를 탄다. **wire 형태는 여기서 단언하지 않는다** —
      // 그 책임은 `execution-event-emitter.service.spec.ts` 로 갔고, 이 파일은
      // "서비스가 무엇을 의도했는가"(type + 필수 필드)만 본다.
      emitTerminalExecution: jest.fn().mockResolvedValue(undefined),
      emitNode: jest.fn().mockResolvedValue(undefined),
    } as unknown as ExecutionEventEmitter;
    mockGraphTraversal = {
      replaySteps: jest.fn(() => ({
        reachable: new Set<string>(),
        executedNodes: new Set<string>(),
      })),
      advanceFrom: jest.fn((_graph, pointer: number) => pointer + 1),
    } as unknown as GraphTraversalService;
    mockAiTurnOrchestrator = {
      processAiResumeTurn: jest.fn(),
    } as unknown as AiTurnOrchestrator;
    mockDriver = {
      updateExecutionStatus: jest.fn().mockResolvedValue(true),
      stageDurableResumeSnapshot: jest.fn(),
      buildRetryReentryState: jest.fn(),
      buildResumeCheckpoint: jest.fn(),
      isCheckpointEligibleNodeType: jest.fn().mockReturnValue(false),
      contextKeyOf: jest.fn((ctx: { executionId: string }) => ctx.executionId),
      rehydrateContext: jest.fn(),
      loadAndBuildGraph: jest.fn(),
      runNodeDispatchLoop: jest.fn().mockResolvedValue({ parked: false }),
      driveCalledFrames: jest
        .fn()
        .mockResolvedValue({ parked: true, output: undefined }),
      clearLlmDefaultConfigCache: jest.fn(),
    } as unknown as jest.Mocked<RetryEngineDriver>;
    contextService = new ExecutionContextService();

    service = new RetryTurnService(
      mockExecutionRepo as unknown as never,
      mockNodeExecutionRepo as unknown as never,
      mockNodeRepo as unknown as never,
      // dataSource — `retryLastTurn` 테스트가 per-test 로 override 한다.
      { transaction: jest.fn() } as unknown as never,
      contextService,
      mockEventEmitter,
      mockGraphTraversal,
      mockAiTurnOrchestrator,
      mockDriver,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  // spec/5-system/4-execution-engine.md §1.3 / spec/5-system/6-websocket-protocol.md
  // §4.2 / spec/4-nodes/3-ai/1-ai-agent.md §7.9 — execution.retry_last_turn.
  describe('retryLastTurn (_retryState consume + spawn)', () => {
    const EXEC = 'exec-retry';
    const NE_ID = 'ne-failed';
    const NODE_ID = 'n-ai';

    function futureIso(minutes = 30): string {
      return new Date(Date.now() + minutes * 60_000).toISOString();
    }

    function makeFailedNodeExec(overrides: Record<string, unknown> = {}) {
      return {
        id: NE_ID,
        executionId: EXEC,
        nodeId: NODE_ID,
        status: NodeExecutionStatus.FAILED,
        startedAt: new Date(Date.now() - 60_000),
        finishedAt: new Date(Date.now() - 60_000),
        parentNodeExecutionId: null,
        outputData: {
          output: {
            result: { messages: [], turnCount: 1 },
            error: {
              code: 'LLM_RATE_LIMIT',
              message: 'rate limited',
              details: { statusCode: 429, retryable: true },
            },
          },
          _retryState: {
            messages: [{ role: 'user', content: 'hi' }],
            turnCount: 1,
            expiresAt: futureIso(),
          },
        },
        ...overrides,
      };
    }

    let qbExecuteAffected: number;
    let createdEntities: Array<Record<string, unknown>>;
    // C-4 (`retry-turn-terminal-guard.md` W6) — 원자 consume 의 SQL 은 어느 계층에서도
    // 평가되지 않았다: 이 체이너가 인자를 버렸고 e2e 도 `retry_last_turn` 0건이었다.
    // 중복 spawn 차단이라는 이 메서드의 핵심 불변식이 **가드를 지워도 초록**이었다.
    let consumeSetArgs: Array<Record<string, unknown>>;
    let consumeAndWhereSql: string[];
    let consumeAndWhereParams: Array<Record<string, unknown> | undefined>;

    function installRetryMocks(nodeExec: Record<string, unknown> | null) {
      qbExecuteAffected = 1;
      createdEntities = [];
      consumeSetArgs = [];
      consumeAndWhereSql = [];
      consumeAndWhereParams = [];
      mockNodeExecutionRepo.findOneBy = jest.fn().mockResolvedValue(nodeExec);
      // 재시도는 실행이 `failed` 일 때만 들어간다(CLE-T-DJ3VC8). 기본 실행은 failed 다.
      mockExecutionRepo.findOneBy = jest.fn().mockResolvedValue({
        id: EXEC,
        status: ExecutionStatus.FAILED,
        finishedAt: new Date(Date.now() - 60_000),
      });
      // dataSource.transaction → manager with create / save / createQueryBuilder.
      (service as unknown as { dataSource: unknown }).dataSource = {
        transaction: jest.fn(
          async (cb: (manager: unknown) => Promise<unknown>) => {
            const manager = {
              create: jest.fn((_t: unknown, data: Record<string, unknown>) => {
                const entity = { id: 'ne-spawned', ...data };
                createdEntities.push(entity);
                return entity;
              }),
              save: jest.fn(async (_t: unknown, entity: unknown) => entity),
              createQueryBuilder: mockGuardedUpdateBuilder(() => ({
                set: (v: Record<string, unknown>) => consumeSetArgs.push(v),
                andWhere: (sql: string, params?: Record<string, unknown>) => {
                  consumeAndWhereSql.push(sql);
                  consumeAndWhereParams.push(params);
                },
                // 영향 행 수는 테스트가 consume 직전에 정하므로 실행 시점에 읽는다.
                execute: jest.fn(async () => ({ affected: qbExecuteAffected })),
              })),
            };
            return cb(manager);
          },
        ),
      };
    }

    // C-4 — 원자 consume 의 **SQL 형태**를 고정한다. `affected=0` 분기는 이미 덮여
    // 있었지만(위 'concurrent consume removed the key'), 그건 mock 이 돌려준 숫자를
    // 검증할 뿐이다. 실제로 `affected` 를 0으로 만드는 것은 `jsonb_exists` 가드이고,
    // 그 가드를 지워도 모든 테스트가 초록이었다 — 숫자가 아니라 **조건**을 물어야 한다.
    it('원자 consume 이 jsonb_exists 가드와 JSONB 키 제거로 구성된다', async () => {
      installRetryMocks(makeFailedNodeExec());

      await service.retryLastTurn(EXEC, NE_ID);

      // [전제] consume UPDATE 가 실제로 조립됐다 — 아니면 아래 단언이 vacuous 다.
      expect(consumeSetArgs).toHaveLength(1);
      expect(consumeAndWhereSql).toHaveLength(1);

      // 키 제거는 JSONB `-` 로 **그 키만** 지운다. 컬럼을 통째로 덮어쓰면 동시에
      // 기록된 다른 outputData 키가 사라진다.
      const setOutput = consumeSetArgs[0].outputData;
      expect(typeof setOutput).toBe('function');
      // 키는 SQL 에 끼우지 않고 바인딩한다(CLE-T-ZZ9TKQ). `jsonb - $1` 은 파라미터
      // 타입을 모르면 `jsonb - text`/`jsonb - int`/`jsonb - text[]` 중에서 고르지
      // 못하므로 text 로 못박는다.
      expect((setOutput as () => string)()).toBe(
        'output_data - CAST(:retryStateKey AS text)',
      );

      // 레이스를 차단하는 것은 이 가드다. `?` 대신 `jsonb_exists` 를 쓰는 이유는
      // pg 드라이버가 `?` 를 바인드 파라미터로 오인하기 때문(소스 주석 참조).
      expect(consumeAndWhereSql[0]).toBe(
        'jsonb_exists(output_data, :retryStateKey)',
      );
      expect(consumeAndWhereParams[0]).toEqual({
        retryStateKey: '_retryState',
      });
    });

    it('새 행의 _retryState 에 실패한 행의 ID 를 붙인다', async () => {
      const failed = makeFailedNodeExec();
      installRetryMocks(failed);

      await service.retryLastTurn(EXEC, NE_ID);

      expect(createdEntities[0].inputData).toMatchObject({
        _retryState: {
          ...failed.outputData._retryState,
          retriedNodeExecutionId: NE_ID,
        },
      });
    });

    // CLE-T-DJ3VC8 — 명령 시점 확인. 실행이 `failed` 가 아니면(에러 포트로 흐름이
    // 이어졌거나 병렬 분기의 다른 분기가 아직 돈다) 재진입이 본 흐름과 겹친다.
    // `_retryState` 를 소비하기 **전에** 거절해야 사용자가 나중에 다시 시도할 수 있다.
    it.each([
      ExecutionStatus.PENDING,
      ExecutionStatus.RUNNING,
      ExecutionStatus.WAITING_FOR_INPUT,
      ExecutionStatus.COMPLETED,
      ExecutionStatus.CANCELLED,
    ])(
      '실행이 %s 면 INVALID_EXECUTION_STATE 로 거절하고 _retryState 를 소비하지 않는다',
      async (status) => {
        installRetryMocks(makeFailedNodeExec());
        mockExecutionRepo.findOneBy.mockResolvedValue({ id: EXEC, status });

        await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
          code: 'INVALID_EXECUTION_STATE',
          message:
            'The last turn can be retried only after the execution has failed.',
        });

        expect(mockExecutionRepo.findOneBy).toHaveBeenCalledWith({ id: EXEC });
        const ds = (
          service as unknown as { dataSource: { transaction: jest.Mock } }
        ).dataSource;
        expect(ds.transaction).not.toHaveBeenCalled();
        expect(consumeSetArgs).toHaveLength(0);
        expect(createdEntities).toHaveLength(0);
      },
    );

    // CLE-T-T9HZX7 — 실행이 `failed` 여도 finished_at 이 비어 있으면 같은 실행의 다른
    // 재시도 턴이 실행 단위 claim 을 쥐고 도는 중이다. 소비하기 전에 거절해야 그 턴이
    // 끝난 뒤 다시 시도할 수 있다. 판정은 워커의 조건부 UPDATE 가 하고 이 확인은 앞단
    // 거름망이다.
    it('실행이 failed 지만 finished_at 이 비어 있으면(다른 재시도 턴이 도는 중) 거절하고 _retryState 를 소비하지 않는다', async () => {
      installRetryMocks(makeFailedNodeExec());
      mockExecutionRepo.findOneBy.mockResolvedValue({
        id: EXEC,
        status: ExecutionStatus.FAILED,
        finishedAt: null,
      });

      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'INVALID_EXECUTION_STATE',
        message: 'Another retry of this execution is in progress.',
      });
      expect(consumeSetArgs).toHaveLength(0);
      expect(createdEntities).toHaveLength(0);
    });

    it('실행 행이 없으면 INVALID_EXECUTION_STATE 로 거절하고 _retryState 를 소비하지 않는다', async () => {
      installRetryMocks(makeFailedNodeExec());
      mockExecutionRepo.findOneBy.mockResolvedValue(null);

      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'INVALID_EXECUTION_STATE',
        message:
          'The last turn can be retried only after the execution has failed.',
      });
      expect(consumeSetArgs).toHaveLength(0);
      expect(createdEntities).toHaveLength(0);
    });

    it('대조: 실행이 failed 면 실행을 id 로 읽고 새 행을 만든다', async () => {
      installRetryMocks(makeFailedNodeExec());

      await service.retryLastTurn(EXEC, NE_ID);

      expect(mockExecutionRepo.findOneBy).toHaveBeenCalledWith({ id: EXEC });
      expect(createdEntities).toHaveLength(1);
    });

    it('spawns a new NodeExecution when TTL is valid', async () => {
      installRetryMocks(makeFailedNodeExec());
      const result = await service.retryLastTurn(EXEC, NE_ID);
      expect(result.spawnedNodeExecutionId).toBe('ne-spawned');
      expect(createdEntities[0]).toMatchObject({
        executionId: EXEC,
        nodeId: NODE_ID,
        status: NodeExecutionStatus.RUNNING,
        // DB 기본값에 맡기지 않는다. 화면이 대화 스레드의 시각과 견준다.
        startedAt: expect.any(Date),
      });
      // seeded with _retryState in inputData.
      const input = createdEntities[0].inputData as Record<string, unknown>;
      expect(input._retryState).toBeDefined();
    });

    it('rejects with RETRY_STATE_NOT_FOUND when TTL expired', async () => {
      installRetryMocks(
        makeFailedNodeExec({
          outputData: {
            output: {
              error: { details: { retryable: true } },
            },
            _retryState: {
              messages: [],
              expiresAt: new Date(Date.now() - 1000).toISOString(),
            },
          },
        }),
      );
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'RETRY_STATE_NOT_FOUND',
      });
    });

    it('rejects with RETRY_STATE_NOT_FOUND when _retryState already consumed (missing)', async () => {
      installRetryMocks(
        makeFailedNodeExec({
          outputData: {
            output: { error: { details: { retryable: true } } },
            // no _retryState key
          },
        }),
      );
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'RETRY_STATE_NOT_FOUND',
      });
    });

    it('rejects with RETRY_STATE_NOT_FOUND when concurrent consume removed the key (affected=0)', async () => {
      installRetryMocks(makeFailedNodeExec());
      qbExecuteAffected = 0; // simulate the row already consumed by another retry
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'RETRY_STATE_NOT_FOUND',
      });
    });

    it('rejects with NODE_NOT_RETRYABLE when retryable !== true', async () => {
      installRetryMocks(
        makeFailedNodeExec({
          outputData: {
            output: {
              error: {
                code: 'LLM_RESPONSE_INVALID',
                details: { retryable: false },
              },
            },
            _retryState: { messages: [], expiresAt: futureIso() },
          },
        }),
      );
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'NODE_NOT_RETRYABLE',
      });
    });

    it('rejects with INVALID_EXECUTION_STATE when node is not FAILED', async () => {
      installRetryMocks(
        makeFailedNodeExec({ status: NodeExecutionStatus.COMPLETED }),
      );
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'INVALID_EXECUTION_STATE',
        message: 'Only a failed node execution can be retried.',
      });
    });

    it('rejects with INVALID_EXECUTION_STATE when nodeExecution belongs to a different execution', async () => {
      installRetryMocks(makeFailedNodeExec({ executionId: 'other-exec' }));
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'INVALID_EXECUTION_STATE',
        message: 'The node execution to retry was not found.',
      });
    });

    it('rejects with RETRY_TOO_EARLY when retryAfterSec has not elapsed', async () => {
      installRetryMocks(
        makeFailedNodeExec({
          finishedAt: new Date(), // just finished now
          outputData: {
            output: {
              error: {
                code: 'LLM_RATE_LIMIT',
                details: { retryable: true, retryAfterSec: 120 },
              },
            },
            _retryState: { messages: [], expiresAt: futureIso() },
          },
        }),
      );
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'RETRY_TOO_EARLY',
      });
    });

    // C-4 (`retry-turn-terminal-guard.md` 2R INFO 14) — 아래 셋은 어느 라운드에서도
    // 검증된 적이 없다. 각 fixture 는 **그 분기를 실제로 가르는** 값이어야 한다 —
    // 분기를 못 가르는 값으로 통과시키면 GREEN 이 증거가 되지 못한다.

    // (1) row 자체가 없는 경우. 형제 케이스(`executionId` 불일치)는 있었지만
    //     `!nodeExec` 쪽은 없었다 — 같은 `if` 의 다른 항이다.
    it('rejects with INVALID_EXECUTION_STATE when the NodeExecution row is absent', async () => {
      installRetryMocks(null);
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'INVALID_EXECUTION_STATE',
        message: 'The node execution to retry was not found.',
      });
    });

    // (2) `retryAfterSec` 를 `_retryState` 에서 읽는 fallback. 위 기존 테스트는
    //     `details.retryAfterSec` 쪽만 태운다 — details 에서 **빼야** 이 항이 갈린다.
    it('reads retryAfterSec from _retryState when output.error.details omits it', async () => {
      installRetryMocks(
        makeFailedNodeExec({
          finishedAt: new Date(),
          outputData: {
            output: {
              error: {
                code: 'LLM_RATE_LIMIT',
                // retryAfterSec 없음 — fallback 이 없으면 카운트다운 자체가 안 걸린다.
                details: { retryable: true },
              },
            },
            _retryState: {
              messages: [],
              expiresAt: futureIso(),
              retryAfterSec: 120,
            },
          },
        }),
      );
      await expect(service.retryLastTurn(EXEC, NE_ID)).rejects.toMatchObject({
        code: 'RETRY_TOO_EARLY',
      });
    });

    // (3) 카운트다운 기준 시각이 **둘 다 없는** 경우. `finishedAt ?? startedAt` 가
    //     undefined 면 `typeof finishedAtMs === 'number'` 가 false 라 enforcement 를
    //     건너뛴다 — 시각을 모르는데 막으면 영영 재시도할 수 없기 때문이다.
    //     retryAfterSec 는 크게 잡는다: 기준 시각이 하나라도 살아 있으면 TOO_EARLY 로
    //     떨어지므로, 통과한다는 사실 자체가 "둘 다 없음" 을 가른다.
    it('skips the retryAfterSec countdown when both finishedAt and startedAt are absent', async () => {
      installRetryMocks(
        makeFailedNodeExec({
          startedAt: null,
          finishedAt: null,
          outputData: {
            output: {
              error: {
                code: 'LLM_RATE_LIMIT',
                details: { retryable: true, retryAfterSec: 86_400 },
              },
            },
            _retryState: { messages: [], expiresAt: futureIso() },
          },
        }),
      );
      const result = await service.retryLastTurn(EXEC, NE_ID);
      expect(result.spawnedNodeExecutionId).toBe('ne-spawned');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // W-5 — applyRetryLastTurn 의 early-exit 가드 분기 잠금(behavior lock).
  //
  // 각 가드에서 (1) 그래프를 구동하지 않고(`driver.rehydrateContext` /
  // `processAiResumeTurn` / `runNodeDispatchLoop` 미호출) 조기 반환하며,
  // (2) 코드가 spawn row 를 FAILED 로 마감하는 분기에서는 정확히 그 필드를
  // set + save 하는지를 검증한다. 현재 구현 동작을 그대로 assert (변경 금지).
  // ──────────────────────────────────────────────────────────────────────────
  describe('applyRetryLastTurn — early-exit guards', () => {
    const EXEC = 'exec-apply';
    const SPAWNED_ID = 'ne-spawned';
    const NODE_ID = 'n-ai';

    function makeSpawnedRow(overrides: Record<string, unknown> = {}) {
      return {
        id: SPAWNED_ID,
        executionId: EXEC,
        nodeId: NODE_ID,
        status: NodeExecutionStatus.RUNNING,
        startedAt: new Date(),
        inputData: {
          _retryState: { messages: [], turnCount: 1 },
        },
        ...overrides,
      } as Record<string, unknown>;
    }

    /** 새 행과 그 부모 행을 ID 로 찾아 돌려준다. 다른 ID 에는 행이 없다. */
    function answerRowsById(row: Record<string, unknown>) {
      const parent = {
        id: 'ne-parent',
        executionId: EXEC,
        nodeId: 'n-parent',
        parentNodeExecutionId: null,
      };
      mockNodeExecutionRepo.findOneBy.mockImplementation(
        ({ id }: { id: string }) =>
          Promise.resolve([row, parent].find((r) => r.id === id) ?? null),
      );
    }

    /** 부모 행이 있는 맨 바깥 그래프의 새 행. 부모까지 읽는 단계에 닿는 시험은 부모 행도 돌려줘야 한다. */
    function installSpawnedRowWithParent() {
      const row = makeSpawnedRow({ parentNodeExecutionId: 'ne-parent' });
      answerRowsById(row);
      return row;
    }

    function expectGraphNotDriven() {
      expect(mockDriver.rehydrateContext).not.toHaveBeenCalled();
      expect(mockAiTurnOrchestrator.processAiResumeTurn).not.toHaveBeenCalled();
      expect(mockDriver.runNodeDispatchLoop).not.toHaveBeenCalled();
    }

    it('(a) returns without driving graph when spawned row is not found', async () => {
      mockNodeExecutionRepo.findOneBy.mockResolvedValue(null);
      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();
      expectGraphNotDriven();
      // not-found → ack-and-discard, no FAILED save.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    it('(a) returns without driving graph when spawned row belongs to another execution', async () => {
      mockNodeExecutionRepo.findOneBy.mockResolvedValue(
        makeSpawnedRow({ executionId: 'other-exec' }),
      );
      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();
      expectGraphNotDriven();
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    it('(b) returns without driving graph when spawned row is not RUNNING (fast path — 레이스 결정자 아님)', async () => {
      // 이 체크는 **fast path** 다. 레이스 결정자는 아래 (b2) 의 조건부 UPDATE claim 이며,
      // 그 사실을 여기 명시한다 — 과거 이 체크가 "자체 멱등 가드" 로 서술돼
      // `continuation-execution.processor.ts` 가 원자 claim 대상에서 `retry_last_turn` 을
      // 제외하는 근거가 됐고, 그게 5R CRITICAL 의 원인이었다.
      mockNodeExecutionRepo.findOneBy.mockResolvedValue(
        makeSpawnedRow({ status: NodeExecutionStatus.COMPLETED }),
      );
      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();
      expectGraphNotDriven();
      // already-handled → ack-and-discard, no FAILED save.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    it('(b2) claim 이 0행이면 (동시 배달 선점) 그래프를 구동하지 않고 discard 한다', async () => {
      // 핵심 회귀 — read-then-branch 만 있던 시절엔 두 delivery 가 모두 통과했다.
      mockNodeExecutionRepo.findOneBy.mockResolvedValue(makeSpawnedRow());
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        affected: 0,
      });

      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();

      expectGraphNotDriven();
      // claim 실패는 "다른 worker 가 이미 가져갔다" 이므로 FAILED 마킹도 하면 안 된다.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    it('(b3) claim UPDATE 는 status=running 과 _retryState 존재를 둘 다 조건으로 건다', async () => {
      // status 조건이 빠지면: 턴이 COMPLETED 로 끝나도 `inputData._retryState` 는 남으므로
      //   (inputData 에 쓰는 곳은 spawn 시점뿐) 완료된 턴을 재실행한다.
      // jsonb_exists 조건이 빠지면: 레이스를 전혀 차단하지 못한다.
      const setSpy = jest.fn();
      const whereSpy = jest.fn();
      const andWhereSpy = jest.fn();
      mockNodeExecutionRepo.findOneBy.mockResolvedValue(makeSpawnedRow());
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        set: setSpy,
        where: whereSpy,
        andWhere: andWhereSpy,
        affected: 0,
      });

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      // SET 절은 `_retryState` 키를 제거하는 raw JSONB 식이어야 한다.
      const setArg = setSpy.mock.calls[0][0] as { inputData: () => string };
      expect(typeof setArg.inputData).toBe('function');
      // 키는 SQL 에 끼우지 않고 바인딩한다(CLE-T-ZZ9TKQ).
      expect(setArg.inputData()).toBe(
        'input_data - CAST(:retryStateKey AS text)',
      );
      expect(whereSpy).toHaveBeenCalledWith('id = :id', { id: SPAWNED_ID });
      expect(andWhereSpy).toHaveBeenCalledWith('status = :running', {
        running: NodeExecutionStatus.RUNNING,
      });
      expect(andWhereSpy).toHaveBeenCalledWith(
        'jsonb_exists(input_data, :retryStateKey)',
        { retryStateKey: '_retryState' },
      );
    });

    // ai-review CRITICAL #1 회귀 (2026-07-28, `review/code/2026/07/28/20_32_57`,
    // W1 (i)) — 과거엔 이 케이스("최초 findOneBy 가 이미 다른 delivery 에게 claim
    // 당한 흔적(status:RUNNING + _retryState 없음)을 반환")를 "손상"으로 오판해
    // FAILED 로 무가드 덮어썼다. 실제로는 다른/이전 delivery 가 이미 claim 해
    // 지운 것일 뿐이므로, 이 delivery 는 claim 실패(affected=0 — 실 Postgres 라면
    // `jsonb_exists` 불일치)로 discard 해야 한다 — 살아있을 수도 있는 row 를
    // 죽이지 않는다.
    it('(c) findOneBy 가 처음부터 status:RUNNING + _retryState 없음(이미 다른 delivery 가 claim)을 반환하면 discard 하고 save() 를 호출하지 않는다', async () => {
      const row = makeSpawnedRow({ inputData: {} });
      answerRowsById(row);
      // 실 Postgres 라면 jsonb_exists(input_data, '_retryState') 가 false 라
      // claim UPDATE 가 0행에 매칭된다 — 그 결과를 흉내낸다.
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        affected: 0,
      });

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expectGraphNotDriven();
      // FAILED 로 마킹하지 않는다 — 살아있을 수도 있는(다른 delivery 가 처리
      // 중인) row 를 죽이지 않는다.
      expect(row.status).toBe(NodeExecutionStatus.RUNNING);
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    // W4 (ai-review 7R, `review/code/2026/07/30/11_41_20` #4) — claim 이
    // 성공(`affected:1`)했는데 in-memory `_retryState` 가 없는 "이론상 도달
    // 불가능" 방어 분기(claim 직후, retryState 판정)를 잠근다. testing
    // reviewer 가 mutation 으로 실증: 이 케이스가 없으면 그 블록을 통째로
    // 삭제해도 41/41 GREEN 이었다 — (c) 는 claim 자체가 실패(affected:0)하는
    // 다른 분기라 이 분기를 덮지 못한다.
    it('(f) claim 이 성공(affected:1)했는데 in-memory _retryState 가 없으면 FAILED 로 마킹하지 않고 discard 한다', async () => {
      // findOneBy 가 반환하는 spawnedRow.inputData 에 `_retryState` 키가 아예
      // 없다 — 그런데 claim UPDATE 자체는 (mock 상) `affected:1` 로 성공한다.
      const row = makeSpawnedRow({ inputData: {} });
      answerRowsById(row);
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        affected: 1,
      });

      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();

      expectGraphNotDriven();
      // "이론상 도달 불가능" 방어 분기 — 그래도 FAILED 로 마킹하지 않는다
      // (Critical #1 이 닫은 "살아있는 row 오판" 을 다른 형태로 재도입하지
      // 않기 위해).
      expect(row.status).toBe(NodeExecutionStatus.RUNNING);
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    // 새 행 마감은 조건부 UPDATE(`status = 'running'`)다. 첫 UPDATE 는 배달 claim 이고
    // 그다음이 마감이다. 각 UPDATE 의 SET · WHERE 인자를 모아 단언한다.
    function captureNodeUpdates() {
      const sets: Array<Record<string, unknown>> = [];
      const conds: Array<Array<[string, unknown]>> = [];
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder(
        () => {
          const mine: Array<[string, unknown]> = [];
          conds.push(mine);
          const where = (sql: string, p?: unknown) => mine.push([sql, p]);
          return {
            set: (v: Record<string, unknown>) => sets.push(v),
            where,
            andWhere: where,
          };
        },
      );
      return { sets, conds };
    }

    // CLE-T-T9HZX7 — 실행 단위 claim. 실행 행에 거는 조건부 UPDATE 의 인자를 모으고
    // 영향 행 수를 정한다.
    function installExecutionClaim(affected: number) {
      const calls = {
        set: [] as Array<Record<string, unknown>>,
        where: [] as Array<[string, unknown]>,
        execute: jest.fn().mockResolvedValue({ affected }),
      };
      const where = (sql: string, p?: unknown) => calls.where.push([sql, p]);
      mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        set: (v: Record<string, unknown>) => calls.set.push(v),
        where,
        andWhere: where,
        execute: calls.execute,
      });
      return calls;
    }

    function expectRejectedAsNodeFailed(
      row: Record<string, unknown>,
      message: string,
      nodeUpdates: ReturnType<typeof captureNodeUpdates>,
    ) {
      expectGraphNotDriven();
      expect(row.status).toBe(NodeExecutionStatus.FAILED);
      expect(row.error).toEqual({ message });
      expect(row.finishedAt).toBeInstanceOf(Date);
      // 무조건 save 가 아니라 `running` 일 때만 바꾸는 조건부 UPDATE 로 닫는다.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      expect(nodeUpdates.sets[1]).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        error: { message },
      });
      expect(nodeUpdates.conds[1]).toEqual([
        ['id = :id', { id: SPAWNED_ID }],
        ['status = :running', { running: NodeExecutionStatus.RUNNING }],
      ]);
      expect(
        (row.inputData as Record<string, unknown>)._retryState,
      ).toBeUndefined();
      // 클라이언트는 새 행의 node.failed 로 거절을 안다. node.started 는 내지 않는다.
      const emitNode = mockEventEmitter.emitNode as jest.Mock;
      expect(emitNode).toHaveBeenCalledTimes(1);
      expect(emitNode).toHaveBeenCalledWith(
        EXEC,
        NODE_ID,
        NodeEventType.NODE_FAILED,
        expect.objectContaining({
          nodeExecutionId: SPAWNED_ID,
          parentNodeExecutionId: 'ne-parent',
          status: NodeExecutionStatus.FAILED,
          error: message,
        }),
      );
      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(mockEventEmitter.emitTerminalExecution).not.toHaveBeenCalled();
    }

    // CLE-T-DJ3VC8 — 워커 진입 확인. 명령 시점에 `failed` 였어도 워커가 집기 전에
    // 같은 실행의 다른 재시도가 먼저 재진입했거나 취소되면 실행은 `failed` 가 아니다.
    // 그대로 들어가면 재진입 턴이 살아 있는 흐름과 겹친다. 새 행은 이 배달이 claim 한
    // 것이라 `failed` 로 마감하고 node.failed 를 낸다(CLE-T-T9HZX7).
    it.each([
      ExecutionStatus.PENDING,
      ExecutionStatus.RUNNING,
      ExecutionStatus.WAITING_FOR_INPUT,
      ExecutionStatus.COMPLETED,
      ExecutionStatus.CANCELLED,
    ])(
      '(g) claim 뒤 실행이 %s 면 새 행을 failed 로 마감하고 node.failed 를 낸다',
      async (status) => {
        const row = installSpawnedRowWithParent();
        mockExecutionRepo.findOneBy.mockResolvedValue({
          id: EXEC,
          workflowId: 'wf-1',
          status,
          startedAt: new Date(),
        });
        mockNodeRepo.findOneBy.mockResolvedValue({
          id: NODE_ID,
          workflowId: 'wf-1',
          type: 'ai',
        });
        const nodeUpdates = captureNodeUpdates();
        const claim = installExecutionClaim(1);

        await expect(
          service.applyRetryLastTurn(EXEC, SPAWNED_ID),
        ).resolves.toBeUndefined();

        expectRejectedAsNodeFailed(
          row,
          'Retry re-entry rejected: execution is no longer failed',
          nodeUpdates,
        );
        // 실행이 `failed` 가 아니면 실행 단위 claim 까지 가지 않는다.
        expect(claim.execute).not.toHaveBeenCalled();
      },
    );

    // CLE-T-T9HZX7 — 같은 실행의 형제 재시도(서로 다른 노드 실행 행)는 배달 claim 이
    // 행마다 따로라 둘 다 통과한다. 실행 행의 조건부 UPDATE 가 하나만 들여보낸다.
    it('(h) 실행 단위 claim 은 failed · finished_at 있음을 조건으로 옛 실패 필드를 DB 에서 비운다', async () => {
      installSpawnedRowWithParent();
      mockExecutionRepo.findOneBy.mockResolvedValue({
        id: EXEC,
        workflowId: 'wf-1',
        status: ExecutionStatus.FAILED,
        startedAt: new Date(),
        finishedAt: new Date(),
      });
      mockNodeRepo.findOneBy.mockResolvedValue({
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'ai',
      });
      captureNodeUpdates();
      const claim = installExecutionClaim(0);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(claim.set).toEqual([
        { finishedAt: null, error: null, durationMs: null },
      ]);
      expect(claim.where).toEqual([
        ['id = :id', { id: EXEC }],
        ['status = :failed', { failed: ExecutionStatus.FAILED }],
        ['finished_at IS NOT NULL', undefined],
      ]);
    });

    it('(i) 실행 단위 claim 에 지면(0행) 새 행을 failed 로 마감하고 node.failed 를 낸다', async () => {
      const row = installSpawnedRowWithParent();
      const execution = {
        id: EXEC,
        workflowId: 'wf-1',
        status: ExecutionStatus.FAILED,
        startedAt: new Date(),
        finishedAt: new Date(),
        error: { message: '앞선 실패' },
      };
      mockExecutionRepo.findOneBy.mockResolvedValue(execution);
      mockNodeRepo.findOneBy.mockResolvedValue({
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'ai',
      });
      const nodeUpdates = captureNodeUpdates();
      installExecutionClaim(0);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expectRejectedAsNodeFailed(
        row,
        'Retry re-entry rejected: another retry of this execution is running',
        nodeUpdates,
      );
      // 진 쪽은 실행을 건드리지 않는다. 이긴 쪽이 비운 값은 이긴 쪽의 것이다.
      expect(execution.error).toEqual({ message: '앞선 실패' });
      expect(execution.finishedAt).toBeInstanceOf(Date);
    });

    it('(j) 새 행이 이미 running 이 아니면(0행) 마감 이벤트를 내지 않는다', async () => {
      const row = installSpawnedRowWithParent();
      mockExecutionRepo.findOneBy.mockResolvedValue({
        id: EXEC,
        workflowId: 'wf-1',
        status: ExecutionStatus.RUNNING,
        startedAt: new Date(),
      });
      mockNodeRepo.findOneBy.mockResolvedValue({
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'ai',
      });
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder(
        (n) => ({ affected: n === 1 ? 1 : 0 }),
      );

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expectGraphNotDriven();
      expect(row.status).toBe(NodeExecutionStatus.RUNNING);
      expect(mockEventEmitter.emitNode).not.toHaveBeenCalled();
    });

    // SOP 에이전트 노드는 재진입 전에 그래프를 읽는다. 배달 claim 이 이미 `_retryState` 를 지웠으므로 여기서 던지면 재배달은
    // 버려지고 새 행이 `running` 으로 남는다.
    it('(k) 그래프를 읽지 못하면 새 행을 failed 로 마감하고 실행은 건드리지 않는다', async () => {
      const row = installSpawnedRowWithParent();
      const execution = {
        id: EXEC,
        workflowId: 'wf-1',
        status: ExecutionStatus.FAILED,
        startedAt: new Date(),
        finishedAt: new Date(),
        error: { message: '앞선 실패' },
      };
      mockExecutionRepo.findOneBy.mockResolvedValue(execution);
      mockNodeRepo.findOneBy.mockResolvedValue({
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'sop_agent',
      });
      (mockDriver.loadAndBuildGraph as jest.Mock).mockRejectedValue(
        new Error('db down'),
      );
      const nodeUpdates = captureNodeUpdates();
      const claim = installExecutionClaim(1);

      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();

      expectRejectedAsNodeFailed(
        row,
        'Retry re-entry failed: workflow graph could not be loaded',
        nodeUpdates,
      );
      expect(claim.execute).not.toHaveBeenCalled();
      expect(execution.error).toEqual({ message: '앞선 실패' });
      expect(execution.finishedAt).toBeInstanceOf(Date);
    });

    // CLE-T-AMTCYH — 배달 claim 이 `_retryState` 를 이미 지웠으므로 여기서 던지면 재배달은 claim 에 실패해 버려진다.
    // 그래서 던지지 않고 새 행을 그 자리에서 마감한다. 근거: CLE-EXEC-STATE-RETRY 「마지막 턴 재시도 재진입」 5항.
    describe('턴에 들어가기 전에 예외가 나면', () => {
      const BOOM = 'transient: DB connection reset';
      let row: Record<string, unknown>;
      let execution: Record<string, unknown>;

      beforeEach(() => {
        row = installSpawnedRowWithParent();
        execution = {
          id: EXEC,
          workflowId: 'wf-1',
          status: ExecutionStatus.FAILED,
          startedAt: new Date(Date.now() - 10_000),
          finishedAt: new Date(Date.now() - 5_000),
          error: { message: '앞선 실패' },
        };
        mockExecutionRepo.findOneBy.mockResolvedValue(execution);
        mockNodeRepo.findOneBy.mockResolvedValue({
          id: NODE_ID,
          workflowId: 'wf-1',
          type: 'ai',
        });
      });

      const nodeFailed = () =>
        (mockEventEmitter.emitNode as jest.Mock).mock.calls.filter(
          (c: unknown[]) => c[2] === NodeEventType.NODE_FAILED,
        );

      /** `failure` 는 어느 단계에서 멈췄는지 적는 고정 문구다. 예외의 원문은 로그에만 남는다. */
      function expectRowClosed(
        nodeUpdates: ReturnType<typeof captureNodeUpdates>,
        failure: string,
      ) {
        const message = `Retry re-entry failed: ${failure}`;
        expect(row.status).toBe(NodeExecutionStatus.FAILED);
        expect(nodeUpdates.sets[1]).toMatchObject({
          status: NodeExecutionStatus.FAILED,
          error: { message },
        });
        expect(nodeUpdates.conds[1]).toEqual([
          ['id = :id', { id: SPAWNED_ID }],
          ['status = :running', { running: NodeExecutionStatus.RUNNING }],
        ]);
        expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
        expect(nodeFailed()).toHaveLength(1);
        expect(nodeFailed()[0]).toEqual([
          EXEC,
          NODE_ID,
          NodeEventType.NODE_FAILED,
          expect.objectContaining({
            nodeExecutionId: SPAWNED_ID,
            parentNodeExecutionId: 'ne-parent',
            status: NodeExecutionStatus.FAILED,
            error: message,
          }),
        ]);
      }

      it.each([
        ['실행 조회', () => mockExecutionRepo.findOneBy],
        ['노드 조회', () => mockNodeRepo.findOneBy],
      ])(
        '%s에서 나면 새 행을 failed 로 마감하고 실행은 건드리지 않는다',
        async (_name, lookup) => {
          lookup().mockRejectedValue(new Error(BOOM));
          const nodeUpdates = captureNodeUpdates();
          const claim = installExecutionClaim(1);

          await expect(
            service.applyRetryLastTurn(EXEC, SPAWNED_ID),
          ).resolves.toBeUndefined();

          expectGraphNotDriven();
          expectRowClosed(nodeUpdates, 'execution or node could not be loaded');
          expect(claim.execute).not.toHaveBeenCalled();
          expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
          expect(mockEventEmitter.emitTerminalExecution).not.toHaveBeenCalled();
        },
      );

      it('실행 단위 claim 에서 나면 새 행을 failed 로 마감하고 실행은 건드리지 않는다', async () => {
        const nodeUpdates = captureNodeUpdates();
        const claim = installExecutionClaim(1);
        claim.execute.mockRejectedValue(new Error(BOOM));

        await expect(
          service.applyRetryLastTurn(EXEC, SPAWNED_ID),
        ).resolves.toBeUndefined();

        expectGraphNotDriven();
        expectRowClosed(nodeUpdates, 'execution could not be claimed');
        // claim 을 이겼는지 모르므로 실행을 마감하지 않는다. 다른 재시도가 도는 중일 수 있다.
        expect(claim.execute).toHaveBeenCalledTimes(1);
        expect(mockEventEmitter.emitTerminalExecution).not.toHaveBeenCalled();
      });

      // claim 이 실행의 finished_at 을 비운 뒤다. 실행까지 다시 마감하지 않으면 같은 실행의 재시도가 모두 거절된다.
      it.each([
        [
          '컨텍스트를 되살리다',
          () =>
            (mockDriver.rehydrateContext as jest.Mock).mockRejectedValue(
              new Error(BOOM),
            ),
        ],
        [
          '재개 상태를 만들다',
          () =>
            (mockDriver.buildRetryReentryState as jest.Mock).mockImplementation(
              () => {
                throw new Error(BOOM);
              },
            ),
        ],
        [
          'node.started 를 내다',
          () =>
            (mockEventEmitter.emitNode as jest.Mock).mockRejectedValueOnce(
              new Error(BOOM),
            ),
        ],
      ])(
        '실행 단위 claim 뒤 %s 나면 새 행과 실행을 failed 로 마감한다',
        async (_name, arm) => {
          (mockDriver.rehydrateContext as jest.Mock).mockImplementation(() =>
            Promise.resolve(contextService.createContext(EXEC, 'wf-1')),
          );
          (mockDriver.buildRetryReentryState as jest.Mock).mockReturnValue({
            resumeState: { messages: [] },
            initialAction: { type: 'ai_message' },
          });
          arm();
          const nodeUpdates = captureNodeUpdates();
          const claim = installExecutionClaim(1);

          await expect(
            service.applyRetryLastTurn(EXEC, SPAWNED_ID),
          ).resolves.toBeUndefined();

          expect(
            mockAiTurnOrchestrator.processAiResumeTurn,
          ).not.toHaveBeenCalled();
          expectRowClosed(
            nodeUpdates,
            'execution context could not be restored',
          );
          // 두 번째 UPDATE 가 finished_at 을 다시 채워 claim 표시를 푼다.
          expect(claim.set).toEqual([
            { finishedAt: null, error: null, durationMs: null },
            {
              finishedAt: expect.any(Date) as unknown,
              // DB 에러 문구나 복원 판정의 내부 문구는 로그에만 남긴다.
              error: {
                message:
                  'Retry re-entry failed: execution context could not be restored',
              },
              durationMs: expect.any(Number) as unknown,
            },
          ]);
          expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledTimes(
            1,
          );
          expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
            EXEC,
            expect.objectContaining({ type: 'failed' }),
          );
        },
      );

      it('마감한 뒤 온 재배달은 배달 claim 에 실패해 버려진다', async () => {
        (mockDriver.rehydrateContext as jest.Mock).mockRejectedValue(
          new Error(BOOM),
        );
        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);
        const emitted = (mockEventEmitter.emitNode as jest.Mock).mock.calls
          .length;

        mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
          affected: 0,
        });
        mockNodeExecutionRepo.findOneBy.mockResolvedValue(
          makeSpawnedRow({ inputData: {} }),
        );
        await expect(
          service.applyRetryLastTurn(EXEC, SPAWNED_ID),
        ).resolves.toBeUndefined();

        expect(mockEventEmitter.emitNode).toHaveBeenCalledTimes(emitted);
        expect(mockDriver.rehydrateContext).toHaveBeenCalledTimes(1);
      });
    });

    it('(k2) 그래프를 읽지 못했는데 새 행 마감까지 실패해도 던지지 않는다', async () => {
      installSpawnedRowWithParent();
      mockExecutionRepo.findOneBy.mockResolvedValue({
        id: EXEC,
        workflowId: 'wf-1',
        status: ExecutionStatus.FAILED,
        startedAt: new Date(),
        finishedAt: new Date(),
      });
      mockNodeRepo.findOneBy.mockResolvedValue({
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'sop_agent',
      });
      (mockDriver.loadAndBuildGraph as jest.Mock).mockRejectedValue(
        new Error('db down'),
      );
      const execute = jest
        .fn()
        .mockResolvedValueOnce({ affected: 1 })
        .mockRejectedValue(new Error('db still down'));
      mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        execute,
      });
      const claim = installExecutionClaim(1);

      await expect(
        service.applyRetryLastTurn(EXEC, SPAWNED_ID),
      ).resolves.toBeUndefined();

      expect(execute).toHaveBeenCalledTimes(2);
      expectGraphNotDriven();
      expect(claim.execute).not.toHaveBeenCalled();
      // 행을 못 바꿨으니 종결 이벤트도 내지 않는다. 남은 행은 부팅 스캔이 닫는다.
      expect(mockEventEmitter.emitNode).not.toHaveBeenCalled();
    });

    it('(d) marks spawned row FAILED when parent execution is not found', async () => {
      const row = makeSpawnedRow();
      answerRowsById(row);
      mockExecutionRepo.findOneBy.mockResolvedValue(null);
      // node lookup would succeed, but execution-not-found takes precedence.
      mockNodeRepo.findOneBy.mockResolvedValue({
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'ai',
      });
      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);
      expectGraphNotDriven();
      expect(row.status).toBe(NodeExecutionStatus.FAILED);
      expect(row.error).toEqual({
        message: 'Retry re-entry failed: parent execution not found',
      });
      expect(row.finishedAt).toBeInstanceOf(Date);
      expect(mockNodeExecutionRepo.save).toHaveBeenCalledWith(row);
      // ai-review CRITICAL #2 회귀 (2026-07-28) — claim 이 지운 `_retryState` 가
      // stale in-memory save() 로 부활하지 않는지: save() 에 넘겨지는 엔티티의
      // inputData 에 더 이상 키가 없어야 한다.
      expect(
        (row.inputData as Record<string, unknown>)._retryState,
      ).toBeUndefined();
    });

    it('(e) marks spawned row FAILED when node definition is not found', async () => {
      const row = makeSpawnedRow();
      answerRowsById(row);
      mockExecutionRepo.findOneBy.mockResolvedValue({
        id: EXEC,
        startedAt: new Date(),
      });
      mockNodeRepo.findOneBy.mockResolvedValue(null);
      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);
      expectGraphNotDriven();
      expect(row.status).toBe(NodeExecutionStatus.FAILED);
      expect(row.error).toEqual({
        message: 'Retry re-entry failed: node definition not found',
      });
      expect(row.finishedAt).toBeInstanceOf(Date);
      expect(mockNodeExecutionRepo.save).toHaveBeenCalledWith(row);
      // ai-review CRITICAL #2 회귀 (2026-07-28) — 위 (d) 와 동일 근거.
      expect(
        (row.inputData as Record<string, unknown>)._retryState,
      ).toBeUndefined();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // W-6 / W-7 — applyRetryLastTurn 의 종결 분기. 가드를 모두 통과해
  // `processAiResumeTurn` 까지 도달하도록 happy-path mock 을 깔고, 그 이후의
  // catch(취소) / resumeGraphAfterRetry defensive fallback 를 잠근다.
  // ──────────────────────────────────────────────────────────────────────────
  describe('applyRetryLastTurn — re-entry outcome branches', () => {
    const EXEC = 'exec-reentry';
    const SPAWNED_ID = 'ne-spawned';
    const NODE_ID = 'n-ai';

    let spawnedRow: Record<string, unknown>;
    let execution: Record<string, unknown>;
    let node: Record<string, unknown>;

    // 가드를 모두 통과시키는 공통 setup (spawn RUNNING + _retryState, execution +
    // node 조회 성공, context rehydrate, _retryState→_resumeState 변환).
    beforeEach(() => {
      spawnedRow = {
        id: SPAWNED_ID,
        executionId: EXEC,
        nodeId: NODE_ID,
        status: NodeExecutionStatus.RUNNING,
        startedAt: new Date(),
        inputData: { _retryState: { messages: [], turnCount: 1 } },
      };
      execution = {
        id: EXEC,
        workflowId: 'wf-1',
        status: ExecutionStatus.FAILED,
        startedAt: new Date(Date.now() - 10_000),
      };
      node = {
        id: NODE_ID,
        workflowId: 'wf-1',
        type: 'ai',
        label: 'AI',
        config: {},
      };

      mockNodeExecutionRepo.findOneBy.mockResolvedValue(spawnedRow);
      // 2026-07-27 — 종결부의 guarded 마감이 **DB 를 다시 읽는다.** 재진입 claim 이
      // 이미 `failed → running` 으로 DB 를 옮겨 놓았으므로 재조회는 `running` 을
      // 돌려줘야 현실에 맞다. in-memory `execution` 은 그 전이가 다른 인스턴스에
      // 적용돼 stale `failed` 로 남아 있는데, 이 비대칭이 정확히 가드가 다루는 상황이다.
      //   첫 조회(재진입 시작 시 execution 로드)는 stale 객체를 그대로 주고,
      //   이후 조회(종결부 재조회)는 DB 정본(running)을 준다.
      mockExecutionRepo.findOneBy
        .mockResolvedValueOnce(execution)
        .mockResolvedValue({ ...execution, status: ExecutionStatus.RUNNING });
      mockNodeRepo.findOneBy.mockResolvedValue(node);
      // rehydrateContext 는 실제로 contextService 의 Map 에 context 를 등록한다.
      // 따라서 mock 도 real contextService.createContext 로 등록해 후속
      // seedNodeOutput / contextKeyOf / deleteContext 가 동일 Map 에 작동하게 한다
      // (그렇지 않으면 real seedNodeOutput 이 "context not found" throw).
      (mockDriver.rehydrateContext as jest.Mock).mockImplementation(() =>
        Promise.resolve(contextService.createContext(EXEC, 'wf-1')),
      );
      (mockDriver.buildRetryReentryState as jest.Mock).mockReturnValue({
        resumeState: { messages: [] },
        initialAction: { type: 'ai_message' },
      });
    });

    // #501 회귀 가드 — 재시도 재진입은 spawn 된 RUNNING NodeExecution row id 를
    // buildRetryReentryState 에 `nodeExecutionId` 로 넘겨야 한다. 이게 빠지면 재구성된
    // resume state 의 nodeExecutionId 가 undefined 가 돼 resume 턴 provider-tool
    // (cafe24/makeshop/mcp)의 usage-log 게이트가 false 로 skip 된다.
    it('passes the spawned NodeExecution id to buildRetryReentryState (#501 usage-log attribution)', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(PARK_RELEASED);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(mockDriver.buildRetryReentryState).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ nodeExecutionId: SPAWNED_ID }),
      );
    });

    // 근거: CLE-NODE-SOP-EXEC 「턴 맥락」. 다시 돌리는 턴도 그 턴 뒤에 따라갈 그래프에서 out_of_scope 포트의 연결선을 본다.
    describe('out_of_scope 포트 연결 여부', () => {
      function retryOptions(): Record<string, unknown> {
        return (mockDriver.buildRetryReentryState as jest.Mock).mock
          .calls[0][4] as Record<string, unknown>;
      }

      function graphWith(sourcePort: string): void {
        (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
          outgoingEdgeMap: new Map([
            [
              NODE_ID,
              [
                {
                  sourceNodeId: NODE_ID,
                  sourcePort,
                  targetNodeId: 'n-next',
                  targetPort: 'in',
                },
              ],
            ],
          ]),
        });
      }

      beforeEach(() => {
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockResolvedValue(PARK_RELEASED);
      });

      it.each([
        ['out_of_scope', true],
        ['completed', false],
      ])(
        'SOP 에이전트 노드는 %s 포트만 이어졌을 때 %s 를 넘긴다',
        async (sourcePort, expected) => {
          node.type = 'sop_agent';
          graphWith(sourcePort);

          await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

          expect(mockDriver.loadAndBuildGraph).toHaveBeenCalledWith('wf-1');
          expect(retryOptions()).toEqual({
            nodeExecutionId: SPAWNED_ID,
            outOfScopePortConnected: expected,
          });
        },
      );

      it('다른 노드 타입은 그래프를 미리 읽지 않고 아무것도 넘기지 않는다', async () => {
        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(mockDriver.loadAndBuildGraph).not.toHaveBeenCalled();
        expect(retryOptions()).toEqual({ nodeExecutionId: SPAWNED_ID });
      });
    });

    // 실패한 행이 끝나면서 닫은 승인 요청은 재시도가 대화를 이어 갈 때만 다시 연다(CLE-SOP-APPROVAL 「저장과 반영」).
    describe('승인 요청 다시 열기', () => {
      /** 실행 단위 claim 과 다시 열기가 도는 트랜잭션. claim 의 영향 행 수를 정한다. */
      function installClaimTx(affected: number) {
        const manager = {
          ...makeSopApprovalManager(null),
          getRepository: jest.fn(() => ({
            createQueryBuilder: mockGuardedUpdateBuilder({ affected }),
          })),
        };
        const transaction = jest.fn((cb: (m: unknown) => Promise<unknown>) =>
          cb(manager),
        );
        (service as unknown as { dataSource: unknown }).dataSource = {
          transaction,
        };
        return { manager, transaction };
      }
      const reopened = (manager: { query: jest.Mock }) =>
        (manager.query.mock.calls as [string, unknown[]][]).filter(([sql]) =>
          sql.includes("SET status = 'pending'"),
        );

      beforeEach(() => {
        node.type = 'sop_agent';
        spawnedRow.inputData = {
          _retryState: {
            messages: [],
            turnCount: 1,
            retriedNodeExecutionId: 'ne-failed',
          },
        };
        (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
          outgoingEdgeMap: new Map(),
        });
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockResolvedValue(PARK_RELEASED);
      });

      it('실행을 얻은 재시도는 같은 트랜잭션에서 실패한 행의 요청을 새 행으로 옮겨 연다', async () => {
        const { manager, transaction } = installClaimTx(1);

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(transaction).toHaveBeenCalledTimes(1);
        expect(manager.getRepository).toHaveBeenCalledTimes(1);
        expect(reopened(manager).map(([, params]) => params)).toEqual([
          ['ne-failed', SPAWNED_ID],
        ]);
        expect(mockAiTurnOrchestrator.processAiResumeTurn).toHaveBeenCalled();
      });

      it('실행을 얻지 못한 재시도는 열지 않고 턴도 돌리지 않는다', async () => {
        const { manager } = installClaimTx(0);

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(manager.query).not.toHaveBeenCalled();
        expect(
          mockAiTurnOrchestrator.processAiResumeTurn,
        ).not.toHaveBeenCalled();
      });

      it.each([
        [
          'SOP 에이전트 노드가 아님',
          () => {
            node.type = 'ai_agent';
          },
        ],
        [
          '실패한 행의 ID 가 없는 옛 재시도',
          () => {
            spawnedRow.inputData = {
              _retryState: { messages: [], turnCount: 1 },
            };
          },
        ],
      ])('%s: 기존 claim 만 하고 열지 않는다', async (_label, arrange) => {
        arrange();
        const { transaction } = installClaimTx(1);

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(transaction).not.toHaveBeenCalled();
        expect(mockAiTurnOrchestrator.processAiResumeTurn).toHaveBeenCalled();
      });
    });

    // CLE-T-AMTCYH — 전체 흐름은 `execution-engine.service.retry-sub-workflow.spec.ts` 가 본다. 여기서는 경로 판정과
    // 엔진에 넘기는 값만 본다.
    describe('서브 워크플로우 안의 노드', () => {
      const CALL_ROW = 'ne-call-old';
      let callNode: Record<string, unknown> | null;
      let callRow: Record<string, unknown> | null;

      beforeEach(() => {
        callNode = { id: 'n-call', workflowId: 'wf-1', type: 'workflow' };
        callRow = {
          id: CALL_ROW,
          executionId: EXEC,
          nodeId: 'n-call',
          status: NodeExecutionStatus.FAILED,
          parentNodeExecutionId: null,
          inputData: { from: 'old' },
        };
        spawnedRow.parentNodeExecutionId = CALL_ROW;
        node.workflowId = 'wf-sub';
        mockNodeExecutionRepo.findOneBy.mockImplementation(
          ({ id }: { id: string }) =>
            Promise.resolve(
              { [CALL_ROW]: callRow, [SPAWNED_ID]: spawnedRow }[id] ?? null,
            ),
        );
        mockNodeExecutionRepo.create = jest.fn((e: object) => ({
          id: 'ne-call-new',
          ...e,
        }));
        mockNodeRepo.findOneBy.mockImplementation(({ id }: { id: string }) =>
          Promise.resolve(id === 'n-call' ? callNode : node),
        );
      });

      const drivenFrames = () =>
        (mockDriver.driveCalledFrames as jest.Mock).mock.calls.map(
          (c: unknown[]) => (c[2] as { frames: unknown }).frames,
        );

      it('실행의 재귀 깊이부터 세어 호출 스택을 만들고 엔진에 넘긴다', async () => {
        execution.recursionDepth = 2;

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(drivenFrames()).toEqual([
          [
            {
              workflowId: 'wf-sub',
              invokerNodeId: 'n-call',
              recursionDepth: 3,
              // 호출 노드에 한도 설정이 없어 기본값이고, 재시도는 0 부터 센다.
              timeoutMs: 300_000,
              activeRunningMs: 0,
            },
          ],
        ]);
        expect(mockDriver.runNodeDispatchLoop).not.toHaveBeenCalled();
        // 부모 행은 같은 실행 안에서만 찾는다.
        expect(mockNodeExecutionRepo.findOneBy).toHaveBeenCalledWith({
          id: CALL_ROW,
          executionId: EXEC,
        });
        expect(mockNodeExecutionRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            nodeId: 'n-call',
            startedAt: expect.any(Date),
          }),
        );
      });

      it('자기 자신을 부른 재귀 호출이면 실행의 워크플로우에 있는 노드라도 호출 노드를 거쳐 이어 간다', async () => {
        node.workflowId = 'wf-1';
        execution.recursionDepth = 0;

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(drivenFrames()).toEqual([
          [
            expect.objectContaining({
              workflowId: 'wf-1',
              invokerNodeId: 'n-call',
              recursionDepth: 1,
            }),
          ],
        ]);
        expect(mockDriver.loadAndBuildGraph).not.toHaveBeenCalled();
      });

      it('SOP 에이전트 노드의 out_of_scope 포트는 서브 워크플로우의 그래프에서 본다', async () => {
        node.type = 'sop_agent';
        (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
          outgoingEdgeMap: new Map(),
        });

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect((mockDriver.loadAndBuildGraph as jest.Mock).mock.calls).toEqual([
          ['wf-sub'],
        ]);
      });

      it('호출 경로를 읽다 예외가 나면 새 행만 failed 로 마감한다', async () => {
        mockNodeExecutionRepo.findOneBy.mockImplementation(
          ({ id }: { id: string }) =>
            id === CALL_ROW
              ? Promise.reject(new Error('transient: DB connection reset'))
              : Promise.resolve(spawnedRow),
        );

        await expect(
          service.applyRetryLastTurn(EXEC, SPAWNED_ID),
        ).resolves.toBeUndefined();

        expect(spawnedRow.status).toBe(NodeExecutionStatus.FAILED);
        // 원인은 로그에만 남기고 행에는 고정 문구를 적는다.
        expect(spawnedRow.error).toEqual({
          message: 'Retry re-entry failed: call path could not be loaded',
        });
        expect(mockDriver.driveCalledFrames).not.toHaveBeenCalled();
        expect(mockEventEmitter.emitTerminalExecution).not.toHaveBeenCalled();
      });

      it.each([
        [
          '재시도할 노드가 서브 워크플로우의 컨테이너 본문에 있으면',
          () => (node.containerId = 'n-loop'),
        ],
        [
          '맨 바깥 호출 노드가 실행의 워크플로우에 없으면',
          () => (callNode!.workflowId = 'wf-other'),
        ],
        [
          '부모 행이 고리를 이루면',
          () => (callRow!.parentNodeExecutionId = CALL_ROW),
        ],
        ['재시도할 노드의 부모 행이 없으면', () => (callRow = null)],
        [
          '재귀 호출이라 노드가 실행의 워크플로우에 있어도 부모 행이 없으면',
          () => {
            node.workflowId = 'wf-1';
            callRow = null;
          },
        ],
        ['호출 노드의 정의가 없으면', () => (callNode = null)],
        [
          '호출 노드의 부모 행이 없으면',
          () => (callRow!.parentNodeExecutionId = 'ne-gone'),
        ],
      ])('%s 거절하고 실행을 건드리지 않는다', async (_when, arrange) => {
        arrange();
        const claim = jest.fn();
        mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
          execute: claim,
        });

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(claim).not.toHaveBeenCalled();
        expect(mockDriver.driveCalledFrames).not.toHaveBeenCalled();
        expect(mockNodeExecutionRepo.create).not.toHaveBeenCalled();
        expect(spawnedRow.status).toBe(NodeExecutionStatus.FAILED);
        // 읽다가 난 예외도 `failed` 로 마감되므로 문구로 구분한다.
        expect(spawnedRow.error).toEqual({
          message:
            'Retry re-entry rejected: the sub-workflow call path of this node cannot be resumed',
        });
      });
    });

    // CLE-T-T9HZX7 — 실행 단위 claim 을 이긴 배달만 재진입한다. claim 은 context 를
    // 만들기 전에 끝나야 한다. 진 쪽이 context 를 만들면 이긴 쪽 턴의 context 를
    // `finally` 의 deleteContext 가 지운다.
    it('실행 단위 claim 이 rehydrate 보다 먼저 돈다', async () => {
      const claimExecute = jest.fn().mockResolvedValue({ affected: 1 });
      mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        execute: claimExecute,
      });
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(PARK_RELEASED);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(claimExecute).toHaveBeenCalledTimes(1);
      const rehydrate = mockDriver.rehydrateContext as jest.Mock;
      expect(rehydrate).toHaveBeenCalledTimes(1);
      expect(claimExecute.mock.invocationCallOrder[0]).toBeLessThan(
        rehydrate.mock.invocationCallOrder[0],
      );
    });

    // W-6 — 재진입이 ExecutionCancelledError 를 던지면 failRetryExecution 이
    // EXECUTION_CANCELLED (FAILED 아님) 를 emit 하고 Execution.status=CANCELLED.
    it('emits EXECUTION_CANCELLED (not FAILED) when re-entry throws ExecutionCancelledError', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockRejectedValue(new ExecutionCancelledError());

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      // 2026-07-27 — 종결이 guarded choke point 경유로 바뀌면서 상태 대입은
      // `updateExecutionStatus` 안에서 일어난다(여기선 driver 가 mock 이라 엔티티가
      // 변이되지 않는다). 단언 대상을 "엔티티 필드" 에서 **실제 계약**(어떤 상태로
      // 전이를 요청했는가)으로 옮긴다.
      expect(mockDriver.updateExecutionStatus).toHaveBeenCalledWith(
        execution,
        ExecutionStatus.CANCELLED,
      );
      const emitTerminal = mockEventEmitter.emitTerminalExecution as jest.Mock;
      // CANCELLED event emitted, FAILED never.
      expect(emitTerminal).toHaveBeenCalledWith(EXEC, {
        type: 'cancelled',
        durationMs: expect.any(Number) as unknown,
        // 종전엔 이 필드가 **아예 없었다** (`retry-turn-terminal-guard` #2).
        cancelledBy: 'user',
      });
      const emittedTypes = emitTerminal.mock.calls.map(
        (c) => (c[1] as { type: string }).type,
      );
      expect(emittedTypes).not.toContain('failed');
      expect(emittedTypes).toContain('cancelled');
      // graph traversal not entered on the cancel path.
      expect(mockDriver.runNodeDispatchLoop).not.toHaveBeenCalled();
      // ai-review W16 (2026-07-26) — WS emit 은 이미 isCancelled 일 때 error 를
      // 제외해 안전했지만, DB 저장(`execution.error`)은 무조건이었다 — REST
      // `GET /executions/:id` 로 내부 message 가 노출되고 `finalizeCancelledExecution`
      // (취소 시 error 를 비움)과도 불일치했다. 취소 시 execution.error 자체가
      // 저장되지 않아야 한다.
      // 재진입 시작 때 옛 실패 필드를 비우므로(CLE-T-DJ3VC8) 값은 `null` 이다 —
      // 앞선 실패의 error 가 취소 레코드에 남지 않는다.
      expect(execution.error).toBeNull();
    });

    // W-6 (대조) — 일반 Error 면 EXECUTION_FAILED + status=FAILED + error 필드.
    it('emits EXECUTION_FAILED with error message when re-entry throws a generic Error', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockRejectedValue(new Error('boom'));

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      // 상태 대입은 guarded choke point 안에서 일어난다(driver mock → 엔티티 미변이).
      expect(mockDriver.updateExecutionStatus).toHaveBeenCalledWith(
        execution,
        ExecutionStatus.FAILED,
      );
      expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
        EXEC,
        {
          type: 'failed',
          // EIA §6.4 — 부재는 키 생략이 아니라 **명시적 null**. DB 는 `{message}` 만 쓰므로
          // emit 시점에 `toTerminalErrorPayload` 가 채운다.
          error: { code: null, message: 'boom', nodeId: null },
          durationMs: expect.any(Number) as unknown,
        },
      );
      // ai-review W16 (2026-07-26) — 취소가 아닌 일반 실패는 기존과 동일하게
      // execution.error 가 DB 에 저장돼야 한다(대조군 — 위 취소 케이스와 대비).
      expect(execution.error).toEqual({ message: 'boom' });
    });

    // CLE-T-DJ3VC8 — 재시도는 FAILED 실행에서 시작하므로 엔티티에 앞선 실패의
    // error·finishedAt·durationMs 가 있다. 턴 끝 전이(failed → running /
    // waiting_for_input)가 엔티티 값을 함께 저장하므로 재진입 턴에 넘기기 **전에**
    // 비워야 한다. 값은 호출 시점에 스냅샷한다(사후 단언은 뒤늦게 지워도 통과한다).
    it('재진입 턴에 넘기기 전에 실행의 옛 실패 필드(error·finishedAt·durationMs)를 비운다', async () => {
      execution.error = { message: '이전 시도의 실패' };
      execution.finishedAt = new Date(Date.now() - 5_000);
      execution.durationMs = 1234;
      const NOT_CALLED = Symbol('turn-not-reached');
      let seen: unknown = NOT_CALLED;
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockImplementation((exec: Record<string, unknown>) => {
        seen = {
          error: exec.error,
          finishedAt: exec.finishedAt,
          durationMs: exec.durationMs,
        };
        return Promise.resolve(PARK_RELEASED);
      });

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(seen).not.toBe(NOT_CALLED);
      expect(seen).toEqual({ error: null, finishedAt: null, durationMs: null });
    });

    // CLE-T-DJ3VC8 — `resolveTerminalDurationMs` 는 엔티티에 durationMs 가 있으면 그
    // 값을 그대로 돌려준다. 옛 값을 비우지 않으면 재실패 종결이 **앞선 실패의
    // durationMs** 를 다시 쓴다.
    it('재진입이 다시 실패하면 durationMs 를 옛 값이 아니라 이번 종결 시각으로 계산한다', async () => {
      execution.error = { message: '이전 시도의 실패' };
      execution.finishedAt = new Date(Date.now() - 5_000);
      execution.durationMs = 1234;
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockRejectedValue(new Error('boom'));

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      const failedCall = (
        mockEventEmitter.emitTerminalExecution as jest.Mock
      ).mock.calls.find((c) => (c[1] as { type: string }).type === 'failed');
      expect(failedCall).toBeDefined();
      const durationMs = (failedCall![1] as { durationMs: number }).durationMs;
      expect(durationMs).not.toBe(1234);
      // startedAt 이 10초 전이다.
      expect(durationMs).toBeGreaterThanOrEqual(10_000);
      expect(execution.durationMs).toBe(durationMs);
    });

    // CLE-T-DJ3VC8 — 재진입이 예외로 끝났는데 새 행이 아직 running 이면 그 행을
    // 조건부로 마감한다. 턴 끝 전이가 동기로 거절되면(`assertTransition`) 새 행은
    // DB 에서 running 인 채 남았다 — in-memory 는 이미 바뀌어 있어 판정은 DB 조건으로 한다.
    describe('재진입 예외 때 running 새 행 마감', () => {
      type CloseCall = {
        set: Record<string, unknown>[];
        where: unknown[][];
        andWhere: unknown[][];
      };
      // 첫 query builder 는 배달 claim, 그다음이 마감 UPDATE 다.
      function installCloseQb(closeResult: number | Error): CloseCall {
        const calls: CloseCall = { set: [], where: [], andWhere: [] };
        mockNodeExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder(
          (built) => {
            if (built === 1) return { affected: 1 };
            return {
              set: (v: Record<string, unknown>) => calls.set.push(v),
              where: (...a: unknown[]) => calls.where.push(a),
              andWhere: (...a: unknown[]) => calls.andWhere.push(a),
              execute: jest.fn(() =>
                closeResult instanceof Error
                  ? Promise.reject(closeResult)
                  : Promise.resolve({ affected: closeResult }),
              ),
            };
          },
        );
        return calls;
      }

      const nodeEvents = () =>
        (mockEventEmitter.emitNode as jest.Mock).mock.calls.map(
          (c) => c[2] as NodeEventType,
        );

      it('일반 예외면 running 조건으로 failed 마감하고 NODE_FAILED 를 실행 종결 이벤트보다 먼저 낸다', async () => {
        const calls = installCloseQb(1);
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockRejectedValue(new Error('boom'));

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(calls.set).toHaveLength(1);
        expect(calls.set[0]).toMatchObject({
          status: NodeExecutionStatus.FAILED,
          error: { message: 'boom' },
        });
        expect(calls.set[0].finishedAt).toBeInstanceOf(Date);
        expect(typeof calls.set[0].durationMs).toBe('number');
        expect(calls.where).toEqual([['id = :id', { id: SPAWNED_ID }]]);
        expect(calls.andWhere).toEqual([
          ['status = :running', { running: NodeExecutionStatus.RUNNING }],
        ]);

        expect(nodeEvents()).toEqual([
          NodeEventType.NODE_STARTED,
          NodeEventType.NODE_FAILED,
        ]);
        const failedEmit = (mockEventEmitter.emitNode as jest.Mock).mock
          .calls[1] as [string, string, unknown, Record<string, unknown>];
        expect(failedEmit[0]).toBe(EXEC);
        expect(failedEmit[1]).toBe(NODE_ID);
        expect(failedEmit[3]).toMatchObject({
          nodeExecutionId: SPAWNED_ID,
          status: NodeExecutionStatus.FAILED,
          error: 'boom',
        });
        // 노드가 먼저 끝나고 실행이 끝난다.
        const emitNodeOrder = (mockEventEmitter.emitNode as jest.Mock).mock
          .invocationCallOrder[1];
        const emitTerminalOrder = (
          mockEventEmitter.emitTerminalExecution as jest.Mock
        ).mock.invocationCallOrder[0];
        expect(emitNodeOrder).toBeLessThan(emitTerminalOrder);
        expect(spawnedRow.status).toBe(NodeExecutionStatus.FAILED);
      });

      it('취소 예외면 cancelled 로 마감하고 NODE_CANCELLED 를 내며 error 는 싣지 않는다', async () => {
        const calls = installCloseQb(1);
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockRejectedValue(new ExecutionCancelledError());

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(calls.set).toHaveLength(1);
        expect(calls.set[0].status).toBe(NodeExecutionStatus.CANCELLED);
        expect(calls.set[0]).not.toHaveProperty('error');
        expect(nodeEvents()).toEqual([
          NodeEventType.NODE_STARTED,
          NodeEventType.NODE_CANCELLED,
        ]);
        const cancelledEmit = (mockEventEmitter.emitNode as jest.Mock).mock
          .calls[1] as [string, string, unknown, Record<string, unknown>];
        expect(cancelledEmit[3]).toMatchObject({
          nodeExecutionId: SPAWNED_ID,
          status: NodeExecutionStatus.CANCELLED,
        });
        expect(cancelledEmit[3]).not.toHaveProperty('error');
      });

      it('조건부 UPDATE 가 0행이면(턴 안에서 이미 마감) 노드 이벤트를 더 내지 않고 실행만 마감한다', async () => {
        installCloseQb(0);
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockRejectedValue(new Error('boom'));

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(nodeEvents()).toEqual([NodeEventType.NODE_STARTED]);
        expect(spawnedRow.status).toBe(NodeExecutionStatus.RUNNING);
        expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
          EXEC,
          expect.objectContaining({ type: 'failed' }),
        );
      });

      it('마감 UPDATE 가 실패해도 실행 마감은 그대로 진행한다', async () => {
        installCloseQb(new Error('db down'));
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockRejectedValue(new Error('boom'));

        await expect(
          service.applyRetryLastTurn(EXEC, SPAWNED_ID),
        ).resolves.toBeUndefined();

        expect(nodeEvents()).toEqual([NodeEventType.NODE_STARTED]);
        expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
          EXEC,
          expect.objectContaining({ type: 'failed' }),
        );
      });

      it('재진입이 성공하면 마감 UPDATE 를 하지 않는다', async () => {
        const calls = installCloseQb(1);
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockResolvedValue(PARK_RELEASED);

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(calls.set).toHaveLength(0);
      });
    });

    // 재진입이 re-park(PARK_RELEASED) 하면 graph 진행 없이 조기 반환.
    it('returns without resuming graph when re-entry re-parks (PARK_RELEASED)', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(PARK_RELEASED);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(mockDriver.loadAndBuildGraph).not.toHaveBeenCalled();
      expect(mockDriver.runNodeDispatchLoop).not.toHaveBeenCalled();
      // re-park leaves Execution untouched here (handled by next continuation).
      expect(mockEventEmitter.emitTerminalExecution).not.toHaveBeenCalled();
    });

    // W6 (ai-review 7R, `review/code/2026/07/30/11_41_20` #6) — claim 직후로
    // delete 가 앞당겨지며 NODE_STARTED WS 이벤트의 `input` 페이로드도 조용히
    // 바뀌었다(이전엔 `_retryState` 포함 → 이제 미포함, internal 필드 비노출
    // 원칙과 부합하는 의도된 변경). 잠그는 테스트가 없었으므로 추가한다 — 이
    // delete 가 없거나 emit 이 claim 이전 스냅샷을 쓰면 이 단언은 RED 여야 한다.
    it('NODE_STARTED emit 의 input payload 는 _retryState 를 포함하지 않는다 (W6)', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(PARK_RELEASED);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      const emitNode = mockEventEmitter.emitNode as jest.Mock;
      expect(emitNode).toHaveBeenCalledTimes(1);
      const [emittedExecId, emittedNodeId, eventType, payload] = emitNode.mock
        .calls[0] as [
        string,
        string,
        unknown,
        { input?: Record<string, unknown> },
      ];
      expect(emittedExecId).toBe(EXEC);
      expect(emittedNodeId).toBe(NODE_ID);
      expect(eventType).toBe(NodeEventType.NODE_STARTED);
      expect(payload.input).not.toHaveProperty('_retryState');
    });

    const emittedTypesOuter = () =>
      (mockEventEmitter.emitTerminalExecution as jest.Mock).mock.calls.map(
        (c) =>
          TYPE_TO_EVENT[(c[1] as { type: keyof typeof TYPE_TO_EVENT }).type],
      );

    // 2026-07-27 ai-review CRITICAL#1 검증 — "자연 종결(happy-path) 경로가 신규
    // 가드를 우회해 stale `failed` 로 `FAILED→COMPLETED` 자기전이 throw 를 일으키고,
    // retry 성공이 항상 FAILED 로 오분류된다" 는 지적의 회귀 테스트.
    //   실측 결과 **전제가 성립하지 않는다**: `processAiResumeTurn` 에 넘기는
    //   `execution` 은 orchestrator 가 상태를 갱신하는 **바로 그 객체**라, 성공 턴을
    //   거치면 `running` 이 된다. 그래도 그 불변식이 조용히 깨지지 않도록 여기 고정한다
    //   — 이 경로를 덮는 테스트가 없다는 리뷰어 지적 자체는 옳았다.
    it('자연 종결(그래프 완주) 경로가 COMPLETED 로 마감된다 — 성공이 FAILED 로 오분류되지 않는다', async () => {
      // 성공 턴: orchestrator 가 실제 엔진처럼 execution 객체를 RUNNING 으로 갱신한다.
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockImplementation((exec: { status: ExecutionStatus }) => {
        exec.status = ExecutionStatus.RUNNING;
        return Promise.resolve(undefined);
      });
      (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
        nodes: [{ id: NODE_ID }],
        sortedNodeIds: [NODE_ID],
        sortedIndexMap: new Map([[NODE_ID, 0]]),
        backEdgeMap: new Map(),
        outgoingEdgeMap: new Map(),
        nodeMap: new Map([[NODE_ID, { id: NODE_ID }]]),
        forwardEdges: [],
      });
      (mockDriver.runNodeDispatchLoop as jest.Mock).mockResolvedValue({
        parked: false,
      });

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      // 성공 종결 — FAILED 로 마감되지 않는다.
      expect(mockDriver.updateExecutionStatus).toHaveBeenCalledWith(
        execution,
        ExecutionStatus.COMPLETED,
      );
      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalledWith(
        execution,
        ExecutionStatus.FAILED,
      );
      expect(emittedTypesOuter()).toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
      expect(emittedTypesOuter()).not.toContain(
        ExecutionEventType.EXECUTION_FAILED,
      );
    });

    it('재시도한 노드에서 되돌아가면 되돌아간 자리부터 이어서 실행한다', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockImplementation((exec: { status: ExecutionStatus }) => {
        exec.status = ExecutionStatus.RUNNING;
        return Promise.resolve(undefined);
      });
      (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
        nodes: [{ id: 'first' }, { id: NODE_ID }],
        sortedNodeIds: ['first', NODE_ID],
        sortedIndexMap: new Map([
          ['first', 0],
          [NODE_ID, 1],
        ]),
        backEdgeMap: new Map(),
        outgoingEdgeMap: new Map(),
        nodeMap: new Map([[NODE_ID, { id: NODE_ID }]]),
        forwardEdges: [],
      });
      (mockGraphTraversal.advanceFrom as jest.Mock).mockReturnValue(0);

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(mockGraphTraversal.advanceFrom).toHaveBeenCalledWith(
        expect.anything(),
        1,
        expect.anything(),
        expect.anything(),
      );
      expect(mockDriver.runNodeDispatchLoop).toHaveBeenCalledWith(
        expect.objectContaining({ pointer: 0 }),
      );
    });

    // CLE-T-JDYHCF 결정 1 — 실행 결과는 결과 노드의 핸들러 output 그대로다. 구조화 캐시에서
    // 읽으므로 flat 캐시의 봉투(`{ data, _selectedPort }`)가 새지 않고, 출력이 없으면 `{}` 다.
    describe.each([
      ['배열 output', [1, 2, 3], [1, 2, 3]],
      ['문자열 output', 'done', 'done'],
      ['출력 없음(undefined)', undefined, {}],
    ])('자연 종결의 outputData — %s', (_label, output, expected) => {
      it('결과 노드의 핸들러 output 을 그대로 싣는다', async () => {
        (
          mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
        ).mockImplementation((exec: { status: ExecutionStatus }) => {
          exec.status = ExecutionStatus.RUNNING;
          return Promise.resolve(undefined);
        });
        (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
          nodes: [{ id: NODE_ID }],
          sortedNodeIds: [NODE_ID],
          sortedIndexMap: new Map([[NODE_ID, 0]]),
          backEdgeMap: new Map(),
          outgoingEdgeMap: new Map(),
          nodeMap: new Map([[NODE_ID, { id: NODE_ID }]]),
          forwardEdges: [],
        });
        // 디스패치 루프가 결과 노드를 실행해 두 캐시에 쓴 상태를 흉내 낸다. flat 값은
        // 라우팅 표지가 섞인 봉투다.
        (mockDriver.runNodeDispatchLoop as jest.Mock).mockImplementation(() => {
          contextService.setNodeOutputs(
            EXEC,
            NODE_ID,
            { config: {}, output },
            { data: output, _selectedPort: 'default' },
          );
          return Promise.resolve({ parked: false });
        });

        const NOT_CALLED = Symbol('completion-not-reached');
        let outputAtCompletion: unknown = NOT_CALLED;
        (mockDriver.updateExecutionStatus as jest.Mock).mockImplementation(
          (exec: Record<string, unknown>, status: ExecutionStatus) => {
            if (status === ExecutionStatus.COMPLETED) {
              outputAtCompletion = exec.outputData;
            }
            return Promise.resolve(true);
          },
        );

        await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

        expect(outputAtCompletion).not.toBe(NOT_CALLED);
        expect(outputAtCompletion).toEqual(expected);
      });
    });

    // C-4 (`retry-turn-terminal-guard.md` 5R INFO 2) — retry 는 **FAILED 실행에서**
    // 시작하므로 로드된 엔티티가 이전 시도의 `error` 를 들고 있다. 자연 종결 경로는
    // `outputData`·`finishedAt`·`durationMs` 만 세팅하고 `error` 는 건드리지 않는데,
    // driver 의 guarded UPDATE 는 `error = $8::jsonb` 로 그 값을 **그대로 영속**한다
    // → `status='completed'` 인데 `error` non-null 인 모순 레코드.
    //
    // 값을 **호출 시점에 스냅샷**한다. `toHaveBeenCalledWith` 나 사후 `execution.error`
    // 는 같은 객체를 뒤늦게 보는 것이라, 나중에 누가 지우면 통과해 버린다.
    it('자연 종결이 이전 시도의 error 를 비운다 — completed 인데 error 가 남지 않는다', async () => {
      execution.error = { message: '이전 시도의 실패' };
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockImplementation((exec: { status: ExecutionStatus }) => {
        exec.status = ExecutionStatus.RUNNING;
        return Promise.resolve(undefined);
      });
      (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
        nodes: [{ id: NODE_ID }],
        sortedNodeIds: [NODE_ID],
        sortedIndexMap: new Map([[NODE_ID, 0]]),
        backEdgeMap: new Map(),
        outgoingEdgeMap: new Map(),
        nodeMap: new Map([[NODE_ID, { id: NODE_ID }]]),
        forwardEdges: [],
      });
      (mockDriver.runNodeDispatchLoop as jest.Mock).mockResolvedValue({
        parked: false,
      });

      const NOT_CALLED = Symbol('completion-not-reached');
      let errorAtCompletion: unknown = NOT_CALLED;
      (mockDriver.updateExecutionStatus as jest.Mock).mockImplementation(
        (exec: Record<string, unknown>, status: ExecutionStatus) => {
          if (status === ExecutionStatus.COMPLETED) {
            errorAtCompletion = exec.error ?? null;
          }
          return Promise.resolve(true);
        },
      );

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      // [전제] COMPLETED 종결에 실제로 도달했다 — 아니면 아래 단언이 vacuous 다.
      expect(errorAtCompletion).not.toBe(NOT_CALLED);
      expect(errorAtCompletion).toBeNull();
    });

    // W-7 — resumeGraphAfterRetry defensive fallback (graph 비어 있음) →
    // completeRetryExecution 으로 Execution.COMPLETED 마감, dispatch loop 미진입.
    it('W-7: falls back to completeRetryExecution when the rebuilt graph has no nodes', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(undefined);
      (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
        nodes: [],
        sortedNodeIds: [],
        sortedIndexMap: new Map<string, number>(),
        backEdgeMap: new Map(),
        outgoingEdgeMap: new Map(),
        nodeMap: new Map(),
        forwardEdges: [],
      });

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(mockDriver.loadAndBuildGraph).toHaveBeenCalledWith('wf-1');
      // fallback finalize → COMPLETED, no dispatch loop.
      expect(mockDriver.runNodeDispatchLoop).not.toHaveBeenCalled();
      // 상태 대입은 guarded choke point 안에서 일어난다(driver mock → 엔티티 미변이).
      expect(mockDriver.updateExecutionStatus).toHaveBeenCalledWith(
        execution,
        ExecutionStatus.COMPLETED,
      );
      expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
        EXEC,
        {
          type: 'completed',
          // EIA §6 — durationMs 는 종결 3종에 실린다. 알 수 없으면 null.
          durationMs: expect.any(Number) as unknown,
        },
      );
    });

    // C-4 — 위 자연 종결과 **같은 불변식을 fallback 경로에서** 고정한다.
    // 두 경로가 `prepareSuccessTermination` 을 공유하지만, 한쪽 호출이 빠지는 회귀는
    // 헬퍼 테스트로는 안 잡힌다 — 호출부마다 걸어야 한다.
    it('fallback 종결(completeRetryExecution)도 이전 시도의 error 를 비운다', async () => {
      execution.error = { message: '이전 시도의 실패' };
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(undefined);
      (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
        nodes: [],
        sortedNodeIds: [],
        sortedIndexMap: new Map<string, number>(),
        backEdgeMap: new Map(),
        outgoingEdgeMap: new Map(),
        nodeMap: new Map(),
        forwardEdges: [],
      });

      const NOT_CALLED = Symbol('completion-not-reached');
      let errorAtCompletion: unknown = NOT_CALLED;
      (mockDriver.updateExecutionStatus as jest.Mock).mockImplementation(
        (exec: Record<string, unknown>, status: ExecutionStatus) => {
          if (status === ExecutionStatus.COMPLETED) {
            errorAtCompletion = exec.error ?? null;
          }
          return Promise.resolve(true);
        },
      );

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      // [전제] fallback 이 실제로 COMPLETED 종결에 도달했다.
      expect(errorAtCompletion).not.toBe(NOT_CALLED);
      expect(errorAtCompletion).toBeNull();
    });

    // W-7 — resumeGraphAfterRetry defensive fallback (completedNode 가 sorted
    // graph 에 없음, sortedIndexMap.get(...) === undefined) → 동일 fallback.
    it('W-7: falls back to completeRetryExecution when completed node is absent from the sorted graph', async () => {
      (
        mockAiTurnOrchestrator.processAiResumeTurn as jest.Mock
      ).mockResolvedValue(undefined);
      (mockDriver.loadAndBuildGraph as jest.Mock).mockResolvedValue({
        // non-empty nodes, but sortedIndexMap has no entry for completedNode.id.
        nodes: [{ id: 'other-node' }],
        sortedNodeIds: ['other-node'],
        sortedIndexMap: new Map<string, number>(),
        backEdgeMap: new Map(),
        outgoingEdgeMap: new Map(),
        nodeMap: new Map(),
        forwardEdges: [],
      });

      await service.applyRetryLastTurn(EXEC, SPAWNED_ID);

      expect(mockDriver.runNodeDispatchLoop).not.toHaveBeenCalled();
      // 상태 대입은 guarded choke point 안에서 일어난다(driver mock → 엔티티 미변이).
      expect(mockDriver.updateExecutionStatus).toHaveBeenCalledWith(
        execution,
        ExecutionStatus.COMPLETED,
      );
      expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
        EXEC,
        {
          type: 'completed',
          // EIA §6 — durationMs 는 종결 3종에 실린다. 알 수 없으면 null.
          durationMs: expect.any(Number) as unknown,
        },
      );
    });
  });

  // 2026-07-27 — `#1022` 가 `execution-engine.service.ts` 에서 닫은 "무가드 terminal
  // 쓰기" 결함 클래스가 이 파일의 종결 2경로에 남아 있었다. 두 메서드 모두 stale
  // in-memory 엔티티로 full-entity `save()` 를 해, 동시 Stop 이 이미 마감한 실행을
  // 덮어쓰고 종결 이벤트까지 발행했다.
  //   같은 파일 `resumeGraphAfterRetry` 종결부는 이미 guarded 패턴을 쓰고 있어,
  //   신규 패턴 도입이 아니라 기존 패턴을 두 곳에 마저 적용한 것이다.
  describe('종결 경로의 terminal 가드 (동시 Stop 선점)', () => {
    type FinalizeSubject = {
      completeRetryExecution: (e: unknown, id: string) => Promise<void>;
      failRetryExecution: (
        e: unknown,
        id: string,
        err: unknown,
      ) => Promise<void>;
    };
    const priv = () => service as unknown as FinalizeSubject;
    const EXEC_ID = 'exec-terminal-guard';
    let returningSpy: jest.Mock;
    const mkExec = () => ({
      id: EXEC_ID,
      status: ExecutionStatus.RUNNING,
      startedAt: new Date(Date.now() - 1000),
    });
    // ai-review WARNING #4 (2026-07-27, 3차 라운드) — 아래 `mockExecutionRepo.
    // findOneBy.mockResolvedValue({ id, status, startedAt })` 형태가 status 값만
    // 바꿔 이 describe 블록에 9곳 반복됐다. `mkExec()` 와 동일한 관례로 추출하되
    // **매 호출마다 새 객체를 반환**한다 — 테스트 간 공유 mutable 객체가 되면
    // 단언이 조용히 vacuous 해진다.
    const mkLiveExecution = (status: ExecutionStatus) => ({
      id: EXEC_ID,
      status,
      startedAt: new Date(Date.now() - 1000),
    });

    beforeEach(() => {
      // 가드는 DB 정본을 다시 읽는다. 기본값은 "아직 살아있는 실행"(running) —
      // 선점 시나리오는 각 테스트가 `updateExecutionStatus` 를 `false` 로 재무장한다.
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.RUNNING),
      );
    });

    const emittedTypes = () =>
      (mockEventEmitter.emitTerminalExecution as jest.Mock).mock.calls.map(
        (c) =>
          TYPE_TO_EVENT[(c[1] as { type: keyof typeof TYPE_TO_EVENT }).type],
      );

    it('completeRetryExecution: 선점되면 COMPLETED 로 덮어쓰지 않고 이벤트도 미발행', async () => {
      mockDriver.updateExecutionStatus.mockResolvedValueOnce(false);

      await priv().completeRetryExecution(mkExec(), EXEC_ID);

      expect(emittedTypes()).not.toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
    });

    it('대조: 선점되지 않으면 COMPLETED 이벤트를 발행한다', async () => {
      await priv().completeRetryExecution(mkExec(), EXEC_ID);

      expect(emittedTypes()).toContain(ExecutionEventType.EXECUTION_COMPLETED);
    });

    it('failRetryExecution: 선점되면 FAILED 로 덮어쓰지 않고 이벤트도 미발행', async () => {
      mockDriver.updateExecutionStatus.mockResolvedValueOnce(false);

      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new Error('retryable'),
      );

      expect(emittedTypes()).not.toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('대조: 선점되지 않으면 FAILED 이벤트를 발행한다', async () => {
      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new Error('retryable'),
      );

      expect(emittedTypes()).toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('안전 종료로 끊긴 재시도는 code 를 실행과 종결 이벤트에 남긴다', async () => {
      const execution = mkExec();

      await priv().failRetryExecution(
        execution,
        EXEC_ID,
        new ServerShutdownInterruptedError(),
      );

      expect(execution).toMatchObject({
        error: { code: 'SERVER_INTERRUPTED' },
      });
      expect(mockEventEmitter.emitTerminalExecution).toHaveBeenCalledWith(
        EXEC_ID,
        expect.objectContaining({
          type: 'failed',
          error: expect.objectContaining({
            code: 'SERVER_INTERRUPTED',
          }) as unknown,
        }),
      );
    });

    it('취소 경로도 가드를 거친다 — 선점 시 EXECUTION_CANCELLED 미발행', async () => {
      mockDriver.updateExecutionStatus.mockResolvedValueOnce(false);

      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new ExecutionCancelledError('cancelled'),
      );

      expect(emittedTypes()).not.toContain(
        ExecutionEventType.EXECUTION_CANCELLED,
      );
    });

    // ── 정본(DB) 상태 기반 판정 ─────────────────────────────────────────────
    // 위 케이스들은 `updateExecutionStatus` 가 `false` 를 주는 경로만 덮는다.
    // **실제 보호의 핵심은 그 앞단** — 재조회한 정본이 이미 다른 terminal 이면
    // 전이 자체를 시도하지 않는다. mutation 에서 이 분기가 무커버리지로 드러나
    // 추가한 케이스다(가드를 지워도 RED 가 안 났다).

    it('정본이 이미 CANCELLED 면 FAILED 로 전이를 시도조차 하지 않는다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.CANCELLED),
      );

      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new Error('retryable'),
      );

      // 취소를 FAILED 로 덮어쓰는 전이 요청이 나가서는 안 된다.
      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(emittedTypes()).not.toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('정본이 이미 CANCELLED 면 COMPLETED 로도 덮어쓰지 않는다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.CANCELLED),
      );

      await priv().completeRetryExecution(mkExec(), EXEC_ID);

      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(emittedTypes()).not.toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
    });

    it('정본이 이미 목표 상태면 상태 전이는 건너뛴다 (lifecycle 컬럼만 갱신)', async () => {
      // 재진입이 턴 시작 전에 실패하면 Execution 이 `failed` 인 채로 도달한다.
      // 쓸 것이 없으니 lost update 위험도 없고, 종결 이벤트는 기존대로 나가야 한다.
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.FAILED),
      );

      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new Error('retryable'),
      );

      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(emittedTypes()).toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('Execution row 가 사라졌으면 아무것도 하지 않는다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(null);

      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new Error('retryable'),
      );

      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(emittedTypes()).not.toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    // ai-review INFO 7 — 위 두 분기(row 부재 / 멱등 no-op)가 `failRetryExecution`
    // 경유로만 검증돼 `completeRetryExecution` 쪽 대칭 커버리지가 없었다.
    it('completeRetryExecution: Execution row 가 사라졌으면 아무것도 하지 않는다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(null);

      await priv().completeRetryExecution(mkExec(), EXEC_ID);

      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(emittedTypes()).not.toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
    });

    // ai-review CRITICAL (2026-07-27, 2차 라운드) — 멱등 분기가 **상태만** 같을 뿐
    // 이번 시도의 lifecycle 필드는 새 값이라, 그냥 통과시키면 새 error/finishedAt/
    // durationMs 가 조용히 버려진다(WS 는 새 에러, REST 는 옛 에러 — 불일치).
    it('멱등 분기여도 이번 시도의 error/finishedAt/durationMs 는 다시 쓴다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.FAILED),
      );
      const setSpy = jest.fn();
      const whereSpy = jest.fn();
      const andWhereSpy = jest.fn();
      mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        set: setSpy,
        where: whereSpy,
        andWhere: andWhereSpy,
      });

      const execArg = mkExec();

      await priv().failRetryExecution(
        execArg,
        EXEC_ID,
        new Error('두 번째 실패'),
      );

      expect(setSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: { message: '두 번째 실패' } }),
      );
      // ai-review WARNING #1 (2026-07-27, 3차 라운드) — 제목이 약속한 3개 필드 중
      // `error` 하나만 검증하면 `finishedAt`/`durationMs` 를 소스에서 제거해도 이
      // 케이스는 GREEN 이다(리뷰어가 mutation 으로 실증). vacuous 하지 않도록
      // "이번 시도의 실제 값" 인지까지 확인한다 — `durationMs` 는 실제 `.set()` 에
      // 전달된 `finishedAt` 과 fixture `startedAt` 의 차와 같아야 하므로, 필드가
      // 제거되거나 다른(예: 이전 시도) 값으로 대체되면 이 관계식이 깨진다.
      const setArg = setSpy.mock.calls[setSpy.mock.calls.length - 1][0] as {
        finishedAt: Date;
        durationMs: number;
      };
      expect(setArg.finishedAt).toBeInstanceOf(Date);
      expect(setArg.durationMs).toBe(
        setArg.finishedAt.getTime() - execArg.startedAt.getTime(),
      );
      // 관측한 상태를 조건으로 걸어야 그 사이 동시 cancel 이 무효화된다.
      expect(andWhereSpy).toHaveBeenCalledWith('status = :status', {
        status: ExecutionStatus.FAILED,
      });
      expect(emittedTypes()).toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    // ai-review CRITICAL #1 (2026-07-27, 3차 라운드) — 위 케이스는 guarded UPDATE
    // 가 `{ affected: 1 }` 인 정상 경로만 덮는다. `affected: 0` (동시 retry 재진입이
    // FAILED→RUNNING 으로 row 를 옮겨 andWhere 의 status 조건이 더 이상 매칭되지
    // 않는 경우 — `allowRetryReentry` opt-in 전이가 이걸 실제로 가능하게 한다)
    // 을 무조건 `true` 로 취급하면, DB 는 RUNNING(새 턴 진행 중)인데 caller 가
    // 종결 이벤트를 발행하는 "사후 오시그널" 이 된다. 기존 테스트 전부가 `execute`
    // mock 을 `{ affected: 1 }` 로 고정해 이 케이스는 전혀 커버되지 않았다.
    it('멱등 분기 guarded UPDATE 가 0행이면 (동시 retry 재진입 선점) 종결 이벤트도 상태 전이도 없다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.FAILED),
      );
      mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        affected: 0,
      });

      await priv().failRetryExecution(
        mkExec(),
        EXEC_ID,
        new Error('경합 중 재진입에 선점됨'),
      );

      // (a) 종결 이벤트가 발행되지 않는다.
      expect(emittedTypes()).not.toContain(ExecutionEventType.EXECUTION_FAILED);
      // (b) 다른 상태 전이 경로(hard state overwrite)로도 빠지지 않는다 —
      //     0행 매칭은 "이미 다른 곳에서 처리됨"을 뜻하므로 추가 쓰기는 없어야 한다.
      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
    });

    it('completeRetryExecution: 정본이 이미 COMPLETED 면 상태 전이는 건너뛰고 이번 시도의 finishedAt/durationMs 는 다시 쓴다', async () => {
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.COMPLETED),
      );
      // ai-review WARNING #1 (2026-07-27, 3차 라운드) — 이 케이스는 기본 beforeEach
      // mock 을 그대로 써 `.set()` payload 자체를 검증하지 않았다(그 mock 은 호출마다
      // 새 익명 jest.fn() 을 반환해 스파이를 잡을 수 없다). failRetryExecution 짝
      // 테스트와 대칭으로 전용 spy 를 심는다.
      const setSpy = jest.fn();
      const andWhereSpy = jest.fn();
      mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
        set: setSpy,
        andWhere: andWhereSpy,
      });
      const execArg = mkExec();

      await priv().completeRetryExecution(execArg, EXEC_ID);

      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
      expect(emittedTypes()).toContain(ExecutionEventType.EXECUTION_COMPLETED);
      // vacuous 하지 않도록 "이번 시도의 실제 값" 인지까지 확인한다 — failRetryExecution
      // 짝 테스트와 동일 근거(관계식이 깨지면 필드 제거·stale 값 대체 모두 잡힌다).
      const setArg = setSpy.mock.calls[setSpy.mock.calls.length - 1][0] as {
        finishedAt: Date;
        durationMs: number;
      };
      expect(setArg.finishedAt).toBeInstanceOf(Date);
      expect(setArg.durationMs).toBe(
        setArg.finishedAt.getTime() - execArg.startedAt.getTime(),
      );
      expect(andWhereSpy).toHaveBeenCalledWith('status = :status', {
        status: ExecutionStatus.COMPLETED,
      });
    });

    it('stale in-memory 상태가 아니라 정본을 기준으로 판정한다', async () => {
      // in-memory 는 RUNNING(mkExec) 인데 정본은 CANCELLED — 재조회를 무시하고
      // stale 을 쓰면 running→failed 가 허용돼 취소를 덮어쓴다.
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.CANCELLED),
      );
      const staleExec = mkExec();
      expect(staleExec.status).toBe(ExecutionStatus.RUNNING);

      await priv().failRetryExecution(staleExec, EXEC_ID, new Error('boom'));

      expect(mockDriver.updateExecutionStatus).not.toHaveBeenCalled();
    });

    it('choke point 에는 정본으로 갱신된 엔티티를 넘긴다 (stale 이면 자기 전이로 throw)', async () => {
      // 재진입 전이가 **다른 인스턴스**에 적용돼 in-memory 는 stale `failed` 인데
      // 정본은 `running` 인 상황. 이때 stale 을 그대로 넘기면 실제 choke point 의
      // `assertTransition('failed', 'failed')` 이 자기 전이로 throw 한다(엔진 spec 의
      // 통합 테스트에서 실제로 발생했다). 여기서는 driver 가 mock 이라 throw 를 볼 수
      // 없으므로, **넘겨지는 엔티티의 상태가 정본으로 갱신됐는지**를 직접 단언한다.
      mockExecutionRepo.findOneBy.mockResolvedValue(
        mkLiveExecution(ExecutionStatus.RUNNING),
      );
      const staleExec = { ...mkExec(), status: ExecutionStatus.FAILED };

      await priv().failRetryExecution(staleExec, EXEC_ID, new Error('boom'));

      expect(mockDriver.updateExecutionStatus).toHaveBeenCalledWith(
        expect.objectContaining({ status: ExecutionStatus.RUNNING }),
        ExecutionStatus.FAILED,
      );
    });

    // ai-review CRITICAL #1 / testing WARNING #1 (2026-07-27, 4차 라운드) — 위
    // 멱등 분기 테스트들은 전부 `target=FAILED`/`COMPLETED` 조합만 구성했다.
    // `live.status===target===CANCELLED` 조합이 이 describe 전체에서 한 번도
    // 실행되지 않아, 멱등 분기가 CANCELLED 일 때도 FAILED 와 동일하게
    // lifecycle 필드를 무조건 새 값으로 덮어쓰는 회귀(`stop()`이 커밋한 정확한
    // 취소 시각 T1 을 재진입 catch 시각 T2 로 오염)가 미검출이었다. 아래 두
    // 케이스로 COALESCE 보존 + error 미기록 + affected=0 대칭을 고정한다.
    describe('CANCELLED 멱등 분기 (target===CANCELLED, live.status===CANCELLED)', () => {
      it('finishedAt/durationMs 는 COALESCE 로 보존하고 error 는 SET 절에서 제외한다', async () => {
        mockExecutionRepo.findOneBy.mockResolvedValue(
          mkLiveExecution(ExecutionStatus.CANCELLED),
        );
        const setSpy = jest.fn();
        const andWhereSpy = jest.fn();
        const setParameterSpy = jest.fn();
        mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
          set: setSpy,
          andWhere: andWhereSpy,
          setParameter: setParameterSpy,
        });
        // 이전 시도의 stale error 를 fixture 에 미리 채워 둔다 — 취소 종결에서
        // 이 값이 SET 절에 실리면 안 된다. 기존 fixture(mkExec())는 `.error` 를
        // 아예 설정하지 않아 이 문제가 관측 불가능했다는 게 WARNING #1 의 지적.
        const execArg = {
          ...mkExec(),
          error: { message: '이전 시도 stale error' },
        };

        await priv().failRetryExecution(
          execArg,
          EXEC_ID,
          new ExecutionCancelledError('cancelled'),
        );

        const setArg = setSpy.mock.calls[setSpy.mock.calls.length - 1][0] as {
          finishedAt?: unknown;
          durationMs?: unknown;
          error?: unknown;
        };
        // (a) finishedAt/durationMs 는 덮어쓰는 raw 값이 아니라 COALESCE 표현
        //     (QueryBuilder 함수형 raw SQL)이어야 한다.
        expect(typeof setArg.finishedAt).toBe('function');
        expect(typeof setArg.durationMs).toBe('function');
        expect((setArg.finishedAt as () => string)()).toMatch(
          /COALESCE\(finished_at, :newFinishedAt\)/,
        );
        expect((setArg.durationMs as () => string)()).toMatch(
          /COALESCE\(duration_ms, :newDurationMs\)/,
        );
        // (b) error 는 SET 절 자체에 없어야 한다 — stale 값 재기록 방지.
        expect(setArg).not.toHaveProperty('error');
        expect(setParameterSpy).toHaveBeenCalledWith(
          'newFinishedAt',
          expect.any(Date),
        );
        expect(setParameterSpy).toHaveBeenCalledWith(
          'newDurationMs',
          expect.any(Number),
        );
        expect(andWhereSpy).toHaveBeenCalledWith('status = :status', {
          status: ExecutionStatus.CANCELLED,
        });
        // (c) 취소 이벤트는 정상 발행된다 (affected=1 — row 매칭).
        expect(emittedTypes()).toContain(
          ExecutionEventType.EXECUTION_CANCELLED,
        );
      });

      // 위 테스트는 **SQL 형태만** 본다 — COALESCE 가 T1 을 보존하는지는 확인하지만
      // 그 보존된 값이 **wire 로 나가는지**는 묻지 않는다. 실제로 나가지 않았다:
      // caller 는 로컬 T2(재진입 시점 재계산값)를 emit 했다. "retry-turn 처리 중 Stop"
      // 이라는 일반 흐름에서 **결정적으로** DB 와 emit 이 갈렸다.
      it('emit 은 로컬 재계산값이 아니라 COALESCE 가 보존한 DB 값을 싣는다', async () => {
        mockExecutionRepo.findOneBy.mockResolvedValue(
          mkLiveExecution(ExecutionStatus.CANCELLED),
        );
        const PERSISTED_T1 = 1234;
        const PERSISTED_FINISHED_AT = '2026-08-15T01:02:03.000Z';
        // `returning` 을 스파이로 둔다 — mock 의 `raw` 는 실제 `.returning()` 호출과
        // 무관하게 돌아오므로, **호출 자체를 단언하지 않으면** 그 줄을 지워도 GREEN 이다
        // (즉 이 PR 이 고치는 결함으로 회귀해도 못 잡는다).
        returningSpy = jest.fn();
        mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
          returning: returningSpy,
          // stop() 이 먼저 커밋한 T1 이 그대로 남아 있는 상태. pg 드라이버는 timestamptz
          // 를 **문자열**로 주기도 하므로 그 형태로 준다(되쓰기의 string 분기를 태운다).
          affected: 1,
          raw: [
            {
              id: EXEC_ID,
              duration_ms: PERSISTED_T1,
              finished_at: PERSISTED_FINISHED_AT,
            },
          ],
        });
        // 로컬은 재진입 시점이라 훨씬 큰 T2 가 된다 (startedAt 이 오래 전).
        // `finishedAt` 은 되쓰기 **대상**이라 타입에 명시한다 — 추론에 맡기면
        // `mkExec()` 에 없는 키라 단언 줄에서 타입 오류가 난다.
        const execArg: {
          id: string;
          status: ExecutionStatus;
          startedAt: Date;
          finishedAt?: Date;
        } = {
          ...mkExec(),
          startedAt: new Date(Date.now() - 600_000),
        };

        await priv().failRetryExecution(
          execArg,
          EXEC_ID,
          new ExecutionCancelledError('cancelled'),
        );

        const emitTerminal =
          mockEventEmitter.emitTerminalExecution as jest.Mock;
        const cancelCall = emitTerminal.mock.calls.find(
          (c) => (c[1] as { type: string }).type === 'cancelled',
        );
        expect(cancelCall).toBeDefined();
        expect((cancelCall![1] as { durationMs: number }).durationMs).toBe(
          PERSISTED_T1,
        );
        // 되받을 컬럼을 실제로 요청했는가 — 앞의 두 컬럼은 `COALESCE` 대상이고 `error` 는
        // 취소 사유를 정하는 값이다(CLE-T-NP5VPK).
        // 배열 인자는 엔티티 속성 경로라야 RETURNING 절이 생긴다. 컬럼 이름을 넘기면
        // TypeORM 이 RETURNING 을 빼서 실 Postgres 에서 되쓰기가 조용히 꺼진다
        // (`test/retry-turn-guard-sql.e2e-spec.ts` 의 G3 가 실제 DB 로 고정한다).
        expect(returningSpy).toHaveBeenCalledWith([
          'durationMs',
          'finishedAt',
          'error',
        ]);
        // `finished_at` 되쓰기도 고정한다. 종전엔 이 블록을 통째로 지워도 GREEN 이었다
        // — 두 컬럼을 되쓰기로 해 놓고 한 컬럼만 단언했다.
        expect(execArg.finishedAt).toEqual(new Date(PERSISTED_FINISHED_AT));
      });

      // 먼저 취소를 쓴 쪽이 남긴 `error.code` 가 사유다(CLE-T-NP5VPK). `'user'` 고정이면
      // 첫 두 줄이 RED 다.
      it.each([
        [
          'RESUME_CHECKPOINT_MISSING',
          { code: 'RESUME_CHECKPOINT_MISSING', message: 'checkpoint' },
          { cancelledBy: 'system' },
        ],
        [
          'EXECUTION_QUEUE_WAIT_TIMEOUT',
          { code: 'EXECUTION_QUEUE_WAIT_TIMEOUT', message: 'queue' },
          { cancelledBy: 'timeout' },
        ],
        ['error 없음(사용자 취소)', null, { cancelledBy: 'user' }],
      ])(
        'DB 에 먼저 쓰인 error.code=%s 로 취소 사유를 정한다',
        async (_label, persistedError, expected) => {
          mockExecutionRepo.findOneBy.mockResolvedValue(
            mkLiveExecution(ExecutionStatus.CANCELLED),
          );
          mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
            affected: 1,
            raw: [{ id: EXEC_ID, duration_ms: 1, error: persistedError }],
          });

          await priv().failRetryExecution(
            // 이번 시도의 in-memory error 는 DB 값이 아니다. 이 값을 읽으면 RED 다.
            { ...mkExec(), error: { message: 'stale in-memory' } },
            EXEC_ID,
            new ExecutionCancelledError('cancelled'),
          );

          const cancelCall = (
            mockEventEmitter.emitTerminalExecution as jest.Mock
          ).mock.calls.find(
            (c) => (c[1] as { type: string }).type === 'cancelled',
          );
          const payload = cancelCall![1] as Record<string, unknown>;
          expect(payload.cancelledBy).toBe(expected.cancelledBy);
          if (persistedError === null) {
            expect('error' in payload).toBe(false);
          } else {
            expect(payload.error).toEqual(persistedError);
          }
        },
      );

      it('guarded UPDATE 가 0행이면 (동시 재진입 선점) 취소 이벤트도 skip 한다', async () => {
        mockExecutionRepo.findOneBy.mockResolvedValue(
          mkLiveExecution(ExecutionStatus.CANCELLED),
        );
        mockExecutionRepo.createQueryBuilder = mockGuardedUpdateBuilder({
          // 0행이므로 `raw` 는 의도적으로 없다 — 되쓰기 블록에 들어가지 않는 것이 정답.
          affected: 0,
        });

        await priv().failRetryExecution(
          mkExec(),
          EXEC_ID,
          new ExecutionCancelledError('cancelled'),
        );

        expect(emittedTypes()).not.toContain(
          ExecutionEventType.EXECUTION_CANCELLED,
        );
      });
    });
  });
});
