import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Inject, Logger, UseGuards, forwardRef } from '@nestjs/common';
import { Namespace, Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Public } from '../../common/decorators';
import { ExecutionEngineService } from '../execution-engine/execution-engine.service';
import { RetryTurnService } from '../execution-engine/retry-turn.service';
import {
  ExecutionError,
  InvalidExecutionStateError,
  RetryLastTurnError,
} from '../execution-engine/workflow-errors';
import { ErrorCode } from '../../nodes/core/error-codes';
import { ExecutionsService } from '../executions/executions.service';
import {
  AuthEventType,
  ExecutionEventType,
  MSG_AUTH_TOKEN_EXPIRING,
  type AuthTokenExpiredPayload,
} from './websocket-events.types';
import { corsOriginCallback } from '../../common/utils/cors-origins';
import {
  type WorkspaceRoleName,
  type WorkspaceRoleRejection,
  workspaceRoleRejection,
} from '../../common/constants/workspace-roles';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { WsErrorCode, type WsErrorCodeValue } from './ws-error-codes';
import { WsRedisAdapterProvider } from './ws-redis-adapter';
import { WsRateLimitGuard } from './ws-rate-limit.guard';
import { WsRateLimiterService } from './ws-rate-limiter.service';
import { CHANNEL_AUTHORIZER, ChannelAuthorizer } from './channel-authorizer';

/** 연결 하나가 동시에 가질 수 있는 구독 수 상한([WebSocket 메시지 「최대 구독 수」](CLE-API-WS-MSG#45-최대-구독-수)). */
export const MAX_SUBSCRIPTIONS_PER_CONNECTION = 20;

/**
 * §7.1 UNKNOWN_TYPE 판정용 — 등록된 `@SubscribeMessage` 이벤트 화이트리스트.
 * 이 집합에 없는 이벤트가 들어오면 `onAny` 가 UNKNOWN_TYPE `error` 를 emit 한다.
 * 새 핸들러 추가 시 본 집합도 함께 갱신한다(핸들러↔집합 동기 유지).
 */
const KNOWN_WS_EVENTS: ReadonlySet<string> = new Set([
  'subscribe',
  'unsubscribe',
  'ping',
  'execution.submit_form',
  'execution.click_button',
  'execution.submit_message',
  'execution.end_conversation',
  'execution.retry_last_turn',
]);

// 'kb:' = Knowledge Base 문서 처리 진행 채널 (kb:${documentId})
// 'background:run:' = Background 본문 실행 run-level 이벤트 채널
const VALID_CHANNEL_PREFIXES = [
  'execution:',
  'workflow:',
  'notifications:',
  'kb:',
  'background:run:',
];

function isValidChannel(channel: unknown): channel is string {
  return (
    typeof channel === 'string' &&
    VALID_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix))
  );
}

/**
 * `subscribed` ack 의 payload. 실패면 평문 `error` 에 더해 구조화 `code` 를 싣는다. e2e 헬퍼
 * (`test/helpers/ws.ts`)도 이 타입으로 응답을 받는다.
 */
export interface SubscribedAckData {
  success: boolean;
  channel?: string;
  error?: string;
  code?: WsErrorCodeValue;
}

/** `subscribe` 핸들러가 돌려주는 `subscribed` 응답. */
type SubscribedAckResponse = { event: 'subscribed'; data: SubscribedAckData };

/**
 * `subscribed` 실패 응답을 만든다. 요청한 `channel` 이 문자열이면 형식이 틀렸거나 빈 문자열이어도 그대로
 * 싣고, 문자열이 아니면 뺀다. 클라이언트는 이 값으로 같은 소켓의 여러 구독 중 어느 것이 실패했는지
 * 가린다([WebSocket 메시지 「구독 인가」](CLE-API-WS-MSG#44-구독-인가)).
 */
function subscribeRejected(
  requested: unknown,
  error: string,
  code: WsErrorCodeValue,
): SubscribedAckResponse {
  return {
    event: 'subscribed',
    data: {
      success: false,
      error,
      code,
      ...(typeof requested === 'string' ? { channel: requested } : {}),
    },
  };
}

/** 연결당 구독 한도 초과 거부. 한도 검사 세 곳이 같은 응답을 쓴다. */
function subscriptionLimitRejected(requested: unknown): SubscribedAckResponse {
  return subscribeRejected(
    requested,
    `Maximum subscriptions (${MAX_SUBSCRIPTIONS_PER_CONNECTION}) reached`,
    WsErrorCode.SUBSCRIPTION_LIMIT_EXCEEDED,
  );
}

/**
 * 인증된 WS 소켓. `handleConnection` 이 JWT 검증 성공 시
 * `userId`/`workspaceId` 를 enrich 한다(실패 시 즉시 disconnect). 명령·구독
 * 핸들러는 이 단언으로 식별자에 접근하며, 핸들러별 인라인 `Socket & {...}`
 * 단언을 단일 alias 로 통합한다.
 *
 * 주의: 인가 DTO 인 `ChannelAuthorizerContext`(channel-authorizer.ts)와 필드
 * 교집합(workspaceId/userId)이 있으나 역할이 다르다 — 본 타입은 socket 형태
 * 단언, 후자는 authorizer 입력 DTO. 혼용 금지.
 */
type AuthenticatedSocket = Socket & {
  userId?: string;
  workspaceId?: string;
};

// CLE-API-WS-EVENTS-COMMANDS — 명령 핸들러(submitForm·clickButton·submitMessage·
// endConversation·retryLastTurn)의 반복 인증/소유권 거부 메시지 상수.
// 값은 명문 wire 문자열 — 변경 금지(테스트가 정확한 값을 검증).
// subscribe(§3.3) 경로는 채널 인가(channelAuthorizers)가 담당하는 별개 계약이라
// 본 상수를 공유하지 않고 자체 리터럴을 유지한다(경로 간 커플링 차단).
const MSG_NOT_AUTHENTICATED = 'Not authenticated';
const MSG_NOT_AUTHORIZED_EXECUTION = 'Not authorized for this execution';
/** `retry_last_turn` 이 내부 오류로 실패했을 때의 문구. 오류 내용은 서버 로그에만 남긴다. */
const MSG_RETRY_FAILED = 'Retry failed';

/** 재개 명령과 마지막 턴 재시도에 필요한 최소 역할(CLE-ACCT-WS-MEMBER 「권한 매트릭스」). REST `/continue` 의 `@Roles('editor')` 와 같다. */
const COMMAND_REQUIRED_ROLES: readonly WorkspaceRoleName[] = ['editor'];

// @Public() bypasses the global JwtAuthGuard for WebSocket message handlers.
// Authentication is handled manually in handleConnection() via JWT verification.
@Public()
// §7.1 — 모든 @SubscribeMessage 핸들러에 socket 당 60 msg/min rate-limit 적용.
// 초과 시 WsException(RATE_LIMITED) → 클라이언트 `exception` 이벤트.
@UseGuards(WsRateLimitGuard)
@WebSocketGateway({
  // W-1: HTTP CORS 와 동일 allowlist 적용 (단일 helper). dev/test 에서
  // CORS_ORIGINS·FRONTEND_URL 미설정 시 wildcard 로 fallback.
  cors: { origin: corsOriginCallback, credentials: true },
  namespace: '/ws',
  // CLE-API-WS-CONN §2.1 — 전송은 websocket 하나다. polling 은 요청마다 같은 서버
  // 인스턴스에 닿아야 하는데(sticky session) 여러 인스턴스 배포에 그 설정이 없다.
  transports: ['websocket'],
})
export class WebsocketGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(WebsocketGateway.name);

  /** Maps socket.id -> set of channels */
  private subscriptions = new Map<string, Set<string>>();

  /**
   * CLE-API-WS-MSG 「구독 인가」 — 채널 prefix 별 인가 전략은 각 도메인 모듈이 `CHANNEL_AUTHORIZER` 로
   * 등록한 `ChannelAuthorizer[]` 를 주입받는다. `handleSubscribe` 가 첫 매칭 authorizer 의
   * `authorize` 만 호출(OCP — 신규 채널 = 해당 모듈 provider 1개, gateway 무수정). prefix 는
   * 상호 배타라 주입 순서 무관. `execution:`/`workflow:`/`kb:`/`background:run:` 는 도메인 모듈,
   * `notifications:` 는 WS-local provider.
   */
  constructor(
    private readonly jwtService: JwtService,
    // CLE-API-WS-MSG 「구독 인가」 — engine/retry/executions 는 **inbound command**(continueX·retryLastTurn·
    // snapshot 의 verifyOwnership) 전용으로 유지. authorizer 가 아니라 M-7 역전 대상 아님.
    @Inject(forwardRef(() => ExecutionEngineService))
    private readonly executionEngineService: ExecutionEngineService,
    @Inject(forwardRef(() => RetryTurnService))
    private readonly retryTurnService: RetryTurnService,
    @Inject(forwardRef(() => ExecutionsService))
    private readonly executionsService: ExecutionsService,
    // CLE-API-WS-MSG 「구독 인가」 — 채널 authorizer 배열 주입(옛 workflows/kb/background-runs 서비스
    // forwardRef + 인라인 배열 제거). 각 도메인 모듈이 CHANNEL_AUTHORIZER multi-provider 로 등록.
    @Inject(CHANNEL_AUTHORIZER)
    private readonly channelAuthorizers: ChannelAuthorizer[],
    // §7.1 — WS 명령 rate-limit(socket 당 60/min) 카운터. Guard 가 소비, 본 gateway 가
    // handleDisconnect 에서 release. onAny UNKNOWN_TYPE 검출과 함께 §7.1 하드닝을 구성.
    private readonly wsRateLimiter: WsRateLimiterService,
    // CLE-API-WS-MSG §4.6 — 채널 발행을 다른 서버 인스턴스의 구독 소켓에도 전달하는
    // Socket.IO Redis adapter. Redis 미설정이면 메모리 adapter 그대로다.
    private readonly wsRedisAdapter: WsRedisAdapterProvider,
    // CLE-API-WS-EVENTS-COMMANDS 「역할」 — 명령마다 지금 역할을 읽는다(`WorkspacesModule` 은 전역 모듈이다).
    private readonly workspacesService: WorkspacesService,
  ) {}

  /**
   * CLE-API-WS-MSG §4.6 — 게이트웨이 namespace(`/ws`)가 만들어진 직후 Redis adapter 를 건다.
   * `server.adapter()` 는 이미 만든 namespace 의 adapter 를 다시 만들므로 연결을 받기 전인
   * 이 시점에 건다. Nest 는 namespace 게이트웨이에 `Namespace` 를 넘긴다.
   */
  afterInit(nsp: Namespace): void {
    const adapter = this.wsRedisAdapter.createAdapter();
    if (adapter) nsp.server.adapter(adapter);
  }

  /**
   * 만료 **사전 통지** lead time. spec §1.2 가 60초로 고정한다 — 클라이언트가 REST 재발급 →
   * `auth.token` 교체 → 명시적 재연결을 마치기에 넉넉하면서(수백 ms 규모) 유효 창을 크게
   * 깎지 않는 값이다(900초의 약 6.7%). **관측 가능한 계약이라 구현 자유도가 아니다** —
   * 구현 자유도로 두면 클라이언트가 최악값을 가정하게 된다.
   */
  private static readonly TOKEN_EXPIRY_LEAD_MS = 60_000;

  /**
   * 소켓별 만료 타이머 **쌍** (사전 통지 · 강제 종료).
   *
   * 둘은 `armExpiryTimers` 에서 항상 함께 만들어지고 `clearExpiryTimers` 에서 항상 함께
   * 해제되므로 **optional 이 아니다** — `?` 로 두면 있을 수 없는 상태(한쪽만 존재)를 타입이
   * 허용하고, 소비처가 그 분기를 방어하느라 죽은 코드를 들고 있게 된다.
   *
   * 해제 누락은 소켓당 타이머 누수이고, 이미 끊긴 소켓에 emit/disconnect 를 거는 것이다.
   */
  private readonly expiryTimers = new Map<
    string,
    { notice: NodeJS.Timeout; cutoff: NodeJS.Timeout }
  >();

  /**
   * 소켓 수명을 토큰 수명에 종속시킨다 (§1.2, Rationale `R-ws-socket-lifetime-binds-token`).
   *
   * 종전에는 핸드셰이크 이후 토큰을 **한 번도 재검증하지 않아** 900초짜리 토큰으로 연결된
   * 소켓이 만료 뒤에도 무기한 인가된 채 이벤트를 받았다. §1.2 의 복구 서술(`connect_error`
   * → REST refresh → 재연결)은 **새 연결 시도에서만** 발화해 살아있는 소켓을 다루지 않았다.
   *
   * **닫는 범위는 자연 만료뿐이다.** 명시적 revoke 는 refresh family 만 무효화하므로 이미
   * 발급된 access token 은 자연 `exp` 까지 유효하고, 그 소켓도 그때까지 산다 — spec Rationale
   * 이 명시한 카브아웃이며 여기서 넓히지 않는다.
   *
   * `exp` 가 없으면 타이머를 걸지 않는다. 그런 토큰은 핸드셰이크 검증이 이미 통과시킨
   * 것이라 이 자리에서 끊을 근거가 없다 — 만료 없는 토큰을 만료로 다루면 정책을 코드가
   * 새로 만드는 것이 된다.
   */
  private armExpiryTimers(
    client: Socket,
    expSeconds: number | undefined,
  ): void {
    // **조기 return 보다 먼저** 해제한다. `exp` 없는 토큰으로 재무장하면 새 타이머는 안
    // 걸리지만 옛 쌍은 남아야 할 이유가 없다 — 해제를 return 뒤에 두면 그 조합에서만
    // 누수가 살아남는다(리뷰 1R W3, 테스트로 관측했다).
    this.clearExpiryTimers(client.id);

    if (typeof expSeconds !== 'number' || !Number.isFinite(expSeconds)) return;

    const expiresAtMs = expSeconds * 1000;
    const untilCutoff = expiresAtMs - Date.now();
    const expiresAt = new Date(expiresAtMs).toISOString();

    // 남은 시간이 lead time 보다 짧으면 **즉시** 통지한다. 건너뛰면 그 소켓만 사전 통지
    // 없이 끊겨, 짧은 토큰일수록 계약이 조용히 사라진다.
    //
    // `Math.max(0, …)` 는 **의도적으로 중복 방어**다 — Node 는 음수 지연을 1ms 로 강제하므로
    // 이 clamp 를 빼도 동작이 같고 실제로 뮤테이션에서 살아남았다(M3). 그래도 남기는 이유는
    // 그 강제가 런타임 구현 세부이지 이 코드가 표현하려는 계약이 아니기 때문이다 —
    // "음수면 즉시" 를 읽는 사람이 Node 문서를 찾아가지 않아도 되게 한다.
    const untilNotice = Math.max(
      0,
      untilCutoff - WebsocketGateway.TOKEN_EXPIRY_LEAD_MS,
    );

    const notice = setTimeout(() => {
      const payload: AuthTokenExpiredPayload = {
        message: MSG_AUTH_TOKEN_EXPIRING,
        expiresAt,
      };
      client.emit(AuthEventType.AUTH_TOKEN_EXPIRED, payload);
    }, untilNotice);

    // `Math.max(0, …)` — 위 `untilNotice` 와 **같은 이유**의 중복 방어다. 이미 만료된
    // 토큰(음수 창)으로 재연결하면 여기가 음수가 되고, Node 는 그것을 1ms 로 강제하지만
    // 그 강제는 런타임 구현 세부이지 이 코드가 표현하려는 계약이 아니다.
    const cutoff = setTimeout(
      () => {
        this.logger.log(`Token expired, disconnecting: ${client.id}`);
        client.disconnect();
      },
      Math.max(0, untilCutoff),
    );

    // 셧다운을 붙잡지 않는다 — 이 타이머들이 event loop 를 살려 두면 프로세스 종료가
    // 최대 토큰 수명만큼 늦어진다. 소켓 정리는 `handleDisconnect` 가 이미 담당한다.
    notice.unref();
    cutoff.unref();

    this.expiryTimers.set(client.id, { notice, cutoff });
  }

  /**
   * 한 소켓의 만료 타이머 **쌍**을 해제하고 맵에서 지운다. 무장(`armExpiryTimers`) 과
   * 해제(`handleDisconnect`) 두 자리가 같은 절차를 쓰도록 한 곳에 모은다 — 따로 두면
   * 한쪽만 고쳐져 갈린다.
   */
  private clearExpiryTimers(clientId: string): void {
    const timers = this.expiryTimers.get(clientId);
    if (!timers) return;
    clearTimeout(timers.notice);
    clearTimeout(timers.cutoff);
    this.expiryTimers.delete(clientId);
  }

  handleConnection(client: Socket): void {
    try {
      const token =
        (client.handshake.query['token'] as string) ||
        (client.handshake.auth?.token as string);

      if (!token) {
        this.logger.warn(
          `Connection rejected: no token provided (${client.id})`,
        );
        client.emit('error', { message: 'Authentication required' });
        client.disconnect();
        return;
      }

      // 활성 워크스페이스 클레임은 activeWorkspaceId(결정2 = B). 전환기 dual-read 로
      // legacy workspaceId 도 수용한다 — 본 게이트웨이는 HTTP 전략과 별개로 raw decode 하므로
      // 여기서도 명시적으로 dual-read 한다.
      const payload: {
        sub: string;
        activeWorkspaceId?: string;
        workspaceId?: string;
        // JWT 표준 만료 클레임(초). §1.2 의 소켓 타이머가 이 값을 쓴다.
        exp?: number;
      } = this.jwtService.verify(token);
      const enrichedClient = client as AuthenticatedSocket;
      enrichedClient.userId = payload.sub;
      enrichedClient.workspaceId =
        payload.activeWorkspaceId ?? payload.workspaceId;

      // §1.2 — 소켓 수명을 토큰 수명에 종속시킨다.
      this.armExpiryTimers(client, payload.exp);

      this.subscriptions.set(client.id, new Set());

      // §7.1 UNKNOWN_TYPE — Socket.IO 는 미등록 이벤트를 silent drop 하므로, onAny 로
      // 잡아 전용 코드를 `error` 이벤트로 알린다. 등록된 핸들러 이벤트(KNOWN_WS_EVENTS)는
      // guard 파이프라인이 rate-limit 을 처리하므로 여기서 무시한다.
      client.onAny((event: string) => {
        if (KNOWN_WS_EVENTS.has(event)) return;
        // 미등록 이벤트도 rate-limit 예산을 소비한다 — onAny 는 @UseGuards 파이프라인
        // **밖**이라 별도 카운트하지 않으면 미등록 이벤트 flood 로 60/min 제한을 우회하고
        // error emit 을 증폭할 수 있다(§7.1 하드닝의 구멍). 초과분은 조용히 drop.
        if (!this.wsRateLimiter.consume(client.id)) return;
        client.emit('error', {
          code: WsErrorCode.UNKNOWN_TYPE,
          message: `Unknown message type: ${event}`,
        });
      });

      this.logger.log(`Client connected: ${client.id} (user: ${payload.sub})`);
    } catch {
      this.logger.warn(`Connection rejected: invalid token (${client.id})`);
      client.emit('error', { message: 'Invalid token' });
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket): void {
    const channels = this.subscriptions.get(client.id);
    if (channels) {
      // M-3 — disconnect 경로의 leave 는 socket.io 가 disconnect 시 모든 room 을
      // auto-leave 하므로 방어적·redundant 다. best-effort 로 fire-and-forget(void)
      // 유지 — 소켓이 이미 끊기는 중이라 await 실익이 없다(명시 leave await 는
      // 사용자 개시 unsubscribe 경로에서 수행한다).
      for (const channel of channels) {
        void client.leave(channel);
      }
    }
    this.subscriptions.delete(client.id);
    // §7.1 — rate-limit 카운터 정리(누수 방지).
    this.wsRateLimiter.release(client.id);
    // §1.2 — 만료 타이머 **둘 다** 해제. 하나만 지우면 나머지가 이미 끊긴 소켓에 emit 하거나
    // disconnect 를 걸고, 소켓당 타이머가 남는다.
    this.clearExpiryTimers(client.id);
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('subscribe')
  async handleSubscribe(
    @MessageBody() data: { channel: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{
    event: string;
    // §3.3/§3.4/§7.1 — 실패 시 평문 `error` 문자열에 더해 구조화 `code` 를 additive 로
    // 동봉한다(기존 클라이언트는 error 로 계속 동작, 신규는 code 로 분기). 실패 응답에도
    // 요청한 `channel` 을 싣는다(`subscribeRejected`).
    data: SubscribedAckData;
  }> {
    // 본문은 검증 파이프를 지나지 않는다(인라인 타입). 문자열이 아닌 값도 올 수 있다.
    const channel: unknown = (data as { channel?: unknown } | null)?.channel;

    // `isValidChannel` 이 문자열이 아니거나 빈 값인 경우도 거른다(빈 문자열은 어느 접두에도 맞지 않는다).
    if (!isValidChannel(channel)) {
      return subscribeRejected(
        channel,
        'Invalid channel',
        WsErrorCode.INVALID_MESSAGE,
      );
    }

    const clientSubs = this.subscriptions.get(client.id);
    if (!clientSubs) {
      return subscribeRejected(
        channel,
        'Not authenticated',
        WsErrorCode.UNAUTHENTICATED,
      );
    }

    if (clientSubs.size >= MAX_SUBSCRIPTIONS_PER_CONNECTION) {
      return subscriptionLimitRejected(channel);
    }

    // W-13: 채널별 인가는 strategy 맵을 lookup — 새 채널 추가 시 본 함수
    // 본문을 건드리지 않고 channelAuthorizers 만 확장하면 된다 (OCP).
    const enriched = client as AuthenticatedSocket;
    const workspaceId = enriched.workspaceId ?? '';
    const userId = enriched.userId ?? '';
    const authorizer = this.channelAuthorizers.find((a) => a.matches(channel));
    // CLE-API-WS-MSG 「구독 인가」 (fail-closed): `isValidChannel` 을 통과한 채널은 매칭 authorizer 가
    // 반드시 있어야 한다. 현재 VALID_CHANNEL_PREFIXES 의 모든 prefix 에 authorizer 가
    // 존재하므로 정상 경로에서는 도달 불가하나, 새 prefix 만 추가하고 authorizer 등록을
    // 누락하면 인가 없이 join 되는 구멍이 생긴다 — 기본 거부로 봉인.
    if (!authorizer) {
      return subscribeRejected(
        channel,
        'Not authorized for this channel',
        WsErrorCode.FORBIDDEN,
      );
    }
    // workspace 가 가입되지 않은 소켓이 인가 대상 채널을 구독하려 시도하면
    // 즉시 거부 — handleConnection 이 인증 실패 시 disconnect 하므로 정상
    // 경로에서 도달 불가하지만 의도를 코드로 명시 (side-effect W#2 보강).
    // (notifications: 는 user 단위지만, 인증된 소켓은 JWT 에 workspaceId 를
    // 함께 담으므로 본 가드는 정상 경로를 막지 않는다. userId 검증은 authorizer.)
    if (!workspaceId) {
      return subscribeRejected(
        channel,
        'Not authenticated',
        WsErrorCode.UNAUTHENTICATED,
      );
    }
    const rejection = await authorizer.authorize(channel, {
      workspaceId,
      userId,
    });
    if (rejection) {
      return subscribeRejected(channel, rejection.error, WsErrorCode.FORBIDDEN);
    }

    // 원자 블록: authorize() await 이후의 한도 재검사와 Set add 를 한 동기 구간 안에 묶는다. 이 사이에
    // await 가 없어서 다른 subscribe 핸들러가 끼어들지 못한다. 동시 구독은 앞선 await(authorize) 에서만
    // 겹치고, 먼저 깨어난 핸들러가 add 한 결과를 뒤의 핸들러가 이 재검사에서 본다.
    // Detect first-time subscription so we only send the snapshot once. A
    // re-subscribe (e.g. after the hook re-binds without actually
    // disconnecting) must not re-emit — the client's store would merge
    // a second snapshot and double-append terminal rows.
    const isNewSubscription = !clientSubs.has(channel);
    if (
      isNewSubscription &&
      clientSubs.size >= MAX_SUBSCRIPTIONS_PER_CONNECTION
    ) {
      return subscriptionLimitRejected(channel);
    }
    clientSubs.add(channel);
    if (clientSubs.size > MAX_SUBSCRIPTIONS_PER_CONNECTION) {
      // tentative-add 사후 가드. 지금 코드로는 도달하지 못한다. clientSubs 에 더하는 곳은 위 add 하나뿐이고,
      // 바로 앞 재검사와 add 사이에 await 가 없다. 새 채널이면 재검사가 size < 한도를 보장해 add 뒤에도
      // size <= 한도이고, 이미 있는 채널이면 add 가 size 를 바꾸지 않는다. 재검사와 add 사이에 await 를
      // 넣는 리팩토링이 생기면 그때 이 가드가 한도를 지킨다. 그래서 지우지 않는다.
      clientSubs.delete(channel);
      return subscriptionLimitRejected(channel);
    }
    // M-3 (06 concurrency) — join 을 await 하고 실패 시 tentative-add 를 롤백한다.
    // 메모리 adapter 와 지금 쓰는 Redis adapter(CLE-API-WS-MSG §4.6) 모두 join 이 로컬
    // 동기라 무영향이다. Redis adapter 는 room 마다 SUBSCRIBE 하지 않고 접두 패턴 하나로
    // 모든 패킷을 받는다. join 이 비동기인 adapter(sharded 등)로 바꾸면 실패 시 clientSubs 와
    // 실제 room 멤버십이 어긋날 수 있어(구독했다고 응답했으나 이벤트 미수신) 선제 방어로 둔다.
    try {
      await client.join(channel);
    } catch (err) {
      clientSubs.delete(channel);
      this.logger.warn(
        `Client ${client.id} join(${channel}) 실패 — 구독 롤백: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return subscribeRejected(
        channel,
        'Subscription failed — please retry',
        WsErrorCode.INTERNAL_ERROR,
      );
    }
    this.logger.debug(`Client ${client.id} subscribed to ${channel}`);

    // Send a one-shot snapshot to the subscribing client only. This replaces
    // the old REST `GET /executions/:id` polling loop: timeline and detail
    // state is now fully hydrated from WS events (snapshot + incremental).
    //
    // CRIT — IDOR 차단: snapshot 발행 전 workspace 소유 검증. `findById` 는
    // workspace 필터를 적용하지 않으므로 channel 만 추측한 사용자가 타
    // workspace Execution 의 nodeExecutions 스냅샷을 받을 수 있었다. REST
    // endpoint 의 `verifyOwnership` 와 동일 정책으로 정렬.
    if (isNewSubscription && channel.startsWith('execution:')) {
      const executionId = channel.slice('execution:'.length);
      // 함수 스코프의 `workspaceId`(상단에서 이미
      // `enriched.workspaceId ?? ''` 로 산출)를 재사용. 중복 단언 제거.
      void this.emitExecutionSnapshot(client, executionId, workspaceId);
    }

    return {
      event: 'subscribed',
      data: { success: true, channel },
    };
  }

  private async emitExecutionSnapshot(
    client: Socket,
    executionId: string,
    userWorkspaceId: string,
  ): Promise<void> {
    try {
      // CRIT — IDOR 차단: workspace 소유 검증 후에만 snapshot 발행.
      // `verifyOwnership` 은 NotFound 로 통일 — Forbidden 으로 응답하면
      // attacker 가 executionId 존재 여부를 추론할 수 있다.
      // CLE-API-WS-MSG 「구독 인가」 — 구독 경로의 IDOR 이중 방어. 명령 핸들러용
      // `verifyExecutionOwnership` helper(boolean)와 의도적으로 분리한다: 여기서는
      // 실패를 ack 가 아니라 snapshot skip(아래 catch)으로 흡수하기 때문.
      await this.executionsService.verifyOwnership(
        executionId,
        userWorkspaceId,
      );
      const snapshot = await this.executionsService.findById(executionId);
      client.emit(ExecutionEventType.EXECUTION_SNAPSHOT, {
        executionId,
        execution: snapshot,
        timestamp: new Date().toISOString(),
      });
    } catch (err: unknown) {
      // Missing/forbidden executions just skip the snapshot — the client
      // will treat the absent event the same as "no prior state".
      this.logger.debug(
        `Skipped snapshot for ${executionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @SubscribeMessage('unsubscribe')
  async handleUnsubscribe(
    @MessageBody() data: { channel: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{ event: string; data: { success: boolean; channel: string } }> {
    const { channel } = data;
    const clientSubs = this.subscriptions.get(client.id);

    if (clientSubs) {
      clientSubs.delete(channel);
    }
    // M-3 — leave 도 await (best-effort). clientSubs 는 이미 정리했으므로 leave
    // 실패는 warn 만; unsubscribe 는 성공으로 응답한다(멤버십은 disconnect 시 정리).
    try {
      await client.leave(channel);
    } catch (err) {
      this.logger.warn(
        `Client ${client.id} leave(${channel}) 실패 (best-effort): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    this.logger.debug(`Client ${client.id} unsubscribed from ${channel}`);

    return {
      event: 'unsubscribed',
      data: { success: true, channel },
    };
  }

  @SubscribeMessage('ping')
  handlePing(): { event: string; data: { timestamp: number } } {
    return {
      event: 'pong',
      data: { timestamp: Date.now() },
    };
  }

  /**
   * CLE-API-WS-EVENTS-COMMANDS — 명령 핸들러 5종 전용(submitForm·clickButton·submitMessage·
   * endConversation·retryLastTurn) 인증 컨텍스트 추출. `handleConnection` 이
   * enrich 한 `userId` 가 없으면(미인증 소켓) null 을 반환하고, 호출 핸들러가
   * 자신의 ack shape 으로 거부 ack 를 조립한다. `workspaceId` 는 인증 JWT 에 함께
   * 담기지만 누락 시 ''(`verifyOwnership` 가 소유 불일치로 처리 — NotFound 통일)로
   * 정규화한다.
   *
   * 본 helper 는 ack payload 를 만들지 않는다 — §7.2(§4.2) 의 ack wire shape 분리
   * (continuation 4종 flat `error: string` vs retry_last_turn nested
   * `error:{code,message}`)는 각 핸들러가 소유해야 보존된다.
   *
   * subscribe 경로에는 적용하지 않는다 — 채널 인가는 `channelAuthorizers`(OCP, 02
   * M-7)가 담당하며, 본 helper 도입은 그 구조를 우회하게 된다.
   */
  private getCommandAuthContext(
    client: Socket,
  ): { userId: string; workspaceId: string } | null {
    const enriched = client as AuthenticatedSocket;
    if (!enriched.userId) {
      return null;
    }
    return { userId: enriched.userId, workspaceId: enriched.workspaceId ?? '' };
  }

  /**
   * CLE-API-WS-EVENTS-COMMANDS 「역할」 — 명령 핸들러 공통: 편집자 이상인지 판정한다. 거부면 본문을, 통과면 `null` 을 준다.
   *
   * 역할은 명령마다 DB 에서 읽는다. 소켓은 연결할 때의 토큰 클레임만 들고 있어서, 연결할 때 읽어 두면 그 뒤 뷰어로 내려가거나
   * 제거된 멤버가 계속 응답할 수 있다. 판정은 HTTP 의 `RolesGuard` 와 같은 함수가 한다. 핸들러에 `@Roles()` 를 붙이면 안 된다 —
   * 소켓 요청에는 `request.user` 가 없어 가드가 모든 요청을 거부한다(CLE-API-WS §1).
   *
   * 조회가 실패하면 그대로 던진다. 호출부는 자기 ack 모양의 내부 오류로 거부한다(통과시키지 않는다).
   */
  private async findCommandRoleRejection(auth: {
    userId: string;
    workspaceId: string;
  }): Promise<WorkspaceRoleRejection | null> {
    // 워크스페이스를 모르는 소켓('')은 어느 워크스페이스의 멤버도 아니다. uuid 컬럼에 '' 을 조회하지 않는다.
    const role = auth.workspaceId
      ? await this.workspacesService.getMemberRole(
          auth.workspaceId,
          auth.userId,
        )
      : null;
    return workspaceRoleRejection(role, COMMAND_REQUIRED_ROLES);
  }

  /**
   * 재개 명령 4종의 역할 거부 ack(평면 모양). 통과면 `null` 이다. `retry_last_turn` 은 중첩 모양이라 `buildRetryRoleRejectionAck` 가 만든다.
   */
  private async buildContinuationRoleRejectionAck(
    event: string,
    auth: { userId: string; workspaceId: string },
    fallbackMessage: string,
  ): Promise<{
    event: string;
    data: { success: false; error: string; errorCode?: string };
  } | null> {
    try {
      const rejection = await this.findCommandRoleRejection(auth);
      return (
        rejection && {
          event,
          data: {
            success: false,
            error: rejection.message,
            errorCode: rejection.code,
          },
        }
      );
    } catch (err: unknown) {
      return this.buildContinuationErrorAck(event, err, fallbackMessage);
    }
  }

  /** `retry_last_turn` 의 역할 거부 ack(중첩 모양). 통과면 `null`, 역할 조회가 실패하면 내부 오류로 거부한다. */
  private async buildRetryRoleRejectionAck(
    event: string,
    auth: { userId: string; workspaceId: string },
    target: { executionId: string; nodeExecutionId: string },
  ): Promise<{
    event: string;
    data: {
      success: false;
      executionId: string;
      nodeExecutionId: string;
      resumed: false;
      error: { code: string; message: string };
    };
  } | null> {
    let error: { code: string; message: string } | null;
    try {
      error = await this.findCommandRoleRejection(auth);
    } catch (err: unknown) {
      this.logger.warn(
        `[${event}] role lookup failed: ${
          err instanceof Error ? (err.stack ?? err.message) : String(err)
        }`,
      );
      error = { code: WsErrorCode.INTERNAL_ERROR, message: MSG_RETRY_FAILED };
    }
    return (
      error && {
        event,
        data: {
          success: false,
          executionId: target.executionId,
          nodeExecutionId: target.nodeExecutionId,
          resumed: false,
          error: { code: error.code, message: error.message },
        },
      }
    );
  }

  /**
   * CLE-API-WS-EVENTS-COMMANDS — 명령 핸들러 공통: execution 의 workspace 소유 검증.
   * `verifyOwnership` 은 NotFound 로 통일(Forbidden 금지 — executionId 존재 추론
   * 차단, §7.1 IDOR 정책·sibling handler 일치). 소유 불일치·부재·DB 오류는 모두
   * false 로 환원한다.
   *
   * 판단(boolean)만 담당하고 ack 는 만들지 않는다 — 호출 핸들러가 자신의 shape 으로
   * 조립한다: continuation 4종은 flat `{success:false, error:
   * MSG_NOT_AUTHORIZED_EXECUTION}`, retry_last_turn 은 nested `{success:false,
   * resumed:false, error:{code:NOT_FOUND, message:'Execution not found'}}`(의도된
   * 분리, §4.2).
   */
  private async verifyExecutionOwnership(
    executionId: string,
    workspaceId: string,
  ): Promise<boolean> {
    try {
      await this.executionsService.verifyOwnership(executionId, workspaceId);
      return true;
    } catch {
      return false;
    }
  }

  @SubscribeMessage('execution.submit_form')
  async handleSubmitForm(
    @MessageBody() data: { executionId: string; formData: unknown },
    @ConnectedSocket() client: Socket,
  ): Promise<{
    event: string;
    data: {
      success: boolean;
      executionId?: string;
      resumed?: boolean;
      queued?: boolean;
      error?: string;
      errorCode?: string;
    };
  }> {
    // CLE-API-WS-EVENTS-COMMANDS — 인증 · 역할 · IDOR(소유권) 가드 공통 helper. 거부 ack 는 본
    // 핸들러의 flat shape(§7.2)으로 직접 조립한다.
    const auth = this.getCommandAuthContext(client);
    if (!auth) {
      return {
        event: 'execution.form_submitted',
        data: { success: false, error: MSG_NOT_AUTHENTICATED },
      };
    }
    const roleRejection = await this.buildContinuationRoleRejectionAck(
      'execution.form_submitted',
      auth,
      'Form submission failed',
    );
    if (roleRejection) return roleRejection;
    if (
      !(await this.verifyExecutionOwnership(data.executionId, auth.workspaceId))
    ) {
      return {
        event: 'execution.form_submitted',
        data: { success: false, error: MSG_NOT_AUTHORIZED_EXECUTION },
      };
    }

    try {
      // Phase 2.5 — publish 가 BullMQ enqueue 반환 (queued + jobId). spec §7.4
      // 라우팅 원칙상 정상 enqueue 시 queued=true. queued=false 이면 enqueue
      // 실패 — success: false ack 로 client 재시도 유도.
      const result = await this.executionEngineService.continueExecution(
        data.executionId,
        data.formData,
      );
      if (!result.queued) {
        return {
          event: 'execution.form_submitted',
          data: {
            success: false,
            error: 'Continuation could not be queued. Please try again.',
          },
        };
      }
      return {
        event: 'execution.form_submitted',
        data: {
          success: true,
          executionId: data.executionId,
          resumed: true,
          queued: result.queued,
        },
      };
    } catch (err: unknown) {
      return this.buildContinuationErrorAck(
        'execution.form_submitted',
        err,
        'Form submission failed',
      );
    }
  }

  @SubscribeMessage('execution.click_button')
  async handleClickButton(
    @MessageBody()
    data: { executionId: string; nodeId?: string; buttonId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{
    event: string;
    data: {
      success: boolean;
      executionId?: string;
      buttonId?: string;
      resumed?: boolean;
      queued?: boolean;
      error?: string;
      errorCode?: string;
    };
  }> {
    // CLE-API-WS-EVENTS-COMMANDS — 인증 · 역할 · IDOR(소유권) 가드 공통 helper (flat ack §7.2).
    const auth = this.getCommandAuthContext(client);
    if (!auth) {
      return {
        event: 'execution.click_button.ack',
        data: { success: false, error: MSG_NOT_AUTHENTICATED },
      };
    }
    const roleRejection = await this.buildContinuationRoleRejectionAck(
      'execution.click_button.ack',
      auth,
      'Button click failed',
    );
    if (roleRejection) return roleRejection;
    if (
      !(await this.verifyExecutionOwnership(data.executionId, auth.workspaceId))
    ) {
      return {
        event: 'execution.click_button.ack',
        data: { success: false, error: MSG_NOT_AUTHORIZED_EXECUTION },
      };
    }

    try {
      // F-6 — 클라이언트가 nodeId 를 실으면 publisher 가 실제 대기 노드와 대조한다
      // (§7.5.1 nodeId 불일치, EIA `/interact` 와 대칭). 미제공 시 undefined → 검사 skip.
      const result = await this.executionEngineService.continueButtonClick(
        data.executionId,
        data.buttonId,
        data.nodeId,
      );
      if (!result.queued) {
        return {
          event: 'execution.click_button.ack',
          data: {
            success: false,
            error: 'Continuation could not be queued. Please try again.',
          },
        };
      }
      return {
        event: 'execution.click_button.ack',
        data: {
          success: true,
          executionId: data.executionId,
          buttonId: data.buttonId,
          resumed: true,
          queued: result.queued,
        },
      };
    } catch (err: unknown) {
      return this.buildContinuationErrorAck(
        'execution.click_button.ack',
        err,
        'Button click failed',
      );
    }
  }

  @SubscribeMessage('execution.submit_message')
  async handleSubmitMessage(
    @MessageBody()
    data: { executionId: string; nodeId: string; message: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{
    event: string;
    data: {
      success: boolean;
      executionId?: string;
      resumed?: boolean;
      queued?: boolean;
      error?: string;
      errorCode?: string;
    };
  }> {
    // CLE-API-WS-EVENTS-COMMANDS — 인증 · 역할 · IDOR(소유권) 가드 공통 helper (flat ack §7.2).
    // (subscription 체크는 첫 단계 방어, 실제 권한 검증은 역할 판정과 verifyOwnership 가 담당.)
    const auth = this.getCommandAuthContext(client);
    if (!auth) {
      return {
        event: 'execution.submit_message.ack',
        data: { success: false, error: MSG_NOT_AUTHENTICATED },
      };
    }
    const roleRejection = await this.buildContinuationRoleRejectionAck(
      'execution.submit_message.ack',
      auth,
      'Message submission failed',
    );
    if (roleRejection) return roleRejection;
    if (
      !(await this.verifyExecutionOwnership(data.executionId, auth.workspaceId))
    ) {
      return {
        event: 'execution.submit_message.ack',
        data: { success: false, error: MSG_NOT_AUTHORIZED_EXECUTION },
      };
    }

    try {
      // F-6 — nodeId 제공 시 publisher 가 대기 노드와 대조 (§7.5.1).
      const result = await this.executionEngineService.continueAiConversation(
        data.executionId,
        data.message,
        data.nodeId,
      );
      if (!result.queued) {
        return {
          event: 'execution.submit_message.ack',
          data: {
            success: false,
            error: 'Continuation could not be queued. Please try again.',
          },
        };
      }
      return {
        event: 'execution.submit_message.ack',
        data: {
          success: true,
          executionId: data.executionId,
          resumed: true,
          queued: result.queued,
        },
      };
    } catch (err: unknown) {
      return this.buildContinuationErrorAck(
        'execution.submit_message.ack',
        err,
        'Message submission failed',
      );
    }
  }

  @SubscribeMessage('execution.end_conversation')
  async handleEndConversation(
    @MessageBody() data: { executionId: string; nodeId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{
    event: string;
    data: {
      success: boolean;
      executionId?: string;
      resumed?: boolean;
      queued?: boolean;
      error?: string;
      errorCode?: string;
    };
  }> {
    // CLE-API-WS-EVENTS-COMMANDS — 인증 · 역할 · IDOR(소유권) 가드 공통 helper (flat ack §7.2).
    const auth = this.getCommandAuthContext(client);
    if (!auth) {
      return {
        event: 'execution.end_conversation.ack',
        data: { success: false, error: MSG_NOT_AUTHENTICATED },
      };
    }
    const roleRejection = await this.buildContinuationRoleRejectionAck(
      'execution.end_conversation.ack',
      auth,
      'End conversation failed',
    );
    if (roleRejection) return roleRejection;
    if (
      !(await this.verifyExecutionOwnership(data.executionId, auth.workspaceId))
    ) {
      return {
        event: 'execution.end_conversation.ack',
        data: { success: false, error: MSG_NOT_AUTHORIZED_EXECUTION },
      };
    }

    try {
      // F-6 — nodeId 제공 시 publisher 가 대기 노드와 대조 (§7.5.1).
      const result = await this.executionEngineService.endAiConversation(
        data.executionId,
        data.nodeId,
      );
      if (!result.queued) {
        return {
          event: 'execution.end_conversation.ack',
          data: {
            success: false,
            error: 'Continuation could not be queued. Please try again.',
          },
        };
      }
      return {
        event: 'execution.end_conversation.ack',
        data: {
          success: true,
          executionId: data.executionId,
          resumed: true,
          queued: result.queued,
        },
      };
    } catch (err: unknown) {
      return this.buildContinuationErrorAck(
        'execution.end_conversation.ack',
        err,
        'End conversation failed',
      );
    }
  }

  /**
   * spec/5-system/6-websocket-protocol.md §4.2 — `execution.retry_last_turn`.
   *
   * AI Agent multi-turn 의 retryable error 종결 후, 동일 nodeId 의 새
   * NodeExecution row 를 spawn 해 마지막 LLM turn 을 재실행한다. 다른
   * continuation 명령 (대기중 row 재개) 과 달리, validate + atomic consume +
   * 새 row spawn (`retryLastTurn`) 후 `retry_last_turn` continuation job 을
   * publish 해 worker 로 handoff 한다.
   *
   * ack 형태 (spec §4.2):
   *  - 성공: `{ success: true, executionId, nodeExecutionId, resumed: true }`
   *  - 실패: nested `{ success: false, executionId, nodeExecutionId,
   *          resumed: false, error: { code, message } }`
   *    (continuation 명령의 평면 `errorCode` 와 다른 계층 — 의도된 분리).
   */
  @SubscribeMessage('execution.retry_last_turn')
  async handleRetryLastTurn(
    @MessageBody() data: { executionId: string; nodeExecutionId: string },
    @ConnectedSocket() client: Socket,
  ): Promise<{
    event: string;
    data: {
      success: boolean;
      executionId?: string;
      nodeExecutionId?: string;
      resumed?: boolean;
      error?: { code: string; message: string };
    };
  }> {
    const event = 'execution.retry_last_turn.ack';
    // CLE-API-WS-EVENTS-COMMANDS — 인증 · 역할 · IDOR(소유권) 가드 공통 helper. 거부 ack 는
    // nested shape(§4.2: { error: { code, message } })으로 만든다 — continuation 4종(flat)과
    // 의도적으로 다른 계층이다. UNAUTHENTICATED/NOT_FOUND 코드와 'Execution not found' 문구는
    // 이 핸들러가, 역할 거부 ack 는 buildRetryRoleRejectionAck 가 만든다.
    const auth = this.getCommandAuthContext(client);
    if (!auth) {
      return {
        event,
        data: {
          success: false,
          executionId: data.executionId,
          nodeExecutionId: data.nodeExecutionId,
          resumed: false,
          error: {
            code: WsErrorCode.UNAUTHENTICATED,
            message: MSG_NOT_AUTHENTICATED,
          },
        },
      };
    }

    const roleRejection = await this.buildRetryRoleRejectionAck(
      event,
      auth,
      data,
    );
    if (roleRejection) return roleRejection;

    // verifyOwnership 은 NotFound 로 통일 — Forbidden 으로 응답하면 attacker 가
    // executionId 의 존재 여부를 추론할 수 있다 (sibling handler 정책 일치, S1).
    if (
      !(await this.verifyExecutionOwnership(data.executionId, auth.workspaceId))
    ) {
      return {
        event,
        data: {
          success: false,
          executionId: data.executionId,
          nodeExecutionId: data.nodeExecutionId,
          resumed: false,
          error: {
            code: WsErrorCode.NOT_FOUND,
            message: 'Execution not found',
          },
        },
      };
    }

    // W3: spawnedNodeExecutionId 를 outer scope 에 보존해 publish 실패 시 row 마감.
    let spawnedNodeExecutionId: string | undefined;
    try {
      // 1. validate + atomic consume + spawn 새 row.
      ({ spawnedNodeExecutionId } = await this.retryTurnService.retryLastTurn(
        data.executionId,
        data.nodeExecutionId,
      ));
      // 2. spawn 된 row 로 multi-turn loop 재진입을 worker 에 handoff.
      const publishResult =
        await this.executionEngineService.publishRetryLastTurn(
          data.executionId,
          spawnedNodeExecutionId,
        );
      if (!publishResult.queued) {
        // Redis 장애 등 publish 실패 — _retryState 는 이미 소비됐으므로 재시도
        // 시 RETRY_STATE_NOT_FOUND 가 된다. client 에 실패를 알린다.
        // W3: spawn 된 RUNNING row 를 FAILED 로 마감해 zombie row 방지.
        void this.executionEngineService.markSpawnedRowFailedOnPublishError(
          spawnedNodeExecutionId,
          'queued=false',
        );
        return {
          event,
          data: {
            success: false,
            executionId: data.executionId,
            nodeExecutionId: data.nodeExecutionId,
            resumed: false,
            error: {
              code: WsErrorCode.INTERNAL_ERROR,
              message: 'Retry could not be queued. Please try again.',
            },
          },
        };
      }
      return {
        event,
        data: {
          success: true,
          executionId: data.executionId,
          nodeExecutionId: data.nodeExecutionId,
          resumed: true,
        },
      };
    } catch (err: unknown) {
      // W3: publish 가 throw 한 경우에도 spawn 된 row 를 FAILED 로 마감한다.
      if (spawnedNodeExecutionId) {
        void this.executionEngineService.markSpawnedRowFailedOnPublishError(
          spawnedNodeExecutionId,
          'publish threw',
        );
      }
      const code =
        err instanceof RetryLastTurnError
          ? err.code
          : err instanceof InvalidExecutionStateError
            ? err.code
            : WsErrorCode.INTERNAL_ERROR;
      // 보안 — RetryLastTurnError / InvalidExecutionStateError 의 message 는
      // 고정 client-safe 문자열. 그 외는 일반화한 메시지.
      const message =
        err instanceof RetryLastTurnError ||
        err instanceof InvalidExecutionStateError
          ? err.message
          : MSG_RETRY_FAILED;
      return {
        event,
        data: {
          success: false,
          executionId: data.executionId,
          nodeExecutionId: data.nodeExecutionId,
          resumed: false,
          error: { code, message },
        },
      };
    }
  }

  /**
   * A-1 typed-error (§7.5.2) — continuation 핸들러 4종 catch 공통화 + 누출 차단.
   * (원래 변경 2.3/review W-8 에서 도입)
   *
   * client-safe 표면과 내부 진단을 분리한다:
   *
   * - typed `ExecutionError`(`InvalidExecutionStateError` 등)면 그 클래스의 **고정
   *   client-safe `message`** + `code` 를 surface 하고, `serverDetail` 은 서버 로그에만.
   * - 그 외 임의(plain) `Error` / unknown 은 **내부 `error.message` 를 client 에
   *   전달하지 않는다** — 고정 generic fallback + `EXECUTION_INTERNAL_ERROR` 로 축약하고
   *   원본 message/stack 은 서버 로그에만 기록한다 (누출 차단 보안 게이트).
   *
   * 아키텍처 불변식: 4종 continuation 핸들러(submitForm·clickButton·submitMessage·endConversation)
   * 의 catch 블록은 모두 이 메서드를 거친다 — frontend `localizeContinuationAckError` 가 "모든 continuation
   * ack 의 error 필드는 client-safe" 임을 가정하므로, 신규 continuation 핸들러 추가 시
   * 반드시 이 메서드를 사용해야 한다 (§7.5.2).
   *
   * worker 측 `RESUME_*`(§7.5.1)는 본 동기 ack 경로 밖 — 후행 `execution.cancelled` 통지.
   *
   * @param event WS ack 이벤트 이름 (예: `execution.form_submitted`).
   * @param error catch 블록에서 받은 throw 값.
   * @param fallbackMessage plain(non-typed) Error 에만 사용되는 client-side 고정 메시지.
   *   typed `ExecutionError` 가 아닌 경우에만 이 값이 `error` 필드로 노출되며, 내부
   *   `error.message` 는 절대 client 에 전달하지 않는다 (누출 차단).
   */
  private buildContinuationErrorAck(
    event: string,
    error: unknown,
    fallbackMessage: string,
  ): {
    event: string;
    data: { success: false; error: string; errorCode?: string };
  } {
    if (error instanceof ExecutionError) {
      if (error.serverDetail) {
        this.logger.warn(`[${event}] ${error.code}: ${error.serverDetail}`);
      }
      return {
        event,
        data: { success: false, error: error.message, errorCode: error.code },
      };
    }
    // 비-typed / unknown — 내부 message 는 절대 client 에 전달하지 않는다.
    this.logger.warn(
      `[${event}] continuation failed (internal): ${
        error instanceof Error ? (error.stack ?? error.message) : String(error)
      }`,
    );
    return {
      event,
      data: {
        success: false,
        error: fallbackMessage,
        errorCode: ErrorCode.EXECUTION_INTERNAL_ERROR,
      },
    };
  }

  /**
   * 채널을 구독한 소켓에 이벤트를 보낸다. Redis adapter 가 걸려 있으면 같은 패킷을 `ws:sio`
   * 접두 채널로 PUBLISH 해 다른 서버 인스턴스의 구독 소켓도 받는다(CLE-API-WS-MSG §4.6).
   */
  broadcastToChannel(channel: string, event: string, payload: unknown): void {
    this.server.to(channel).emit(event, payload);
  }
}
