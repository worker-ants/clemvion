import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { toTerminalErrorPayload } from '../../shared/utils/terminal-error-payload';
import {
  applyResolvedDuration,
  resolveTerminalDurationMs,
  toFiniteNumber,
  toPersistedDate,
} from '../../shared/utils/terminal-duration';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { Node } from '../nodes/entities/node.entity';
import { ExecutionContext } from '../../nodes/core/node-handler.interface';
import { ExecutionContextService } from './context/execution-context.service';
import { reopenSopApprovalsForRetry } from '../sop/approval/sop-approval-request.store';
import {
  RETRIED_NODE_EXECUTION_KEY,
  type RetryState,
} from './utils/resume-state.schema';
import {
  SOP_AGENT_NODE_TYPE,
  outOfScopePortFields,
  type OutOfScopePortFields,
} from './utils/sop-agent-engine';
import { ExecutionEventEmitter } from './events/execution-event-emitter.service';
import { GraphTraversalService } from './graph/graph-traversal.service';
import { NodeEventType } from '../websocket/websocket-events.types';
import {
  PARK_RELEASED,
  type ProcessTurnResult,
} from '../../shared/execution-resume/process-turn-result';
import { canTransition } from './state/state-machine';
import { cancellationReasonFromError } from './events/cancellation-reason';
import {
  ExecutionCancelledError,
  InvalidExecutionStateError,
  RetryLastTurnError,
  toExecutionErrorRecord,
} from './workflow-errors';
import {
  callPathFrames,
  resolveCallPath,
  type NodeRow,
  type ParentChain,
} from './retry-call-path';
import { AiTurnOrchestrator } from './ai-turn-orchestrator.service';
import {
  ENGINE_DRIVER,
  type RetryEngineDriver,
} from './engine-driver.interface';
import { resolveExecutionOutputValue } from './handler-output.adapter';

/**
 * `_retryState` JSONB 키 리터럴의 단일 진실 지점 (ai-review WARNING #3,
 * `review/code/2026/07/28/20_32_57`). `retryLastTurn` 의 atomic-consume 과
 * `claimSpawnedRetryRow` 의 2차 claim 양쪽 SQL 과 TS 프로퍼티 접근이 이 값을 쓴다.
 */
const RETRY_STATE_KEY = '_retryState';

/**
 * SQL 에서 `RETRY_STATE_KEY` 를 받는 바인드 파라미터 이름이다. 키를 SQL 문자열에
 * 끼우지 않고 바인딩해서 상수 값이 바뀌어도 SQL 이 깨지지 않게 한다(CLE-T-ZZ9TKQ).
 * JSONB `-` 연산자는 오른쪽 타입이 text · int · text[] 로 갈리므로 SET 식에서는
 * `CAST(:retryStateKey AS text)` 로 타입을 정한다.
 */
const RETRY_STATE_PARAM = 'retryStateKey';
const RETRY_STATE_PARAMS = { [RETRY_STATE_PARAM]: RETRY_STATE_KEY } as const;

/**
 * 재개 처리기의 claim 표(`CONTINUATION_DELIVERY_CLAIM`)가 `retry_last_turn` 에 거는
 * 값이다. 이 job 은 처리기의 `claimResumeEntry` 를 거치지 않고 `applyRetryLastTurn`
 * 이 `claimAndSyncRetryState` 로 배달 claim 을 직접 한다(CLE-T-ZZ9TKQ). 그 claim 을
 * 이 서비스에서 빼면 이 값도 함께 지워서 처리기 표가 컴파일되지 않게 한다.
 *
 * 이 값은 문자열이라 claim 호출만 지우면 컴파일은 통과한다. 그 경우는 컴파일러가 아니라
 * `retry-turn.service.spec.ts` 가 막는다. `applyRetryLastTurn` 의 claim 호출과 claim
 * UPDATE 조건을 단언하는 `applyRetryLastTurn — early-exit guards` 의 (b2) · (b3) 가
 * 그 테스트다. claim 을 옮기거나 지우면 이 테스트와 처리기 표를 함께 고친다.
 */
export const RETRY_LAST_TURN_DELIVERY_CLAIM = 'retry-self-claim' as const;

/**
 * 이 배달로는 재진입하지 않는다는 판정(`admitReentry`). `message` 는 새 행의 에러 메시지가 되어 REST · WS 로 나가므로
 * 고정 문자열만 쓴다.
 */
class ReentryRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReentryRejectedError';
  }
}

/** 재진입해도 되는 재시도가 쓰는 값(`admitReentry`) */
interface AdmittedReentry {
  execution: Execution;
  node: Node;
  outOfScopePort: OutOfScopePortFields;
  /**
   * 재시도할 노드가 든 서브 워크플로우를 부른 호출 노드와 그 옛 행. 맨 바깥 호출부터다. 맨 바깥 그래프의 노드면 비어
   * 있다(`resolveCallPath`).
   */
  callPath: NodeRow[];
}

/**
 * C-1 step4 (strangler-fig, FINAL) — `execution.retry_last_turn` lifecycle 를
 * god-class `ExecutionEngineService` 에서 추출한 전담 서비스.
 *
 * **책임**: retryable error 로 종결된 AI multi-turn 노드의 보존된 `_retryState`
 * 를 lookup·검증·atomic-consume 하고 (`retryLastTurn`), worker handoff 로 spawn
 * 된 RUNNING row 를 **2차 원자 claim**(`claimSpawnedRetryRow`)으로 중복 배달을
 * 차단한 뒤 multi-turn loop 에 재진입시켜 마지막 실패 turn 을 replay 하고
 * (`applyRetryLastTurn`) downstream graph 로 진행하거나 (`resumeGraphAfterRetry`,
 * 서브 워크플로우 안의 노드면 `driver.driveCalledFrames`) Execution 을 마감한다
 * (`completeRetryExecution` / `failRetryExecution`).
 *
 * 엔진 잔류 상태/라이프사이클 메서드는 `RetryEngineDriver`(소비자별 ISP slice;
 * token `ENGINE_DRIVER`, `useExisting: ExecutionEngineService`) 경유로 호출한다
 * (PR2 `AiTurnOrchestrator` / PR3 `Form`·`ButtonInteractionService` 선례와 동일
 * 패턴). 메서드 본문은 추출 전과 **완전히 동일**하게 보존됐고,
 * `this.<engine-stays>` 호출만 `this.driver.<…>` 로 재배선됐다.
 *
 * **C-1 후속 ④**: WS gateway / continuation processor 가 호출하는 진입점
 * (`retryLastTurn` / `applyRetryLastTurn`)은 본 서비스의 **public 메서드를 직접
 * 호출**한다 — 엔진의 thin delegator 를 제거하고 engine→Retry 역방향 주입을 없애
 * 양방향 forwardRef 순환 DI 를 단방향(Retry→engine)으로 정리했다. 단발 publisher
 * `publishRetryLastTurn` 은 `continueAiConversation` / `continueButtonClick` 등
 * 자매 publisher 와 함께 엔진의 publisher cluster (engine-private
 * `buildPublishResult` 공유) 에 그대로 잔류한다 — 본 서비스로 이관하지 않는다.
 * `_retryState` → `_resumeState` 재구성기 `buildRetryReentryState` 는 §1.3 공유
 * 계약이자 AI resume 과 공유되는 `ReentryStateDriver` 멤버이므로 엔진에 잔류하고,
 * 본 서비스는 `this.driver.buildRetryReentryState(...)` 로 호출한다.
 */
@Injectable()
export class RetryTurnService {
  private readonly logger = new Logger(RetryTurnService.name);

  constructor(
    @InjectRepository(Execution)
    private readonly executionRepository: Repository<Execution>,
    @InjectRepository(NodeExecution)
    private readonly nodeExecutionRepository: Repository<NodeExecution>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly contextService: ExecutionContextService,
    private readonly eventEmitter: ExecutionEventEmitter,
    private readonly graphTraversal: GraphTraversalService,
    // retry 재진입의 single-turn replay 처리기. orchestrator 가 ENGINE_DRIVER(=엔진)
    // 를 주입받고 엔진은 본 서비스를 주입받으므로 transitive 순환 DI → forwardRef.
    @Inject(forwardRef(() => AiTurnOrchestrator))
    private readonly aiTurnOrchestrator: AiTurnOrchestrator,
    // 엔진 잔류 라이프사이클 capability. canonical 엔진에 `useExisting` 바인딩.
    @Inject(ENGINE_DRIVER)
    private readonly driver: RetryEngineDriver,
  ) {}

  /**
   * AI Agent multi-turn 의 `execution.retry_last_turn` (spec/5-system/
   * 6-websocket-protocol.md §4.2, spec/5-system/4-execution-engine.md §1.3,
   * spec/4-nodes/3-ai/1-ai-agent.md §7.9) 진입점.
   *
   * retryable error 로 종결된 NodeExecution 의 보존된 `_retryState` 를 lookup·
   * 검증하고, **동일 트랜잭션 안에서** `_retryState` 키를 제거(소비)하면서 동일
   * nodeId 의 새 NodeExecution row 를 spawn 한다. 키 제거가 affected=1 인 쪽만
   * 진행하므로 동시 retry 의 중복 spawn 이 차단된다 (한 번 소비되면 후속 retry 는
   * `RETRY_STATE_NOT_FOUND`).
   *
   * 검증 순서 (spec §4.2 에러 코드 표):
   *  1. NodeExecution lookup (executionId 소속 확인). 미존재 → INVALID_EXECUTION_STATE.
   *  2. status !== FAILED → INVALID_EXECUTION_STATE.
   *  2-1. 실행(Execution) 상태가 `failed` 가 아니면 INVALID_EXECUTION_STATE
   *      (CLE-T-DJ3VC8). WS 게이트웨이가 이 에러의 `code` 를 그대로 `errorCode` 로
   *      내고 프론트가 재시도 실패 문구(`systemErrorRetryFailedInvalidState`)로 보여 준다.
   *  2-2. 실행의 `finishedAt` 이 비어 있으면(같은 실행의 다른 재시도 턴이 도는 중)
   *      INVALID_EXECUTION_STATE (CLE-T-T9HZX7).
   *  3. `outputData.output.error.details.retryable !== true` → NODE_NOT_RETRYABLE.
   *  4. `outputData._retryState` 부재 또는 `now > expiresAt` → RETRY_STATE_NOT_FOUND.
   *  5. `retryAfterSec` 카운트다운 미경과 → RETRY_TOO_EARLY.
   *  6. atomic consume + spawn.
   *
   * **본 메서드는 큐를 publish 하지 않음** — caller(WS gateway) 가 spawn 된 row
   * id 로 `publishRetryLastTurn` 을 호출해 `retry_last_turn` continuation job 을
   * BullMQ 에 enqueue 하고, worker 가 `applyRetryLastTurn` 으로 multi-turn loop
   * 에 재진입한다 (INFO#3: "Continuation Bus 미경유" 표현 수정 — 본 메서드 자체가
   * publish 안 할 뿐, caller 가 publish 함).
   *
   * **재진입 구현 완료**: `applyRetryLastTurn` 이 `_retryState` → `_resumeState`
   * shape 변환 후 `processAiResumeTurn`(AiTurnOrchestrator 경유, turn-park
   * 단발 처리 + 계속되면 `PARK_RELEASED` re-park)으로 재진입한다. 성공 종결이면
   * `resumeGraphAfterRetry` 가 downstream 노드로 그래프를 이어 간다. 절차 전체는
   * `applyRetryLastTurn` 의 「재진입 절차」 목록에 있다.
   */
  async retryLastTurn(
    executionId: string,
    nodeExecutionId: string,
  ): Promise<{ spawnedNodeExecutionId: string }> {
    const nodeExec = await this.nodeExecutionRepository.findOneBy({
      id: nodeExecutionId,
    });
    // 1. lookup + executionId 소속 검증.
    if (!nodeExec || nodeExec.executionId !== executionId) {
      throw InvalidExecutionStateError.retryTargetNotFound(
        `retry_last_turn: NodeExecution ${nodeExecutionId} not found for execution ${executionId}`,
      );
    }
    // 2. FAILED 상태 기대.
    if (nodeExec.status !== NodeExecutionStatus.FAILED) {
      throw InvalidExecutionStateError.retryNodeNotFailed(
        `retry_last_turn: NodeExecution ${nodeExecutionId} is ${nodeExec.status}, expected FAILED`,
      );
    }
    // 2-1. 실행도 `failed` 여야 한다(CLE-T-DJ3VC8). 노드가 실패해도 에러 포트로
    //      흐름이 이어졌거나 병렬 분기(errorPolicy `continue`)의 다른 분기가 아직
    //      돌면 실행은 `running` 이다. 이때 재진입하면 본 흐름과 같은 실행을 두
    //      흐름이 함께 몬다. `_retryState` 를 소비하기 전에 거절해서 실행이
    //      `failed` 로 끝난 뒤 다시 시도할 수 있게 한다. 워커 진입 때 한 번 더
    //      확인한다(`applyRetryLastTurn`).
    const execution = await this.executionRepository.findOneBy({
      id: executionId,
    });
    if (!execution || execution.status !== ExecutionStatus.FAILED) {
      throw InvalidExecutionStateError.retryExecutionNotFailed(
        `retry_last_turn: execution ${executionId} is ${execution?.status ?? 'missing'}, expected failed`,
      );
    }
    // 2-2. `failed` 인데 finished_at 이 비어 있으면 같은 실행의 다른 재시도 턴이 실행
    //      단위 claim 을 쥐고 도는 중이다(CLE-T-T9HZX7). 그 턴은 끝날 때 상태를
    //      바꾸므로 지금은 아직 `failed` 로 읽힌다. 소비하기 전에 거절해야 그 턴이
    //      끝난 뒤 다시 시도할 수 있다. 판정은 워커의 조건부 UPDATE 가 하고 이
    //      확인은 앞단 거름망이다.
    if (execution.finishedAt == null) {
      throw InvalidExecutionStateError.retryInProgress(
        `retry_last_turn: another retry of execution ${executionId} is running`,
      );
    }

    const outputData: Record<string, unknown> = nodeExec.outputData ?? {};
    const output = (outputData.output ?? {}) as Record<string, unknown>;
    // `output` 이 `Record<string, unknown>` 이라 `output.error` 는 `unknown` 이고,
    // 이 assertion 이 아래 `.details.retryable`/`.retryAfterSec` 접근을 가능하게 한다 —
    // 제거하면 타입이 `{}` 로 좁혀져 TS2339 3건으로 깨진다.
    // no-unnecessary-type-assertion 의 오탐이며 `nest build` 로 반증됐다.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    const errorObj = (output.error ?? undefined) as
      | { details?: { retryable?: unknown; retryAfterSec?: unknown } }
      | undefined;
    // 3. retryable 검증.
    if (errorObj?.details?.retryable !== true) {
      throw RetryLastTurnError.notRetryable(
        `retry_last_turn: node ${nodeExecutionId} did not terminate on a retryable error`,
      );
    }

    // 4. _retryState 존재 + TTL.
    const retryState = outputData[RETRY_STATE_KEY] as RetryState | undefined;
    if (!retryState) {
      throw RetryLastTurnError.notFound(
        `retry_last_turn: _retryState missing on node ${nodeExecutionId} (already consumed?)`,
      );
    }
    const expiresAtRaw = retryState.expiresAt;
    const expiresAtMs =
      typeof expiresAtRaw === 'string' ? Date.parse(expiresAtRaw) : NaN;
    const now = Date.now();
    if (!Number.isFinite(expiresAtMs) || now > expiresAtMs) {
      throw RetryLastTurnError.notFound(
        `retry_last_turn: _retryState expired on node ${nodeExecutionId} (expiresAt=${String(expiresAtRaw)})`,
      );
    }

    // 5. retryAfterSec 카운트다운 enforcement. 카운트다운 기준 시각은 노드가
    //    종결된 시점 (finishedAt, 없으면 startedAt). retryAfterSec 는
    //    output.error.details 또는 _retryState 어느 쪽에 있든 읽는다.
    const retryAfterSec =
      typeof errorObj.details?.retryAfterSec === 'number'
        ? errorObj.details.retryAfterSec
        : typeof retryState.retryAfterSec === 'number'
          ? retryState.retryAfterSec
          : undefined;
    if (retryAfterSec !== undefined && retryAfterSec > 0) {
      const finishedAtMs = (
        nodeExec.finishedAt ?? nodeExec.startedAt
      )?.getTime?.();
      if (typeof finishedAtMs === 'number') {
        const readyAtMs = finishedAtMs + retryAfterSec * 1000;
        if (now < readyAtMs) {
          throw RetryLastTurnError.tooEarly(
            `retry_last_turn: retryAfterSec=${retryAfterSec}s not elapsed for node ${nodeExecutionId}`,
          );
        }
      }
    }

    // 6. ATOMIC CONSUME + SPAWN — 동일 트랜잭션. `_retryState` 키를 JSONB `-`
    //    연산으로 제거(소비)하되 affected=1 인 writer 만 새 row 를 spawn 한다.
    //    동시 retry 의 두 번째 호출은 affected=0 → RETRY_STATE_NOT_FOUND.
    const seededInput = {
      [RETRY_STATE_KEY]: {
        ...retryState,
        [RETRIED_NODE_EXECUTION_KEY]: nodeExecutionId,
      },
    };
    let spawned: NodeExecution | null = null;
    await this.dataSource.transaction(async (manager) => {
      const consume = await manager
        .createQueryBuilder()
        .update(NodeExecution)
        .set({
          // JSONB `-` 연산자로 `_retryState` 키만 제거. 다른 outputData 키 보존.
          // 키는 아래 andWhere 가 넘기는 파라미터로 바인딩된다.
          outputData: () => `output_data - CAST(:${RETRY_STATE_PARAM} AS text)`,
        })
        .where('id = :id', { id: nodeExecutionId })
        // JSONB key-existence guard. `jsonb_exists(col, key)` is used instead
        // of the `?` operator so the pg driver doesn't mistake `?` for a bound
        // parameter placeholder. affected=1 only for the writer that still saw
        // the key present — concurrent retry gets affected=0.
        .andWhere(
          `jsonb_exists(output_data, :${RETRY_STATE_PARAM})`,
          RETRY_STATE_PARAMS,
        )
        .execute();
      if ((consume.affected ?? 0) !== 1) {
        // 이미 다른 retry 가 소비함 (동시성) — 중복 spawn 차단.
        throw RetryLastTurnError.notFound(
          `retry_last_turn: _retryState already consumed for node ${nodeExecutionId}`,
        );
      }
      const fresh = manager.create(NodeExecution, {
        executionId,
        nodeId: nodeExec.nodeId,
        status: NodeExecutionStatus.RUNNING,
        inputData: seededInput,
        parentNodeExecutionId: nodeExec.parentNodeExecutionId ?? null,
      });
      spawned = await manager.save(NodeExecution, fresh);
    });

    // 본 메서드는 lookup/검증/atomic-consume/spawn 까지를 동기 수행한다. 실제
    // multi-turn loop 재진입은 worker 컨텍스트에서만 가능하므로 (live
    // ExecutionContext 필요), caller (WS gateway) 가 spawn 된 row 의 id 로
    // `publishRetryLastTurn` 을 호출해 continuation bus 로 handoff 한다 →
    // worker processor 가 `applyRetryLastTurn` 으로 재진입한다 (spec §4.2
    // "Continuation Bus 경유 (worker handoff)").
    const spawnedId = (spawned as NodeExecution | null)?.id;
    if (!spawnedId) {
      // transaction 이 throw 없이 끝났는데 spawned 가 null 이면 invariant 위반.
      throw RetryLastTurnError.notFound(
        `retry_last_turn: spawn failed for node ${nodeExecutionId}`,
      );
    }
    return { spawnedNodeExecutionId: spawnedId };
  }

  /**
   * spec/5-system/6-websocket-protocol.md §4.2 / spec/5-system/4-execution-engine.md
   * §1.3 / spec/4-nodes/3-ai/1-ai-agent.md §7.9 — `retry_last_turn` worker 재진입.
   *
   * `retryLastTurn` 이 spawn 한 RUNNING row 를 `_retryState` 로 seed 해 multi-turn
   * loop 에 재진입시킨다. 기존 rehydration (`rehydrateAndResume`) 과 다른 점:
   *   - 대상 Execution 은 FAILED (waiting_for_input 아님), spawn 된 row 는 RUNNING.
   *   - `_retryState` 가 DB (spawn 된 row 의 `inputData`) 에 영속돼 있어 in-memory
   *     `_resumeState` 가 없어도 재구성 가능 (multi-turn rehydration 의 알려진
   *     한계 RESUME_INCOMPATIBLE_STATE 를 retry 는 우회 — _retryState 가 DB SoT).
   *
   * 재진입 절차:
   *   1. spawn 된 row + `inputData._retryState` 로드.
   *   2. **2차 원자 claim**(`claimSpawnedRetryRow`) — `inputData._retryState`
   *      키를 원자 제거해 동시 배달을 차단한다(claim 실패 시 discard, 이후
   *      단계 미진입; ai-review CRITICAL #1/#2, 2026-07-28).
   *   2-1. 실행이 아직 `failed` 인지 다시 보고, 아니면 새 행을 `failed` 로 마감하고
   *      버린다. 이어서 실행 단위 claim(`claimFailedExecution`)으로 같은 실행의
   *      형제 재시도 가운데 하나만 들여보낸다. 이 조건부 UPDATE 가 실행의 옛 실패
   *      필드(error · finishedAt · durationMs)를 DB 에서 비우고, 비운 finished_at
   *      이 claim 표시가 된다(CLE-T-T9HZX7). 두 확인 사이에 서브 워크플로우 호출
   *      경로를 읽고(`loadCallPath`), SOP 에이전트 노드면 그래프를 읽어
   *      `out_of_scope` 포트의 연결 여부도 구한다(CLE-T-HBTKJ5).
   *      거절된 배달은 새 행을 `failed` 로 마감하고 `node.failed` 를 낸다.
   *      여기까지(`admitReentry`) 예외가 나도 같다. 실행은 건드리지 않는다.
   *      3 · 4 는 `prepareRetryContext` 가 한다.
   *   3. ExecutionContext 확보 (`rehydrateContext` 재사용 — live 면 그대로).
   *      서브 워크플로우 안의 노드면 호출 노드마다 새 RUNNING 행을 만든다
   *      (`openCallRows`). 옛 `failed` 행은 그대로 둔다(CLE-T-AMTCYH).
   *   4. `_retryState` → `_resumeState` shape 변환 후 nodeOutputCache /
   *      structuredOutputCache 에 주입.
   *   5. NODE_STARTED emit. 호출 노드의 새 행부터 바깥 → 안쪽 순서로 내고 spawn 된
   *      row 를 마지막에 낸다. Execution FAILED → RUNNING 전이는
   *      `finalizeAiNode` 의 COMPLETED 분기가 담당 (W4: JSDoc 정합).
   *   6. `processAiResumeTurn`(AiTurnOrchestrator 경유)으로 마지막 user
   *      message replay(initialAction = `ai_message`) 를 단발 처리 →
   *      실패했던 LLM turn 재실행. 대화가 계속되면 `PARK_RELEASED` 로
   *      re-park 해 세그먼트 종료(다음 turn 은 §7.5 rehydration 재개), 종료면
   *      다음 단계로 진행(W3 정정, ai-review 7R: 옛 `runAiConversationLoop`
   *      장수 루프는 exec-park D6 로 제거됨).
   *   7. `finalizeAiNode` 로 spawn row 마감 + Execution 을 RUNNING 으로 전이.
   *   8. 성공 종결이면 `resumeGraphAfterRetry` 가 downstream graph 로 진행
   *      (WARNING #10 해소; spec/4-nodes/3-ai/1-ai-agent.md §7.9 + §12.8).
   *      서브 워크플로우 안의 노드면 6~8 을 `driver.driveCalledFrames` 가 돈다.
   *      그 서브 워크플로우의 나머지 노드부터 맨 바깥 그래프까지 이어 가고, 턴이
   *      다시 실패하면 호출 노드의 에러 포트로 보낸다(대기 뒤 재개와 같다).
   *   9. 실행 단위 claim 뒤의 예외(3~8 전부)는 한 catch 가 받는다. 새 행들이 아직
   *      `running` 이면 안쪽부터 먼저 마감하고(`closeRowIfRunning`)
   *      `failRetryExecution` 이 Execution 을 FAILED 또는 CANCELLED 로 마감한다
   *      (일반 노드 종결 규칙 — spec §10). 턴에 들어가기 전(3~5)에 난 예외도 던지지
   *      않는다. 재배달은 배달 claim 에 실패해 버려지므로 던지면 새 행이 `running` 으로,
   *      실행이 finished_at 없는 `failed` 로 남아 모든 재시도가 거절된다(CLE-T-AMTCYH).
   *
   * 턴 끝 전이(`state/state-machine.ts` · EES)는 바꾸지 않는다. claim 표시가
   * finished_at 이라 이긴 쪽이 턴 도중 죽으면 실행이 `failed` · finished_at 없음으로
   * 남고, 그동안 형제 재시도는 거절된다. 그 창은 `_retryState` 의 60분 TTL 안이다.
   * 거절된 배달이 소비한 `_retryState` 는 되살리지 않는다. 그래프를 읽지 못한 배달도 같다.
   */
  async applyRetryLastTurn(
    executionId: string,
    spawnedNodeExecutionId: string,
  ): Promise<void> {
    const spawnedRow = await this.nodeExecutionRepository.findOneBy({
      id: spawnedNodeExecutionId,
    });
    if (!spawnedRow || spawnedRow.executionId !== executionId) {
      this.logger.warn(
        `applyRetryLastTurn: spawned row ${spawnedNodeExecutionId} not found for execution ${executionId} — ack-and-discard`,
      );
      return;
    }
    // fast path — 이미 다른 worker 가 마감해 RUNNING 이 아니면 즉시 discard.
    // **이것은 레이스 결정자가 아니다.** 실제 claim 은 아래 원자 UPDATE
    // (`claimSpawnedRetryRow`)이며, 이 체크는 흔한 경우를 싸게 걸러내고 로그를
    // 명확히 하는 역할만 한다. (과거 이 체크가 "자체 멱등 가드" 로 서술돼
    // `continuation-execution.processor.ts` 가 `retry_last_turn` 을 원자 claim
    // 대상에서 제외하는 근거가 됐고, 그 자기모순이 ai-review 5차 라운드 CRITICAL
    // 이었다.)
    if (spawnedRow.status !== NodeExecutionStatus.RUNNING) {
      this.logger.debug(
        `applyRetryLastTurn: spawned row ${spawnedNodeExecutionId} is ${spawnedRow.status} (not RUNNING) — already handled, ack-and-discard`,
      );
      return;
    }

    // 2차 원자 claim 과 in-memory 동기화는 `claimAndSyncRetryState` 가 한 번에
    // 한다(CLE-T-ZZ9TKQ). 순서(값 확보 → claim → 판정 → in-memory 키 제거)가
    // 계약이라 호출부에 나눠 두지 않는다. null 이면 다른 delivery 가 이미
    // 가져갔거나 그 사이 종결됐다. 어떤 `save()` 도 하지 않고 ack-and-discard 한다.
    const retryState = await this.claimAndSyncRetryState(spawnedRow);
    if (!retryState) return;

    const admitted = await this.admitReentry(
      executionId,
      spawnedRow,
      retryState[RETRIED_NODE_EXECUTION_KEY],
    );
    if (!admitted) return;
    const { execution, node, callPath } = admitted;
    // 이 재시도가 만든 호출 노드 행. 도중에 예외가 나도 catch 가 닫을 수 있게 만들 때마다 넣는다.
    const callRows: NodeRow[] = [];

    try {
      const { context, resumeState, initialAction } =
        await this.prepareRetryContext(
          admitted,
          spawnedRow,
          retryState,
          callRows,
        );

      // NODE_STARTED (spawn 된 row) emit. Execution status 전이는 finalizeAiNode 가
      // 담당한다 — 성공 종결 시 COMPLETED 분기가 FAILED → RUNNING (state-machine.ts
      // 의 retry 전용 전이) 을 수행하고, 재실패 시 catch 가 FAILED 로 직접 마감한다.
      // 여기서 미리 RUNNING 으로 옮기면 finalizeAiNode 의 RUNNING → RUNNING 전이가
      // invalid 가 되므로 전이를 finalize 단계로 미룬다.
      // 새 행의 `_retryState` 는 위 claim 직후 지웠으므로 `input` 에 실리지 않는다
      // (`review/code/2026/07/30/11_41_20` W6. 회귀 테스트로 잠금).
      for (const started of [...callRows, { row: spawnedRow, node }]) {
        await this.emitNodeStarted(executionId, started);
      }

      // exec-park D6 full B3 — 옛 runAiConversationLoop(initialAction) 장수 루프 replay
      // 를 turn-park 모델의 단발 처리기로 이관한다. processAiResumeTurn 이 마지막 turn
      // (initialAction)을 외부 대기 없이 즉시 replay 하고, 종료면 finalizeAiNode
      // (allowRetryReentry → FAILED→RUNNING 전이 허용)로 단말 마킹, **계속이면 re-park**
      // (PARK_RELEASED) 해 다음 turn 을 fresh continuation 으로 받는다(코루틴 해제).
      const runTurn = () =>
        this.aiTurnOrchestrator.processAiResumeTurn(
          execution,
          executionId,
          node,
          context,
          spawnedRow,
          resumeState,
          initialAction,
          { allowRetryReentry: true },
        );
      if (callPath.length > 0) {
        await this.resumeCallersAfterRetry(execution, context, {
          node,
          spawnedRow,
          callPath,
          runTurn,
        });
        return;
      }
      const turnSignal = await runTurn();
      if (turnSignal === PARK_RELEASED) {
        // 대화 계속 — re-park 됨(Execution WAITING). graph 진행 없이 종료, 다음
        // turn 은 §7.5 rehydration 으로 재개.
        return;
      }
      // 종료(COMPLETED/FAILED finalize 완료) — WARNING #10 (spec §7.9 + §12.8):
      // 재진입 성공 후 일반 노드 COMPLETED 와 동일하게 downstream graph 진행.
      // (FAILED 면 processAiResumeTurn 내 finalizeAiNode 가 sentinel throw → 아래 catch.)
      await this.resumeGraphAfterRetry(execution, executionId, context, node);
    } catch (err: unknown) {
      // 노드가 먼저 끝나고 실행이 끝난다. 새 행이 아직 `running` 이면 여기서
      // 마감한다(CLE-T-DJ3VC8). 호출 노드 행은 안쪽부터 닫는다.
      await this.closeRowIfRunning(spawnedRow, node, executionId, err);
      for (const { row, node: caller } of callRows.reverse()) {
        await this.closeRowIfRunning(row, caller, executionId, err);
      }
      await this.failRetryExecution(execution, executionId, err);
    } finally {
      // 실행 단위 claim 을 이긴 뒤라 이 실행의 context 를 쓰는 재시도는 이 배달뿐이다.
      this.contextService.deleteContext(executionId);
      this.driver.clearLlmDefaultConfigCache(executionId);
    }
  }

  /**
   * 재진입해도 되는지 확인하고 실행 단위 claim 을 얻는다. null 이면 새 행을 이미 마감했다.
   *
   * 이 단계의 예외는 던지지 않는다. 배달 claim 이 `_retryState` 를 지웠으므로 재배달은 버려지고, 던지면 새 행이 부팅
   * 스캔까지 `running` 으로 남는다(CLE-T-AMTCYH). 실행 행은 건드리지 않는다. 실행 단위 claim 이 예외로 끝나면 이겼는지
   * 알 수 없고, 다른 재시도가 도는 중일 수 있어서다.
   */
  private async admitReentry(
    executionId: string,
    spawnedRow: NodeExecution,
    retriedNodeExecutionId: string | undefined,
  ): Promise<AdmittedReentry | null> {
    let node: Node | null = null;
    try {
      // INFO#4 / W3 — execution + node 조회를 병렬화 (W18) 하고, 각 not-found 에서
      // spawn 된 RUNNING row 를 FAILED 로 마감해 zombie row 방지.
      const [execution, foundNode] = await this.admissionStep(
        executionId,
        'execution or node could not be loaded',
        () =>
          Promise.all([
            this.executionRepository.findOneBy({ id: executionId }),
            this.nodeRepository.findOneBy({ id: spawnedRow.nodeId }),
          ]),
      );
      node = foundNode;
      if (!execution) {
        await this.markSpawnedRowFailed(
          spawnedRow,
          `applyRetryLastTurn: execution ${executionId} not found`,
          'Retry re-entry failed: parent execution not found',
        );
        return null;
      }
      if (!foundNode) {
        await this.markSpawnedRowFailed(
          spawnedRow,
          `applyRetryLastTurn: node ${spawnedRow.nodeId} not found`,
          'Retry re-entry failed: node definition not found',
        );
        return null;
      }
      // CLE-T-DJ3VC8 — 워커 진입 때 실행이 아직 `failed` 인지 다시 본다. 명령
      // 시점(`retryLastTurn`) 확인 뒤에 같은 실행의 다른 재시도가 먼저 재진입했거나
      // 실행이 다른 경로로 바뀌었으면 이 재진입은 그 흐름과 겹친다. 재진입 턴 끝의
      // 전이(`failed → running` · `failed → waiting_for_input`)는 `failed` 에서만
      // 출발해야 하므로 새 행을 `failed` 로 마감하고 버린다. NODE_STARTED 를 내기
      // 전이지만 마감한 새 행의 node.failed 는 낸다(CLE-T-T9HZX7). 명령 ack 는 이미
      // 성공으로 나갔으므로 클라이언트는 이 이벤트로 거절을 안다.
      if (execution.status !== ExecutionStatus.FAILED) {
        throw new ReentryRejectedError(
          'Retry re-entry rejected: execution is no longer failed',
        );
      }
      // SOP 에이전트 노드는 다시 돌리는 턴에도 `out_of_scope` 포트의 연결 여부가 필요하다. 실행 claim 은 `finishedAt` 을
      // 비우므로, 그래프를 읽지 못해도 실행 행이 그대로 남게 claim 보다 먼저 읽는다.
      const outOfScopePort = await this.admissionStep(
        executionId,
        'workflow graph could not be loaded',
        () => this.loadOutOfScopePort(foundNode),
      );
      // 이어 갈 수 없는 재시도는 턴을 돌리지 않는다. 실행 행이 그대로 남게 이것도 claim 보다 먼저 본다.
      const callPath = await this.admissionStep(
        executionId,
        'call path could not be loaded',
        () => this.loadCallPath(execution, foundNode, spawnedRow),
      );
      if (!callPath) {
        throw new ReentryRejectedError(
          'Retry re-entry rejected: the sub-workflow call path of this node cannot be resumed',
        );
      }
      // CLE-T-T9HZX7 — 배달 claim 은 행마다 따로라 같은 실행의 형제 재시도(서로 다른
      // 노드 실행 행)는 둘 다 여기까지 온다. 실행 행의 조건부 UPDATE 로 하나만
      // 들여보낸다. 진 쪽은 context 를 만들기 전에 끝내야 한다. 만들면 `finally` 의
      // deleteContext 가 이긴 쪽 턴의 context 를 지운다.
      const claimed = await this.admissionStep(
        executionId,
        'execution could not be claimed',
        () =>
          foundNode.type === SOP_AGENT_NODE_TYPE && retriedNodeExecutionId
            ? this.claimAndReopenApprovals(executionId, {
                fromNodeExecutionId: retriedNodeExecutionId,
                toNodeExecutionId: spawnedRow.id,
              })
            : this.claimFailedExecution(executionId),
      );
      if (!claimed) {
        throw new ReentryRejectedError(
          'Retry re-entry rejected: another retry of this execution is running',
        );
      }
      // CLE-T-DJ3VC8 — 앞선 실패의 error · finishedAt · durationMs 를 엔티티에서도
      // 비운다. DB 는 위 claim 이 이미 비웠다. 재진입 턴 끝 전이와 재실패 마감이
      // 엔티티 값을 함께 저장하므로, 비우지 않으면 re-park 한 실행에 옛 error 가
      // 남고 종결 durationMs 가 옛 값으로 다시 쓰인다(`resolveTerminalDurationMs`
      // 는 엔티티에 값이 있으면 그 값을 쓴다).
      execution.error = null;
      execution.finishedAt = null;
      execution.durationMs = null;
      return { execution, node: foundNode, outOfScopePort, callPath };
    } catch (err: unknown) {
      const rejection =
        err instanceof ReentryRejectedError
          ? err
          : this.reentryFailure(executionId, 'unexpected error', err);
      await this.closeRowIfRunning(spawnedRow, node, executionId, rejection);
      return null;
    }
  }

  /** 재진입 준비 한 단계. 예외가 나면 원인은 로그에만 남기고 어느 단계인지만 적은 거절로 바꾼다. */
  private async admissionStep<T>(
    executionId: string,
    failure: string,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (err: unknown) {
      throw this.reentryFailure(executionId, failure, err);
    }
  }

  private reentryFailure(
    executionId: string,
    failure: string,
    cause: unknown,
  ): ReentryRejectedError {
    this.logger.error(
      `applyRetryLastTurn: ${failure} (execution=${executionId}): ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    return new ReentryRejectedError(`Retry re-entry failed: ${failure}`);
  }

  /**
   * 재시도할 턴에 들어갈 준비를 한다. context 를 되살리고 호출 노드의 새 행을 만들고 `_retryState` 로 재개 상태를 짠다.
   * 만든 호출 노드 행은 `callRows` 에 바로 들어가므로 도중에 던져도 호출부가 닫을 수 있다.
   */
  private async prepareRetryContext(
    { execution, node, outOfScopePort, callPath }: AdmittedReentry,
    spawnedRow: NodeExecution,
    retryState: RetryState,
    callRows: NodeRow[],
  ) {
    // ExecutionContext — live 면 재사용, 아니면 rehydrate (다른 인스턴스 / 재시작).
    // rehydrateContext 는 waiting node 의 outputData 도 seed 하나, retry 의 spawn
    // row 는 RUNNING (inputData seeded) 이므로 별도로 _resumeState 를 주입한다.
    const context = await this.driver.rehydrateContext(execution, spawnedRow);
    await this.openCallRows(spawnedRow, callPath, callRows);
    // 새 행의 부모가 이 턴의 부모다. rehydrate 한 context 에는 부모가 없고 live context 에는 마지막에 돈 노드의 값이 있다.
    context.parentNodeExecutionId =
      spawnedRow.parentNodeExecutionId ?? undefined;
    // 재개 상태를 짜기 전에 깊이를 올린다. `$trigger` 와 SOP 고객 식별은 깊이로 바깥 실행의 `identity` 를
    // 가린다(`triggerDataOf`, REQ-SUBWF-032). `driveCalledFrames` 도 깊이를 올리지만 재개 상태를 다 짠 뒤다.
    const frames = callPathFrames(execution, node, callPath);
    context.recursionDepth =
      frames.at(-1)?.recursionDepth ?? execution.recursionDepth;

    // W6/W7/W13 — `_retryState` → `_resumeState` shape 복원 + replay initialAction
    // 도출은 `buildRetryReentryState` 로 분리 (SRP).
    const { resumeState, initialAction } = this.driver.buildRetryReentryState(
      execution,
      node,
      context,
      retryState,
      // #501 회귀 — 재시도 턴의 통합 usage-log attribution 을 위해 spawn 된
      // RUNNING NodeExecution row id 를 재구성 state 에 재주입한다 (checkpoint 미영속).
      { nodeExecutionId: spawnedRow.id, ...outOfScopePort },
    );
    // nodeOutputCache 에 `{ _resumeState }` envelope 주입 (handleAiMessageTurn /
    // finalizeAiNode 가 읽는다). structuredOutputCache 도 seed 해 finalize 가
    // 종료 turn 의 canonical shape 을 가질 수 있게 한다. 재시도 턴이 끝나면
    // finalize 가 두 캐시를 다시 쓴다.
    this.contextService.seedNodeOutput(
      this.driver.contextKeyOf(context),
      node.id,
      {
        _resumeState: resumeState,
      },
    );
    return { context, resumeState, initialAction };
  }

  /**
   * 재시도할 노드를 부른 호출 노드들을 바깥부터 읽는다. 이어 갈 수 없으면 null 이다. 판정 규칙은
   * {@link resolveCallPath} 에 있다.
   */
  private async loadCallPath(
    execution: Execution,
    node: Node,
    spawnedRow: NodeExecution,
  ): Promise<NodeRow[] | null> {
    return resolveCallPath(
      execution,
      node,
      await this.loadParentChain(spawnedRow),
    );
  }

  /**
   * 새 행에서 부모 행을 따라 올라가며 모은다. 재시도할 노드를 부른 호출 노드를 찾는 데 쓴다(`resolveCallPath`).
   *
   * `Execution.resumeCallStack` 은 쓰지 않는다. 엔진이 실행을 마감할 때 비운다.
   */
  private async loadParentChain(
    spawnedRow: NodeExecution,
  ): Promise<ParentChain> {
    const parents: NodeRow[] = [];
    const seen = new Set<string>();
    let parentId = spawnedRow.parentNodeExecutionId;
    while (parentId) {
      if (seen.has(parentId)) return { parents, complete: false };
      seen.add(parentId);
      const row = await this.nodeExecutionRepository.findOneBy({
        id: parentId,
        executionId: spawnedRow.executionId,
      });
      const node =
        row && (await this.nodeRepository.findOneBy({ id: row.nodeId }));
      if (!node) return { parents, complete: false };
      parents.unshift({ row, node });
      parentId = row.parentNodeExecutionId;
    }
    return { parents, complete: true };
  }

  /**
   * 호출 노드마다 새 RUNNING 행을 바깥부터 만들고 재시도할 노드의 새 행을 가장 안쪽 호출 행 아래로 옮긴다. 재개
   * 경로가 호출 노드의 RUNNING 행을 찾아 출력을 넣고 닫는다(`driver.driveCalledFrames`). 만든 행은 `opened` 에 바로
   * 넣는다. 도중에 저장이 실패해도 호출부가 앞서 만든 행을 닫게 하기 위해서다.
   */
  private async openCallRows(
    spawnedRow: NodeExecution,
    callPath: ReadonlyArray<NodeRow>,
    opened: NodeRow[],
  ): Promise<void> {
    if (callPath.length === 0) return;
    let parentId = callPath[0].row.parentNodeExecutionId ?? null;
    for (const { row: oldRow, node } of callPath) {
      const row = await this.nodeExecutionRepository.save(
        this.nodeExecutionRepository.create({
          executionId: spawnedRow.executionId,
          nodeId: node.id,
          status: NodeExecutionStatus.RUNNING,
          inputData: oldRow.inputData ?? {},
          parentNodeExecutionId: parentId,
        }),
      );
      opened.push({ row, node });
      parentId = row.id;
    }
    await this.nodeExecutionRepository
      .createQueryBuilder()
      .update(NodeExecution)
      .set({ parentNodeExecutionId: parentId })
      .where('id = :id', { id: spawnedRow.id })
      .andWhere('status = :running', { running: NodeExecutionStatus.RUNNING })
      .execute();
    spawnedRow.parentNodeExecutionId = parentId;
  }

  private async emitNodeStarted(
    executionId: string,
    { row, node }: NodeRow,
  ): Promise<void> {
    await this.eventEmitter.emitNode(
      executionId,
      node.id,
      NodeEventType.NODE_STARTED,
      {
        nodeExecutionId: row.id,
        parentNodeExecutionId: row.parentNodeExecutionId ?? undefined,
        status: NodeExecutionStatus.RUNNING,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        input: row.inputData,
        startedAt: row.startedAt?.toISOString?.(),
      },
    );
  }

  /**
   * 2차 원자 claim 과 in-memory 동기화를 한 번에 한다(CLE-T-ZZ9TKQ). 아래 순서가
   * 계약이라 호출부가 나눠 쓰지 못하게 묶었다.
   *
   *   1. in-memory `_retryState` 값을 먼저 읽는다. claim 이 DB 에서 이 키를 지운다.
   *   2. claim(`claimSpawnedRetryRow`). 실패하면 원인을 따지지 않고 null 이다.
   *      "`_retryState` 부재 → 손상 판정" 을 claim 앞에 두면 다른 delivery 가
   *      claim 해 간 정상 상태를 손상으로 오판해 살아 있는 행을 덮어쓴다
   *      (ai-review CRITICAL #1, 2026-07-28). BullMQ 기본 재시도만으로도
   *      결정적으로 재현됐다.
   *   3. claim 은 성공했는데 읽어 둔 값이 없으면 불변식 위반이다(`retryLastTurn`
   *      이 spawn 때 항상 seed 한다). 살아 있는 행을 죽이는 오판을 다시 들이지
   *      않도록 FAILED 로 마킹하지 않고 error 로그만 남긴 뒤 null 이다.
   *   4. in-memory `spawnedRow.inputData` 에서도 키를 지운다. 이후
   *      `save(spawnedRow)`(full-entity)가 옛 값을 다시 써서 claim 이 지운
   *      `_retryState` 를 되살리지 않게 하고(ai-review CRITICAL #2. TypeORM 의
   *      jsonb diff 가 DB 값과 비교하므로 버전과 무관하게 지킨다), NODE_STARTED
   *      의 `input` 에 내부 필드가 실리지 않게 한다.
   *
   * @returns claim 한 `_retryState`. null 이면 caller 는 로그 외에 아무것도 하지
   *   않고 반환해야 한다.
   */
  private async claimAndSyncRetryState(
    spawnedRow: NodeExecution,
  ): Promise<RetryState | null> {
    const retryState = (spawnedRow.inputData ?? {})[RETRY_STATE_KEY] as
      RetryState | undefined;
    const claimed = await this.claimSpawnedRetryRow(spawnedRow.id);
    if (!claimed) {
      this.logger.debug(
        `applyRetryLastTurn: spawned row ${spawnedRow.id} claim 실패(affected=0) — ` +
          `다른 delivery 가 이미 가져갔거나 그 사이 종결됨. ack-and-discard (정상 race)`,
      );
      return null;
    }
    if (!retryState) {
      this.logger.error(
        `applyRetryLastTurn: spawned row ${spawnedRow.id} claim 성공했으나 in-memory _retryState 부재 — ` +
          `불변식 위반(이론상 도달 불가능), FAILED 마킹 없이 ack-and-discard`,
      );
      return null;
    }
    delete spawnedRow.inputData[RETRY_STATE_KEY];
    return retryState;
  }

  /**
   * 실행 단위 claim(CLE-T-T9HZX7). 실행이 `failed` 이고 finished_at 이 있을 때만
   * 옛 실패 필드(finished_at · error · duration_ms)를 비운다. 1행을 바꾼 배달만
   * 재진입한다.
   *
   * 배달 claim(`claimSpawnedRetryRow`)은 노드 실행 행마다 따로라 같은 실행의 형제
   * 재시도를 서로 막지 못한다. 엔진은 실행을 `failed` 로 바꿀 때마다 finished_at 을
   * 함께 쓰므로 `failed` 실행에는 늘 finished_at 이 있다. 그래서 비운 finished_at 을
   * 「재시도 턴이 도는 중」 표시로 쓴다. 턴 끝 전이가 finished_at 을 다시 쓰거나
   * 상태를 바꾸면 표시가 풀린다. 이긴 쪽이 턴 도중 죽으면 표시가 남아 형제 재시도가
   * 거절된다. 그 창은 `_retryState` 의 60분 TTL 안이다.
   *
   * 부른 실행을 지켜보는 `awaited-child.ts` 의 `watchCaller` 도 이 표시를 읽는다.
   */
  private async claimFailedExecution(
    executionId: string,
    executions: Repository<Execution> = this.executionRepository,
  ): Promise<boolean> {
    const result = await executions
      .createQueryBuilder()
      .update(Execution)
      .set({ finishedAt: null, error: null, durationMs: null })
      .where('id = :id', { id: executionId })
      .andWhere('status = :failed', { failed: ExecutionStatus.FAILED })
      .andWhere('finished_at IS NOT NULL')
      .execute();
    return (result.affected ?? 0) === 1;
  }

  /**
   * SOP 에이전트 노드의 실행 단위 claim. 실패한 행이 끝나면서 닫은 승인 요청을 같은 트랜잭션에서 새 행으로 다시 연다
   * (CLE-SOP-APPROVAL 「저장과 반영」). claim 을 얻지 못한 재시도는 열지 않는다. 열어 두면 이어 갈 대화가 없는 요청에
   * 담당자가 결정하게 된다.
   */
  private async claimAndReopenApprovals(
    executionId: string,
    rows: { fromNodeExecutionId: string; toNodeExecutionId: string },
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const executions = manager.getRepository(Execution);
      if (!(await this.claimFailedExecution(executionId, executions))) {
        return false;
      }
      await reopenSopApprovalsForRetry(manager, rows);
      return true;
    });
  }

  /**
   * 다시 돌릴 턴에 넘길 `out_of_scope` 포트의 연결 여부. SOP 에이전트 노드가 아니면 그래프를 읽지 않고 빈 객체다.
   *
   * 노드가 든 워크플로우 그래프에서 읽는다. 서브 워크플로우 안의 노드면 실행의 워크플로우와 다르다. 턴이 끝난 뒤의
   * 진행은 그 그래프를 다시 읽으므로 턴이 도는 동안 연결선을 바꾸면 두 값이 다를 수 있다.
   */
  private async loadOutOfScopePort(node: Node): Promise<OutOfScopePortFields> {
    if (node.type !== SOP_AGENT_NODE_TYPE) return {};
    const { outgoingEdgeMap } = await this.driver.loadAndBuildGraph(
      node.workflowId,
    );
    return outOfScopePortFields(node, outgoingEdgeMap);
  }

  /**
   * 이 재시도가 만든 행이 아직 `running` 이면 마감한다. 재시도할 노드의 새 행과 호출 노드의 새 행(`openCallRows`)에
   * 쓴다. 부르는 때는 두 가지다.
   *
   * - 재진입하지 않을 때(`admitReentry` 의 거절). 워커 진입에서 거절했거나(CLE-T-T9HZX7),
   *   그래프를 읽지 못했거나(CLE-T-HBTKJ5), 그 밖의 준비가 예외로 끝난 경우다
   *   (CLE-T-AMTCYH). 명령 ack 는 이미 성공으로 나갔으므로 클라이언트는 이
   *   `node.failed` 로 거절을 안다.
   * - 재진입이 예외로 끝났을 때(CLE-T-DJ3VC8).
   *
   * 보통은 `finalizeAiNode` 가 새 행을 `failed`(재실패)나 `cancelled`(취소 가드)로
   * 마감한 뒤 던진다. 그 전에 던지는 경로(예: COMPLETED 분기의 `assertTransition`
   * 동기 throw)는 새 행을 `running` 으로 남긴다. 실행은 `failRetryExecution` 이
   * 종결하므로 그 행은 stale RUNNING 실행 재구동에 걸리지 않는다. 부팅 스캔의 「종결된 실행 아래
   * 남은 노드 실행 행」 정리 단계(`closeOrphanRunningNodeExecutions`, CLE-T-CCEQEC)가 30분 뒤에야 닫으므로
   * 그동안 `running` 으로 보이지 않게 여기서 바로 닫는다.
   *
   * in-memory `row.status` 로는 판정하지 않는다. 턴이 DB 행을 다른 엔티티로
   * 저장할 수 있어서다. 조건부 UPDATE(`status = 'running'`)로 이미 마감된 행은
   * 건드리지 않고, 1행을 바꿨을 때만 NODE_FAILED · NODE_CANCELLED 를 낸다. 취소면
   * error 를 싣지 않는다(`failRetryExecution` 의 취소 처리와 같다). 이 정리가
   * 실패해도 실행 종결은 막지 않는다. 로그만 남긴다.
   */
  private async closeRowIfRunning(
    row: NodeExecution,
    // 노드 조회부터 실패하면 없다. 그때는 이벤트에 노드 종류와 이름을 싣지 못한다.
    node: Node | null,
    executionId: string,
    error: unknown,
  ): Promise<void> {
    const isCancelled = error instanceof ExecutionCancelledError;
    const status = isCancelled
      ? NodeExecutionStatus.CANCELLED
      : NodeExecutionStatus.FAILED;
    const errMessage = error instanceof Error ? error.message : String(error);
    const finishedAt = new Date();
    const durationMs = resolveTerminalDurationMs({
      startedAt: row.startedAt,
      finishedAt,
      durationMs: null,
    });
    try {
      const result = await this.nodeExecutionRepository
        .createQueryBuilder()
        .update(NodeExecution)
        .set({
          status,
          finishedAt,
          durationMs,
          ...(isCancelled ? {} : { error: { message: errMessage } }),
        })
        .where('id = :id', { id: row.id })
        .andWhere('status = :running', {
          running: NodeExecutionStatus.RUNNING,
        })
        .execute();
      if ((result.affected ?? 0) !== 1) return;
      row.status = status;
      row.finishedAt = finishedAt;
      row.durationMs = durationMs;
      if (!isCancelled) row.error = { message: errMessage };
      this.logger.warn(
        `applyRetryLastTurn: row ${row.id} closed as ${status}: ${errMessage}`,
      );
      await this.eventEmitter.emitNode(
        executionId,
        row.nodeId,
        isCancelled ? NodeEventType.NODE_CANCELLED : NodeEventType.NODE_FAILED,
        {
          nodeExecutionId: row.id,
          parentNodeExecutionId: row.parentNodeExecutionId ?? undefined,
          status,
          ...(isCancelled ? {} : { error: errMessage, duration: durationMs }),
          ...(node
            ? { nodeType: node.type, nodeLabel: node.label ?? node.type }
            : {}),
          input: row.inputData,
          startedAt: row.startedAt?.toISOString?.(),
          finishedAt: finishedAt.toISOString(),
        },
      );
    } catch (closeErr: unknown) {
      this.logger.error(
        `applyRetryLastTurn: failed to close row ${row.id} after re-entry threw: ${
          closeErr instanceof Error ? closeErr.message : String(closeErr)
        }`,
      );
    }
  }

  /**
   * ATOMIC CLAIM (CLE-EXEC-RECOVERY-REHYDRATE 「마지막 턴 재시도에도 원자 claim 을 둔다」) —
   * `applyRetryLastTurn` 재진입의 동시 배달 가드. `inputData._retryState` 키를
   * JSONB `-` 로 **원자 제거**하고 affected=1 인 delivery 만 진행한다.
   * `retryLastTurn` 이 원본 row 의 `outputData` 에 쓰는 것과 동일한 패턴이다.
   *
   * 두 조건을 **모두** 걸어야 한다:
   *   - `jsonb_exists(input_data, :retryStateKey)` — 레이스 결정자. 키를 먼저
   *     지운 쪽만 진행.
   *   - `status = 'running'` — 없으면 **완료된 턴을 재실행한다.** `inputData`
   *     에 쓰는 곳은 spawn 시점뿐이라 턴이 COMPLETED 로 끝나도 이 키는 남는다.
   *     `applyRetryLastTurn` 의 fast path 통과 후 다른 worker 가 턴을 마치는
   *     창이 실재하므로 claim 자체가 상태까지 CAS 해야 한다.
   *
   * 대가(의도된 트레이드오프): 크래시로 중단된 턴의 BullMQ 재배달도 함께
   * 막힌다. 재배달은 claim 에 실패해 버려지고 그 턴은 다시 돌지 않는다. 남는 것은
   * `running` 새 행 하나이고, 실행은 이미 `failed` 라 형제 continuation 4종
   * (`claimResumeEntry`)이 기대는 stale RUNNING Execution 재구동에는 걸리지 않는다.
   * 이 행은 부팅 스캔의 「종결된 실행 아래 남은 노드 실행 행」 정리 단계(`closeOrphanRunningNodeExecutions`)가 30분 뒤 닫는다
   * (CLE-T-CCEQEC). 아래 "백스톱" 참조.
   *
   * **claim 은 반드시 "`_retryState` 부재 → 손상 판정" 보다 먼저 호출돼야 한다**
   * (ai-review CRITICAL #1, 2026-07-28, `review/code/2026/07/28/20_32_57`) —
   * `_retryState` 를 지우는 유일한 경로가 이 claim 자신이므로, RUNNING row 에서
   * 그 값이 없다는 것은 실질적으로 100% "다른/이전 delivery 가 이미 이 claim 으로
   * 가져갔다" 는 뜻이지 손상이 아니다. 그 판정을 이 claim 뒤에 두면 살아있는(다른
   * delivery 가 처리 중인) row 를 FAILED 로 오마킹한다 — 진짜 동시성 없이도
   * BullMQ 재배달(claim 성공 뒤 워커가 죽음 → 재배달 → fresh 조회가 이미 지워진
   * 값을 관측)만으로 결정적으로 재현된다. 그래서 claim
   * 실패(affected!==1)는 원인을 더 따지지 않고 **항상** ack-and-discard 한다 —
   * `jsonb_exists` 조건이 "한 번도 seed 안 된 진짜 corruption" 과 "이미 소비됨"
   * 을 모두 같은 방식(discard)으로 흡수하므로 별도의 파괴적 종결 분기가
   * 불필요하다.
   *
   * **백스톱(CLE-T-CCEQEC)** — discard 뒤 실행은 이미 `failed` 라 case B 재구동의
   * `failOrphanRunningNodeExecutions` 가 닿지 않는다. 그 마감은 stale RUNNING
   * **Execution** 을 재구동할 때만 돈다. 그래서 claim 성공 뒤 워커가 죽어 남은 새 행은
   * 부팅 스캔(`recoverStuckExecutions`)의 「종결된 실행 아래 남은 노드 실행 행」 정리 단계
   * (`closeOrphanRunningNodeExecutions`)가 닫는다. 노드 행 `started_at` 이 30분을
   * 넘고 부모 실행이 종결 상태일 때 `failed` 로 닫는다. 닫히기 전까지(다음 부팅 스캔
   * 까지) 그 행은 타임라인과 진행률 집계에 `running` 으로 보인다. 그래도 discard 가
   * 옳다. 이전 코드(claim 이전 FAILED 마킹)는 **살아 있는 작업을 죽이는** 활성 피해를
   * 냈고, discard 가 남기는 것은 백스톱이 닫는 행 하나다. `retryLastTurn` 이 항상
   * `_retryState` 를 seed 하므로 "한 번도 seed 안 된 진짜 corruption" 은 구조적으로
   * 생기지 않는다.
   *
   * @returns `true` 면 이 delivery 가 claim 했다(DB 의 `_retryState` 키가 원자
   *   제거됨 — caller 는 in-memory `spawnedRow.inputData` 도 함께 동기화해야
   *   한다). `false` 면 다른 delivery 가 이미 가져갔거나 그 사이 종결됐다 —
   *   caller 는 로그만 남기고 어떤 `save()` 도 호출하지 않아야 한다.
   */
  private async claimSpawnedRetryRow(
    spawnedNodeExecutionId: string,
  ): Promise<boolean> {
    const claim = await this.nodeExecutionRepository
      .createQueryBuilder()
      .update(NodeExecution)
      // 키는 아래 andWhere 가 넘기는 파라미터로 바인딩된다(CLE-T-ZZ9TKQ).
      .set({
        inputData: () => `input_data - CAST(:${RETRY_STATE_PARAM} AS text)`,
      })
      .where('id = :id', { id: spawnedNodeExecutionId })
      .andWhere('status = :running', {
        running: NodeExecutionStatus.RUNNING,
      })
      .andWhere(
        `jsonb_exists(input_data, :${RETRY_STATE_PARAM})`,
        RETRY_STATE_PARAMS,
      )
      .execute();
    return (claim.affected ?? 0) === 1;
  }

  /**
   * 2026-07-27 — 종결 2경로(`completeRetryExecution` / `failRetryExecution`)의 공통
   * guarded 마감. 무가드 full-entity `save()` 는 stale in-memory 엔티티로 DB 를 덮어써,
   * 동시 Stop 이 이미 `cancelled` 로 마감한 실행을 `COMPLETED`/`FAILED` 로 되돌리고
   * 종결 이벤트까지 발행했다 (`#1022` 가 엔진 종결 경로에서 닫은 것과 같은 결함 클래스).
   *
   * **왜 DB 를 다시 읽나.** 이 서비스의 `execution` 은 재진입 시작 시점에 로드된 뒤
   * 갱신되지 않는다 — `failed → running` 재진입 전이는 orchestrator 가 **다른 엔티티
   * 인스턴스**에 적용하므로, 여기 도달했을 때 `execution.status` 는 stale `failed` 일 수
   * 있다. 그 값을 그대로 `updateExecutionStatus` 에 넘기면 상태머신이 `failed → failed`
   * 자기 전이를 보고 throw 한다. stale 을 신뢰하지 않는 것이 이 수정의 요지이므로
   * **행을 다시 읽어 in-memory 를 정본으로 맞춘 뒤** 전이를 요청한다.
   *
   * @param execution **in-place 로 변이된다 — 반환값만 보지 말 것.** 세 필드를 쓴다:
   *   - `status` ← DB 정본(`live.status`). 위 "왜 DB 를 다시 읽나" 의 귀결이다.
   *   - `durationMs` · `finishedAt` ← CANCELLED 멱등 분기에서 `COALESCE` 의 **결과**를
   *     되쓴다. 어느 쪽이 선택됐는지는 DB 만 알기 때문이다.
   *
   *   이 변이는 우연이 아니라 **계약**이다. 호출부(`failRetryExecution`)가 되쓴
   *   `durationMs` 를 그대로 wire 에 실어, 안 되쓰면 "DB 는 T1, 이벤트는 T2" 로 갈린다.
   *   그래서 시그니처를 `{ persisted, live }` 같은 순수 반환형으로 바꾸는 처방은
   *   이 세 필드를 담지 못한다 — 바꾸려면 되쓰기 소비처까지 함께 설계해야 한다.
   *
   * **멱등 분기가 driver 를 지나지 않는 이유(CLE-T-84YZDS)**: 상태가 이미 목표와 같으면
   * `updateExecutionStatus` 를 쓸 수 없다. 상태머신이 자기 전이를 막는다. 또 그 SET 은
   * `error` 를 늘 덮어쓰므로(`execution-status-update-sql.ts` `buildExecutionStatusUpdateSql` 의
   * 쓰기 범위 계약) 취소 분기가 지나면 먼저 쓴 취소의 `error` 가 지워진다. 그래서 두 멱등
   * 분기는 필요한 lifecycle 컬럼만 직접 UPDATE 한다. 취소 분기는 `error` 를 쓰지 않고 FAILED ·
   * COMPLETED 분기는 이번 시도의 `error` 를 쓴다. 종결 메트릭
   * (`emitTerminalExecutionMetrics`)도 내지 않는다. 상태를 terminal 로 옮긴 첫 전이가 이미
   * 셌으므로 여기서 다시 세면 같은 종결이 두 번 잡힌다.
   *
   * @returns `true` 면 전이가 영속됐다(호출부는 종결 이벤트를 emit 한다).
   *   `false` 는 (a) row 부재, (b) 정본 상태에서 목표로의 전이가 상태머신상 불가
   *   (= DB 가 이미 terminal — 동시 cancel 선점), (c) guarded UPDATE 0행 매칭.
   *   어느 경우든 **저장·emit 을 모두 건너뛴다.** terminal 집합을 인라인 열거하지 않고
   *   `canTransition` 에 위임해, 상태머신이 바뀌면 자동으로 따라오게 한다.
   */
  private async finalizeGuarded(
    execution: Execution,
    executionId: string,
    target: ExecutionStatus,
    caller: string,
  ): Promise<boolean> {
    const live = await this.executionRepository.findOneBy({ id: executionId });
    if (!live) {
      this.logger.warn(`${caller}(${executionId}): Execution row 부재 — skip`);
      return false;
    }
    execution.status = live.status;
    // 이미 목표 상태면 **멱등 no-op** 이다 — 쓸 것이 없으니 lost update 위험도 없고,
    // 호출부의 종결 이벤트는 기존대로 발행해야 한다. 실제로 재진입이 턴 시작 전에
    // 실패하면 Execution 이 `failed` 인 채로 `failRetryExecution(FAILED)` 에 도달한다.
    // (상태머신은 자기 전이를 금지하므로 `canTransition` 에 맡기면 여기서 걸린다.)
    if (live.status === target) {
      // 상태가 같아도 lifecycle 필드는 이번 시도의 값이라 그냥 `true` 를 돌려주지
      // 않는다. 쓰는 방식은 target 마다 다르다.
      //
      // - 모든 분기는 관측한 상태(`status = target`)를 조건으로 건다. FAILED → RUNNING
      //   은 `allowRetryReentry` 로 열려 있어서(state/state-machine.ts) 동시 재진입이
      //   SELECT 와 UPDATE 사이에 행을 옮기면 0행이 된다. 그때 `true` 를 돌려주면 DB 는
      //   RUNNING 인데 caller 가 종결 이벤트를 낸다. 그래서 `affected` 를 확인한다.
      // - CANCELLED: `stop()` 이 이미 이 UPDATE 로 Stop 시각을 커밋했다. 여기 도달한
      //   `execution.finishedAt` 은 그보다 늦은 catch 시각이다. 그래서 SQL `COALESCE`
      //   로 그 순간의 DB 값을 보존하고, NULL 일 때만 이번 값을 쓴다(§2.3 "stop 이 쓴
      //   finishedAt/durationMs 가 보존된다", `finalizeCancelledExecution` 의 `??` 병합과
      //   같은 계약). `error` 는 SET 에서 뺀다. 취소 시 error 를 쓰지 않는 원칙(W16)이고,
      //   이전 시도의 stale `execution.error` 가 취소 행에 다시 쓰이지 않는다.
      // - FAILED/COMPLETED(else): 재진입이 다시 실패했으면 이번 시도의
      //   error/finishedAt/durationMs 가 최신이므로 무조건 새 값을 쓴다.
      if (target === ExecutionStatus.CANCELLED) {
        const result = await this.executionRepository
          .createQueryBuilder()
          .update(Execution)
          .set({
            finishedAt: () => 'COALESCE(finished_at, :newFinishedAt)',
            durationMs: () => 'COALESCE(duration_ms, :newDurationMs)',
          })
          .where('id = :id', { id: executionId })
          .andWhere('status = :status', { status: target })
          .setParameter('newFinishedAt', execution.finishedAt)
          .setParameter('newDurationMs', execution.durationMs)
          // `COALESCE` 가 **어느 쪽을 골랐는지는 DB 만 안다** — 되받지 않으면 caller 가
          // 로컬 T2 를 emit 해 "DB 는 T1, wire 는 T2" 가 된다. 희귀 레이스가 아니라
          // "retry-turn 처리 중 Stop" 이라는 일반 흐름에서 결정적으로 갈렸다.
          // 배열 인자는 **엔티티 속성 경로**다. TypeORM 이 `findColumnsWithPropertyPath`
          // 로 찾아 `RETURNING "duration_ms", "finished_at"` 을 만든다. 컬럼 이름
          // (`'duration_ms'`)을 넘기면 매칭되는 속성이 없어 RETURNING 절이 통째로
          // 빠지고 `raw` 가 빈 배열이 된다(실 Postgres e2e
          // `test/retry-turn-guard-sql.e2e-spec.ts` 가 잡았다). 돌아오는 행의 키는
          // DB 컬럼 이름이라 아래 되쓰기는 `row.duration_ms` 로 읽는다.
          // `error` 도 되받는다. SET 에 넣지 않으므로 먼저 취소를 쓴 쪽이 남긴 값이고,
          // 호출부가 그 `error.code` 로 취소 사유를 정한다(CLE-T-NP5VPK).
          .returning(['durationMs', 'finishedAt', 'error'])
          .execute();
        if ((result.affected ?? 0) > 0) {
          // 영속값을 in-memory 에 되쓴다. 이후 emit 이 `resolveTerminalDurationMs`
          // 를 부르면 이 값을 그대로 돌려주므로(첫 분기) wire 가 DB 와 일치한다.
          const row = (
            result.raw as Array<Record<string, unknown>> | undefined
          )?.[0];
          const persistedDuration = toFiniteNumber(row?.duration_ms);
          if (persistedDuration !== null) {
            execution.durationMs = persistedDuration;
          }
          // `finishedAt` 도 같은 COALESCE 대상이다. wire 에는 안 실리지만 반쪽만
          // 되쓰면 in-memory 가 두 시각을 섞어 갖는다.
          const persistedFinishedAt = toPersistedDate(row?.finished_at);
          if (persistedFinishedAt !== null) {
            execution.finishedAt = persistedFinishedAt;
          }
          // jsonb 는 객체로 온다. 객체가 아니면(없음 · 손상) 사유가 없는 것으로 본다.
          const persistedError = row?.error;
          execution.error =
            typeof persistedError === 'object' &&
            persistedError !== null &&
            !Array.isArray(persistedError)
              ? (persistedError as Record<string, unknown>)
              : null;
        }
        return (result.affected ?? 0) > 0;
      }
      const result = await this.executionRepository
        .createQueryBuilder()
        .update(Execution)
        .set({
          // jsonb 컬럼이라 QueryBuilder 의 DeepPartial 타입과 맞지 않는다 —
          // 저장소 관용(raw 파라미터 캐스팅)을 따른다.
          error: (execution.error ?? null) as never,
          finishedAt: execution.finishedAt,
          durationMs: execution.durationMs,
        })
        .where('id = :id', { id: executionId })
        .andWhere('status = :status', { status: target })
        .execute();
      return (result.affected ?? 0) > 0;
    }
    if (!canTransition(live.status, target)) {
      this.logger.warn(
        `${caller}(${executionId}): 정본 상태 '${live.status}' 에서 '${target}' 로 ` +
          `전이 불가 — 동시 cancel 선점으로 보고 마킹·emit 을 모두 skip`,
      );
      return false;
    }
    const persisted = await this.driver.updateExecutionStatus(
      execution,
      target,
    );
    if (!persisted) {
      this.logger.warn(
        `${caller}(${executionId}): guarded UPDATE 0행 — 동시 cancel 선점, ` +
          `마킹·emit 을 모두 skip`,
      );
    }
    return persisted;
  }

  /**
   * spawn 된 RUNNING row 를 FAILED 로 마감한다 — **zombie row 방지**.
   *
   * `applyRetryLastTurn` 진입부의 두 not-found 분기(parent execution / node 정의)가
   * 같은 4단계(로그 · status · error · finishedAt + save)를 문자 그대로 반복하고
   * 있었다. 한쪽만 고치면 다른 쪽이 조용히 갈린다.
   *
   * 이름이 비슷한 `ExecutionEngineService.markSpawnedRowFailedOnPublishError` 와는 다른
   * 함수다. 그쪽은 다른 클래스에 있고 WS publish 실패 뒤 gateway 가 부르는 보상 경로다.
   *
   * @param spawnedRow 마감 대상 — 이 함수가 `status`/`error`/`finishedAt` 을 in-place 로
   *   변이한 뒤 저장한다.
   * @param logContext 로그에 실을 사유. `— marking spawned row FAILED to avoid zombie`
   *   접미는 여기서 붙인다(두 분기가 같은 문장을 쓰도록).
   * @param errorMessage row 의 `error.message` 에 남길 사용자 향 사유.
   */
  private async markSpawnedRowFailed(
    spawnedRow: NodeExecution,
    logContext: string,
    errorMessage: string,
  ): Promise<void> {
    this.logger.error(
      `${logContext} — marking spawned row FAILED to avoid zombie`,
    );
    spawnedRow.status = NodeExecutionStatus.FAILED;
    spawnedRow.error = { message: errorMessage };
    spawnedRow.finishedAt = new Date();
    await this.nodeExecutionRepository.save(spawnedRow);
  }

  /**
   * 성공 종결 직전의 마감 필드 세팅 — **`error` 를 명시적으로 비운다.**
   *
   * retry 는 정의상 **FAILED 실행에서 시작**하므로 로드된 엔티티가 이전 시도의
   * `error` 를 들고 있다. 그리고 종결을 영속하는 guarded UPDATE 는 그 컬럼을 그대로
   * 쓴다(`execution-engine.service.ts` 의 `SET … error = $8::jsonb`). 비우지 않으면
   * `status='completed'` 인데 `error` 가 non-null 인 **모순 레코드**가 남는다 —
   * 조회 화면·알람이 "성공했는데 에러가 있다" 를 보게 된다.
   *
   * 취소(CANCELLED) 경로와는 처방이 다르다. 그쪽은 `finalizeGuarded` 가 SET 절에서
   * `error` 를 **아예 제외**해 stop 이 쓴 값을 보존한다(W16). 여기는 반대로 **이번
   * 시도가 성공했다는 사실이 최신 진실**이라 옛 값을 지우는 것이 맞다.
   */
  private prepareSuccessTermination(execution: Execution): void {
    execution.error = null;
    execution.finishedAt = new Date();
    applyResolvedDuration(execution);
  }

  /**
   * retry 성공 종결 시 Execution 을 직접 COMPLETED 로 마감한다. 서브 워크플로우 안의
   * 노드를 재시도한 경우(`resumeCallersAfterRetry`)의 마감이자, 맨 바깥 그래프에서
   * workflow nodes/edges 가 비어있거나 completedNode 가 그래프에 없는 등 graph
   * rebuild 불가 시의 fallback 이다.
   * (이전엔 정상 경로였으나 WARNING #10 — spec/4-nodes/3-ai/1-ai-agent.md §7.9
   * + §12.8 — 의 해소로 정상 경로는 graph traversal 합류로 교체됨.)
   *
   * downstream 이 없는 leaf AI 노드의 경우에도 본 helper 대신 정상 경로
   * (`resumeGraphAfterRetry`) 가 graph loop 자연 종결을 통해 동일한 결과
   * (Execution.COMPLETED) 를 만든다.
   *
   * **호출 조건**: (1) `resumeGraphAfterRetry` 진입 시 `nodes.length === 0`,
   * (2) `sortedIndexMap.get(completedNode.id) === undefined`,
   * (3) `resumeCallersAfterRetry` 가 맨 바깥 그래프까지 끝낸 때. 이 밖에서는
   * 호출해서는 안 된다.
   *
   * ai-review WARNING #7 (2026-07-27, 4차 라운드) — 동시 cancel 선점 시 저장·
   * 이벤트 emit 을 모두 건너뛰고 조용히 반환할 수 있다 (`finalizeGuarded` 참조).
   *
   * @internal 위 호출 조건 밖에서 직접 호출하지 말 것.
   */
  private async completeRetryExecution(
    execution: Execution,
    executionId: string,
  ): Promise<void> {
    this.prepareSuccessTermination(execution);
    if (
      !(await this.finalizeGuarded(
        execution,
        executionId,
        ExecutionStatus.COMPLETED,
        'completeRetryExecution',
      ))
    ) {
      return;
    }
    await this.eventEmitter.emitTerminalExecution(executionId, {
      type: 'completed',
      durationMs: resolveTerminalDurationMs(execution),
    });
  }

  /**
   * 서브 워크플로우 안의 노드에서 재시도 턴을 돌리고, 그 서브 워크플로우의 나머지 노드와 바깥 그래프를 이어서 돌린다.
   * 맨 바깥 그래프까지 끝나면 실행을 COMPLETED 로 마감하고, 다시 대기하면 그대로 끝낸다.
   *
   * 진행은 대기 뒤 재개와 같은 코드가 맡는다(`driver.driveCalledFrames`). 턴이 다시 실패하면 호출 노드의 에러 포트로
   * 보내고(REQ-SUBWF-018), 연결선이 없으면 던진 에러를 호출부의 catch 가 받아 실행을 마감한다.
   */
  private async resumeCallersAfterRetry(
    execution: Execution,
    context: ExecutionContext,
    params: {
      node: Node;
      spawnedRow: NodeExecution;
      callPath: ReadonlyArray<NodeRow>;
      runTurn: () => Promise<ProcessTurnResult>;
    },
  ): Promise<void> {
    const { node, spawnedRow, callPath, runTurn } = params;
    const result = await this.driver.driveCalledFrames(execution, context, {
      frames: callPathFrames(execution, node, callPath),
      node,
      nodeExec: spawnedRow,
      runTurn: async () => {
        try {
          return await runTurn();
        } catch (err: unknown) {
          // 이 실패는 에러 포트로 흡수될 수 있어 `applyRetryLastTurn` 의 catch 까지 오지 않는다. 턴이 새 행을
          // 마감하지 못하고 던졌으면 여기서 닫는다.
          await this.closeRowIfRunning(spawnedRow, node, execution.id, err);
          throw err;
        }
      },
      // `resumeGraphAfterRetry` 의 `input: {}` 와 같은 이유로 비운다.
      workflowInput: {},
    });
    if (result.parked) return;
    execution.outputData = result.output ?? {};
    await this.completeRetryExecution(execution, execution.id);
  }

  /**
   * spec/4-nodes/3-ai/1-ai-agent.md §7.9 + §12.8 — retry_last_turn 성공 종결 후
   * 일반 노드 COMPLETED 와 동일하게 출력 포트의 downstream 노드로 그래프 진행을
   * 이어간다 (WARNING #10 해소). 맨 바깥 그래프의 노드만 맡는다. 서브 워크플로우 안의
   * 노드는 `resumeCallersAfterRetry` 가 맡는다.
   *
   * 본 메서드는 `applyRetryLastTurn` 의 worker processor 컨텍스트에서 호출되며,
   * 새 BullMQ job 발행 없이 in-process graph loop 합류한다. WS gateway 가 직접
   * graph 동기 실행하는 경로는 본 retry 흐름에 없다.
   *
   * 동작 흐름:
   *   1. workflow nodes/edges 로드 + graph rebuild (buildGraph / topologicalSort
   *      / buildEdgeIndexes — `runExecution` graph rebuild 섹션과 동일 패턴).
   *   2. completedNode 가 그래프에 없거나 nodes 가 비어 있으면 defensive
   *      fallback — `completeRetryExecution` 으로 Execution.COMPLETED 마감.
   *   3. reachable seed (트리거 + no-incoming + context._executedNodes +
   *      completedNode) + propagateReachability + back-edge 처리.
   *   4. 그래프 traversal loop — downstream 노드 dispatch / blocking 노드
   *      (form/button/AI multi-turn) waitForX 진입 등 일반 dispatch 와 동일
   *      (`resumeFromCheckpoint` traversal loop 패턴과 동일).
   *   5. 자연 종결 시 Execution 을 COMPLETED 로 마감 + lastNode 출력 저장.
   *
   * **`executeWithRetry` (노드 에러 정책 자동 재실행) 와 무관** — 본 메서드는
   * 사용자 `execution.retry_last_turn` WS 명령 경로 전용.
   *
   * **multi-turn AI downstream 한계**: downstream 이 또 다른 multi-turn AI
   * 노드인 경우 첫 dispatch 는 정상 진행되나, 그 노드가 waiting 중 인스턴스
   * 재시작 발생 시 spec/5-system/4-execution-engine.md §7.5
   * `RESUME_INCOMPATIBLE_STATE` 한계가 동일하게 적용된다.
   *
   * Throws: ExecutionCancelledError / 기타 graph loop 예외 — caller
   * (`applyRetryLastTurn`) 의 catch 가 `failRetryExecution` 으로 처리한다.
   *
   * @remarks 본 메서드의 traversal loop + completion 코드는 `resumeFromCheckpoint`
   * traversal loop + COMPLETED finalize block 과 거의 동일하다. 공통 helper 추출
   * 리팩토링은 PR2 scope creep 회피를 위해 후속 plan 으로 분리한다.
   */
  private async resumeGraphAfterRetry(
    savedExecution: Execution,
    executionId: string,
    context: ExecutionContext,
    completedNode: Node,
  ): Promise<void> {
    // 1. workflow nodes/edges 로드 + graph rebuild — `loadAndBuildGraph` 가
    // 3 호출자 공통 (PR #365 ai-review WARNING #11 해소).
    const graphState = await this.driver.loadAndBuildGraph(
      savedExecution.workflowId,
    );
    const {
      nodes,
      sortedNodeIds,
      sortedIndexMap,
      backEdgeMap,
      outgoingEdgeMap,
      nodeMap,
      forwardEdges,
    } = graphState;

    // 2. defensive fallback — graph 없으면 즉시 COMPLETED 마감.
    if (nodes.length === 0) {
      this.logger.warn(
        `resumeGraphAfterRetry: workflow ${savedExecution.workflowId} has no nodes — falling back to Execution.COMPLETED finalize (executionId=${executionId})`,
      );
      await this.completeRetryExecution(savedExecution, executionId);
      return;
    }

    const completedPointer = sortedIndexMap.get(completedNode.id);
    if (completedPointer === undefined) {
      this.logger.warn(
        `resumeGraphAfterRetry: completed node ${completedNode.id} not in sorted graph (workflow=${savedExecution.workflowId}) — falling back to Execution.COMPLETED finalize`,
      );
      await this.completeRetryExecution(savedExecution, executionId);
      return;
    }

    // 3. reachable seed (트리거 + no-incoming + 복원된 완료 노드 + completedNode).
    const reachable = this.graphTraversal.seedInitialReachability(
      sortedNodeIds,
      nodeMap,
      forwardEdges,
    );
    const executedNodes = context._executedNodes ?? new Set<string>();
    context._executedNodes = executedNodes;
    for (const nid of executedNodes) reachable.add(nid);
    reachable.add(completedNode.id);

    // 4. completedNode 를 executedNodes 에 등록 + outgoing reachability 전파 +
    // back-edge 처리. nodeExecutionCount 초기값은 helper 호출 직전 0 으로 set
    // (WARNING #16 — MAX_NODE_ITERATIONS=1 환경 false positive 방지).
    executedNodes.add(completedNode.id);
    this.graphTraversal.propagateReachability(
      completedNode.id,
      outgoingEdgeMap,
      context.nodeOutputCache,
      reachable,
    );

    let pointer = completedPointer + 1;
    const backEdgesFromCompleted = backEdgeMap.get(completedNode.id);
    if (backEdgesFromCompleted?.length) {
      const activated = this.driver.findActivatedBackEdge(
        completedNode.id,
        backEdgesFromCompleted,
        context.nodeOutputCache,
      );
      if (activated) {
        for (let i = activated.targetIndex; i <= completedPointer; i++) {
          reachable.delete(sortedNodeIds[i]);
        }
        reachable.add(sortedNodeIds[activated.targetIndex]);
        pointer = activated.targetIndex;
      }
    }

    const nodeExecutionCount = new Map<string, number>();
    nodeExecutionCount.set(completedNode.id, 0);

    // 5. 그래프 traversal loop — `runNodeDispatchLoop` 가 공통 helper
    // (resumeFromCheckpoint 와 공유, PR #365 ai-review WARNING #10 해소).
    // input 은 retry 경로엔 의미 없으므로 빈 객체 — **의도적으로** 다른 재진입
    // 경로(`ExecutionEngineService.reentryWorkflowInput`)와 달리
    // `savedExecution.inputData` 를 쓰지 않는다. 사유·spec 근거는 그 helper 의
    // "의도적 예외" 주석 참조(요약: 완료된 중간 AI 노드만 `_retryState` 로 재구동,
    // 진입 트리거는 재실행 안 됨, `$input.*` 미해소는 §retry 문서화 동작).
    const dispatchResult = await this.driver.runNodeDispatchLoop({
      executionId,
      savedExecution,
      context,
      graphState,
      executedNodes,
      reachable,
      nodeExecutionCount,
      pointer,
      input: {},
      dispatchMeta: {
        startedAt: savedExecution.startedAt?.toISOString(),
        mode: 'manual',
      },
    });

    // Phase B (PR-B1) — retry 재진입 후 downstream top-level 블로킹 노드가 fresh
    // park(release)하면 세그먼트 종료. Execution 은 WAITING_FOR_INPUT 으로 남고
    // 다음 continuation 이 rehydration 으로 재개한다. COMPLETED 마감 skip.
    // (호출자 applyRetryLastTurn 의 finally 가 context 해제.)
    if (dispatchResult.parked) {
      return;
    }

    // 6. 자연 종결 — Execution COMPLETED 마감 (resumeFromCheckpoint COMPLETED
    // finalize block 패턴 동일). 마감 필드를 먼저 세팅한 뒤 guarded
    // updateExecutionStatus 가 status 와 함께 원자적으로 영속 (M-3). affected=0
    // (동시 cancel/park 선점)이면 emit skip.
    const lastNodeId = sortedNodeIds[sortedNodeIds.length - 1];
    if (lastNodeId) {
      // 결과 노드의 핸들러 output 그대로(엔진과 같은 resolveExecutionOutputValue).
      savedExecution.outputData = resolveExecutionOutputValue(
        context,
        lastNodeId,
      );
    }
    // 조건 밖 — `outputData` 만 마지막 노드에 의존한다 (engine 과 동일 처방).
    this.prepareSuccessTermination(savedExecution);
    // **이 경로만 `finalizeGuarded` 를 거치지 않는다** (driver 를 직접 부른다).
    // 안전한 이유는 불변식 하나다 — orchestrator 가 상태를 갱신하는 대상이 여기
    // 넘기는 `savedExecution` **바로 그 객체**라, 성공 턴을 거치면 in-memory 가
    // 이미 `running` 이다. 그래서 stale-전이 throw 가 나지 않는다.
    //
    // orchestrator 가 엔티티를 재조회/교체하는 형태로 바뀌면 그 불변식이 깨지고
    // 같은 결함이 재발한다. 그때는 이 호출도 `finalizeGuarded` 로 통일할 것.
    const completed = await this.driver.updateExecutionStatus(
      savedExecution,
      ExecutionStatus.COMPLETED,
    );
    if (completed) {
      await this.eventEmitter.emitTerminalExecution(executionId, {
        type: 'completed',
        durationMs: resolveTerminalDurationMs(savedExecution),
      });
    }
  }

  /**
   * W6/W7/W13 — retry 재실패/취소 시 Execution 마감. finalizeAiNode 의 FAILED
   * sentinel throw (또는 loop 내 예외 / cancel) — Execution 을 FAILED 또는
   * CANCELLED 로 마감한다 (runExecution catch 와 동형). NodeExecution 은
   * finalizeAiNode FAILED 분기가 이미 FAILED + NODE_FAILED emit 했고, retryable
   * 재실패면 새 `_retryState` 가 outputData 에 보존돼 재-retry 가능하다.
   *
   * ai-review WARNING #7 (2026-07-27, 4차 라운드) — 동시 cancel 선점 시 저장·
   * 이벤트 emit 을 모두 건너뛰고 조용히 반환할 수 있다 (`finalizeGuarded` 참조).
   *
   * @internal — applyRetryLastTurn 의 catch 블록에서만 호출된다.
   */
  private async failRetryExecution(
    execution: Execution,
    executionId: string,
    error: unknown,
  ): Promise<void> {
    // isCancelled 를 상단에서 한 번만 평가해 이중 평가 제거 (WARNING #10).
    const isCancelled = error instanceof ExecutionCancelledError;
    // 목표 상태는 **별도 변수**로 둔다 — `execution.status` 에 미리 대입하면
    // `updateExecutionStatus` 가 그것을 *현재* 상태로 읽어 `assertTransition` 이
    // 자기 자신으로의 전이(FAILED→FAILED)를 보게 된다.
    const finalStatus = isCancelled
      ? ExecutionStatus.CANCELLED
      : ExecutionStatus.FAILED;
    // ai-review W16 (2026-07-26) — 취소 시 execution.error 를 DB 에 저장하지 않는다.
    // WS emit 은 이미 `!isCancelled` 일 때만 error 를 포함해 안전한데(아래), DB 저장은
    // 무조건 이었다 — REST `GET /executions/:id` 로 내부 message 가 노출되고
    // `finalizeCancelledExecution`(runExecution/재개 경로, 취소 시 error 를 비움)과도
    // 불일치했다. 같은 판정(isCancelled)을 재사용해 두 경로를 일치시킨다.
    if (!isCancelled) {
      execution.error = toExecutionErrorRecord(error);
    }
    execution.finishedAt = new Date();
    applyResolvedDuration(execution);
    // 2026-07-27 — `completeRetryExecution` 과 동일 이유의 guarded 전환. 특히 FAILED
    // 분기가 위험하다: 턴 진행 중 도착한 Stop 이 DB 를 `cancelled` 로 마감했는데 그
    // 턴이 (429/timeout 등으로) 자연 실패하면, 무가드 save 가 취소를 **FAILED 로
    // 덮어쓰고** 실패 이벤트를 사후 발행했다 (#1022 `finalizeFailedExecution` 과 동형).
    if (
      !(await this.finalizeGuarded(
        execution,
        executionId,
        finalStatus,
        'failRetryExecution',
      ))
    ) {
      return;
    }
    // 파사드가 형태별 필수 필드를 강제하므로 삼항으로 이벤트 타입만 고르던 형태를
    // **두 갈래로 편다** — 그래야 `cancelledBy`(cancelled 전용)와 `error`(failed 전용)를
    // 각자 자기 자리에 둘 수 있다.
    if (isCancelled) {
      await this.eventEmitter.emitTerminalExecution(executionId, {
        type: 'cancelled',
        durationMs: resolveTerminalDurationMs(execution),
        // **이 값이 종전엔 아예 없었다** — `retry-turn-terminal-guard` #2 가 소유하던
        // 결함을 파사드의 필수 필드가 컴파일 타임에 드러냈다.
        //
        // `ExecutionCancelledError` 는 "DB 가 이미 CANCELLED" 를 봤을 때 던져지므로 누가
        // 취소했는지 모른다. 사유는 `finalizeGuarded` 가 되받은 DB 의 `error.code` 로
        // 정한다(CLE-T-NP5VPK). 사용자 취소면 코드가 없어 `'user'` 이고 `error` 키가 없다.
        // 자매 `finalizeCancelledExecution` 도 같은 헬퍼를 쓴다.
        ...cancellationReasonFromError(execution.error),
      });
    } else {
      await this.eventEmitter.emitTerminalExecution(executionId, {
        type: 'failed',
        durationMs: resolveTerminalDurationMs(execution),
        // 위에서 `execution.error` 에 쓴 객체를 그대로 싣는다.
        error: toTerminalErrorPayload(execution.error),
      });
    }
  }
}
