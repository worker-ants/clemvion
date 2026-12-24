import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { Socket } from 'socket.io';
import {
  MAX_SUBSCRIPTIONS_PER_CONNECTION,
  WebsocketGateway,
} from './websocket.gateway';
import { WsRateLimiterService } from './ws-rate-limiter.service';
import { WsRateLimitGuard } from './ws-rate-limit.guard';
import { WsErrorCode } from './ws-error-codes';
import { WsRedisAdapterProvider } from './ws-redis-adapter';
import {
  GATEWAY_OPTIONS,
  MESSAGE_METADATA,
} from '@nestjs/websockets/constants';
import { MSG_AUTH_TOKEN_EXPIRING } from './websocket-events.types';
import { ExecutionEngineService } from '../execution-engine/execution-engine.service';
import { RetryTurnService } from '../execution-engine/retry-turn.service';
import {
  InvalidExecutionStateError,
  MessageTooLongError,
  RetryLastTurnError,
  FormValidationError,
} from '../execution-engine/workflow-errors';
import { ExecutionsService } from '../executions/executions.service';
import { BackgroundRunsService } from '../executions/background-runs/background-runs.service';
import { KnowledgeBaseService } from '../knowledge-base/knowledge-base.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { CHANNEL_AUTHORIZER, ChannelAuthorizer } from './channel-authorizer';
import { NotificationsChannelAuthorizer } from './notifications-channel-authorizer';
import { ExecutionChannelAuthorizer } from '../executions/execution-channel-authorizer';
import { BackgroundRunChannelAuthorizer } from '../executions/background-runs/background-run-channel-authorizer';
import { KbChannelAuthorizer } from '../knowledge-base/kb-channel-authorizer';
import { WorkflowChannelAuthorizer } from '../workflows/workflow-channel-authorizer';

function createMockSocket(overrides: Record<string, unknown> = {}): {
  socket: Socket;
  join: jest.Mock;
  leave: jest.Mock;
  emit: jest.Mock;
  disconnect: jest.Mock;
  onAny: jest.Mock;
} {
  const join = jest.fn();
  const leave = jest.fn();
  const emit = jest.fn();
  const disconnect = jest.fn();
  const onAny = jest.fn();
  const socket = {
    id: 'client-1',
    handshake: { query: {}, auth: {} },
    join,
    leave,
    emit,
    disconnect,
    onAny,
    ...overrides,
  } as unknown as Socket;
  return { socket, join, leave, emit, disconnect, onAny };
}

describe('WebsocketGateway', () => {
  let gateway: WebsocketGateway;
  let module: TestingModule;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [
        WebsocketGateway,
        WsRateLimiterService,
        {
          provide: JwtService,
          useValue: {
            verify: jest.fn().mockReturnValue({ sub: 'user-1' }),
          },
        },
        {
          provide: ExecutionEngineService,
          useValue: {
            // Phase 2.5 — publish 가 `{queued, jobId}` 반환. WS gateway 가
            // ack 에 `queued: result.queued` 동봉 + `jobId === null` 분기.
            continueExecution: jest
              .fn()
              .mockResolvedValue({ queued: true, jobId: 'mock-job-id' }),
            continueButtonClick: jest
              .fn()
              .mockResolvedValue({ queued: true, jobId: 'mock-job-id' }),
            continueAiConversation: jest
              .fn()
              .mockResolvedValue({ queued: true, jobId: 'mock-job-id' }),
            endAiConversation: jest
              .fn()
              .mockResolvedValue({ queued: true, jobId: 'mock-job-id' }),
            cancelWaitingExecution: jest
              .fn()
              .mockResolvedValue({ queued: true, jobId: 'mock-job-id' }),
            publishRetryLastTurn: jest
              .fn()
              .mockResolvedValue({ queued: true, jobId: 'mock-job-id' }),
            // W3: publish 실패 시 zombie row 방지 — 보상 메서드.
            markSpawnedRowFailedOnPublishError: jest
              .fn()
              .mockResolvedValue(undefined),
          },
        },
        {
          // C-1 후속 ④ — retryLastTurn(validate+consume+spawn)은 엔진 delegator
          // 제거 후 RetryTurnService 가 직접 표면. gateway 가 본 서비스를 호출한다.
          provide: RetryTurnService,
          useValue: {
            retryLastTurn: jest
              .fn()
              .mockResolvedValue({ spawnedNodeExecutionId: 'ne-spawned' }),
          },
        },
        {
          provide: ExecutionsService,
          useValue: {
            findById: jest.fn().mockRejectedValue(new Error('not found')),
            // CRIT #1 — IDOR 차단을 위해 verifyOwnership 호출. 테스트에서는
            // 기본적으로 통과시키고, 거부 케이스를 별도 테스트에서 override.
            verifyOwnership: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: KnowledgeBaseService,
          useValue: {
            // 기본 통과 — 거부 케이스는 별도 테스트에서 override
            verifyDocumentOwnership: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: BackgroundRunsService,
          useValue: {
            // 기본 통과 — 거부 케이스는 별도 테스트에서 override
            verifyBackgroundRunOwnership: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: WorkflowsService,
          useValue: {
            // CLE-API-WS-MSG 「구독 인가」 — workflow: authorizer. 기본 통과(엔티티 반환),
            // 거부 케이스는 별도 테스트에서 mockRejectedValueOnce 로 override.
            findById: jest.fn().mockResolvedValue({ id: 'wf' }),
          },
        },
        {
          provide: WorkspacesService,
          useValue: {
            // 재개 명령은 편집자 이상만 쓴다. 기본은 편집자이고 거부 케이스가 override 한다.
            getMemberRole: jest.fn().mockResolvedValue('editor'),
          },
        },
        // CLE-API-WS-MSG 「구독 인가」 — gateway 가 인라인 배열 대신 CHANNEL_AUTHORIZER 를 주입받는다.
        // 실 authorizer 클래스들을 위 서비스 mock 위에 wiring + useFactory 로 집계(prod
        // websocket.module 과 동일 구조)하면 기존 subscribe 인가 동작 테스트
        // (verifyOwnership/findById 호출 검증)가 그대로 유효하며 DI 역전도 함께 검증된다.
        {
          // CLE-API-WS-MSG §4.6 — 기본은 Redis 미설정(null). afterInit 테스트가 override.
          provide: WsRedisAdapterProvider,
          useValue: { createAdapter: jest.fn().mockReturnValue(null) },
        },
        ExecutionChannelAuthorizer,
        BackgroundRunChannelAuthorizer,
        WorkflowChannelAuthorizer,
        KbChannelAuthorizer,
        NotificationsChannelAuthorizer,
        {
          provide: CHANNEL_AUTHORIZER,
          useFactory: (
            ...authorizers: ChannelAuthorizer[]
          ): ChannelAuthorizer[] => authorizers,
          inject: [
            ExecutionChannelAuthorizer,
            BackgroundRunChannelAuthorizer,
            WorkflowChannelAuthorizer,
            KbChannelAuthorizer,
            NotificationsChannelAuthorizer,
          ],
        },
      ],
    }).compile();

    gateway = module.get<WebsocketGateway>(WebsocketGateway);
  });

  function getSubscriptions(): Map<string, Set<string>> {
    return (gateway as unknown as { subscriptions: Map<string, Set<string>> })
      .subscriptions;
  }

  function setServer(server: unknown): void {
    (gateway as unknown as { server: unknown }).server = server;
  }

  it('should be defined', () => {
    expect(gateway).toBeDefined();
  });

  describe('CHANNEL_AUTHORIZER 주입', () => {
    function injectedAuthorizers(): unknown[] {
      return (gateway as unknown as { channelAuthorizers: unknown[] })
        .channelAuthorizers;
    }

    it('injects all registered channel authorizers as an array', () => {
      // useFactory 집계가 5개 authorizer(execution/background:run/workflow/kb/
      // notifications)를 배열로 주입했는지 — module/spec wiring 동기화 가드.
      const authorizers = injectedAuthorizers();
      expect(Array.isArray(authorizers)).toBe(true);
      expect(authorizers).toHaveLength(5);
    });

    it('rejects a valid-prefix channel with no matching authorizer (fail-closed, W-5)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());
      // VALID_CHANNEL_PREFIXES 와 authorizer 배열이 어긋난 상황을 강제(배열 비움).
      (
        gateway as unknown as { channelAuthorizers: unknown[] }
      ).channelAuthorizers = [];

      const result = await gateway.handleSubscribe(
        { channel: 'execution:11111111-1111-4111-8111-111111111111' },
        socket,
      );

      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this channel');
      expect(join).not.toHaveBeenCalled();
    });
  });

  describe('여러 서버 인스턴스 전달 (CLE-API-WS-MSG §4.6)', () => {
    function namespaceStub(): {
      nsp: Parameters<WebsocketGateway['afterInit']>[0];
      adapter: jest.Mock;
    } {
      const adapter = jest.fn();
      return {
        nsp: { server: { adapter } } as unknown as Parameters<
          WebsocketGateway['afterInit']
        >[0],
        adapter,
      };
    }

    it('afterInit 이 Redis adapter 생성자를 namespace 의 서버에 건다', () => {
      const factory = jest.fn();
      const provider = module.get(WsRedisAdapterProvider);
      (provider.createAdapter as jest.Mock).mockReturnValue(factory);
      const { nsp, adapter } = namespaceStub();

      gateway.afterInit(nsp);

      expect(adapter).toHaveBeenCalledWith(factory);
    });

    it('Redis 가 없으면(null) adapter 를 바꾸지 않아 메모리 adapter 로 남는다', () => {
      const { nsp, adapter } = namespaceStub();

      gateway.afterInit(nsp);

      expect(
        module.get(WsRedisAdapterProvider).createAdapter,
      ).toHaveBeenCalled();
      expect(adapter).not.toHaveBeenCalled();
    });

    it('전송을 websocket 하나로 좁힌다 (CLE-API-WS-CONN §2.1)', () => {
      const options = Reflect.getMetadata(
        GATEWAY_OPTIONS,
        WebsocketGateway,
      ) as {
        transports?: string[];
        namespace?: string;
      };

      expect(options.transports).toEqual(['websocket']);
      expect(options.namespace).toBe('/ws');
    });
  });

  describe('handlePing', () => {
    it('should return pong with timestamp', () => {
      const result = gateway.handlePing();
      expect(result.event).toBe('pong');
      expect(result.data.timestamp).toBeDefined();
      expect(typeof result.data.timestamp).toBe('number');
    });
  });

  describe('handleSubscribe', () => {
    it('should reject invalid channel', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      getSubscriptions().set('client-1', new Set());

      const result = await gateway.handleSubscribe(
        { channel: 'invalid:123' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Invalid channel');
      // §3.3/§7.1 — 구조화 code 를 additive 로 동봉.
      expect(result.data.code).toBe(WsErrorCode.INVALID_MESSAGE);
    });

    it('should accept valid execution channel', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      // execution: 구독은 이제 workspace 소유 검증 authorizer 를 거친다 (IDOR fix).
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());

      const channel = 'execution:11111111-1111-4111-8111-111111111111';
      const result = await gateway.handleSubscribe({ channel }, socket);
      expect(result.data.success).toBe(true);
      expect(result.data.channel).toBe(channel);
      expect(join).toHaveBeenCalledWith(channel);
    });

    // M-3 (06 concurrency) — join 실패 시 tentative-add 를 롤백하고 실패 ack.
    // (Redis adapter 도입 시 join 은 비동기가 되어 실패 가능.)
    it('join 실패 → 구독 롤백(Set 미오염) + ack success:false', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      const subs = new Set<string>();
      getSubscriptions().set('client-1', subs);
      join.mockRejectedValueOnce(new Error('adapter down'));

      const channel = 'execution:11111111-1111-4111-8111-111111111111';
      const result = await gateway.handleSubscribe({ channel }, socket);

      expect(result.data.success).toBe(false);
      // 롤백 — clientSubs 에 채널이 남지 않는다(구독했다고 응답하지 않음).
      expect(subs.has(channel)).toBe(false);
    });

    it('should accept kb channel when ownership verified', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());

      // kb document id 는 UUID(Document.id = @PrimaryGeneratedColumn('uuid')).
      const channel = 'kb:cccccccc-1111-4111-8111-cccccccccccc';
      const result = await gateway.handleSubscribe({ channel }, socket);
      expect(result.data.success).toBe(true);
      expect(result.data.channel).toBe(channel);
      expect(join).toHaveBeenCalledWith(channel);
      const kbService = module.get(KnowledgeBaseService);
      expect(kbService.verifyDocumentOwnership).toHaveBeenCalledWith(
        'cccccccc-1111-4111-8111-cccccccccccc',
        'ws-1',
      );
    });

    it('should reject kb channel when ownership check fails (cross-workspace)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-attacker';
      getSubscriptions().set('client-1', new Set());
      const kbService = module.get(KnowledgeBaseService);
      (kbService.verifyDocumentOwnership as jest.Mock).mockResolvedValueOnce(
        false,
      );

      const result = await gateway.handleSubscribe(
        { channel: 'kb:dddddddd-2222-4222-8222-dddddddddddd' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this document');
      expect(join).not.toHaveBeenCalled();
    });

    it('should reject kb channel when verifyDocumentOwnership throws', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());
      const kbService = module.get(KnowledgeBaseService);
      (kbService.verifyDocumentOwnership as jest.Mock).mockRejectedValueOnce(
        new Error('PG connection refused'),
      );

      const result = await gateway.handleSubscribe(
        { channel: 'kb:cccccccc-1111-4111-8111-cccccccccccc' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this document');
      expect(join).not.toHaveBeenCalled();
    });

    it('should accept background:run channel when ownership verified', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());

      const result = await gateway.handleSubscribe(
        { channel: 'background:run:8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234' },
        socket,
      );
      expect(result.data.success).toBe(true);
      expect(result.data.channel).toBe(
        'background:run:8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234',
      );
      expect(join).toHaveBeenCalledWith(
        'background:run:8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234',
      );
      const bgRunsService = module.get(BackgroundRunsService);
      expect(bgRunsService.verifyBackgroundRunOwnership).toHaveBeenCalledWith(
        '8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234',
        'ws-1',
      );
    });

    it('should reject background:run channel when ownership check fails (cross-workspace)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-attacker';
      getSubscriptions().set('client-1', new Set());
      const bgRunsService = module.get(BackgroundRunsService);
      (
        bgRunsService.verifyBackgroundRunOwnership as jest.Mock
      ).mockResolvedValueOnce(false);

      const result = await gateway.handleSubscribe(
        { channel: 'background:run:8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this background run');
      expect(join).not.toHaveBeenCalled();
    });

    it('should reject background:run channel when the id is not a UUID (W-6 — defense in depth)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());
      const bgRunsService = module.get(BackgroundRunsService);
      // verify* must not be called when UUID validation fails (saves DB roundtrip).
      const verifySpy = bgRunsService.verifyBackgroundRunOwnership as jest.Mock;
      verifySpy.mockClear();

      const result = await gateway.handleSubscribe(
        { channel: 'background:run:not-a-uuid; DROP TABLE x;' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this background run');
      expect(verifySpy).not.toHaveBeenCalled();
      expect(join).not.toHaveBeenCalled();
    });

    it('should reject background:run channel when verifyBackgroundRunOwnership throws (DB error)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());
      const bgRunsService = module.get(BackgroundRunsService);
      (
        bgRunsService.verifyBackgroundRunOwnership as jest.Mock
      ).mockRejectedValueOnce(new Error('PG connection refused'));

      const result = await gateway.handleSubscribe(
        { channel: 'background:run:8f3c6b1a-0d2e-4a7e-9c1d-2f0e5a8b1234' },
        socket,
      );
      // catch 가 `.catch(() => false)` 로 fail-safe — 권한 부재로 처리.
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this background run');
      expect(join).not.toHaveBeenCalled();
    });

    // CLE-API-WS-MSG 「구독 인가」 — workflow: 채널 authorizer (workflowId→workspace 소유 IDOR 차단).
    const WF_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    it('should accept workflow channel when ownership verified', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());

      const result = await gateway.handleSubscribe(
        { channel: `workflow:${WF_UUID}` },
        socket,
      );
      expect(result.data.success).toBe(true);
      expect(join).toHaveBeenCalledWith(`workflow:${WF_UUID}`);
      const wfService = module.get(WorkflowsService);
      expect(wfService.findById).toHaveBeenCalledWith(WF_UUID, 'ws-1');
    });

    it('should reject workflow channel when ownership check fails (cross-workspace IDOR)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-attacker';
      getSubscriptions().set('client-1', new Set());
      const wfService = module.get(WorkflowsService);
      (wfService.findById as jest.Mock).mockRejectedValueOnce(
        new Error('Workflow not found'),
      );

      const result = await gateway.handleSubscribe(
        { channel: `workflow:${WF_UUID}` },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this workflow');
      expect(join).not.toHaveBeenCalled();
    });

    it('should reject workflow channel when the id is not a UUID (defense in depth)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());
      const wfService = module.get(WorkflowsService);
      const findSpy = wfService.findById as jest.Mock;
      findSpy.mockClear();

      const result = await gateway.handleSubscribe(
        { channel: 'workflow:not-a-uuid' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this workflow');
      // 비-UUID 는 DB 조회 전 차단.
      expect(findSpy).not.toHaveBeenCalled();
      expect(join).not.toHaveBeenCalled();
    });

    // CLE-API-WS-MSG 「구독 인가」 — notifications:<userId> 채널 authorizer (JWT sub 일치, 선제 차단).
    it('should accept notifications channel for the matching user', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      const enriched = socket as Socket & {
        workspaceId?: string;
        userId?: string;
      };
      enriched.workspaceId = 'ws-1';
      enriched.userId = 'user-1';
      getSubscriptions().set('client-1', new Set());

      const result = await gateway.handleSubscribe(
        { channel: 'notifications:user-1' },
        socket,
      );
      expect(result.data.success).toBe(true);
      expect(join).toHaveBeenCalledWith('notifications:user-1');
    });

    it('should reject notifications channel for a different user (IDOR)', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      const enriched = socket as Socket & {
        workspaceId?: string;
        userId?: string;
      };
      enriched.workspaceId = 'ws-1';
      enriched.userId = 'user-1';
      getSubscriptions().set('client-1', new Set());

      const result = await gateway.handleSubscribe(
        { channel: 'notifications:user-2' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for these notifications');
      expect(join).not.toHaveBeenCalled();
    });

    // 04 후속 — userId 미설정 소켓이 notifications 채널을 구독 시도하면 거부(fail-closed).
    // (인증 미들웨어 회귀로 userId 가 비더라도 알림 누출이 없어야 한다.)
    it('should reject notifications channel when the socket has no userId', async () => {
      const { socket, join } = createMockSocket({ id: 'client-1' });
      const enriched = socket as Socket & {
        workspaceId?: string;
        userId?: string;
      };
      enriched.workspaceId = 'ws-1'; // workspace 가드는 통과, userId 만 부재
      getSubscriptions().set('client-1', new Set());

      const result = await gateway.handleSubscribe(
        { channel: 'notifications:user-1' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for these notifications');
      expect(join).not.toHaveBeenCalled();
    });

    it('should emit execution.snapshot to the subscribing client when execution exists', async () => {
      const { socket, emit } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());

      const execId = '11111111-1111-4111-8111-111111111111';
      const fakeExecution = {
        id: execId,
        status: 'running',
        nodeExecutions: [],
      };

      const findByIdMock = jest.mocked(module.get(ExecutionsService).findById);
      findByIdMock.mockResolvedValue(fakeExecution as never);

      await gateway.handleSubscribe({ channel: `execution:${execId}` }, socket);

      // emitExecutionSnapshot is fire-and-forget — wait a macrotask so the
      // awaited findById resolves and the emit side-effect lands.
      await new Promise((resolve) => setImmediate(resolve));

      expect(findByIdMock).toHaveBeenCalledWith(execId);
      expect(emit).toHaveBeenCalledWith(
        'execution.snapshot',
        expect.objectContaining({
          executionId: execId,
          execution: fakeExecution,
        }),
      );
    });

    it('should NOT join or emit execution.snapshot when workspace ownership check fails (IDOR block)', async () => {
      const { socket, emit, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-attacker';
      getSubscriptions().set('client-1', new Set());

      const execId = '22222222-2222-4222-8222-222222222222';
      const execService = module.get(ExecutionsService);
      // verifyOwnership 가 authorizer 단계(join 이전)에서 reject → 구독 자체가
      // 거부되어 room join·snapshot 모두 발생하지 않는다 (IDOR 차단의 핵심).
      (execService.verifyOwnership as jest.Mock).mockRejectedValueOnce(
        new Error('Execution not found'),
      );

      const result = await gateway.handleSubscribe(
        { channel: `execution:${execId}` },
        socket,
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(result.data.success).toBe(false);
      expect(execService.verifyOwnership).toHaveBeenCalledWith(
        execId,
        'ws-attacker',
      );
      expect(join).not.toHaveBeenCalled();
      expect(execService.findById).not.toHaveBeenCalled();
      const snapshotEmitted = emit.mock.calls.some(
        (call: unknown[]) => call[0] === 'execution.snapshot',
      );
      expect(snapshotEmitted).toBe(false);
    });

    it('should not re-emit snapshot on duplicate subscribe', async () => {
      const { socket, emit } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      const execId = '11111111-1111-4111-8111-111111111111';
      const existing = new Set([`execution:${execId}`]);
      getSubscriptions().set('client-1', existing);

      const findByIdMock = jest.mocked(module.get(ExecutionsService).findById);
      findByIdMock.mockResolvedValue({ id: execId } as never);

      // 이미 구독 중(isNewSubscription=false) — authorizer 는 통과하나 snapshot 은
      // 재발행하지 않는다.
      await gateway.handleSubscribe({ channel: `execution:${execId}` }, socket);
      await new Promise((resolve) => setImmediate(resolve));

      expect(findByIdMock).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('should reject when max subscriptions reached', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      const subs = new Set<string>();
      for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_CONNECTION; i++) {
        subs.add(`execution:exec-${i}`);
      }
      getSubscriptions().set('client-1', subs);

      const result = await gateway.handleSubscribe(
        { channel: 'execution:exec-new' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toContain('Maximum subscriptions');
      // §3.4/§7.1 — 전용 코드.
      expect(result.data.code).toBe(WsErrorCode.SUBSCRIPTION_LIMIT_EXCEEDED);
    });

    it('enforces MAX_SUBSCRIPTIONS across concurrent subscribe with deferred authorize (TOCTOU race)', async () => {
      // 시나리오: clientSubs.size === 한도 - 1.
      // 동시에 두 개의 인가 대상 채널(kb:<uuidA>, kb:<uuidB>) 을 subscribe 한다.
      // authorize 가 둘 다 yield 한 뒤 차례로 resolve 될 때, recheck + add 의
      // 원자성이 깨지면 size 가 21 까지 증가할 수 있다.
      const { socket, join } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      const subs = new Set<string>();
      for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_CONNECTION - 1; i++) {
        subs.add(`execution:exec-${i}`);
      }
      getSubscriptions().set('client-1', subs);

      // kb:doc 채널은 verifyDocumentOwnership 으로 인가 (async).
      const kbService = module.get(KnowledgeBaseService);
      // 두 호출 모두 deferred resolve 로 동시에 await 경계에 머무르게 한다.
      let resolveA: (v: boolean) => void = () => undefined;
      let resolveB: (v: boolean) => void = () => undefined;
      (kbService.verifyDocumentOwnership as jest.Mock)
        .mockImplementationOnce(
          () => new Promise<boolean>((r) => (resolveA = r)),
        )
        .mockImplementationOnce(
          () => new Promise<boolean>((r) => (resolveB = r)),
        );

      const pA = gateway.handleSubscribe(
        { channel: 'kb:aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' },
        socket,
      );
      const pB = gateway.handleSubscribe(
        { channel: 'kb:bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb' },
        socket,
      );
      // 둘 다 authorize 단계에 들어간 것을 확인한 뒤 resolve 한다. 확인하지 않으면 authorizer 가
      // 서비스를 다음 tick 에 부르게 바뀔 때 resolveA · resolveB 가 아직 빈 함수라 시간 초과로만 실패한다.
      await new Promise((resolve) => setImmediate(resolve));
      expect(kbService.verifyDocumentOwnership).toHaveBeenCalledTimes(2);
      resolveA(true);
      resolveB(true);
      const [rA, rB] = await Promise.all([pA, pB]);

      // 정확히 한 개만 성공해야 한다. 둘 다 실패도 안 됨.
      const successes = [rA, rB].filter((r) => r.data.success).length;
      expect(successes).toBe(1);
      expect(subs.size).toBe(MAX_SUBSCRIPTIONS_PER_CONNECTION);
      // 실패한 쪽은 채널에 join 하지 않는다 (롤백/거부).
      expect(join).toHaveBeenCalledTimes(successes);
    });
  });

  /**
   * 실패 응답에도 요청한 `channel` 을 싣는다(CLE-API-WS-MSG §4.4, CLE-T-A338CH). 클라이언트는 같은 소켓의
   * 여러 구독 중 어느 것이 실패했는지 이 값으로 가린다. 요청 값이 문자열이면 형식이 틀렸거나 빈 문자열이어도
   * 그대로 싣고, 문자열이 아니면 필드를 뺀다.
   */
  describe('handleSubscribe — 실패 응답의 channel', () => {
    const EXEC_CHANNEL = 'execution:11111111-1111-4111-8111-111111111111';
    type Ack = Awaited<ReturnType<WebsocketGateway['handleSubscribe']>>;

    function subscribe(body: unknown, socket: Socket): Promise<Ack> {
      return gateway.handleSubscribe(body as { channel: string }, socket);
    }

    function authedSocket() {
      const mock = createMockSocket({ id: 'client-1' });
      (mock.socket as Socket & { workspaceId?: string }).workspaceId = 'ws-1';
      getSubscriptions().set('client-1', new Set());
      return mock;
    }

    it.each(['invalid:123', ''])(
      '형식이 틀린 문자열 %p 은 그대로 싣는다',
      async (channel) => {
        const { socket } = authedSocket();
        const result = await subscribe({ channel }, socket);
        expect(result.data).toEqual({
          success: false,
          error: 'Invalid channel',
          code: WsErrorCode.INVALID_MESSAGE,
          channel,
        });
      },
    );

    it.each([
      ['숫자', { channel: 123 }],
      ['객체', { channel: { name: EXEC_CHANNEL } }],
      ['null', { channel: null }],
      ['키 없음', {}],
      ['본문 없음', undefined],
      ['본문 null', null],
    ])('문자열이 아닌 값(%s)이면 channel 필드를 뺀다', async (_label, body) => {
      const { socket } = authedSocket();
      const result = await subscribe(body, socket);
      expect(result.data).toEqual({
        success: false,
        error: 'Invalid channel',
        code: WsErrorCode.INVALID_MESSAGE,
      });
      expect('channel' in result.data).toBe(false);
    });

    it('인증 상태가 없으면 UNAUTHENTICATED 와 channel 을 싣는다', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      const result = await subscribe({ channel: EXEC_CHANNEL }, socket);
      expect(result.data).toMatchObject({
        success: false,
        code: WsErrorCode.UNAUTHENTICATED,
        channel: EXEC_CHANNEL,
      });
    });

    it('구독 한도에 걸리면 SUBSCRIPTION_LIMIT_EXCEEDED 와 channel 을 싣는다', async () => {
      const { socket } = authedSocket();
      const subs = getSubscriptions().get('client-1')!;
      for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_CONNECTION; i++) {
        subs.add(`execution:exec-${i}`);
      }
      const result = await subscribe({ channel: EXEC_CHANNEL }, socket);
      expect(result.data).toMatchObject({
        success: false,
        code: WsErrorCode.SUBSCRIPTION_LIMIT_EXCEEDED,
        channel: EXEC_CHANNEL,
      });
    });

    it('맞는 authorizer 가 없으면 FORBIDDEN 과 channel 을 싣는다', async () => {
      const { socket } = authedSocket();
      (
        gateway as unknown as { channelAuthorizers: unknown[] }
      ).channelAuthorizers = [];
      const result = await subscribe({ channel: EXEC_CHANNEL }, socket);
      expect(result.data).toMatchObject({
        success: false,
        code: WsErrorCode.FORBIDDEN,
        channel: EXEC_CHANNEL,
      });
    });

    it('워크스페이스가 없으면 UNAUTHENTICATED 와 channel 을 싣는다', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      getSubscriptions().set('client-1', new Set());
      const result = await subscribe({ channel: EXEC_CHANNEL }, socket);
      expect(result.data).toMatchObject({
        success: false,
        code: WsErrorCode.UNAUTHENTICATED,
        channel: EXEC_CHANNEL,
      });
    });

    it('authorizer 가 거부하면 FORBIDDEN 과 channel 을 싣는다', async () => {
      const { socket } = authedSocket();
      const kbService = module.get(KnowledgeBaseService);
      (kbService.verifyDocumentOwnership as jest.Mock).mockResolvedValueOnce(
        false,
      );
      const channel = 'kb:dddddddd-2222-4222-8222-dddddddddddd';
      const result = await subscribe({ channel }, socket);
      expect(result.data).toEqual({
        success: false,
        error: 'Not authorized for this document',
        code: WsErrorCode.FORBIDDEN,
        channel,
      });
    });

    it('join 이 실패하면 INTERNAL_ERROR 와 channel 을 싣는다', async () => {
      const { socket, join } = authedSocket();
      join.mockRejectedValueOnce(new Error('adapter down'));
      const result = await subscribe({ channel: EXEC_CHANNEL }, socket);
      expect(result.data).toMatchObject({
        success: false,
        code: WsErrorCode.INTERNAL_ERROR,
        channel: EXEC_CHANNEL,
      });
    });

    it('인가 뒤 한도 재확인에서 진 구독은 자기 channel 을 싣는다', async () => {
      const { socket } = authedSocket();
      const subs = getSubscriptions().get('client-1')!;
      for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_CONNECTION - 1; i++) {
        subs.add(`execution:exec-${i}`);
      }
      const kbService = module.get(KnowledgeBaseService);
      let resolveA: (v: boolean) => void = () => undefined;
      let resolveB: (v: boolean) => void = () => undefined;
      (kbService.verifyDocumentOwnership as jest.Mock)
        .mockImplementationOnce(
          () => new Promise<boolean>((r) => (resolveA = r)),
        )
        .mockImplementationOnce(
          () => new Promise<boolean>((r) => (resolveB = r)),
        );
      const channelA = 'kb:aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
      const channelB = 'kb:bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb';
      const pA = subscribe({ channel: channelA }, socket);
      const pB = subscribe({ channel: channelB }, socket);
      // 둘 다 authorize 단계에 들어간 뒤 resolve 한다(위 TOCTOU 테스트와 같은 이유).
      await new Promise((resolve) => setImmediate(resolve));
      expect(kbService.verifyDocumentOwnership).toHaveBeenCalledTimes(2);
      resolveA(true);
      resolveB(true);
      const results = await Promise.all([pA, pB]);

      expect(results.map((r) => r.data.channel)).toEqual([channelA, channelB]);
      const loser = results.find((r) => !r.data.success);
      expect(loser?.data.code).toBe(WsErrorCode.SUBSCRIPTION_LIMIT_EXCEEDED);
    });
  });

  describe('handleUnsubscribe', () => {
    it('should unsubscribe from channel', async () => {
      const { socket, leave } = createMockSocket({ id: 'client-1' });
      const subs = new Set(['execution:exec-123']);
      getSubscriptions().set('client-1', subs);

      const result = await gateway.handleUnsubscribe(
        { channel: 'execution:exec-123' },
        socket,
      );
      expect(result.data.success).toBe(true);
      expect(leave).toHaveBeenCalledWith('execution:exec-123');
    });

    // M-3 — leave() 실패는 best-effort: 구독 집합은 이미 정리했고 room 멤버십은
    // disconnect 시 정리되므로, leave 가 reject 해도 throw 하지 않고 success:true 응답.
    it('should still ack success when leave() rejects (best-effort)', async () => {
      const { socket, leave } = createMockSocket({ id: 'client-1' });
      leave.mockRejectedValueOnce(new Error('adapter down'));
      const subs = new Set(['execution:exec-123']);
      getSubscriptions().set('client-1', subs);

      const result = await gateway.handleUnsubscribe(
        { channel: 'execution:exec-123' },
        socket,
      );
      // leave 실패에도 unsubscribe 는 성공으로 응답하고 구독 집합에서 제거된다.
      expect(result.data.success).toBe(true);
      expect(result.data.channel).toBe('execution:exec-123');
      expect(subs.has('execution:exec-123')).toBe(false);
    });
  });

  describe('handleConnection', () => {
    it('should disconnect client without token', () => {
      const { socket, emit, disconnect } = createMockSocket({
        id: 'client-no-token',
        handshake: { query: {}, auth: {} },
      });

      gateway.handleConnection(socket);
      expect(emit).toHaveBeenCalledWith('error', {
        message: 'Authentication required',
      });
      expect(disconnect).toHaveBeenCalled();
    });

    it('should accept client with valid token', () => {
      const { socket, disconnect } = createMockSocket({
        id: 'client-valid',
        handshake: { query: { token: 'valid-jwt' }, auth: {} },
      });

      gateway.handleConnection(socket);
      expect(disconnect).not.toHaveBeenCalled();
      expect(getSubscriptions().has('client-valid')).toBe(true);
    });

    // §1.2 — 소켓 수명은 토큰 수명에 종속된다 (Rationale `R-ws-socket-lifetime-binds-token`).
    // 종전에는 핸드셰이크 이후 토큰을 **한 번도** 재검증하지 않아, 900초짜리 토큰으로 연결된
    // 소켓이 만료 뒤에도 무기한 인가된 채 이벤트를 받았다.
    describe('토큰 만료 — 사전 통지 후 disconnect (§1.2)', () => {
      const NOW = 1_700_000_000_000;

      beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(NOW);
      });
      afterEach(() => {
        jest.useRealTimers();
      });

      function connectWithExp(id: string, secondsFromNow: number) {
        (module.get(JwtService).verify as jest.Mock).mockReturnValueOnce({
          sub: 'user-1',
          activeWorkspaceId: 'ws-1',
          exp: Math.floor(NOW / 1000) + secondsFromNow,
        });
        const mock = createMockSocket({
          id,
          handshake: { query: { token: 'valid-jwt' }, auth: {} },
        });
        gateway.handleConnection(mock.socket);
        return mock;
      }

      it('만료 60초 전에 auth.token_expired 를 1회 emit 한다', () => {
        const { emit } = connectWithExp('client-exp', 900);

        jest.advanceTimersByTime((900 - 60) * 1000 - 1);
        expect(emit).not.toHaveBeenCalledWith(
          'auth.token_expired',
          expect.anything(),
        );

        jest.advanceTimersByTime(1);
        expect(emit).toHaveBeenCalledWith('auth.token_expired', {
          message: expect.any(String),
          // §4.6 — ISO 8601. 이 소켓이 **강제 종료되는 시각**이다.
          expiresAt: new Date(
            (Math.floor(NOW / 1000) + 900) * 1000,
          ).toISOString(),
        });

        // 통지 시점에는 아직 끊지 않는다 — 그 창이 재발급에 쓰인다.
        jest.advanceTimersByTime(59_000);
        expect(emit).toHaveBeenCalledTimes(1);
      });

      it('exp 도달 시 disconnect 한다', () => {
        const { disconnect } = connectWithExp('client-exp-2', 900);

        jest.advanceTimersByTime(900 * 1000 - 1);
        expect(disconnect).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(disconnect).toHaveBeenCalled();
      });

      it('handleDisconnect 가 두 타이머를 모두 해제한다 — 해제 누락은 소켓당 누수다', () => {
        const { socket, emit, disconnect } = connectWithExp(
          'client-exp-3',
          900,
        );

        gateway.handleDisconnect(socket);
        jest.advanceTimersByTime(900 * 1000 + 1);

        expect(emit).not.toHaveBeenCalledWith(
          'auth.token_expired',
          expect.anything(),
        );
        expect(disconnect).not.toHaveBeenCalled();
      });

      it('통지 payload 의 message 는 공용 상수와 일치한다 — 문구가 바뀌면 걸린다', () => {
        const { emit } = connectWithExp('client-exp-msg', 900);
        jest.advanceTimersByTime((900 - 60) * 1000);

        expect(emit).toHaveBeenCalledWith(
          'auth.token_expired',
          expect.objectContaining({ message: MSG_AUTH_TOKEN_EXPIRING }),
        );
        // 상수 자체도 리터럴로 못박는다 — 테스트와 소스가 같은 상수만 보면
        // 값이 통째로 바뀌어도 함께 움직여 아무것도 못 잡는다.
        expect(MSG_AUTH_TOKEN_EXPIRING).toBe(
          'Access token expires soon — refresh and reconnect.',
        );
      });

      it('같은 client.id 로 재무장하면 옛 타이머를 먼저 해제한다 — 아니면 소켓당 누수다', () => {
        const first = connectWithExp('client-exp-rearm', 900);
        // 같은 id 로 다시 연결 — Socket.IO 는 연결마다 새 id 를 주므로 현재는 도달
        // 불가하지만, `connectionStateRecovery` 를 켜면 그날 도달한다. 도달 불가라고
        // 검증까지 미루면 그날 아무도 이 자리를 모른다.
        const second = connectWithExp('client-exp-rearm', 900);

        jest.advanceTimersByTime(900 * 1000 + 1);

        // 옛 타이머가 살아 있으면 emit·disconnect 가 2회씩 난다.
        const oldEmits = first.emit.mock.calls.filter(
          ([evt]) => evt === 'auth.token_expired',
        ).length;
        const newEmits = second.emit.mock.calls.filter(
          ([evt]) => evt === 'auth.token_expired',
        ).length;
        // 합계가 아니라 **개별**로 단언한다 — 합계만 보면 "옛 소켓이 냈고 새 소켓은
        // 안 냈다" 는 반대 상황도 통과한다.
        expect(oldEmits).toBe(0);
        expect(newEmits).toBe(1);
        expect(first.disconnect).not.toHaveBeenCalled();
        expect(second.disconnect).toHaveBeenCalledTimes(1);
      });

      it('exp 없는 토큰으로 재무장해도 옛 타이머는 해제된다 — 조기 return 이 해제를 건너뛰면 누수다', () => {
        const first = connectWithExp('client-exp-noexp', 900);

        // 두 번째는 `exp` 가 **없는** 토큰. `armExpiryTimers` 는 타이머를 걸지 않지만,
        // 옛 쌍은 여전히 해제돼야 한다 — 조기 return 뒤에 해제를 두면 그대로 남는다.
        (module.get(JwtService).verify as jest.Mock).mockReturnValueOnce({
          sub: 'user-1',
          activeWorkspaceId: 'ws-1',
          // `exp` 없음 — armExpiryTimers 는 타이머를 걸지 않는다.
        });
        const second = createMockSocket({
          id: 'client-exp-noexp',
          handshake: { query: { token: 'valid-jwt' }, auth: {} },
        });
        gateway.handleConnection(second.socket);

        jest.advanceTimersByTime(900 * 1000 + 1);

        expect(first.emit).not.toHaveBeenCalledWith(
          'auth.token_expired',
          expect.anything(),
        );
        expect(first.disconnect).not.toHaveBeenCalled();
        expect(second.disconnect).not.toHaveBeenCalled();
      });

      it('이미 만료된 exp 로 연결하면 즉시 끊는다 — cutoff 의 음수 clamp', () => {
        // 종전에 `cutoff` 의 음수 창 분기가 무검증이었다. 창이 **음수**여야 들어간다.
        //
        // **이 테스트는 `Math.max(0, …)` clamp 의 가드가 아니다** — clamp 를 지우는 뮤턴트가
        // 생존한다(실측). Node 가 음수 지연을 1ms 로 강제하기 때문이고, 그래서 소스 주석도
        // 그 clamp 를 "의도적 중복 방어" 로 적는다. 여기서 고정하는 것은 clamp 가 아니라
        // **"이미 만료된 토큰으로 붙으면 즉시 통지 + 즉시 종료"** 라는 관측 가능한 동작이다.
        const { emit, disconnect } = connectWithExp('client-exp-past', -10);

        jest.advanceTimersByTime(0);
        expect(emit).toHaveBeenCalledWith(
          'auth.token_expired',
          expect.anything(),
        );
        expect(disconnect).toHaveBeenCalledTimes(1);

        // **순서**까지 단언한다. 두 지연이 모두 0 으로 클램프되는 tie 상태에서는 Node 가
        // **등록 순서**로 실행 순서를 정하므로, 두 `setTimeout` 블록을 뒤바꾸는 리팩터가
        // "통지 없이 먼저 끊기는" 동작을 조용히 만들 수 있다. 존재만 단언하면 안 걸린다.
        expect(emit.mock.invocationCallOrder[0]).toBeLessThan(
          disconnect.mock.invocationCallOrder[0],
        );
      });

      it('만료 타이머는 unref 된다 — 셧다운을 붙잡지 않는다', () => {
        const spy = jest.spyOn(global, 'setTimeout');
        try {
          connectWithExp('client-exp-unref', 900);
          const created = spy.mock.results
            .map((r) => r.value as NodeJS.Timeout)
            .filter((t) => typeof t === 'object' && t !== null);
          // 정확히 **쌍**이다 — `>= 2` 로 두면 나중에 타이머가 늘어도 통과해
          // "둘 다 unref 됐다" 를 더는 보장하지 않는다.
          expect(created).toHaveLength(2);
          for (const t of created) {
            expect(t.hasRef()).toBe(false);
          }
        } finally {
          spy.mockRestore();
        }
      });

      it('lead time 보다 짧게 남은 토큰은 즉시 통지한다 — 창이 음수여도 타이머를 건너뛰지 않는다', () => {
        const { emit, disconnect } = connectWithExp('client-exp-4', 30);

        jest.advanceTimersByTime(0);
        expect(emit).toHaveBeenCalledWith(
          'auth.token_expired',
          expect.objectContaining({ expiresAt: expect.any(String) }),
        );
        expect(disconnect).not.toHaveBeenCalled();

        jest.advanceTimersByTime(30_000);
        expect(disconnect).toHaveBeenCalled();
      });

      it('exp 가 없는 토큰이면 타이머를 걸지 않는다 — 끊지도 통지하지도 않는다', () => {
        (module.get(JwtService).verify as jest.Mock).mockReturnValueOnce({
          sub: 'user-1',
          activeWorkspaceId: 'ws-1',
        });
        const { socket, emit, disconnect } = createMockSocket({
          id: 'client-no-exp',
          handshake: { query: { token: 'valid-jwt' }, auth: {} },
        });
        gateway.handleConnection(socket);

        jest.advanceTimersByTime(24 * 60 * 60 * 1000);
        expect(emit).not.toHaveBeenCalledWith(
          'auth.token_expired',
          expect.anything(),
        );
        expect(disconnect).not.toHaveBeenCalled();
      });
    });

    it('결정2: enriches socket workspaceId from activeWorkspaceId claim', () => {
      const jwt = module.get(JwtService);
      (jwt.verify as jest.Mock).mockReturnValueOnce({
        sub: 'user-1',
        activeWorkspaceId: 'ws-active',
      });
      const { socket } = createMockSocket({
        id: 'client-active',
        handshake: { query: { token: 'valid-jwt' }, auth: {} },
      });

      gateway.handleConnection(socket);
      expect((socket as Socket & { workspaceId?: string }).workspaceId).toBe(
        'ws-active',
      );
    });

    it('결정2 dual-read: falls back to legacy workspaceId claim when activeWorkspaceId absent', () => {
      const jwt = module.get(JwtService);
      (jwt.verify as jest.Mock).mockReturnValueOnce({
        sub: 'user-1',
        workspaceId: 'ws-legacy',
      });
      const { socket } = createMockSocket({
        id: 'client-legacy',
        handshake: { query: { token: 'valid-jwt' }, auth: {} },
      });

      gateway.handleConnection(socket);
      expect((socket as Socket & { workspaceId?: string }).workspaceId).toBe(
        'ws-legacy',
      );
    });

    it('§7.1 — onAny 로 미등록 이벤트에 UNKNOWN_TYPE error emit (등록 이벤트는 무시)', () => {
      const { socket, emit, onAny } = createMockSocket({
        id: 'client-oa',
        handshake: { query: { token: 'valid-jwt' }, auth: {} },
      });
      gateway.handleConnection(socket);
      // handleConnection 이 등록한 onAny 콜백을 캡처해 직접 호출.
      const handler = onAny.mock.calls[0][0] as (event: string) => void;

      handler('subscribe'); // 등록 이벤트 — 무시
      expect(emit).not.toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ code: WsErrorCode.UNKNOWN_TYPE }),
      );

      handler('bogus.command'); // 미등록 — UNKNOWN_TYPE
      expect(emit).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ code: WsErrorCode.UNKNOWN_TYPE }),
      );
    });
  });

  describe('handleDisconnect', () => {
    it('should cleanup subscriptions + release rate-limit counter', () => {
      const { socket, leave } = createMockSocket({ id: 'client-1' });
      const subs = new Set(['execution:exec-1', 'workflow:wf-1']);
      getSubscriptions().set('client-1', subs);
      const limiter = module.get(WsRateLimiterService);
      const releaseSpy = jest.spyOn(limiter, 'release');

      gateway.handleDisconnect(socket);
      expect(getSubscriptions().has('client-1')).toBe(false);
      expect(leave).toHaveBeenCalledTimes(2);
      // §7.1 — 카운터 누수 방지.
      expect(releaseSpy).toHaveBeenCalledWith('client-1');
    });
  });

  describe('§7.1 rate-limit 하드닝 배선', () => {
    it('class-level @UseGuards 에 WsRateLimitGuard 바인딩 (실배선 회귀 가드)', () => {
      // 실제 소켓 e2e 가 이 시나리오를 아직 덮지 않는다(`ws-execution-subscribe.e2e-spec.ts` 는
      // subscribe 경로만 본다). 데코레이터 위치·providers 누락 시 실패하는 단위 가드로 보완한다.
      const guards = Reflect.getMetadata('__guards__', WebsocketGateway) as
        unknown[] | undefined;
      expect(guards).toBeDefined();
      expect(guards!.some((g) => g === WsRateLimitGuard)).toBe(true);
    });

    it('KNOWN_WS_EVENTS 화이트리스트가 @SubscribeMessage 등록 목록과 정확히 일치 (drift 가드)', () => {
      // KNOWN_WS_EVENTS 는 gateway 모듈-로컬 상수라 export 하지 않으므로, 대신
      // 두 진실 원천을 대조: (a) @SubscribeMessage 메타데이터에서 도출한 실제 등록
      // 이벤트 집합, (b) onAny 콜백이 무시(=known)하는 이벤트 집합. 신규 핸들러 추가
      // 시 KNOWN_WS_EVENTS 갱신을 빠뜨리면 (b)가 (a)를 못 따라가 본 테스트가 실패한다.
      const proto = WebsocketGateway.prototype as Record<string, unknown>;
      const registered = new Set<string>();
      for (const name of Object.getOwnPropertyNames(proto)) {
        const fn = proto[name];
        if (typeof fn !== 'function') continue; // getter/constructor 등 스킵
        // MESSAGE_MAPPING_METADATA='websockets:message_mapping', MESSAGE_METADATA='message'
        const isMapping = Reflect.getMetadata('websockets:message_mapping', fn);
        if (!isMapping) continue;
        const event = Reflect.getMetadata('message', fn) as string;
        registered.add(event);
      }
      expect(registered.size).toBeGreaterThan(0);

      // onAny 콜백을 캡처해, 등록된 각 이벤트가 known(=emit 안 함)인지 확인.
      const { socket, emit, onAny } = createMockSocket({
        id: 'client-drift',
        handshake: { query: { token: 'valid-jwt' }, auth: {} },
      });
      gateway.handleConnection(socket);
      const onAnyHandler = onAny.mock.calls[0][0] as (event: string) => void;
      for (const event of registered) {
        emit.mockClear();
        onAnyHandler(event);
        // 등록 이벤트는 UNKNOWN_TYPE 를 emit 하면 안 된다(= KNOWN_WS_EVENTS 에 포함).
        expect(emit).not.toHaveBeenCalledWith(
          'error',
          expect.objectContaining({ code: WsErrorCode.UNKNOWN_TYPE }),
        );
      }
    });

    it('미등록 이벤트도 rate-limit 예산 소비 — 초과 시 UNKNOWN_TYPE emit drop (우회 차단)', () => {
      const limiter = module.get(WsRateLimiterService);
      // 소켓 예산을 미리 소진.
      for (let i = 0; i < WsRateLimiterService.LIMIT_PER_MINUTE; i++) {
        limiter.consume('client-flood');
      }
      const { socket, emit, onAny } = createMockSocket({
        id: 'client-flood',
        handshake: { query: { token: 'valid-jwt' }, auth: {} },
      });
      gateway.handleConnection(socket);
      const onAnyHandler = onAny.mock.calls[0][0] as (event: string) => void;
      emit.mockClear();
      onAnyHandler('bogus.flood'); // 예산 초과 상태 — drop
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('handleSubmitForm', () => {
    it('should reject unauthenticated client', async () => {
      const { socket } = createMockSocket({ id: 'no-auth' });

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: { approved: true } },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authenticated');
    });

    it('should call continueExecution on success', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: { approved: true } },
        socket,
      );
      expect(result.data.success).toBe(true);
    });

    it('continueExecution 이 plain Error 를 throw 하면 내부 message 미전달 + generic fallback (§7.5.2)', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueExecution as jest.Mock).mockImplementation(() => {
        throw new Error('No pending continuation');
      });

      const result = await gateway.handleSubmitForm(
        { executionId: 'non-existent', formData: {} },
        socket,
      );
      expect(result.data.success).toBe(false);
      // A-1 §7.5.2 — 비-typed Error 의 내부 message 는 client 에 전달하지 않고
      // 고정 generic fallback + EXECUTION_INTERNAL_ERROR 로 축약 (누출 차단).
      expect(result.data.error).toBe('Form submission failed');
      expect(result.data.errorCode).toBe('EXECUTION_INTERNAL_ERROR');
    });

    it('should reject when ownership verification fails (IDOR guard)', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId =
        'workspace-attacker';

      const mockExecutions = module.get(ExecutionsService);
      (mockExecutions.verifyOwnership as jest.Mock).mockRejectedValueOnce(
        new Error('Execution not found'),
      );

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-victim', formData: {} },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.error).toBe('Not authorized for this execution');
    });

    it('변경 2.3 — InvalidExecutionStateError 면 ack 에 errorCode=INVALID_EXECUTION_STATE 동봉 (spec §7.5.1)', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueExecution as jest.Mock).mockRejectedValueOnce(
        new InvalidExecutionStateError('not waiting'),
      );

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: {} },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.errorCode).toBe('INVALID_EXECUTION_STATE');
    });

    it('A-1 §7.5.2 — 비-typed 에러는 내부 message 미전달 + errorCode=EXECUTION_INTERNAL_ERROR (누출 차단)', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const mockEngine = module.get(ExecutionEngineService);
      // 내부 식별자·SQL 원문을 담은 plain Error (누출 위험 시뮬레이션)
      (mockEngine.continueExecution as jest.Mock).mockRejectedValueOnce(
        new Error(
          'QueryFailedError: SELECT * FROM secret_internal_table WHERE id=42 — connection refused at 10.0.0.5:5432',
        ),
      );

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: {} },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.errorCode).toBe('EXECUTION_INTERNAL_ERROR');
      // 보안 게이트: 내부 message(스택 힌트·SQL 원문·내부 IP/식별자)는 client ack 에 미포함
      expect(result.data.error).not.toContain('secret_internal_table');
      expect(result.data.error).not.toContain('10.0.0.5');
      expect(result.data.error).not.toContain('QueryFailedError');
      // 고정 generic fallback 만 노출
      expect(result.data.error).toBe('Form submission failed');
    });

    it('A-1 §7.5.2 — typed MessageTooLongError 는 고정 client-safe message + EXECUTION_MESSAGE_TOO_LONG (수치 미노출)', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueAiConversation as jest.Mock).mockRejectedValueOnce(
        new MessageTooLongError(10_000, 123_456),
      );

      const result = await gateway.handleSubmitMessage(
        { executionId: 'exec-1', message: 'x' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.errorCode).toBe('EXECUTION_MESSAGE_TOO_LONG');
      expect(result.data.error).toBe(
        'Message exceeds the maximum allowed length.',
      );
      // serverDetail 의 실제 길이 수치는 client ack 에 노출되지 않는다
      expect(result.data.error).not.toContain('123456');
      expect(result.data.error).not.toContain('123,456');
    });

    it('W-12 — FormValidationError → ack { errorCode: VALIDATION_ERROR } (spec form §4·§6.2)', async () => {
      // FormValidationError extends ExecutionError — buildContinuationErrorAck 가
      // typed ExecutionError 계층으로 code + message 를 surface 해야 한다.
      // 이 회귀 가드는 buildContinuationErrorAck 리팩터 시 VALIDATION_ERROR 가
      // EXECUTION_INTERNAL_ERROR 로 fallback 되는 silent regression 을 방지한다.
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueExecution as jest.Mock).mockRejectedValueOnce(
        new FormValidationError('email', '올바른 이메일 형식이 아닙니다.'),
      );

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: { email: 'bad' } },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.errorCode).toBe('VALIDATION_ERROR');
      // client-safe 고정 검증 메시지 — field 값 미포함
      expect(result.data.error).toBe('올바른 이메일 형식이 아닙니다.');
    });

    it('Phase 2.5 — success ack 에 resumed + queued + executionId 동봉 (spec §4.2)', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: { approved: true } },
        socket,
      );
      expect(result.data).toMatchObject({
        success: true,
        executionId: 'exec-1',
        resumed: true,
        queued: true,
      });
    });

    it('Phase 2.5 — publish 가 queued=false 반환 (Redis 장애) 시 success=false + user-safe error 메시지', async () => {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';

      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueExecution as jest.Mock).mockResolvedValueOnce({
        queued: false,
        jobId: null,
      });

      const result = await gateway.handleSubmitForm(
        { executionId: 'exec-1', formData: {} },
        socket,
      );
      expect(result.data.success).toBe(false);
      // W20: user-safe message — no Redis infrastructure details exposed.
      expect(result.data.error).toMatch(/could not be queued/);
    });
  });

  describe('handleRetryLastTurn (spec WS §4.2)', () => {
    function authedSocket(): Socket {
      const { socket } = createMockSocket({ id: 'client-1' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';
      return socket;
    }

    it('success ack: { success:true, executionId, nodeExecutionId, resumed:true }', async () => {
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.event).toBe('execution.retry_last_turn.ack');
      expect(result.data).toEqual({
        success: true,
        executionId: 'exec-1',
        nodeExecutionId: 'ne-failed',
        resumed: true,
      });
    });

    it('validate+consume+spawn then publish handoff with spawned id', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      const mockRetry = module.get(RetryTurnService);
      await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(mockRetry.retryLastTurn).toHaveBeenCalledWith(
        'exec-1',
        'ne-failed',
      );
      expect(mockEngine.publishRetryLastTurn).toHaveBeenCalledWith(
        'exec-1',
        'ne-spawned',
      );
    });

    it('unauthenticated → nested error ack (resumed:false)', async () => {
      const { socket } = createMockSocket({ id: 'no-auth' });
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        socket,
      );
      expect(result.data.success).toBe(false);
      expect(result.data.resumed).toBe(false);
      expect(result.data.error?.code).toBe('UNAUTHENTICATED');
    });

    // S1: ownership 실패 응답은 NOT_FOUND 로 통일 — sibling handler 의 IDOR
    // 방어 정책(ID enumeration 차단) 일치.
    it('ownership failure → nested NOT_FOUND error ack (IDOR enumeration defense)', async () => {
      const mockExecutions = module.get(ExecutionsService);
      (mockExecutions.verifyOwnership as jest.Mock).mockRejectedValueOnce(
        new Error('Execution not found'),
      );
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-victim', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.data.success).toBe(false);
      expect(result.data.resumed).toBe(false);
      expect(result.data.error?.code).toBe('NOT_FOUND');
    });

    it('RetryLastTurnError → nested error ack with its code (RETRY_STATE_NOT_FOUND)', async () => {
      const mockRetry = module.get(RetryTurnService);
      (mockRetry.retryLastTurn as jest.Mock).mockRejectedValueOnce(
        RetryLastTurnError.notFound('gone'),
      );
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.data).toMatchObject({
        success: false,
        executionId: 'exec-1',
        nodeExecutionId: 'ne-failed',
        resumed: false,
        error: { code: 'RETRY_STATE_NOT_FOUND' },
      });
    });

    it('NODE_NOT_RETRYABLE surfaces in nested error ack', async () => {
      const mockRetry = module.get(RetryTurnService);
      (mockRetry.retryLastTurn as jest.Mock).mockRejectedValueOnce(
        RetryLastTurnError.notRetryable('nope'),
      );
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.data.error?.code).toBe('NODE_NOT_RETRYABLE');
    });

    it('RETRY_TOO_EARLY surfaces in nested error ack', async () => {
      const mockRetry = module.get(RetryTurnService);
      (mockRetry.retryLastTurn as jest.Mock).mockRejectedValueOnce(
        RetryLastTurnError.tooEarly('wait'),
      );
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.data.error?.code).toBe('RETRY_TOO_EARLY');
    });

    it('InvalidExecutionStateError → nested INVALID_EXECUTION_STATE error ack', async () => {
      const mockRetry = module.get(RetryTurnService);
      (mockRetry.retryLastTurn as jest.Mock).mockRejectedValueOnce(
        new InvalidExecutionStateError('not failed'),
      );
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.data.error?.code).toBe('INVALID_EXECUTION_STATE');
    });

    it('publish queued=false (Redis failure) → INTERNAL_ERROR nested ack', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.publishRetryLastTurn as jest.Mock).mockResolvedValueOnce({
        queued: false,
        jobId: null,
      });
      const result = await gateway.handleRetryLastTurn(
        { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
        authedSocket(),
      );
      expect(result.data.success).toBe(false);
      expect(result.data.resumed).toBe(false);
      expect(result.data.error?.code).toBe('INTERNAL_ERROR');
    });
  });

  // F-6 (plan eia-command-waiting-surface-guard) — WS continuation 명령이 nodeId 를 실으면
  // publisher(§7.5.1)로 forward 해 대기 노드와 대조한다. frontend 는 submit_message/
  // end_conversation 에 nodeId 를 이미 싣는다. click_button 은 미전송이라 undefined → skip.
  describe('F-6 — WS nodeId → expectedNodeId forwarding', () => {
    function authed(): Socket {
      const { socket } = createMockSocket({ id: 'client-f6' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';
      return socket;
    }

    it('handleSubmitMessage — data.nodeId 를 continueAiConversation 3번째 인자로 전달', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      await gateway.handleSubmitMessage(
        { executionId: 'exec-1', nodeId: 'n-wait', message: 'hi' },
        authed(),
      );
      expect(mockEngine.continueAiConversation).toHaveBeenCalledWith(
        'exec-1',
        'hi',
        'n-wait',
      );
    });

    it('handleEndConversation — data.nodeId 를 endAiConversation 2번째 인자로 전달', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      await gateway.handleEndConversation(
        { executionId: 'exec-1', nodeId: 'n-wait' },
        authed(),
      );
      expect(mockEngine.endAiConversation).toHaveBeenCalledWith(
        'exec-1',
        'n-wait',
      );
    });

    it('handleClickButton — nodeId 미제공 시 undefined 전달 (frontend no-op)', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      await gateway.handleClickButton(
        { executionId: 'exec-1', buttonId: 'btn-1' },
        authed(),
      );
      expect(mockEngine.continueButtonClick).toHaveBeenCalledWith(
        'exec-1',
        'btn-1',
        undefined,
      );
    });
  });

  describe('handleSubmitMessage (§7.5.2 leak-block, I-11)', () => {
    function authedMessageSocket(): Socket {
      const { socket } = createMockSocket({ id: 'client-msg' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';
      return socket;
    }

    it('plain Error 를 throw 하면 내부 message 미전달 + EXECUTION_INTERNAL_ERROR fallback (§7.5.2)', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueAiConversation as jest.Mock).mockRejectedValueOnce(
        new Error('SELECT * FROM secrets WHERE id=999 — internal PG error'),
      );

      const result = await gateway.handleSubmitMessage(
        { executionId: 'exec-1', nodeId: 'node-1', message: 'hi' },
        authedMessageSocket(),
      );
      expect(result.data.success).toBe(false);
      // 보안 게이트: 내부 message/stack 은 client ack 에 미포함.
      expect(result.data.errorCode).toBe('EXECUTION_INTERNAL_ERROR');
      expect(result.data.error).toBe('Message submission failed');
      expect(result.data.error).not.toContain('secrets');
      expect(result.data.error).not.toContain('PG error');
    });

    it('typed MessageTooLongError 는 고정 message + EXECUTION_MESSAGE_TOO_LONG (수치 미노출)', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.continueAiConversation as jest.Mock).mockRejectedValueOnce(
        new MessageTooLongError(10_000, 200_001),
      );

      const result = await gateway.handleSubmitMessage(
        {
          executionId: 'exec-1',
          nodeId: 'node-1',
          message: 'x'.repeat(200_001),
        },
        authedMessageSocket(),
      );
      expect(result.data.success).toBe(false);
      expect(result.data.errorCode).toBe('EXECUTION_MESSAGE_TOO_LONG');
      expect(result.data.error).toBe(
        'Message exceeds the maximum allowed length.',
      );
      // 서버 로그 전용 수치가 client ack 에 노출되지 않는다.
      expect(result.data.error).not.toContain('200001');
      expect(result.data.error).not.toContain('10000');
    });
  });

  describe('handleEndConversation (§7.5.2 leak-block, I-10)', () => {
    function authedEndConvSocket(): Socket {
      const { socket } = createMockSocket({ id: 'client-end' });
      (socket as Socket & { userId?: string; workspaceId?: string }).userId =
        'user-1';
      (socket as Socket & { workspaceId?: string }).workspaceId = 'workspace-1';
      return socket;
    }

    it('plain Error 를 throw 하면 내부 message 미전달 + EXECUTION_INTERNAL_ERROR fallback (§7.5.2)', async () => {
      const mockEngine = module.get(ExecutionEngineService);
      (mockEngine.endAiConversation as jest.Mock).mockRejectedValueOnce(
        new Error('DB constraint violation — internal PG error detail'),
      );

      const result = await gateway.handleEndConversation(
        { executionId: 'exec-1', nodeId: 'node-1' },
        authedEndConvSocket(),
      );
      expect(result.data.success).toBe(false);
      // 보안 게이트: 내부 message/stack 은 client ack 에 미포함.
      expect(result.data.errorCode).toBe('EXECUTION_INTERNAL_ERROR');
      expect(result.data.error).toBe('End conversation failed');
      expect(result.data.error).not.toContain('DB constraint');
      expect(result.data.error).not.toContain('PG error');
    });
  });

  /**
   * 재개 명령은 편집자 이상만 쓴다(CLE-ACCT-WS-MEMBER 「권한 매트릭스」 · CLE-API-WS-EVENTS-COMMANDS 「역할」).
   * 외부 채널(EIA · 채팅 채널 · 웹채팅)은 게이트웨이를 거치지 않고 엔진을 직접 불러 이 검사를 받지 않는다.
   */
  describe('재개 명령의 역할 검사', () => {
    type CommandAck = {
      event: string;
      data: {
        success: boolean;
        error?: string | { code: string; message: string };
        errorCode?: string;
      };
    };
    interface ResumeCommand {
      readonly command: string;
      readonly ackEvent: string;
      readonly send: (socket: Socket) => Promise<CommandAck>;
      /** 이 명령이 부르는 서비스 메서드. 거부하면 부르지 않아야 한다. */
      readonly handler: () => jest.Mock;
    }

    const engineMock = (name: string) => () =>
      (
        module.get(ExecutionEngineService) as unknown as Record<
          string,
          jest.Mock
        >
      )[name];

    /** 실패 ack 가 평면(`error` 문자열 + `errorCode`)인 네 명령. */
    const FLAT_COMMANDS: readonly ResumeCommand[] = [
      {
        command: 'execution.submit_form',
        ackEvent: 'execution.form_submitted',
        send: (socket) =>
          gateway.handleSubmitForm(
            { executionId: 'exec-1', formData: { approved: true } },
            socket,
          ),
        handler: engineMock('continueExecution'),
      },
      {
        command: 'execution.click_button',
        ackEvent: 'execution.click_button.ack',
        send: (socket) =>
          gateway.handleClickButton(
            { executionId: 'exec-1', nodeId: 'node-1', buttonId: 'btn-1' },
            socket,
          ),
        handler: engineMock('continueButtonClick'),
      },
      {
        command: 'execution.submit_message',
        ackEvent: 'execution.submit_message.ack',
        send: (socket) =>
          gateway.handleSubmitMessage(
            { executionId: 'exec-1', nodeId: 'node-1', message: 'hi' },
            socket,
          ),
        handler: engineMock('continueAiConversation'),
      },
      {
        command: 'execution.end_conversation',
        ackEvent: 'execution.end_conversation.ack',
        send: (socket) =>
          gateway.handleEndConversation(
            { executionId: 'exec-1', nodeId: 'node-1' },
            socket,
          ),
        handler: engineMock('endAiConversation'),
      },
    ];

    /** 실패 ack 가 중첩(`error.code` · `error.message`)인 명령. */
    const RETRY_COMMAND: ResumeCommand = {
      command: 'execution.retry_last_turn',
      ackEvent: 'execution.retry_last_turn.ack',
      send: (socket) =>
        gateway.handleRetryLastTurn(
          { executionId: 'exec-1', nodeExecutionId: 'ne-failed' },
          socket,
        ),
      handler: () => module.get(RetryTurnService).retryLastTurn as jest.Mock,
    };

    const ALL_COMMANDS = [...FLAT_COMMANDS, RETRY_COMMAND];
    const byCommand = (commands: readonly ResumeCommand[]) =>
      commands.map((c) => [c.command, c] as const);

    const memberRole = () =>
      module.get(WorkspacesService).getMemberRole as jest.Mock;
    const verifyOwnership = () =>
      module.get(ExecutionsService).verifyOwnership as jest.Mock;

    function memberSocket(): Socket {
      const { socket } = createMockSocket({ id: 'client-role' });
      Object.assign(socket, { userId: 'user-1', workspaceId: 'workspace-1' });
      return socket;
    }

    /** 명령마다 다른 실패 ack 모양에서 거부 코드와 메시지를 읽는다. */
    function rejectionOf(ack: CommandAck): { code?: string; message?: string } {
      const { error, errorCode } = ack.data;
      return typeof error === 'object'
        ? { code: error.code, message: error.message }
        : { code: errorCode, message: error };
    }

    it('게이트웨이의 `execution.*` 명령은 모두 이 표에 있다', () => {
      const proto = WebsocketGateway.prototype as unknown as Record<
        string,
        unknown
      >;
      const commands = Object.getOwnPropertyNames(proto)
        .map((name) => proto[name])
        .filter((value) => typeof value === 'function')
        .map((fn) => Reflect.getMetadata(MESSAGE_METADATA, fn) as unknown)
        .filter(
          (event): event is string =>
            typeof event === 'string' && event.startsWith('execution.'),
        );
      expect(commands.sort()).toEqual(
        ALL_COMMANDS.map((c) => c.command).sort(),
      );
    });

    it.each(byCommand(FLAT_COMMANDS))(
      '뷰어의 %s 는 평면 ack 로 EDITOR_REQUIRED 를 받고 재개하지 않는다',
      async (_name, command) => {
        memberRole().mockResolvedValue('viewer');

        expect(await command.send(memberSocket())).toEqual({
          event: command.ackEvent,
          data: {
            success: false,
            error: 'Editor role or higher is required.',
            errorCode: 'EDITOR_REQUIRED',
          },
        });
        expect(command.handler()).not.toHaveBeenCalled();
      },
    );

    it('뷰어의 execution.retry_last_turn 은 중첩 ack 로 EDITOR_REQUIRED 를 받고 재시도하지 않는다', async () => {
      memberRole().mockResolvedValue('viewer');

      expect(await RETRY_COMMAND.send(memberSocket())).toEqual({
        event: RETRY_COMMAND.ackEvent,
        data: {
          success: false,
          executionId: 'exec-1',
          nodeExecutionId: 'ne-failed',
          resumed: false,
          error: {
            code: 'EDITOR_REQUIRED',
            message: 'Editor role or higher is required.',
          },
        },
      });
      expect(RETRY_COMMAND.handler()).not.toHaveBeenCalled();
    });

    it('execution.retry_last_turn 은 역할을 읽지 못하면 중첩 ack 로 INTERNAL_ERROR 를 받는다', async () => {
      memberRole().mockRejectedValue(new Error('connect 10.0.0.5:5432'));

      expect(await RETRY_COMMAND.send(memberSocket())).toEqual({
        event: RETRY_COMMAND.ackEvent,
        data: {
          success: false,
          executionId: 'exec-1',
          nodeExecutionId: 'ne-failed',
          resumed: false,
          error: { code: 'INTERNAL_ERROR', message: 'Retry failed' },
        },
      });
    });

    describe.each(byCommand(ALL_COMMANDS))('%s', (_name, command) => {
      it.each(['editor', 'admin', 'owner'])(
        '%s 는 보낼 수 있다',
        async (role) => {
          memberRole().mockResolvedValue(role);

          const ack = await command.send(memberSocket());

          expect(ack.data.success).toBe(true);
          expect(command.handler()).toHaveBeenCalledTimes(1);
          expect(memberRole()).toHaveBeenCalledWith('workspace-1', 'user-1');
        },
      );

      it('접속한 뒤 뷰어로 내려가면 같은 소켓의 다음 명령부터 막힌다', async () => {
        const socket = memberSocket();
        memberRole()
          .mockResolvedValueOnce('editor')
          .mockResolvedValueOnce('viewer');

        expect((await command.send(socket)).data.success).toBe(true);
        expect(rejectionOf(await command.send(socket)).code).toBe(
          'EDITOR_REQUIRED',
        );
        expect(command.handler()).toHaveBeenCalledTimes(1);
      });

      it('워크스페이스에서 빠진 사용자는 NOT_A_MEMBER 를 받는다', async () => {
        memberRole().mockResolvedValue(null);

        const ack = await command.send(memberSocket());

        expect(ack.data.success).toBe(false);
        expect(rejectionOf(ack)).toEqual({
          code: 'NOT_A_MEMBER',
          message: 'You are not a member of this workspace.',
        });
        expect(command.handler()).not.toHaveBeenCalled();
      });

      it('역할을 읽지 못하면 거부하고 내부 오류 문구를 싣지 않는다', async () => {
        memberRole().mockRejectedValue(new Error('connect 10.0.0.5:5432'));

        const ack = await command.send(memberSocket());

        expect(ack.data.success).toBe(false);
        expect(rejectionOf(ack).code).toMatch(/INTERNAL_ERROR$/);
        expect(JSON.stringify(ack)).not.toContain('10.0.0.5');
        expect(command.handler()).not.toHaveBeenCalled();
      });

      it('역할이 모자라면 실행의 소유 검증까지 가지 않는다', async () => {
        memberRole().mockResolvedValue('viewer');

        await command.send(memberSocket());

        expect(verifyOwnership()).not.toHaveBeenCalled();
      });

      it('인증되지 않은 소켓은 역할을 읽지 않고 거부한다', async () => {
        const { socket } = createMockSocket({ id: 'no-auth' });

        expect((await command.send(socket)).data.success).toBe(false);
        expect(memberRole()).not.toHaveBeenCalled();
      });

      it('워크스페이스를 모르는 소켓은 역할을 조회하지 않고 거부한다', async () => {
        const { socket } = createMockSocket({ id: 'no-workspace' });
        Object.assign(socket, { userId: 'user-1' });

        const ack = await command.send(socket);

        expect(rejectionOf(ack).code).toBe('NOT_A_MEMBER');
        expect(memberRole()).not.toHaveBeenCalled();
        expect(command.handler()).not.toHaveBeenCalled();
      });
    });
  });

  describe('broadcastToChannel', () => {
    it('should emit to the correct channel', () => {
      const emitFn = jest.fn();
      const mockServer = {
        to: jest.fn().mockReturnValue({ emit: emitFn }),
      };
      setServer(mockServer);

      gateway.broadcastToChannel('execution:exec-1', 'execution.started', {
        status: 'running',
      });

      expect(mockServer.to).toHaveBeenCalledWith('execution:exec-1');
      expect(emitFn).toHaveBeenCalledWith('execution.started', {
        status: 'running',
      });
    });
  });
});
