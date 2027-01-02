import {
  Injectable,
  Logger,
  Optional,
  NotFoundException,
  GoneException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Trigger } from '../triggers/entities/trigger.entity';
import { Node } from '../nodes/entities/node.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { ExecutionEngineService } from '../execution-engine/execution-engine.service';
import { resolveTriggerParameters } from '../execution-engine/utils/resolve-trigger-parameters';
import { sanitizeResponseHeaders } from '../../nodes/integration/_base/sanitize-response-headers.util';
import { loadTriggerParameterSchema } from '../execution-engine/utils/load-trigger-parameter-schema';
import { WorkflowNotFoundError } from '../execution-engine/workflow-errors';
import { isWorkflowInactive } from '../execution-engine/utils/is-workflow-inactive';
import {
  TriggerParameterValidationException,
  toTriggerParameterErrorDetails,
} from '../execution-engine/types/trigger-parameter.types';
import { InteractionTokenService } from '../external-interaction/interaction-token.service';
import { InteractionService } from '../external-interaction/interaction.service';
import { buildInteractionBlock } from '../external-interaction/interaction-block';
import type { InternalInteractionRequestContext } from '../external-interaction/interaction.guard';
import type { InteractDto } from '../external-interaction/dto/interact.dto';
import type { InteractAckDto } from '../external-interaction/dto/responses/interact-ack-response.dto';
import { ExecutionsService } from '../executions/executions.service';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import { ChannelAdapterRegistry } from '../chat-channel/channel-adapter.registry';
import { ChannelConversationService } from '../chat-channel/channel-conversation.service';
import {
  ChatChannelRateLimiterService,
  CHAT_RATE_LIMIT_DEFAULT_PER_MIN,
} from '../chat-channel/chat-channel-rate-limiter.service';
import { ChatChannelDedupService } from '../chat-channel/chat-channel-dedup.service';
import {
  ChannelUpdate,
  ChatChannelAdapter,
  ChatChannelConfig,
  InboundInteractionResponse,
  isNativeFormAdapter,
} from '../chat-channel/types';
import { validateFormSubmission } from '../chat-channel/shared/form-mode';
import {
  findSopChoiceLabel,
  hasSopCardList,
  isSopCallbackData,
  parseSopCallbackData,
} from '../chat-channel/shared/sop-card';
import {
  FORM_VALIDATION_FAILED_DEFAULT,
  formNextFieldDefault,
  GROUP_CHAT_REFUSAL_DEFAULT,
  readLanguageHintOverride,
  resolveFormOpenLabel,
  resolveNoActiveExecutionMessage,
  resolveExecutionStartedMessage,
  resolveExecutionRestartedMessage,
  resolveSurfaceMismatchMessage,
} from '../chat-channel/shared/language-hint-defaults';
import { randomUUID } from 'crypto';
import { ChatChannelInboundAuthenticator } from '../chat-channel/chat-channel-inbound-authenticator';
import { readTriggerChatChannelConfig } from '../chat-channel/chat-channel-secret-refs';
import { extractClientIpFromHeaders } from '../auth/utils/client-ip';
import { AuthConfigsService } from '../auth-configs/auth-configs.service';
import { BusinessMetricsService } from '../metrics/business-metrics.service';
import { isWebChatIdentityTarget } from '../triggers/webchat-identity-secret';
import { WebChatIdentityService } from './webchat-identity.service';
import {
  type TriggerIdentity,
  withoutIdentityKey,
} from '../../nodes/core/trigger-identity';

export interface WebhookInput {
  body: unknown;
  headers: Record<string, string>;
  query: Record<string, string>;
  method: string;
}

/**
 * webhook 호출이 받는 실제 HTTP 응답 코드 — execution 시작에 성공한 경로는 202 Accepted 다
 * (HooksController `@HttpCode(HttpStatus.ACCEPTED)`). 인증 실패(401)·
 * 검증 실패(400)·비활성(410) 은 execute() 호출 전에 throw 되어 Execution row 자체가
 * 생성되지 않으므로, 호출 이력에 남는 webhook 행의 response_code 는 이 값이다.
 * execution.response_code 컬럼(§A.3 호출 이력, WH-MG-05)에 영속된다.
 * 예외는 프로바이더가 3초 안 200 을 요구하는 채팅 채널 인터랙션(Discord 컴포넌트 클릭 · 모달 제출 ·
 * 슬래시 명령, Slack Interactivity · 슬래시 명령)이다. 그 응답은 200 이라 `INTERACTION_RESPONSE_CODE` 를 남긴다.
 */
const WEBHOOK_ACCEPTED_RESPONSE_CODE = String(HttpStatus.ACCEPTED);

/**
 * 채팅 채널 인터랙션에 답하는 HTTP 응답 코드. 채널 어댑터의 `defaultInteractionResponse` 가 응답을
 * 돌려준 update 다. HooksController 는 결과에 `providerResponse` 가 있으면 200 으로 그 본문을 보낸다
 * (`body` 가 없으면 빈 본문).
 */
const INTERACTION_RESPONSE_CODE = String(HttpStatus.OK);

/** 채팅 채널 인바운드 처리 결과. HooksController 가 이 값으로 응답 형태를 고른다. */
interface ChatChannelWebhookResult {
  executionId: string;
  status?: 'pending';
  /**
   * 프로바이더에 200 으로 직접 돌려줄 응답. 있으면 HooksController 가 TransformInterceptor 의
   * `{ data }` 래핑을 거치지 않고 `body` 를 그대로 보낸다. `body` 가 없으면 200 빈 본문이다.
   * 응답 형태를 이 필드 하나로 가른다(NERV Task `CLE-T-0JEQRY` · `CLE-T-NMTWSN`).
   *   - 핸드셰이크: Slack url_verification `{ challenge }` · Discord PING `{ type: 1 }`
   *     (어댑터의 `handshakeResponse`)
   *   - 경로가 정한 응답: Discord modal open `{ type: 9 }` · MODAL_SUBMIT 결과 `{ type: 4 }`,
   *     Slack view_submission `{ response_action: 'errors' }`
   *   - 어댑터의 기본 응답: Discord 컴포넌트 클릭 · 모달 제출 ack `{ type: 6 }` · 슬래시 명령 수신 응답
   *     `{ type: 4 }`, Slack 슬래시 명령 수신 응답 `{ response_type: 'ephemeral', text }` ·
   *     Interactivity 기본 ack(빈 본문)
   * SoT: CLE-CHAT-ADAPTER 「네이티브 모달 경로」 · 「인터랙션 기본 응답과 수신 확인」.
   */
  providerResponse?: InboundInteractionResponse;
}

/** `HooksService.handleWebhook` 의 결과. 일반 웹훅은 `interaction`, 채팅 채널은 `providerResponse` 를 쓴다. */
export interface WebhookHandleResult extends ChatChannelWebhookResult {
  interaction?: {
    token?: string;
    expiresAt?: string;
    endpoints: {
      stream: string;
      submit: string;
      status: string;
      cancel: string;
      refresh: string;
    };
  };
}

/**
 * 채팅 채널 트리거의 워크플로우가 트리거의 워크스페이스에 없을 때 `chat_channel_last_error` 에 남기는
 * 고정 문구. 화면에 보이는 필드라 워크플로우 · 워크스페이스 id 를 싣지 않는다.
 */
const CHAT_CHANNEL_WORKFLOW_MISSING_ERROR =
  'Workflow not found for this trigger';

/**
 * 채팅 채널 인바운드가 `/cancel` 의 취소나 대기 실행으로 가는 재개 명령을 재개 큐에 넣지 못했을 때
 * `chat_channel_last_error` 에 남기는 고정 문구. 실행 · 트리거 id 를 싣지 않는다.
 * 근거: [채팅 채널 「채널 건강도」](CLE-CHAT-CORE#채널-건강도), NERV Task `CLE-T-EQDYC1`.
 */
const CHAT_CHANNEL_ENQUEUE_FAILED_ERROR = 'Command could not be queued';

/**
 * `/cancel` 처리 결과. `stopped` 는 취소했다, `already_ended` 는 취소하려던 실행이 그사이 끝났다,
 * `enqueue_failed` 는 취소를 큐에 넣지 못했다, `no_active` 는 처음부터 활성 실행이 없었다는 뜻이다.
 * 매핑을 비우는 결과와 `noActiveExecution` 안내를 보내는 결과는 아래 두 집합이 정한다(NERV Task `CLE-T-A78V0M`).
 */
type CancelOutcome =
  'stopped' | 'already_ended' | 'enqueue_failed' | 'no_active';

/** 대화 매핑을 비우는 `/cancel` 결과. 읽은 실행이 더는 활성이 아니다. */
const CANCEL_OUTCOMES_CLEARING_MAPPING: ReadonlySet<CancelOutcome> = new Set([
  'stopped',
  'already_ended',
]);

/** `noActiveExecution` 안내로 답하는 `/cancel` 결과. 취소할 실행이 없었다. */
const CANCEL_OUTCOMES_WITHOUT_EXECUTION: ReadonlySet<CancelOutcome> = new Set([
  'no_active',
  'already_ended',
]);

/**
 * 같은 대화의 새 실행 시작 입력을 직렬화하는 시작 잠금의 TTL(초)(NERV Task `CLE-T-QZ8RFC`). 잠금 구간(기존 실행 취소,
 * 새 실행 시작, 대화 상태 저장)은 웹훅 응답 전에 끝나므로 폼 제출 잠금과 같은 30초면 넉넉하다. 프로세스가
 * 잠금을 쥔 채 죽어도 이 시간이 지나면 풀린다.
 */
const START_LOCK_TTL_SEC = 30;

@Injectable()
export class HooksService {
  private readonly logger = new Logger(HooksService.name);

  constructor(
    @InjectRepository(Trigger)
    private readonly triggerRepository: Repository<Trigger>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
    private readonly executionEngineService: ExecutionEngineService,
    private readonly tokenService: InteractionTokenService,
    private readonly channelAdapterRegistry: ChannelAdapterRegistry,
    private readonly channelConversationService: ChannelConversationService,
    private readonly chatChannelRateLimiter: ChatChannelRateLimiterService,
    private readonly chatChannelDedup: ChatChannelDedupService,
    private readonly interactionService: InteractionService,
    private readonly executionsService: ExecutionsService,
    private readonly chatChannelInboundAuthenticator: ChatChannelInboundAuthenticator,
    private readonly authConfigsService: AuthConfigsService,
    private readonly webChatIdentityService: WebChatIdentityService,
    @Optional() private readonly metrics?: BusinessMetricsService,
  ) {}

  async handleWebhook(
    endpointPath: string,
    input: WebhookInput,
    rawBody?: Buffer,
    // PublicWebhookThrottleGuard 가 같은 endpointPath 로 이미 조회해 req 에 첨부한 trigger
    // (W14 — 중복 DB 왕복 제거). 미전달(undefined)이면 직접 조회로 폴백. 가드의 조회 쿼리와
    // 동일(`{ endpointPath, type: 'webhook' }` full entity)하므로 안전하게 재사용한다.
    preloadedTrigger?: Trigger | null,
    // Express `req.ip`(`trust proxy` 적용 값). 채팅 채널 서명 실패 한도 키의 IP 로만 쓴다
    // (NERV Task `CLE-T-CC3GPN`). 일반 웹훅 경로가 `input` 을 실행 입력에 펼치므로 `input` 에 넣지 않는다.
    requestIp?: string,
  ): Promise<WebhookHandleResult> {
    // 1. Find trigger by endpoint path (no workspace filter — external call).
    //    Guard 가 첨부한 trigger 를 재사용(W14) — 미전달 시에만 직접 조회.
    const trigger =
      preloadedTrigger !== undefined
        ? preloadedTrigger
        : await this.triggerRepository.findOne({
            where: { endpointPath, type: 'webhook' },
          });

    if (!trigger) {
      throw webhookEndpointNotFound();
    }

    // 2. Chat Channel 분기 — config.chatChannel 가 있으면 adapter 가 inbound 처리.
    //     일반 webhook 경로와 별도 — auth / parameter schema 검증 모두 우회 (chat 채널은
    //     자체 inbound-signing 헤더/서명 검증 + parseUpdate 의 raw body 만 사용 —
    //     provider 별: Telegram secret_token / Slack X-Slack-Signature / Discord X-Signature-Ed25519).
    //     active 검사는 chatChannel 판정 *뒤* 에 한다 — 비활성 chatChannel 트리거는
    //     410 Gone 이 아니라 202 Accepted + { executionId: 'ignored' } 로 조용히 무시한다
    //     (spec/5-system/15-chat-channel.md R-CC-12, §5.5 비활성 trigger 행;
    //     spec/5-system/12-webhook.md WH-EP-07 의 chatChannel 예외).
    //     저장된 시크릿 참조는 이 트리거의 참조로 맞춘 뒤 인증기 · 어댑터에 넘긴다
    //     (NERV Task `CLE-T-XYR067`).
    const chatChannelCfg = readTriggerChatChannelConfig(
      trigger,
      this.logger,
      'HooksService.handleWebhook',
    );
    if (chatChannelCfg) {
      // 비활성 chatChannel 트리거도 inbound 서명 검증은 먼저 수행한다 (R-CC-12(d):
      // 인증 실패 시 401). isActive 단락은 handleChatChannelWebhook 의 verify() 뒤에서
      // 처리하여, 인증되지 않은 요청이 trigger 활성 상태를 우회·탐지하지 못하게 한다.
      return this.handleChatChannelWebhook(
        trigger,
        chatChannelCfg,
        input,
        rawBody?.toString('utf8') ?? '',
        requestIp,
      );
    }

    // 3. Check active status — 일반 webhook 비활성은 410 Gone (WH-EP-07).
    if (!trigger.isActive) {
      throw new GoneException({
        code: 'TRIGGER_INACTIVE',
        message: 'Webhook trigger is inactive',
      });
    }

    // 워크플로우를 끄면 웹훅으로 실행이 생기지 않는다(NERV Task `CLE-T-XRWFMJ`). 꺼진 트리거와 같은
    // 자리(인증 전)에서 410 으로 답하고 코드로 원인을 가른다.
    if (
      await isWorkflowInactive(
        this.workflowRepository,
        trigger.workflowId,
        trigger.workspaceId,
      )
    ) {
      throw new GoneException({
        code: 'WORKFLOW_INACTIVE',
        message: 'Workflow of this webhook trigger is inactive',
      });
    }

    // 소스 IP 추출 — 인증 IP whitelist 검증과 호출 이력(§A.3) 영속에 공용. 한 번만 추출.
    // 공유 코어 extractClientIpFromHeaders 에 위임(CF-Connecting-IP(TRUST_CF_CONNECTING_IP 시) 우선,
    // X-Forwarded-For 첫 IP — spec/5-system/1-auth.md §2.3). req.ip(trust-proxy) 폴백을 whitelist
    // 경로에도 적용하려면 req 전달이 필요하므로 별도 후속으로 남긴다
    // (plan/in-progress/webhook-public-ip-failopen-hardening.md). 현재는 헤더 기반 동작 유지.
    const clientIp = extractClientIpFromHeaders(input.headers);

    // 3. Authenticate — trigger.authConfigId 가 가리키는 AuthConfig 로 위임
    //    (spec/5-system/12-webhook.md §7 step 6). authConfigId 가 null 이면 인증 없음(none).
    if (trigger.authConfigId) {
      await this.authConfigsService.verifyWebhookRequest(
        trigger.authConfigId,
        trigger.workspaceId,
        {
          headers: input.headers,
          rawBody,
          clientIp,
        },
      );
    }

    // 웹채팅 고객 식별 — 인증 뒤, 파라미터 추출 전([웹채팅 고객 식별 「검증 순서」](CLE-WEBCHAT-IDENTITY#검증-순서)).
    // 시작 한도 · 본문 크기 한도는 컨트롤러 가드가 이미 적용했다(REQ-WCIDENT-013). 웹채팅 인스턴스가 아니면
    // body 를 그대로 두고 실행 입력에 `identity` 를 싣지 않는다.
    const { body, identity } = await this.verifyWebChatIdentity(
      trigger,
      input.body,
    );

    // 4. Extract & validate trigger parameters from body
    const schema = await loadTriggerParameterSchema(
      this.nodeRepository,
      trigger.workflowId,
      trigger.workspaceId,
      this.logger,
    );
    let parameters: Record<string, unknown>;
    try {
      parameters = resolveTriggerParameters(schema, body);
    } catch (err) {
      if (err instanceof TriggerParameterValidationException) {
        // `details` (not `errors`) so GlobalExceptionFilter forwards the
        // per-field breakdown into the official envelope's `error.details[]`
        // (spec 12-webhook §5.2). Field codes are UPPER_SNAKE_CASE.
        throw new BadRequestException({
          code: 'INVALID_WEBHOOK_PAYLOAD',
          message: 'Invalid webhook payload',
          details: toTriggerParameterErrorDetails(err.errors),
        });
      }
      throw err;
    }

    // 5. Execute workflow. The `__triggerSource` marker is stamped here so
    //    the Manual Trigger handler can record `meta.source: 'webhook'` and
    //    group `body`/`headers`/`query`/`method` under `output.request.*`
    //    instead of spreading them at the top level (CONVENTIONS Principle 1).
    //    민감 헤더 값은 저장 직전 마스킹한다 (spec 12-webhook §5.3) — 인증(§4, HMAC/IP)은
    //    위 step 3(verifyWebhookRequest)에서 raw 헤더로 이미 완료됐으므로 무영향. inputData·
    //    output.request·$trigger 전반이 이 masked 헤더를 참조한다.
    //    웹채팅 인스턴스면 `body.identity` 를 지운 body 와 검증 결과 `identity` 를 싣는다(REQ-WCIDENT-023 · 025).
    let executionId: string;
    try {
      executionId = await this.executionEngineService.execute(
        trigger.workflowId,
        {
          __triggerSource: 'webhook',
          parameters,
          ...input,
          body,
          headers: sanitizeResponseHeaders(input.headers),
          ...(identity ? { identity } : {}),
        },
        {
          triggerId: trigger.id,
          // 엔진은 이 워크스페이스의 워크플로우만 실행한다(NERV Task `CLE-T-XYR067`).
          workspaceId: trigger.workspaceId,
          triggerType: 'webhook', // priority 3-tier(§4.3) — webhook 발화
          // §A.3 호출 이력 — 소스 IP·응답 코드 영속 (WH-MG-05). 성공 경로는 202.
          sourceIp: clientIp,
          responseCode: WEBHOOK_ACCEPTED_RESPONSE_CODE,
        },
      );
    } catch (err) {
      // 트리거의 워크플로우가 트리거의 워크스페이스에 없다(저장 경계 이전의 교차 행). 엔드포인트가
      // 없을 때와 같은 404 다. 없는 워크플로우와 다른 워크스페이스의 워크플로우를 구분하지 않는다.
      if (err instanceof WorkflowNotFoundError) {
        // 응답은 엔드포인트가 없을 때와 같다. 운영자가 교차 행을 찾을 수 있게 서버 로그에만 남긴다.
        this.logger.warn(
          `Webhook trigger ${trigger.id} 의 워크플로우가 트리거의 워크스페이스에 없어 실행하지 않았다. 저장된 행을 점검하세요.`,
        );
        throw webhookEndpointNotFound();
      }
      throw err;
    }

    // `endpointPath` 는 웹훅을 부르는 비밀 값이라 로그에 적지 않는다.
    this.logger.log(
      `Webhook trigger ${trigger.id} started execution ${executionId} for workflow ${trigger.workflowId}`,
    );

    // 6. Update lastTriggeredAt
    await this.touchLastTriggeredAt(trigger);

    // 7. External Interaction API — interaction.enabled=true 일 때 interaction token + endpoints
    //    동봉 ([Spec EIA §4.1] / WH-RS-04). per_execution 전략이면 단명 JWT 발급, per_trigger
    //    전략이면 응답에 token 미동봉 (호출자가 이미 itk_* 보유).
    const interaction = await buildInteractionBlock(
      trigger.config,
      executionId,
      this.tokenService,
    );

    return interaction
      ? { executionId, status: 'pending' as const, interaction }
      : { executionId };
  }

  /**
   * 웹채팅 시작 요청의 고객 식별을 검증한다([웹채팅 고객 식별 「검증」](CLE-WEBCHAT-IDENTITY#검증)).
   *
   * - 웹채팅 인스턴스(인터랙션을 켠 공개 웹훅)가 아니면 body 를 그대로 돌려주고 `identity` 는 없다. 인증 웹훅 · 채팅 채널 ·
   *   일반 웹훅 실행에는 `identity` 가 없다.
   * - 모드 `required` 에서 실패하면 실행을 만들지 않고 `401 WEBCHAT_IDENTITY_INVALID`(`details.reason`)로 거부한다
   *   (REQ-WCIDENT-022).
   * - 그 밖에는 모드와 결과에 상관없이 `body.identity` 를 지운 얕은 복사본과 검증 결과를 돌려준다(REQ-WCIDENT-023).
   *   요청 객체는 바꾸지 않는다.
   */
  private async verifyWebChatIdentity(
    trigger: Trigger,
    body: unknown,
  ): Promise<{ body: unknown; identity?: TriggerIdentity }> {
    if (!isWebChatIdentityTarget(trigger)) return { body };
    const { mode, identity } = await this.webChatIdentityService.verifyStart(
      trigger,
      body,
    );
    if (mode === 'required' && !identity.verified) {
      throw new UnauthorizedException({
        code: 'WEBCHAT_IDENTITY_INVALID',
        message: 'Web chat customer identity could not be verified',
        details: { reason: identity.reason },
      });
    }
    return { body: withoutIdentityKey(body), identity };
  }

  /**
   * Chat Channel inbound 처리 — Spec §3.1 / CCH-AD-04 / CCH-AD-06.
   *
   * 1. provider 별 adapter 조회
   * 2. provider 별 inbound 서명 검증 (Telegram secret token · Slack signing secret · Discord Ed25519).
   *    (트리거, 클라이언트 IP) 쌍의 실패가 분당 한도에 닿았으면 검증 없이 401 로 답한다
   * 3. 꺼진 트리거면 ignored. 인터랙션에는 아래 10 의 기본 응답으로, 나머지는 202 로 답한다.
   *    트리거가 켜져 있으면 Slack url_verification · Discord PING handshake 에 답한다.
   * 4. adapter.parseUpdate(rawBody) — null 이면 202 ignored 즉시 반환
   * 5. 재도착 억제(CCH-SE-02) · 분당 rate limit(CCH-NF-03), `/help` 안내
   * 6. ChannelConversation 조회 — `/cancel` 처리, 폼 모달 명령, 활성 execution 이 있을 때의 입력
   *    (CCH-CV-03): (a) waiting_for_input → interact() in-process 호출, (b) running/pending →
   *    executionStillRunning 안내 + ignored (대기 큐 미적재, R9)
   * 7. **워크플로우가 꺼져 있으면 ignored** — 새 실행을 시작하는 입력만 막는다. 위 4~6 의 처리는
   *    워크플로우가 꺼져 있어도 한다(NERV Task `CLE-T-XRWFMJ`). 그래서 비활성 워크플로우로 오는 새 시작
   *    입력도 미지원 update 안내 · dedup · rate limit · `enrichInbound` 를 거친 뒤 여기서 끝난다.
   * 8. `/start` 이고 활성 execution 이 있으면 취소(NERV Task `CLE-T-V4WVF2`)
   * 9. 새 execution 시작 (start 또는 활성 없음 / terminal 상태), ackInteraction
   *    `/start` 로 시작했으면 시작 잠금을 푼 뒤 `notifyExecutionStarted` 로 시작 안내
   *    (`executionStarted`) 또는 재시작 안내(`executionRestarted`, 활성 실행이 있던 대화)를 보낸다
   *    (NERV Task `CLE-T-0400J6`)
   * 10. 프로바이더가 3초 안 200 을 요구하는 인터랙션(Discord 컴포넌트 클릭 · 모달 제출 · 슬래시 명령,
   *     Slack Interactivity)은 따로 정한 응답이 없으면 어댑터의 `defaultInteractionResponse` 로 답한다.
   *     `/start` 는 `commandReceived` 자리에 위 시작 · 재시작 안내를 넣은 응답이다
   *
   * 버린 update(ignored)에는 어댑터의 `ackDroppedUpdate` 를 부른다(Telegram `answerCallbackQuery`).
   * 꺼진 트리거는 외부 호출을 하지 않으므로 부르지 않는다.
   * 4~9 단계는 `dispatchChatChannelUpdate` 가 한다.
   * 본 메서드는 200ms 안에 202 Accepted 응답해야 함 (WH-NF-01). 무거운 작업은 fire-and-forget.
   */
  private async handleChatChannelWebhook(
    trigger: Trigger,
    config: ChatChannelConfig,
    input: WebhookInput,
    rawBodyString = '',
    requestIp?: string,
  ): Promise<ChatChannelWebhookResult> {
    let adapter: ChatChannelAdapter;
    try {
      adapter = this.channelAdapterRegistry.get(config.provider);
    } catch (_err) {
      throw new BadRequestException({
        code: 'CHAT_CHANNEL_PROVIDER_UNKNOWN',
        message: `Unknown chat channel provider: ${config.provider}`,
      });
    }

    // 서명 검증과 서명 실패 한도는 인증기 한 곳에 있다(NERV Task `CLE-T-A5T8D6`). 실패하면 401 을 던진다.
    // Slack · Discord 는 rawBody string 이 필요하다.
    await this.chatChannelInboundAuthenticator.verify(
      trigger.id,
      config,
      input.headers,
      rawBodyString,
      requestIp,
    );

    // 프로바이더는 인터랙션(Discord 컴포넌트 클릭 · 모달 제출 · 슬래시 명령, Slack Interactivity)마다
    // 3초 안에 200 을 받아야 하고, 받지 못하면 클라이언트에 실패 표시를 띄운다(NERV Task
    // `CLE-T-7XWVC5` · `CLE-T-TSEP9G` · `CLE-T-FCBG91`). 아래 처리가 무시 · 전달 · 새 실행 중 어느 쪽으로
    // 끝나도, 트리거가 꺼져 있어도 같다(2026-11-12 사람 결정). 모달 열기(type 9) · 폼 제출 결과처럼 경로가
    // 따로 정한 응답이 있으면 그것을 보낸다. 기본 응답은 pure 라 외부 호출이 없다.
    const defaultResponse = adapter.defaultInteractionResponse?.(
      input.body,
      config,
    );

    // 서명 검증을 통과한 뒤에야 비활성 트리거를 { executionId: 'ignored' } 로 무시한다
    // (R-CC-12(d) / §5.5). 인증은 활성/비활성 무관하게 수행하되, 비활성이면 parse · 외부 호출 ·
    // execution 을 하지 않는다. 인터랙션에는 위의 기본 응답으로, 나머지는 202 로 답한다.
    // (verify 실패 시 위에서 이미 401 throw.)
    if (!trigger.isActive) {
      return withDefaultInteractionResponse(
        { executionId: 'ignored' },
        defaultResponse,
      );
    }

    // 프로바이더가 URL 등록 · 확인 때 보내는 핸드셰이크(Slack url_verification, Discord PING)에는
    // 어댑터가 정한 본문으로 200 을 답하고 update 처리를 하지 않는다. 판별은 어댑터가 한다
    // (CLE-CHAT-ADAPTER 「인터페이스」, NERV Task `CLE-T-NMTWSN`).
    const handshake = adapter.handshakeResponse?.(input.body, config);
    if (handshake) {
      return { executionId: 'ignored', providerResponse: handshake };
    }

    let result: ChatChannelWebhookResult;
    try {
      result = await this.dispatchChatChannelUpdate(
        trigger,
        config,
        input,
        adapter,
        defaultResponse
          ? INTERACTION_RESPONSE_CODE
          : WEBHOOK_ACCEPTED_RESPONSE_CODE,
      );
    } catch (err) {
      // `/start` 의 기존 실행 취소 실패는 그 에러로 답한다(REQ-CHAT-064). 인터랙션이어도 같다.
      if (err instanceof ChatChannelErrorResponse) throw err.cause;
      // 그 밖의 예상하지 못한 오류(DB · Redis 장애 등)는 5xx 로 내지 않는다. 5xx 를 받으면 Telegram 은
      // 같은 update 를 다시 보내고 Slack · Discord 사용자에게는 실패로 보인다(R-CC-12, R-CC-27). 에러 로그를 남기고 버린 update 로 끝낸다(REQ-CHAT-056).
      // 채널 건강도는 바꾸지 않는다. `degraded` 의 원인은 스펙이 정한 넷뿐이다. 오류를 숨기는 대신 지표로
      // 센다(NERV Task `CLE-T-5GVB9N`). 에러 로그만으로는 비율 · 추세로 경보를 걸 수 없다.
      this.metrics?.recordChatChannelInboundErrorAbsorbed(config.provider);
      this.logger.error(
        `chat-channel update 처리 중 예상하지 못한 오류. 202 로 답하고 버린다 ` +
          `(REQ-CHAT-056, trigger=${trigger.id} provider=${config.provider}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        err instanceof Error ? err.stack : undefined,
      );
      result = await this.ackDroppedUpdateAndIgnore(input, config, adapter);
    }
    return withDefaultInteractionResponse(result, defaultResponse);
  }

  /**
   * 버린 update 를 `{ executionId: 'ignored' }` 로 끝낸다. 그 전에 프로바이더가 요구하는 수신 확인을
   * 보낸다(Telegram 버튼 클릭의 `answerCallbackQuery`, 키보드는 남긴다). 수신 확인은 응답을 기다리게
   * 하지 않는다(WH-NF-01, Task `CLE-T-K8Z2W0` 경계). 보내기만 하고 끝나기를 기다리지 않으며, 실패는
   * 경고 로그만 남기고 삼킨다. 근거: CLE-CHAT-TELEGRAM REQ-TGRAM-011.
   *
   * 실패를 두 군데서 받는다. `.catch` 는 돌려받은 Promise 의 거부만 받는다. 어댑터가 Promise 를 만들기
   * 전에 동기로 던지면 `.catch` 까지 가지 못하므로 try/catch 로 받는다. 그 throw 가 새면 이 async 함수가
   * 거부되고, 호출자의 await 를 거쳐 202 대신 5xx 로 답하게 된다(REQ-CHAT-056).
   * 기다릴 것이 없어도 async 로 둔다. 이 함수 안에서 무엇이 던져지든 호출자에게는 거부로만 간다.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- 동기 throw 를 거부로 바꾸려고 async 로 둔다.
  private async ackDroppedUpdateAndIgnore(
    input: WebhookInput,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<ChatChannelWebhookResult> {
    if (adapter.ackDroppedUpdate) {
      const warn = (err: unknown): void => {
        this.logger.warn(
          `chat-channel 버린 update 의 수신 확인 실패(무시, provider=${config.provider}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      };
      try {
        void adapter.ackDroppedUpdate(input.body, config).catch(warn);
      } catch (err) {
        warn(err);
      }
    }
    return { executionId: 'ignored' };
  }

  /**
   * 서명 검증 · handshake 를 마친 채팅 채널 update 처리 (`handleChatChannelWebhook` 의 4~9 단계).
   * `responseCode` 는 새 실행의 호출 이력(`response_code`)에 남길 실제 HTTP 응답 코드다.
   */
  private async dispatchChatChannelUpdate(
    trigger: Trigger,
    config: ChatChannelConfig,
    input: WebhookInput,
    adapter: ChatChannelAdapter,
    responseCode: string,
  ): Promise<ChatChannelWebhookResult> {
    // §A.3 소스 IP — handleWebhook 의 `const clientIp` 패턴과 통일 (W-9).
    // IP 추출은 헤더 기반(CF-gated → XFF, req.ip 폴백 없음 — spec/5-system/1-auth.md §2.3·Rationale
    // 2.3.B). req.ip 폴백 확대는 별도 후속(plan/in-progress/webhook-public-ip-failopen-hardening.md).
    const clientIp = extractClientIpFromHeaders(input.headers);

    const parsed = await adapter.parseUpdate(input.body, config);
    if (!parsed) {
      // 무시 대상 (group/bot/unsupported) — parseUpdate 의 pure 계약 (I-6) 에 따라 호출자가 안내 발송.
      // raw body 의 chat 정보가 있으면 안내 sendMessage. 봇 메시지나 chat 정보 없으면 silent skip.
      await this.maybeNotifyIgnored(input.body, config, adapter);
      return this.ackDroppedUpdateAndIgnore(input, config, adapter);
    }

    // CCH-SE-02 — 동일 update 30초 재도착 억제. provider 는 2xx 를 못 받으면 같은 update 를
    // 재전송하므로(이 파일의 §7.5.1 주석이 이미 그 재시도를 전제로 한다), 억제가 없으면
    // 사용자의 같은 입력이 두 번 dispatch 돼 workflow 가 중복 재개된다.
    //
    // **rate-limit 보다 앞이다** — 재도착은 새 트래픽이 아니라 같은 트래픽이므로 쿼터를
    // 소비하면 안 된다. parseUpdate 뒤인 이유는 여기서야 `idempotencyKey`(provider update id)가
    // 확정되기 때문이다.
    //
    // 이 자리가 필요한 이유: chat-channel inbound 는 `in_process_trusted` 로 서비스를 직접
    // 호출해 **HTTP `IdempotencyInterceptor` 를 통과하지 않는다**(EIA-AU-08).
    //
    // 선점 값은 이 요청의 토큰이다. 선점을 푸는 쪽(`stopForRestart`)이 자기 선점만 지우게 한다(NERV Task
    // `CLE-T-SKZABF`).
    const dedupToken = randomUUID();
    if (
      !(await this.chatChannelDedup.claim(
        trigger.id,
        parsed.idempotencyKey,
        dedupToken,
      ))
    ) {
      this.logger.warn(
        `chat-channel update 재도착 무시 (CCH-SE-02, trigger=${trigger.id})`,
      );
      return this.ackDroppedUpdateAndIgnore(input, config, adapter);
    }

    // CCH-NF-03 — per-chat 분당 inbound rate-limit. parseUpdate 직후(conversationKey
    // 확정) + enrichInbound(Slack files.info 등 외부 API) **이전** 에 검사해, 한도 초과분에는
    // 불필요한 외부 호출을 하지 않는다. 한도(config.rateLimitPerMinute, 기본 60) 초과분은
    // 버퍼링/재발사 없이 처리 생략(skip) + chat_channel_health=degraded (R-CC-19). 파싱 성공
    // update 한정 — 핸드셰이크(url_verification/PING)·비활성·미파싱은 위에서 이미 단락돼 카운트 안 됨.
    const rateLimitPerMinute =
      config.rateLimitPerMinute ?? CHAT_RATE_LIMIT_DEFAULT_PER_MIN;
    const withinRateLimit = await this.chatChannelRateLimiter.consume(
      trigger.id,
      parsed.conversationKey,
      rateLimitPerMinute,
    );
    if (!withinRateLimit) {
      await this.markChatChannelRateLimited(trigger, rateLimitPerMinute);
      return this.ackDroppedUpdateAndIgnore(input, config, adapter);
    }

    // parseUpdate 직후 provider 별 비동기 보강 (Slack file_upload → files.info 로
    // mimeType/filename/urlPrivate 채움). 미구현 provider 는 update 그대로 반환 (R-S-7).
    const update = adapter.enrichInbound
      ? await adapter.enrichInbound(parsed, config)
      : parsed;

    // /help 명령 — v1 정적 안내 (Spec providers/telegram §7).
    if (
      update.command.kind === 'text_message' &&
      update.command.text.trim() === '/help'
    ) {
      // control-plane 직접 발송은 모두 sendBestEffortNotice 단일 chokepoint 를 거친다
      // (escapeControlText 강제 + 발송 실패 swallow). 평문 default 를 넘긴다.
      await this.sendBestEffortNotice(
        update.conversationKey,
        readLanguageHintOverride(config.languageHints, 'help') ??
          '/start - 새 대화 시작\n/cancel - 진행 중인 대화 취소\n/help - 도움말',
        'help',
        config,
        adapter,
      );
      return { executionId: 'ignored' };
    }

    // ChannelConversation 조회.
    const state = await this.channelConversationService.lookup(
      trigger.id,
      update.conversationKey,
    );
    // 비-terminal execution 의 status (없거나 terminal 이면 null). CCH-CV-03 은
    // waiting_for_input (인터랙션 forwarding) 과 running/pending (안내+무시) 을 구분한다.
    const activeStatus = state?.executionId
      ? await this.getActiveExecutionStatus(state.executionId)
      : null;
    // `state?.executionId != null` 를 첫 operand 로 둬 aliased-condition narrowing 을
    // 유지한다 (truthy 시 TS 가 후속 분기에서 state 를 non-null 로 좁힘). activeStatus 는
    // executionId 존재 시에만 non-null 이라 둘째 operand 는 논리적으로 충분.
    const hasActiveExecution =
      state?.executionId != null && activeStatus !== null;

    // `/start` · `/cancel` 은 실행 소유자(대화 상태의 `channelUserKey`)만 쓴다(NERV Task `CLE-T-G2JRMF`,
    // 2026-11-14 사람 결정). 소유자가 아니면 기존 실행을 취소하지도 새로 시작하지도 않고 버린 update 의
    // 수신 확인만 보낸다. 안내 문구는 없다. 양식 버튼 · 제출의 소유자 확인과 같은 처리다. 1차 범위는 DM 만
    // 받지만 Slack 슬래시 명령은 채널에서도 오고 대화 키가 채널 ID 라 다른 구성원이 이 대화에 닿는다.
    // 활성 실행이 없으면 누구나 `/start` 로 시작하고 아래 upsert 에서 그 사람이 소유자가 된다.
    if (
      (update.command.kind === 'start' || update.command.kind === 'cancel') &&
      hasActiveExecution &&
      state.channelUserKey !== update.channelUserKey
    ) {
      this.logger.warn(
        `chat-channel /${update.command.kind} 를 실행 소유자가 아닌 사용자가 보내 수신 확인만 한다 (trigger=${trigger.id}, provider=${config.provider})`,
      );
      return this.ackDroppedUpdateAndIgnore(input, config, adapter);
    }

    // /cancel 명령 — 활성 execution 이 있으면 취소한다. 매핑은 읽은 실행을 가리킬 때만
    // 비운다. 취소하는 사이 `/start` 가 대화를 새 실행에 이었다면 그 매핑을 지우지 않는다
    // (NERV Task `CLE-T-V4WVF2`). 취소를 큐에 넣지 못했으면 실행이 입력 대기에 그대로 있으므로
    // 매핑도 그대로 둔다(NERV Task `CLE-T-EQDYC1`). 취소할 실행이 없었으면(활성 실행이 없거나 그사이
    // 끝남) `noActiveExecution` 안내로 답한다(NERV Task `CLE-T-A78V0M`).
    if (update.command.kind === 'cancel') {
      const activeExecutionId = hasActiveExecution ? state.executionId : null;
      const outcome: CancelOutcome = activeExecutionId
        ? await this.stopForCancelCommand(trigger, activeExecutionId)
        : 'no_active';
      if (activeExecutionId && CANCEL_OUTCOMES_CLEARING_MAPPING.has(outcome)) {
        await this.channelConversationService.clearExecutionIdIfMatches(
          trigger.id,
          update.conversationKey,
          activeExecutionId,
        );
      }
      await adapter.ackInteraction(update, config);
      const result: ChatChannelWebhookResult = {
        executionId: state?.executionId ?? 'ignored',
      };
      if (CANCEL_OUTCOMES_WITHOUT_EXECUTION.has(outcome)) {
        const providerResponse = await this.notifyNoActiveExecution(
          input,
          update,
          config,
          adapter,
        );
        if (providerResponse) return { ...result, providerResponse };
      }
      return result;
    }

    // §4.1 native modal — "양식 작성하기" 버튼 클릭. pendingFormModal 의 fields + provider
    // openContext (trigger_id / interaction token) 로 adapter 가 modal 을 연다. Discord 는
    // httpResponse 로 modal 을 반환 (controller 가 res.json), Slack 은 views.open API (httpResponse 없음).
    if (update.command.kind === 'open_form_modal') {
      // Security guard: DM-only providers make conversationKey≈user, but in group channels
      // another member could click the button and intercept a different user's form.
      if (state && state.channelUserKey !== update.channelUserKey) {
        this.logger.warn(
          `open_form_modal channelUserKey mismatch — state.channelUserKey=${state.channelUserKey} update.channelUserKey=${update.channelUserKey} conversationKey=${update.conversationKey}`,
        );
        return { executionId: state?.executionId ?? 'ignored' };
      }
      // §5.1(b) AI Multi Turn reply modal — "Reply" 버튼은 pendingFormModal 없이
      // openContext.modal='reply' 마커만 운반한다. 단일 TEXT_INPUT modal 을 연다.
      if (update.command.openContext.modal === 'reply') {
        if (isNativeFormAdapter(adapter)) {
          const result = await adapter.openFormModal({
            config,
            openContext: update.command.openContext,
            fields: [],
            conversationKey: update.conversationKey,
            nodeId: '',
            modalKind: 'reply',
          });
          if (result.httpResponse !== undefined) {
            return {
              executionId: state?.executionId ?? 'ignored',
              providerResponse: { body: result.httpResponse },
            };
          }
        } else {
          this.logger.warn(
            `open_form_modal(reply): adapter.openFormModal 미지원 — conversationKey=${update.conversationKey}`,
          );
        }
        return { executionId: state?.executionId ?? 'ignored' };
      }
      if (state?.pendingFormModal && isNativeFormAdapter(adapter)) {
        const result = await adapter.openFormModal({
          config,
          openContext: update.command.openContext,
          fields: state.pendingFormModal.fields,
          conversationKey: update.conversationKey,
          nodeId: state.pendingFormModal.nodeId,
          ...(state.pendingFormModal.title &&
          state.pendingFormModal.title.trim().length > 0
            ? { title: state.pendingFormModal.title }
            : {}),
        });
        if (result.httpResponse !== undefined) {
          return {
            executionId: state.executionId ?? 'ignored',
            providerResponse: { body: result.httpResponse },
          };
        }
      } else {
        this.logger.warn(
          `open_form_modal: pendingFormModal 없거나 adapter.openFormModal 미지원 — conversationKey=${update.conversationKey}`,
        );
      }
      return { executionId: state?.executionId ?? 'ignored' };
    }

    // §4.1 native modal — modal 일괄 제출. pendingFormModal.nodeId 로 EIA submit_form 단일 호출.
    if (update.command.kind === 'form_submission') {
      // Security guard: same channelUserKey check as open_form_modal.
      if (state && state.channelUserKey !== update.channelUserKey) {
        this.logger.warn(
          `form_submission channelUserKey mismatch — state.channelUserKey=${state.channelUserKey} update.channelUserKey=${update.channelUserKey} conversationKey=${update.conversationKey}`,
        );
        return { executionId: state?.executionId ?? 'ignored' };
      }
      const nodeId = state?.pendingFormModal?.nodeId;
      if (hasActiveExecution && nodeId) {
        // Concurrency guard (CCH race): acquire a per-conversation lock so a duplicate
        // submit (double-click / provider retry) can't fire two submit_form calls.
        // fail-open when redis unavailable (acquireLock returns true).
        const lockToken = randomUUID();
        const acquired = await this.channelConversationService.acquireLock(
          trigger.id,
          update.conversationKey,
          lockToken,
        );
        if (!acquired) {
          this.logger.warn(
            `form_submission 중복 제출 감지 — lock 미획득, skip: conversationKey=${update.conversationKey}`,
          );
          return { executionId: state?.executionId ?? 'ignored' };
        }
        try {
          // Security: filter submitted fields to only keys declared in pendingFormModal.
          // This prevents undefined-field injection and bounds Discord component count.
          const allowedNames = new Set(
            state.pendingFormModal!.fields.map((f) => f.name),
          );
          const filteredFields = Object.fromEntries(
            Object.entries(update.command.fields).filter(([k]) =>
              allowedNames.has(k),
            ),
          );

          // §4.1 step 4: client-side 값 검증 — submit_form 전 1차 게이트. 실패 시 interact 호출
          // 없이 provider 재표시 응답 + 버튼 재노출 (catch 경로와 동일한 best-effort re-noise).
          // pendingFormModal 유지 → 사용자가 정정 후 재제출 가능.
          // NOTE: scalar 전용. file 필드는 chat-channel native modal 미수용
          // (isFieldModalCompatible 배제)이라 modal 제출(form_submission)에 도달하지 않으므로
          // 여기서 file 검증은 불필요하다. file 검증(validateFileField)은 EIA/WS/UI 의
          // submit_form publisher chokepoint(execution-engine assertFormSubmissionValid)에서만 수행.
          const verr = validateFormSubmission(
            filteredFields,
            state.pendingFormModal!.fields,
          );
          if (verr) {
            this.logger.warn(
              `form_submission client-side 검증 실패 — field=${verr.field} msg=${verr.message} conversationKey=${update.conversationKey}`,
            );
            const r = isNativeFormAdapter(adapter)
              ? adapter.buildFormSubmissionResponse({
                  config,
                  validationError: verr,
                })
              : undefined;
            await this.reNoiseFormModal(update, state, config, adapter);
            if (r?.httpResponse !== undefined) {
              return {
                executionId: state.executionId!,
                providerResponse: { body: r.httpResponse },
              };
            }
            return { executionId: state.executionId! };
          }

          const ctx: InternalInteractionRequestContext = {
            executionId: state.executionId!,
            triggerId: trigger.id,
            scope: 'in_process_trusted',
          };
          const queued = await this.interactReportingEnqueueFailure(
            ctx,
            { command: 'submit_form', nodeId, data: filteredFields },
            trigger,
            state.executionId!,
          );
          if (!queued) {
            // 입력이 실행에 닿지 않았다. 모달 대기를 남기고 버튼을 다시 보내 같은 양식을 다시 내게 한다.
            // 성공 응답 대신 기본 응답으로 모달만 닫는다(REQ-CHAT-076, NERV Task `CLE-T-6ZTPZ8` 2번).
            await this.reNoiseFormModal(update, state, config, adapter);
            return { executionId: state.executionId! };
          }
          state.pendingFormModal = undefined;
          state.lastUpdateAt = new Date().toISOString();
          await this.channelConversationService.upsert(
            trigger.id,
            update.conversationKey,
            state,
          );
          if (isNativeFormAdapter(adapter)) {
            const r = adapter.buildFormSubmissionResponse({ config });
            if (r.httpResponse !== undefined) {
              return {
                executionId: state.executionId!,
                providerResponse: { body: r.httpResponse },
              };
            }
          }
          return { executionId: state.executionId! };
        } catch (err) {
          this.logger.warn(
            `form_submission submit_form 실패 — 검증 재안내: ${err instanceof Error ? err.message : String(err)}`,
          );
          const r = isNativeFormAdapter(adapter)
            ? adapter.buildFormSubmissionResponse({
                config,
                validationError: { message: FORM_VALIDATION_FAILED_DEFAULT },
              })
            : undefined;
          // §4.1 step 5: spec 에 따라 Discord 는 검증 실패 후 "양식 작성하기" 버튼을 재노출해
          // 사용자가 재시도할 수 있게 한다 (Interactions 응답 후 동일 modal 재전송 불가이므로
          // 별도 sendMessage 로 버튼 재발송). pendingFormModal 은 유지 (재클릭 가능).
          await this.reNoiseFormModal(update, state, config, adapter);
          if (r?.httpResponse !== undefined) {
            return {
              executionId: state.executionId ?? 'ignored',
              providerResponse: { body: r.httpResponse },
            };
          }
          return { executionId: state.executionId ?? 'ignored' };
        } finally {
          // 성공·검증실패·예외 모든 경로에서 lock 해제 — 정당한 재제출 (re-noise 후) 이 막히지 않도록.
          await this.channelConversationService.releaseLock(
            trigger.id,
            update.conversationKey,
            lockToken,
          );
        }
      }
      return { executionId: state?.executionId ?? 'ignored' };
    }

    // 활성 execution 이 있고 사용자 인터랙션 명령이면 in-process interact 호출.
    if (
      hasActiveExecution &&
      (update.command.kind === 'text_message' ||
        update.command.kind === 'button_callback' ||
        update.command.kind === 'contact_share' ||
        update.command.kind === 'file_upload')
    ) {
      // CCH-CV-03 (b) — execution 이 running/pending (waiting_for_input 미도달) 이면
      // Rationale R9 결정에 따라 대기 큐에 적재하지 않고 `executionStillRunning` 안내를
      // 발송한 뒤 update 를 무시한다 (202 ack). 인터랙션 forwarding (a) 는
      // waiting_for_input 에 도달한 경우에만 수행한다 (input-sequence 충돌 방지).
      if (activeStatus !== ExecutionStatus.WAITING_FOR_INPUT) {
        await this.sendExecutionStillRunningNotice(update, config, adapter);
        return this.ackDroppedUpdateAndIgnore(input, config, adapter);
      }
      // Form 다단계 시퀀스 진행 중이면 dispatcher 의 form handler 로 라우팅.
      if (
        state?.formState &&
        (update.command.kind === 'text_message' ||
          update.command.kind === 'contact_share' ||
          update.command.kind === 'file_upload')
      ) {
        await this.handleFormStep(trigger, state, update, config, adapter);
      } else if (
        update.command.kind === 'button_callback' &&
        isSopCallbackData(update.command.callbackData)
      ) {
        // SOP 확인 카드 · 선택지 버튼(CLE-CHAT-ADAPTER 「카드 응답」 「선택지」). 풀 수 없는 콜백과 지금 대기에
        // 없는 선택지는 명령을 부르지 않고 버린 update 의 수신 확인만 한다(Slack 카드 고쳐 쓰기도 하지 않는다).
        const sopDto = await this.resolveSopCallbackDto(
          state.executionId!,
          update.command.callbackData,
        );
        if (!sopDto) {
          this.logger.log(
            `chat-channel SOP 버튼 클릭을 버림 — 풀 수 없거나 지금 대기에 없는 선택지 ` +
              `(execution=${state.executionId} trigger=${trigger.id})`,
          );
          return this.ackDroppedUpdateAndIgnore(input, config, adapter);
        }
        await this.forwardToInteractionService(
          trigger,
          state.executionId!,
          update,
          config,
          adapter,
          sopDto,
        );
      } else {
        await this.forwardToInteractionService(
          trigger,
          state.executionId!,
          update,
          config,
          adapter,
        );
      }
      await adapter.ackInteraction(update, config);
      return { executionId: state.executionId! };
    }

    // 워크플로우를 끄면 채팅 채널로 새 실행이 생기지 않는다(NERV Task `CLE-T-XRWFMJ`). 막는 것은
    // 새 실행 시작뿐이라 이 관문은 새 실행을 시작하는 자리(아래 `/start` 취소 · `execute()`) 바로
    // 앞에 둔다. 위의 `/help` · `/cancel` · 대기 실행으로 가는 입력(답장 · 버튼 · 폼)은 워크플로우가
    // 꺼져 있어도 처리한다. 이미 진행 중인 실행은 끝까지 진행된다. 응답은 꺼진 트리거와 같은 202
    // ignored 다. 활성 실행이 있는 대화의 `/start` 도 여기서 끝나므로 기존 실행을 취소하지 않는다.
    // handshake(Slack url_verification · Discord PING)는 위에서 이미 답했다. 워크플로우를 꺼 둔 채
    // 채널을 연결해도 프로바이더의 URL 등록이 실패하지 않게 하려는 것이다(사용자 결정 2026-10-10).
    // 인터랙션에는 기본 응답(200)으로, 나머지는 202 로 답한다. 버린 클릭의 수신 확인은 보낸다.
    // dedup claim 은 풀지 않는다. rate limit 으로 ignored 가 되는 경로와 같다.
    // 이 관문이 뒤에 있어서 비활성 워크플로우로 오는 새 시작 입력도 위의 미지원 update 안내 · dedup ·
    // rate limit(한도를 넘으면 트리거 health 를 degraded 로 쓴다) · `enrichInbound`(Slack `files.info`
    // 같은 외부 호출)를 모두 거친다. 대기 실행으로 가는 입력과 같은 순서를 지키려는 것이다.
    if (
      await isWorkflowInactive(
        this.workflowRepository,
        trigger.workflowId,
        trigger.workspaceId,
      )
    ) {
      return this.ackDroppedUpdateAndIgnore(input, config, adapter);
    }

    // 같은 대화에서 새 실행을 시작하는 입력(`/start`, 활성 실행이 없는 대화의 일반 입력)은 대화 단위 시작
    // 잠금으로 한 번에 하나씩 처리한다(R-CC-38, NERV Task `CLE-T-QZ8RFC` · `CLE-T-8A055H`). 잠금 없이 두 입력이
    // 겹치면 둘 다 같은 옛 상태를 읽고 새 실행을 각각 만든다. 마지막 저장만 대화 상태에 남고 먼저 만든 실행은
    // 입력이 닿지 않는 채 계속 돈다. `/start` 와 일반 입력도 서로 겹칠 수 있어 같은 키 · 같은 용도로 잡는다.
    // 잠금을 잡지 못한 입력은 겹쳐 온 것으로 보고 버린다. Redis 가 없거나 오류면 잠금 없이 진행한다(fail-open).
    const startLockToken = randomUUID();
    const acquired = await this.channelConversationService.acquireLock(
      trigger.id,
      update.conversationKey,
      startLockToken,
      START_LOCK_TTL_SEC,
      'start',
    );
    if (!acquired) {
      this.logger.warn(
        `chat-channel 새 실행 시작 입력(${update.command.kind})이 같은 대화의 다른 시작과 겹쳐 버린다 (trigger=${trigger.id}, provider=${config.provider})`,
      );
      return this.dropOverlappingStartInput(input, update, config, adapter);
    }
    let started: { executionId: string; restarted: boolean };
    try {
      // 처음 읽은 대화 상태 뒤에 다른 입력이 먼저 끝나 대화를 새 실행에 이었으면 이 입력도 겹쳐 온 것이다.
      // 그대로 가면 방금 이은 실행을 두고 새 실행을 또 만든다.
      if (
        await this.conversationMovedToAnotherExecution(
          trigger.id,
          update.conversationKey,
          state?.executionId,
        )
      ) {
        this.logger.warn(
          `chat-channel 새 실행 시작 입력(${update.command.kind})이 같은 대화의 다른 시작 뒤에 처리돼 버린다 (trigger=${trigger.id}, provider=${config.provider})`,
        );
        return this.dropOverlappingStartInput(input, update, config, adapter);
      }

      // /start 는 활성 실행이 있어도 명령이 먼저다(CCH-CV-02/03, NERV Task `CLE-T-V4WVF2`).
      // 기존 실행을 실행 중지 경로(CLE-EXEC-CANCEL)로 취소한 뒤 아래에서 새로 시작한다.
      if (update.command.kind === 'start' && hasActiveExecution) {
        await this.stopForRestart(
          trigger.id,
          parsed.idempotencyKey,
          dedupToken,
          state.executionId!,
        );
      }

      // 새 execution 시작 (start 또는 활성 없음 / terminal 상태).
      let executionId: string;
      try {
        executionId = await this.executionEngineService.execute(
          trigger.workflowId,
          {
            __triggerSource: 'webhook',
            parameters: {},
            body: input.body,
            // 민감 헤더 마스킹 (spec 12-webhook §5.3) — chatChannel provider 서명 검증
            // (chatChannelInboundAuthenticator.verify)은 위에서 raw 로 이미 수행됨.
            headers: sanitizeResponseHeaders(input.headers),
            query: input.query,
            method: input.method,
            chatChannel: {
              provider: config.provider,
              conversationKey: update.conversationKey,
              channelUserKey: update.channelUserKey,
            },
          },
          {
            triggerId: trigger.id,
            // 엔진은 이 워크스페이스의 워크플로우만 실행한다(NERV Task `CLE-T-XYR067`).
            workspaceId: trigger.workspaceId,
            triggerType: 'webhook', // priority 3-tier(§4.3) — chat-channel 도 webhook 발화
            // §A.3 호출 이력 — chat-channel inbound 가 실제로 답하는 코드(202, 인터랙션 기본 응답이 있으면 200).
            sourceIp: clientIp,
            responseCode,
          },
        );
      } catch (err) {
        // 트리거의 워크플로우가 트리거의 워크스페이스에 없다(저장 경계 이전의 교차 행). 채팅 채널은
        // non-2xx 면 프로바이더가 재전송하거나 사용자에게 실패로 보이므로(R-CC-12) 202 ignored 로 답하고 운영
        // 신호로 degraded 를 남긴다. 메시지는 고정 문구다.
        if (err instanceof WorkflowNotFoundError) {
          await this.markChatChannelDegraded(
            trigger,
            CHAT_CHANNEL_WORKFLOW_MISSING_ERROR,
          );
          return this.ackDroppedUpdateAndIgnore(input, config, adapter);
        }
        throw err;
      }

      await this.channelConversationService.upsert(
        trigger.id,
        update.conversationKey,
        {
          executionId,
          threadId: 'default',
          channelUserKey: update.channelUserKey,
          startedAt: state?.startedAt ?? new Date().toISOString(),
          lastUpdateAt: new Date().toISOString(),
        },
      );

      await this.touchLastTriggeredAt(trigger);

      await adapter.ackInteraction(update, config);
      started = { executionId, restarted: hasActiveExecution };
    } finally {
      await this.channelConversationService.releaseLock(
        trigger.id,
        update.conversationKey,
        startLockToken,
        'start',
      );
    }

    const result: ChatChannelWebhookResult = {
      executionId: started.executionId,
      status: 'pending',
    };
    // `/start` 로 새 실행을 시작했으면 시작 잠금을 푼 뒤 시작 · 재시작 안내로 답한다(NERV Task `CLE-T-0400J6`).
    // `/start` 가 아닌 첫 메시지로 시작한 실행에는 안내하지 않는다(R-CC-27, CLE-CHAT-DATA-CONFIG Rationale).
    if (update.command.kind !== 'start') return result;
    const providerResponse = await this.notifyExecutionStarted(
      input,
      update,
      config,
      adapter,
      started.restarted,
    );
    return providerResponse ? { ...result, providerResponse } : result;
  }

  /**
   * 시작 잠금에서 밀린 새 실행 시작 입력을 버린다(R-CC-38, NERV Task `CLE-T-8A055H`).
   *
   * `/start` 는 안내 없이 버린다. 일반 입력은 활성 실행이 running/pending 일 때(CCH-CV-03(b))처럼
   * `executionStillRunning` 안내를 보낸 뒤 버린다. 다시 읽은 실행이 입력 대기여도 그 실행에 전달하지 않는다.
   * 응답은 버린 update 와 같고 dedup 선점은 풀지 않는다.
   */
  private async dropOverlappingStartInput(
    input: WebhookInput,
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<ChatChannelWebhookResult> {
    if (update.command.kind !== 'start') {
      await this.sendExecutionStillRunningNotice(update, config, adapter);
    }
    return this.ackDroppedUpdateAndIgnore(input, config, adapter);
  }

  /**
   * 시작 잠금을 잡은 뒤 대화 상태를 다시 읽어 처음 읽은 뒤 다른 실행으로 이어졌는지 본다(NERV Task `CLE-T-QZ8RFC`).
   *
   * 잠금을 잡기 전에 다른 새 실행 시작 입력이 잠금을 잡고 끝났으면 그 입력이 이은 새 실행이 대화 상태에 있다.
   * 처음 읽은 실행과 다른 실행을 가리킬 때만 `true` 다. 실행이 비었으면 옛 실행이 끝나 종결 이벤트가
   * 비운 것이므로 `false` 다. Redis 가 없거나 읽지 못하면 `lookup` 이 `null` 을 돌려 `false` 가 된다.
   */
  private async conversationMovedToAnotherExecution(
    triggerId: string,
    conversationKey: string,
    readExecutionId: string | null | undefined,
  ): Promise<boolean> {
    const current = await this.channelConversationService.lookup(
      triggerId,
      conversationKey,
    );
    const currentExecutionId = current?.executionId;
    if (currentExecutionId === null || currentExecutionId === undefined) {
      return false;
    }
    return currentExecutionId !== readExecutionId;
  }

  /**
   * /start 로 다시 시작하기 전에 대화의 기존 실행을 취소한다(NERV Task `CLE-T-V4WVF2`).
   *
   * 상태를 읽은 뒤 실행이 먼저 끝났거나(`INVALID_STATE`) 지워졌으면(404) 취소할 것이 없으므로
   * 그대로 새로 시작한다. 그 밖의 실패(취소를 큐에 넣지 못한 503 등)는 {@link ChatChannelErrorResponse} 로
   * 감싸 전파하고 `handleChatChannelWebhook` 이 원래 에러로 답한다(REQ-CHAT-064). 옛 실행을 남긴 채
   * 새 실행을 시작하면 대기 실행이 쌓인다.
   *
   * 프로바이더는 non-2xx 를 받으면 같은 update 를 다시 보낸다. 그 재전송이 되살아나도록 오류를 전파하기
   * 전에 update 의 dedup 선점을 푼다. 풀지 않으면 30초 동안 재전송이 `ignored` 로 끝나 `/start` 가
   * 유실된다. 이 요청이 잡은 선점만 푼다(`dedupToken`). `stop()` 이 선점 만료(30초)를 넘긴 뒤 실패하면
   * 그 사이 재전송이 새로 잡은 선점이 있을 수 있어서다(NERV Task `CLE-T-SKZABF`). 새 실행을 시작하다
   * 실패하는 경로(`execute()`)는 선점을 풀지 않는다. 그 경로는 202 로 답해 재전송이 없다(CLE-CHAT-CORE-FLOW).
   */
  private async stopForRestart(
    triggerId: string,
    idempotencyKey: string,
    dedupToken: string,
    executionId: string,
  ): Promise<void> {
    try {
      await this.executionsService.stop(executionId);
    } catch (err) {
      if (isAlreadyStoppedError(err)) {
        this.logger.log(
          `/start — 기존 실행 ${executionId} 이 이미 끝나 취소 없이 새로 시작한다`,
        );
        return;
      }
      await this.chatChannelDedup.release(
        triggerId,
        idempotencyKey,
        dedupToken,
      );
      throw new ChatChannelErrorResponse(err);
    }
  }

  /**
   * `/cancel` 로 대화의 활성 실행을 취소한다. 취소했으면 `stopped` 를 돌린다.
   *
   * 실행이 그사이 끝났거나(`INVALID_STATE`) 지워졌으면(404) 취소할 것이 없으므로 `already_ended` 를 돌린다.
   * 호출자는 두 경우 모두 매핑을 비우고, `already_ended` 에는 `noActiveExecution` 안내도 보낸다.
   * 취소를 재개 큐에 넣지 못했으면(503 `EXECUTION_ENQUEUE_FAILED`) 프로바이더에 5xx 를 내지 않는다.
   * 채널 건강도를 `degraded` 로 남기고 `enqueue_failed` 를 돌린다. 실행은 입력 대기에 그대로 있다. `/start` 의
   * 같은 실패는 전파한다(`stopForRestart`). 그 밖의 실패도 전파하고 `handleChatChannelWebhook` 이 202 로
   * 답한다(REQ-CHAT-056).
   * 근거: [채팅 채널 「인바운드 HTTP 응답 계약」](CLE-CHAT-CORE#인바운드-http-응답-계약), NERV Task `CLE-T-EQDYC1`.
   */
  private async stopForCancelCommand(
    trigger: Trigger,
    executionId: string,
  ): Promise<Exclude<CancelOutcome, 'no_active'>> {
    try {
      await this.executionsService.stop(executionId);
      return 'stopped';
    } catch (err) {
      if (isAlreadyStoppedError(err)) {
        this.logger.log(
          `/cancel — 실행 ${executionId} 이 이미 끝나 취소할 것이 없다`,
        );
        return 'already_ended';
      }
      if (isEnqueueFailedError(err)) {
        await this.markChatChannelEnqueueFailed(
          trigger,
          executionId,
          '/cancel',
        );
        return 'enqueue_failed';
      }
      throw err;
    }
  }

  /**
   * 취소할 실행이 없는 대화의 `/cancel` 에 `noActiveExecution` 안내로 답한다(NERV Task `CLE-T-A78V0M`,
   * 2026-11-19 사람 결정). 전달 방식은 {@link respondWithCommandNotice} 가 정한다.
   */
  private async notifyNoActiveExecution(
    input: WebhookInput,
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<InboundInteractionResponse | undefined> {
    return this.respondWithCommandNotice(
      input,
      update,
      config,
      adapter,
      resolveNoActiveExecutionMessage(
        config.languageHints,
        config.languageLocale,
      ),
      'noActiveExecution',
    );
  }

  /**
   * `/start` 가 새 실행을 시작했을 때 시작 안내(`executionStarted`)나 재시작 안내(`executionRestarted`)로 답한다
   * (NERV Task `CLE-T-0400J6`, 2026-11-20 사람 결정). 대화에 활성 실행이 있었으면 재시작 안내다. 기존 실행이
   * 그사이 끝나 취소 없이 시작한 경우도 사용자는 진행 중인 대화를 보고 `/start` 를 보냈으므로 재시작 안내다.
   * 전달 방식은 {@link notifyNoActiveExecution} 과 같다. 호출자는 시작 잠금을 푼 뒤 부른다.
   */
  private async notifyExecutionStarted(
    input: WebhookInput,
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
    restarted: boolean,
  ): Promise<InboundInteractionResponse | undefined> {
    const resolve = restarted
      ? resolveExecutionRestartedMessage
      : resolveExecutionStartedMessage;
    return this.respondWithCommandNotice(
      input,
      update,
      config,
      adapter,
      resolve(config.languageHints, config.languageLocale),
      restarted ? 'executionRestarted' : 'executionStarted',
    );
  }

  /**
   * 명령의 처리 결과를 알리는 안내로 답한다. 즉시 응답이 있는 프로바이더(Slack · Discord 슬래시 명령)는 그
   * 응답의 내용을 수신 문구 대신 이 안내로 채워 돌려준다. 채널에 따로 보내지 않는다. 즉시 응답이 없는
   * 프로바이더(Telegram)는 대화에 제어 안내를 보내고 `undefined` 를 돌려준다.
   *
   * 즉시 응답은 어댑터의 `defaultInteractionResponse` 에 수신 문구(`commandReceived`) 자리를 이 안내로 바꾼
   * 설정을 넘겨 만든다. 슬래시 명령의 기본 응답이 수신 문구라 그 자리만 바꾸면 프로바이더별 응답
   * 모양(Slack ephemeral · mrkdwn escape, Discord type 4 · flags 64 · 멘션 무력화)을 어댑터가 그대로 정한다.
   * 어댑터 인터페이스에 메서드를 더하지 않으려는 선택이다.
   */
  private async respondWithCommandNotice(
    input: WebhookInput,
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
    text: string,
    label: string,
  ): Promise<InboundInteractionResponse | undefined> {
    const immediate = adapter.defaultInteractionResponse?.(input.body, {
      ...config,
      languageHints: { ...config.languageHints, commandReceived: text },
    });
    if (immediate?.body !== undefined) return immediate;
    await this.sendBestEffortNotice(
      update.conversationKey,
      text,
      label,
      config,
      adapter,
    );
    return undefined;
  }

  /**
   * 대기 실행으로 명령을 보내고, 재개 큐에 넣지 못했다고 알리면 {@link markChatChannelEnqueueFailed} 로 남긴다.
   * 내부 신뢰 호출은 적재 실패를 던지지 않고 `accepted:false` 로 알리므로 호출마다 응답을 검사해야 한다. 그 검사를
   * 여기 한 곳에 둔다. `interact` 가 던지는 오류는 그대로 전파한다.
   *
   * @returns 큐에 넣었으면 `true`. 적재 실패를 알렸을 때만 `false` 다.
   */
  private async interactReportingEnqueueFailure(
    ctx: InternalInteractionRequestContext,
    dto: InteractDto,
    trigger: Trigger,
    executionId: string,
  ): Promise<boolean> {
    const ack = await this.interactionService.interact(ctx, dto);
    if (wasNotQueued(ack)) {
      await this.markChatChannelEnqueueFailed(
        trigger,
        executionId,
        dto.command,
      );
      return false;
    }
    return true;
  }

  /**
   * 대기 실행으로 보낼 명령을 재개 큐에 넣지 못했을 때 경고 로그를 남기고 채널 건강도를 `degraded` 로 바꾼다.
   * 프로바이더에는 호출자가 202 로 답한다. `healthy` 로는 다음 아웃바운드 발송이 성공할 때 돌아온다.
   * 근거: [채팅 채널 「채널 건강도」](CLE-CHAT-CORE#채널-건강도), NERV Task `CLE-T-EQDYC1`.
   */
  private async markChatChannelEnqueueFailed(
    trigger: Trigger,
    executionId: string,
    command: string,
  ): Promise<void> {
    this.logger.warn(
      `chat-channel '${command}' 을 재개 큐에 넣지 못했다. 202 로 답하고 채널을 degraded 로 둔다 ` +
        `(execution=${executionId} trigger=${trigger.id})`,
    );
    await this.markChatChannelDegraded(
      trigger,
      CHAT_CHANNEL_ENQUEUE_FAILED_ERROR,
    );
  }

  /**
   * §4.1 step 5 — form_submission 검증 실패 (client-side gate 또는 EIA reject) 후 "양식 작성하기"
   * 버튼을 재노출 (best-effort). Interactions 응답 후 동일 modal 재전송 불가이므로 별도 sendMessage.
   * pendingFormModal 은 호출자가 유지 (재클릭 가능). 실패는 swallow (logger.warn).
   */
  private async reNoiseFormModal(
    update: ChannelUpdate,
    state: { pendingFormModal?: { fields: unknown } },
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<void> {
    if (!state.pendingFormModal) return;
    try {
      // 처음 보낸 버튼과 같은 조회(`languageHints.formOpenLabel` → locale 기본값)로 라벨을 고른다.
      const openLabel = resolveFormOpenLabel(
        config.languageHints,
        config.languageLocale,
      );
      await adapter.sendMessage(
        {
          conversationKey: update.conversationKey,
          body: {
            kind: 'form_modal',
            openLabel,
            formConfig: { fields: state.pendingFormModal.fields },
          },
        },
        config,
      );
    } catch (reNoiseErr) {
      this.logger.warn(
        `form_submission 재안내 버튼 재발송 실패 (best-effort): ${reNoiseErr instanceof Error ? reNoiseErr.message : String(reNoiseErr)}`,
      );
    }
  }

  /**
   * Active execution 의 inbound 인터랙션 명령을 EIA InteractionService 로 in-process forwarding.
   * Spec [EIA-AU-08] — `scope: 'in_process_trusted'` 로 ctx 합성, token 검증 우회.
   *
   * **표면 불일치(409 `STATE_MISMATCH`) 는 graceful**: 본 메서드는 대기 노드의 인터랙션
   * 표면을 알지 못한 채 `text_message → submit_message` / `button_callback → click_button`
   * 로 고정 매핑한다. 따라서 form/buttons 대기 중 자유 텍스트가 도착하는 등의 조합은
   * publisher 사전 검증(실행 엔진 §7.5.1 표면 매트릭스)이 거부한다 — 종전엔 이 조합이
   * 빈 폼 제출·엉뚱한 포트 분기로 **조용히 오처리**됐다.
   *
   * 거부를 그대로 throw 하면 webhook 이 5xx 를 반환해 provider 가 같은 update 를 무한
   * 재시도한다. 따라서 삼키되 **반드시 warn 로그를 남긴다** (§10.9 "silent skip 금지" +
   * 본 파일의 모든 catch 관례). 추가로 F-2 (plan eia-command-waiting-surface-guard) 로,
   * 사용자에게 `languageHints.surfaceMismatch` best-effort 안내를 발송한다 — 종전엔 로그만
   * 남기고 사용자에게 아무 피드백이 없었다 (chat-channel CCH-ERR-04 "silently swallow 금지" 대칭).
   *
   * 삼키는 범위는 **`STATE_MISMATCH` 코드로 한정**한다. `ConflictException` 타입 전체로
   * 판정하면 `IDEMPOTENCY_KEY_CONFLICT` 등 다른 409 사유까지 흡수하게 된다(현재는 in-process
   * 호출이라 도달 불가하나 암묵적 안전 속성에 의존하지 않는다). `STATE_MISMATCH` 자체는
   * 표면 불일치 외에 "이미 waiting 을 벗어남"·"WAITING row 0/다중" race 도 포함하며, 어느
   * 쪽이든 provider 재시도로는 해결되지 않으므로 동일하게 삼킨다 — 원인 구분은 아래 로그의
   * 서버측 message 가 담는다.
   */
  private async forwardToInteractionService(
    trigger: Trigger,
    executionId: string,
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
    // SOP 카드 · 선택지 버튼처럼 호출자가 명령을 이미 정했으면 고정 매핑 대신 그 명령을 보낸다.
    resolvedDto?: InteractDto,
  ): Promise<void> {
    // text_message → submit_message (AI Multi Turn).
    // button_callback → click_button (Button Presentation, Phase 3 에서 구체화).
    // file_upload / contact_share → submit_form (Form, Phase 4 에서 구체화).
    // v1 PR-A 는 text_message → submit_message 만 의미 있음.
    //
    // nodeId 는 싣지 않는다 — chat-channel 고정 매핑은 대기 nodeId 를 알지 못하고,
    // `scope: 'in_process_trusted'` 는 publisher 의 nodeId 일치 검사에서 면제된다
    // (spec §7.5.1 exemption / F-1). 종전엔 존재 검사만 만족시키는 `nodeId: 'chat-channel'`
    // placeholder 를 실었으나, 실제 nodeId 가 아니라 오해를 낳아 제거했다.
    const ctx: InternalInteractionRequestContext = {
      executionId,
      triggerId: trigger.id,
      scope: 'in_process_trusted',
    };
    const dto: InteractDto | undefined =
      resolvedDto ??
      (update.command.kind === 'text_message'
        ? {
            command: 'submit_message',
            message: update.command.text,
          }
        : update.command.kind === 'button_callback'
          ? {
              command: 'click_button',
              buttonId: update.command.callbackData,
            }
          : undefined);
    // file_upload / contact_share — Phase 4 (Form) 에서 처리.
    if (!dto) return;
    try {
      await this.interactReportingEnqueueFailure(
        ctx,
        dto,
        trigger,
        executionId,
      );
    } catch (err) {
      const conflict =
        err instanceof ConflictException ? readErrorBody(err) : undefined;
      if (conflict?.code === 'STATE_MISMATCH') {
        this.logger.warn(
          `chat-channel inbound '${dto.command}' 이 현재 대기 표면과 맞지 않아 거부됨 ` +
            `(execution=${executionId} trigger=${trigger.id}): ${conflict.message ?? '(상세 없음)'}`,
        );
        // F-2 — 사용자에게 best-effort 안내 (form/buttons 대기 중 자유 텍스트 등).
        // 발송 실패는 swallow (안내 자체가 재시도 루프를 유발하면 안 됨).
        await this.sendSurfaceMismatchNotice(update, config, adapter);
        return;
      }
      throw err;
    }
  }

  /**
   * SOP 확인 카드 · 선택지 버튼의 콜백 데이터를 EIA 명령으로 바꾼다. 못 바꾸면 null 이다.
   *
   * - `sc:` → `submit_form`. 지금 대기 출력의 `pendingConfirmations` 가 배열이 아니면(확인 카드를 기다리는 노드가 아님)
   *   null 이다. 배열이면 `data` 는 `{ decision, caseId, actionId, version }` 이고 값은 콜백 데이터에서 그대로
   *   옮긴다. 카드 키는 대조하지 않고 빠진 키도 채우지 않는다([채팅 채널 어댑터 규약 「카드 응답」](CLE-CHAT-ADAPTER#카드-응답)).
   *   옛 카드의 응답은 노드가 걸러 지금 카드를 다시 보낸다.
   * - `sp:` → 지금 대기에 실린 `pendingChoices` 에서 같은 요청 건 · 절차의 문구를 찾아 `submit_message` 로 보낸다
   *   ([「선택지」](CLE-CHAT-ADAPTER#선택지)). 찾지 못하면(이미 다음 턴으로 넘어감 등) null.
   * - 형식이 틀린 콜백 데이터는 null.
   */
  private async resolveSopCallbackDto(
    executionId: string,
    callbackData: string,
  ): Promise<InteractDto | null> {
    const callback = parseSopCallbackData(callbackData);
    if (!callback) return null;
    const waitingConfig =
      await this.executionsService.getWaitingConversationConfig(executionId);
    if (callback.kind === 'card') {
      if (!hasSopCardList(waitingConfig)) return null;
      return {
        command: 'submit_form',
        data: {
          decision: callback.decision,
          caseId: callback.caseId,
          actionId: callback.actionId,
          version: callback.version,
        },
      };
    }
    const label = findSopChoiceLabel(
      waitingConfig,
      callback.caseId,
      callback.procedureId,
    );
    return label === null
      ? null
      : { command: 'submit_message', message: label };
  }

  /**
   * Spec I-6 — `parseUpdate` 가 null 반환 (group/bot/unsupported) 시 호출자가 안내 sendMessage 발송.
   * 봇 자기 메시지 (`from.is_bot=true`) 는 silent skip. 그 외 (group, unsupported) 는 안내 발송 후 무시.
   *
   * Telegram 모양(`message.chat`)만 읽는다. Slack Events API 의 DM 밖 메시지와 Discord 의 DM 밖 인터랙션은
   * 안내 없이 버린다. 채널에 안내를 쓰려면 봇에게 그 채널의 쓰기 권한이 있어야 하고 다른 구성원에게 소음이
   * 된다. DM 밖 슬래시 명령은 어댑터의 기본 응답이 본인에게만 보이는 groupChatRefusal 을 싣는다.
   * 2026-11-19 사람 결정(NERV 질문 `01a1f2b8-1979-7137-b882-faf2d0563083`), NERV Task `CLE-T-800D2Q` · `CLE-T-T8ZTG8`.
   *
   * 빈 문자열 override 는 없는 것으로 보고 기본 문구를 보낸다. Slack · Discord 의 DM 밖 슬래시 명령 응답과
   * 같은 처리다(NERV Task `CLE-T-X4NPWC`).
   */
  private async maybeNotifyIgnored(
    rawBody: unknown,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<void> {
    if (!rawBody || typeof rawBody !== 'object') return;
    const message = (rawBody as { message?: unknown }).message;
    if (!message || typeof message !== 'object') return;
    const chat = (message as { chat?: { id?: number; type?: string } }).chat;
    const from = (message as { from?: { is_bot?: boolean } }).from;
    if (!chat?.id) return;
    if (from?.is_bot === true) return; // 봇 메시지 — silent
    const chatType = chat.type ?? '';
    const isGroup = ['group', 'supergroup', 'channel'].includes(chatType);
    const announcement = isGroup
      ? (readLanguageHintOverride(config.languageHints, 'groupChatRefusal') ??
        GROUP_CHAT_REFUSAL_DEFAULT)
      : (readLanguageHintOverride(
          config.languageHints,
          'unsupportedMessageKind',
        ) ?? '지원하지 않는 메시지 형식입니다.');
    await this.sendBestEffortNotice(
      String(chat.id),
      announcement,
      'maybeNotifyIgnored',
      config,
      adapter,
    );
  }

  /**
   * Phase 4 (PR-C) — Form 다단계 시퀀스 한 step 처리.
   *
   * Spec [providers/telegram §5.3 / convention §4]:
   *   1. 사용자 응답을 partialFormData[currentField.name] = value 로 누적
   *   2. 클라이언트-side 검증 (type / required) — 실패 시 같은 필드 재질문
   *   3. 마지막 필드면 EIA submit_form 호출, 아니면 currentFieldIdx++ + 다음 prompt 발송
   *   4. EIA server-side validation 실패 시 currentFieldIdx 를 fieldErrors[0].field 로 되돌리고 재질문
   *      (v1 정책: catch → 안내 후 currentFieldIdx 유지. 정확한 EIA-RL-03 복원은 PR-E 보강)
   */
  private async handleFormStep(
    trigger: Trigger,
    state: NonNullable<
      Awaited<ReturnType<ChannelConversationService['lookup']>>
    >,
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<void> {
    if (!state.formState) return;
    const formState = state.formState;

    // formConfig 필드 정보를 가져와야 하는데, dispatcher 가 waiting_for_input 에서 받은 정보를
    // ChannelConversationState 에 같이 저장해두지 않음. v1 구현: state.formState 의 nodeId 와
    // partialFormData 로만 진행, field 정보 (name) 는 사용자 응답으로 추정 불가 → fallback 정책:
    //   - 각 응답을 `field_<currentFieldIdx>` key 로 저장. 실제 EIA submit_form 은 이 key 매핑이
    //     formConfig 와 어긋날 수 있어 v1 의 한계 — PR-E 에서 dispatcher 가 formConfig.fields 를
    //     state.formState.fieldsCatalog 로 함께 저장하도록 개선.

    const valueKey = `field_${formState.currentFieldIdx}`;
    let value: unknown = null;
    if (update.command.kind === 'text_message') value = update.command.text;
    else if (update.command.kind === 'contact_share')
      value = update.command.phone;
    else if (update.command.kind === 'file_upload')
      value = {
        fileId: update.command.fileId,
        mimeType: update.command.mimeType,
        // enrichInbound(files.info)가 채운 경우만 포함 (Slack).
        ...(update.command.filename
          ? { filename: update.command.filename }
          : {}),
        ...(update.command.urlPrivate
          ? { urlPrivate: update.command.urlPrivate }
          : {}),
      };

    formState.partialFormData[valueKey] = value;
    formState.currentFieldIdx += 1;

    // v1 stub: 사용자가 응답할 다음 필드가 있을지 dispatcher 가 알 수 없으므로 단순 정책 —
    // currentFieldIdx 가 일정 이하 (3) 면 계속 prompt 발송 (placeholder), 초과 시 submit_form.
    // 실 구현은 dispatcher 가 fieldsCatalog 를 state 에 저장하는 PR-E 보강 사항.
    const MAX_FIELDS_HEURISTIC = 10;
    if (formState.currentFieldIdx >= MAX_FIELDS_HEURISTIC) {
      try {
        const ctx: InternalInteractionRequestContext = {
          executionId: state.executionId!,
          triggerId: trigger.id,
          scope: 'in_process_trusted',
        };
        await this.interactReportingEnqueueFailure(
          ctx,
          {
            command: 'submit_form',
            nodeId: formState.nodeId,
            data: formState.partialFormData,
          },
          trigger,
          state.executionId!,
        );
        state.formState = undefined;
      } catch (err) {
        this.logger.warn(
          `handleFormStep submit_form 실패 — 재시도 안내: ${err instanceof Error ? err.message : String(err)}`,
        );
        // v1 정책: 사용자에게 처음부터 다시 안내 (Spec 의 fieldErrors[0].field 복원은 PR-E 보강).
        formState.currentFieldIdx = 0;
        formState.partialFormData = {};
        // control-plane 직접 발송 — sendBestEffortNotice 단일 chokepoint(escapeControlText 강제).
        await this.sendBestEffortNotice(
          update.conversationKey,
          readLanguageHintOverride(
            config.languageHints,
            'formValidationFailed',
          ) ?? FORM_VALIDATION_FAILED_DEFAULT,
          'formValidationFailed',
          config,
          adapter,
        );
      }
    } else {
      // 다음 필드 prompt — v1 stub: dispatcher 가 fieldsCatalog 없이는 정확한 prompt 생성 불가.
      // placeholder 안내 발송 (control-plane — sendBestEffortNotice 경유).
      await this.sendBestEffortNotice(
        update.conversationKey,
        readLanguageHintOverride(config.languageHints, 'formNextField') ??
          formNextFieldDefault(formState.currentFieldIdx + 1),
        'formNextField',
        config,
        adapter,
      );
    }

    state.lastUpdateAt = new Date().toISOString();
    await this.channelConversationService.upsert(
      trigger.id,
      update.conversationKey,
      state,
    );
  }

  /**
   * 비-terminal execution 의 status 를 반환 (terminal 이거나 미존재면 null).
   * CCH-CV-03 의 (a) waiting_for_input ↔ (b) running/pending 분기에 사용한다.
   * (이전 `isActiveExecution` boolean 을 status-aware 로 확장 — R9 결정 실현.)
   */
  private async getActiveExecutionStatus(
    executionId: string,
  ): Promise<ExecutionStatus | null> {
    const status = await this.executionsService.getStatusById(executionId);
    if (status == null) return null;
    const isTerminal =
      status === ExecutionStatus.COMPLETED ||
      status === ExecutionStatus.FAILED ||
      status === ExecutionStatus.CANCELLED;
    return isTerminal ? null : status;
  }

  /**
   * `lastTriggeredAt` 만 갱신한다 — **`save(trigger)` 를 쓰지 않는다.**
   *
   * `save` 는 엔티티를 통째로 저장하므로 요청 시작 시점에 읽은 `config` 까지 함께 쓴다.
   * 그 사이 동시 PATCH 가 `chatChannel.inboundSigningRef` 를 확립했다면 이 저장이 그것을
   * **되돌리고**, 인입 서명 검증이 fail-open 으로 돌아간다 — PATCH 끼리의 경합보다 훨씬 잦은
   * 경로다(인입 메시지마다 돈다).
   * (`/ai-review` `review/code/2026/09/14/19_07_43` concurrency WARNING#1.)
   *
   * **두 호출부가 이 한 함수를 공유한다.** 종전엔 같은 주석 5줄 + 코드 4줄이 두 자리에
   * 복제돼 있었고, 그 복제가 정확히 이 PR 을 물었다 — 한쪽만 회귀 테스트를 갖는 바람에
   * 다른 쪽은 되돌려도 전건 GREEN 이었다
   * (`review/code/2026/09/14/19_44_08` testing CRITICAL#2). 근거를 한 곳에만 둔다.
   *
   * `trigger.lastTriggeredAt` 을 in-memory 로도 갱신한다 — 호출부 이후 코드가 읽을 수 있다.
   */
  private async touchLastTriggeredAt(trigger: Trigger): Promise<void> {
    trigger.lastTriggeredAt = new Date();
    await this.triggerRepository.update(
      { id: trigger.id },
      { lastTriggeredAt: trigger.lastTriggeredAt },
    );
  }

  /**
   * CCH-NF-03 — per-chat 분당 rate-limit 초과 시 trigger 의 `chat_channel_health` 를
   * `degraded` 로 갱신 (CCH-SE-01 과 동일 DB 동작, 자동 비활성화 금지 — R-CC-19).
   * 이미 `degraded` 면 skip (폭주 중 중복 write 방지). best-effort — 실패는 swallow.
   */
  private async markChatChannelRateLimited(
    trigger: Trigger,
    limitPerMinute: number,
  ): Promise<void> {
    // 외부 입력(conversationKey)을 lastError 에 넣지 않는다 (관리자 UI stored-XSS
    // 표면 축소). 한도만 기록 — 어느 chat 인지는 운영 로그/메트릭 영역.
    await this.markChatChannelDegraded(
      trigger,
      `Inbound rate limit exceeded (${limitPerMinute}/min)`,
    );
  }

  /**
   * 트리거의 `chat_channel_health` 를 `degraded` 로 갱신하고 `lastError` 를 남긴다. 이미 `degraded`
   * 면 skip (폭주 중 중복 write 방지). 그래서 `lastError` 에는 먼저 `degraded` 가 된 원인의 문구가
   * 남는다. best-effort — 실패는 swallow. `lastError` 에는 외부 입력을 싣지 않는다.
   */
  private async markChatChannelDegraded(
    trigger: Trigger,
    lastError: string,
  ): Promise<void> {
    if (trigger.chatChannelHealth === 'degraded') return;
    try {
      await this.triggerRepository.update(
        { id: trigger.id },
        { chatChannelHealth: 'degraded', chatChannelLastError: lastError },
      );
    } catch (err) {
      this.logger.warn(
        `chat-channel degraded 갱신 실패 (triggerId=${trigger.id}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * `renderNode` 를 우회하는 **모든 control-plane 텍스트 직접 발송의 단일 chokepoint** (F-4).
   * 소비처: `sendExecutionStillRunningNotice` · `sendSurfaceMismatchNotice` · `maybeNotifyIgnored`
   * (groupChatRefusal/unsupportedMessageKind) · `/help` · `formValidationFailed` · `formNextField` ·
   * `respondWithCommandNotice`(Telegram 의 `noActiveExecution` · `executionStarted` · `executionRestarted`).
   * try/catch/warn 골격을 여기 모아, 발송 실패는 swallow(warn) — control-plane 안내가 재시도/추가
   * 안내 루프를 유발하지 않도록 한다.
   *
   * `text` 는 **평문**으로 전달한다 — `renderNode` 경로를 우회하므로 여기서 `adapter.escapeControlText`
   * 로 provider 표면에 맞게 escape 한다 (telegram MarkdownV2 / slack mrkdwn / discord 평문). escape 를
   * 이 헬퍼 안에 캡슐화해, 새 control-plane 안내가 이 경로를 쓰기만 하면 escape 누락이 구조적으로
   * 불가능하다 (default·operator override 모두 평문 — 수동 escape 불필요).
   */
  private async sendBestEffortNotice(
    conversationKey: string,
    text: string,
    label: string,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<void> {
    try {
      await adapter.sendMessage(
        {
          conversationKey,
          body: { kind: 'text', text: adapter.escapeControlText(text) },
        },
        config,
      );
    } catch (err) {
      this.logger.warn(
        `${label} sendMessage 실패 (conversationKey=${conversationKey}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * CCH-CV-03 (b) — execution 이 running/pending (waiting_for_input 미도달) 일 때
   * 채널에 `executionStillRunning` 안내를 발송한다 (update 는 호출자가 무시).
   * default 는 평문 — `sendBestEffortNotice` 가 provider 별로 escape 한다.
   */
  private async sendExecutionStillRunningNotice(
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<void> {
    const text =
      readLanguageHintOverride(config.languageHints, 'executionStillRunning') ??
      '워크플로우가 처리 중입니다. 잠시만 기다려 주세요.';
    await this.sendBestEffortNotice(
      update.conversationKey,
      text,
      'executionStillRunning',
      config,
      adapter,
    );
  }

  /**
   * F-2 (plan eia-command-waiting-surface-guard) — inbound 명령이 현재 대기 노드의 인터랙션
   * 표면과 맞지 않아 publisher 가 409 `STATE_MISMATCH` 로 거부했을 때, 사용자에게 best-effort
   * 안내 (`languageHints.surfaceMismatch`) 를 발송한다. 종전엔 warn 로그만 남기고 사용자에게
   * 아무 피드백이 없었다.
   *
   * default 는 평문 — `sendBestEffortNotice`(`adapter.escapeControlText`)가 provider 별로 escape 한다.
   */
  private async sendSurfaceMismatchNotice(
    update: ChannelUpdate,
    config: ChatChannelConfig,
    adapter: ChatChannelAdapter,
  ): Promise<void> {
    const text = resolveSurfaceMismatchMessage(
      config.languageHints,
      config.languageLocale,
    );
    await this.sendBestEffortNotice(
      update.conversationKey,
      text,
      'surfaceMismatch 안내',
      config,
      adapter,
    );
  }
}

/**
 * `ExecutionsService.stop` 이 취소할 실행이 없어서 거부했는지 본다. 실행 행이 없으면 404 이고 이미
 * 종결 상태면 422 `INVALID_STATE` 다(카탈로그 CLE-API-ERRCODES). HTTP 상태가 아니라 응답의 `code` 로
 * 판정해 상태 코드가 바뀌어도 같은 판정을 유지한다(NERV Task `CLE-T-B9CRCF` 에서 400 을 422 로 바꿨다).
 */
function isAlreadyStoppedError(err: unknown): boolean {
  if (err instanceof NotFoundException) return true;
  if (!(err instanceof HttpException)) return false;
  const response = err.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    (response as { code?: unknown }).code === 'INVALID_STATE'
  );
}

/**
 * 내부 신뢰 호출로 보낸 재개 명령을 `InteractionService` 가 큐에 넣지 못했다고 알렸는지 본다. 그 호출은
 * 503 을 던지지 않고 `accepted:false` 로 알린다. 응답이 없거나 `accepted` 가 `false` 가 아니면 적재 실패로
 * 읽지 않는다.
 */
function wasNotQueued(ack: InteractAckDto | undefined): boolean {
  return ack?.accepted === false;
}

/**
 * 취소를 재개 큐에 넣지 못한 503 `EXECUTION_ENQUEUE_FAILED` 인지 본다. `ExecutionsService.stop` 은 응답
 * 최상위에 `code` 를 둔다. API 규약의 `{ error: { code } }` 모양도 같은 실패로 읽는다.
 */
function isEnqueueFailedError(err: unknown): boolean {
  if (!(err instanceof HttpException)) return false;
  const response = err.getResponse();
  const topLevelCode =
    typeof response === 'object' && response !== null
      ? (response as { code?: unknown }).code
      : undefined;
  return (
    topLevelCode === 'EXECUTION_ENQUEUE_FAILED' ||
    readErrorBody(err)?.code === 'EXECUTION_ENQUEUE_FAILED'
  );
}

/**
 * 채팅 채널 인바운드가 `202` 로 바꾸지 않고 원래 에러로 답할 실패를 감싼다. `handleChatChannelWebhook` 은 처리
 * 중 오류를 모두 `202` 로 끝내는데(REQ-CHAT-056), 이 표지가 붙은 오류만 `cause` 를 다시 던진다. 지금은 `/start`
 * 의 기존 실행 취소 실패(REQ-CHAT-064) 하나다. 프로바이더가 그 update 를 다시 보내게 하려는 예외다.
 */
class ChatChannelErrorResponse extends Error {
  constructor(readonly cause: unknown) {
    super('chat-channel error response passthrough');
    this.name = 'ChatChannelErrorResponse';
  }
}

/**
 * 경로가 따로 정한 인터랙션 응답이 없을 때 어댑터의 기본 응답을 붙인다. 기본 응답의 `body` 가 없으면
 * 200 빈 본문이다. 기본 응답이 없으면 결과를 그대로 돌려준다(202).
 */
function withDefaultInteractionResponse(
  result: ChatChannelWebhookResult,
  fallback: InboundInteractionResponse | undefined,
): ChatChannelWebhookResult {
  if (!fallback || result.providerResponse) return result;
  return { ...result, providerResponse: fallback };
}

/**
 * NestJS `HttpException` 의 응답 body 에서 `{ error: { code, message } }` (API 규약 §5.3)
 * 를 추출한다.
 *
 * `err.message` 를 쓰면 안 된다 — `HttpException.initMessage()` 는 응답 객체의 **top-level**
 * `message` 만 message 로 승격하는데, 본 프로젝트의 예외는 `message` 를 `error` 아래에
 * 중첩하므로 `err.message` 가 항상 `'Conflict Exception'` 같은 클래스 기본 문자열이 된다.
 */
function readErrorBody(
  err: HttpException,
): { code?: string; message?: string } | undefined {
  const body = err.getResponse();
  if (!body || typeof body !== 'object') return undefined;
  const error = (body as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return {
    code: typeof code === 'string' ? code : undefined,
    message: typeof message === 'string' ? message : undefined,
  };
}

/**
 * 엔드포인트 경로에 맞는 웹훅 트리거가 없을 때의 404. 트리거는 있으나 그 워크플로우가 트리거의
 * 워크스페이스에 없을 때도 같은 본문이다(NERV Task `CLE-T-XYR067`). 둘을 구분하지 않는다.
 */
function webhookEndpointNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'TRIGGER_NOT_FOUND',
    message: 'Webhook endpoint not found',
  });
}
