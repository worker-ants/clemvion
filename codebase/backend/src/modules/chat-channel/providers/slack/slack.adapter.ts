import { Injectable, Logger } from '@nestjs/common';
import { SecretResolverService } from '../../../secret-store/secret-resolver.service';
import type {
  ChannelMessage,
  ChannelUpdate,
  ChatChannelConfig,
  ChatChannelInternalEvent,
  EiaEvent,
  FormModalField,
  FormSubmissionResult,
  InboundInteractionResponse,
  NativeFormAdapter,
  OpenFormModalParams,
  OpenFormModalResult,
  SendResult,
  SetupResult,
} from '../../types';
import { credentialRejectedError } from '../../types';
import {
  GROUP_CHAT_REFUSAL_DEFAULT,
  pickLocaleDefault,
  readLanguageHintOverride,
  resolveSopText,
  resolveCommandReceivedMessage,
  SLASH_HELP_DEFAULTS,
} from '../../shared/language-hint-defaults';
import { SlackClient } from './slack-client';
import { checkSlackResponseUrl } from './slack-response-url';
import { isSopCallbackData } from '../../shared/sop-card';
import { renderSlackEvent, escapeSlackMrkdwn } from './slack-message.renderer';
import {
  extractSlackChallenge,
  parseSlackUpdate,
  readSlackSlashInvocation,
  SLACK_SLASH_HELP_SUBCOMMAND,
} from './slack-update.parser';
import type { ChannelButton } from '../../types';

/**
 * Slack Chat Channel Adapter.
 *
 * Spec [providers/slack.md] — Web API + Events API + Interactivity 기반 Webhook-mode 어댑터.
 *
 * Spec 의 핵심 결정:
 *   - Webhook-mode only (R-S-3). Socket Mode 는 v2.
 *   - DM 첫 메시지 자동 start (R-S-9). slash command 는 보조 명령.
 *   - typing no-op (R-S-5). Slack Web API 미지원.
 *   - Form 다단계 텍스트 시퀀스 (Convention §4 / R-S-6). modal 은 v2.
 *   - inboundSigningRef = signing secret HMAC (R-S-1). Telegram server-issued 와 달리 사용자 입력.
 *     `SetupResult.issuedInboundSigning` 은 항상 비움.
 *
 * Phase 1: 핵심 함수 stub + signing 검증.
 * Phase 2 (현재): parseUpdate + setupChannel + Slack signing auth 경로.
 * Phase 3: renderNode + sendMessage (chat.postMessage / Block Kit / 시각형 v1 text).
 * Phase 4: bot token rotation 의 Slack 분기 + auth.revoke.
 */
/**
 * Slack 이 **자격 증명 거부**로 채우는 `auth.test` 의 `error` 값 — 이 값들과 아래 HTTP status 에만
 * `code` 를 부착한다 ([spec/conventions/chat-channel-adapter.md §1.1.2]).
 *
 * Slack 은 자격 증명 거부를 대개 **`HTTP 200` + `{ok:false, error}`** 로 알린다. status 로는
 * 판별할 수 없어서 `error` 값을 본다.
 *
 * **열거에 없는 값은 지금 동작 그대로 502 로 둔다.** *"당신 토큰이 잘못됐다"* 를 잘못 말하는
 * 것이 502 보다 나쁘다 — `ratelimited` 처럼 자격 증명 문제가 아닌 값이 여기 없는 이유다. 이
 * 목록은 Slack 이 문서화한 표준 auth 에러이고 **이 저장소 안에서 실측할 방법이 없다**(외부 API
 * 응답). 빠진 값이 드러나면 이 상수 한 곳만 늘린다.
 */
const SLACK_CREDENTIAL_REJECTED_ERRORS: ReadonlySet<string> = new Set([
  'invalid_auth',
  'not_authed',
  'account_inactive',
  'token_revoked',
  'token_expired',
]);

/**
 * `auth.test` 가 4xx 로 끝났을 때 **자격 증명 거부**로 판정하는 HTTP status. 본문이 JSON 이 아니면
 * client 가 `error` 를 `HTTP <status>` 로 합성하므로 위 집합으로는 가를 수 없다. 그래서 client 가
 * 함께 싣는 `status` 를 본다(Discord `DISCORD_CREDENTIAL_REJECTED_STATUSES` 와 같은 규칙).
 */
const SLACK_CREDENTIAL_REJECTED_STATUSES: readonly number[] = [401, 403];

@Injectable()
export class SlackAdapter implements NativeFormAdapter {
  private readonly logger = new Logger(SlackAdapter.name);
  readonly provider = 'slack';
  /** Slack 은 views.open modal 지원 — §4.1 native form modal (file 외 전 필드 수용). */
  readonly supportsNativeForm = true as const;

  constructor(
    private readonly client: SlackClient,
    private readonly secrets: SecretResolverService,
  ) {}

  private async resolveBotToken(config: ChatChannelConfig): Promise<string> {
    if (!config.botTokenRef) {
      throw new Error(
        'SlackAdapter: botTokenRef 미설정 — setupChannel 이전 상태.',
      );
    }
    return this.secrets.resolve(config.botTokenRef);
  }

  /**
   * Spec §3.1 — `auth.test` 로 bot identity 캐시.
   * Events API Request URL 은 Slack 앱 manifest 의 사전 등록 — 어댑터가 API 로 등록 안 함 (R-S-2).
   * `issuedInboundSigning` 은 비움 — Slack 의 signing secret 은 provider-issued (사용자 입력),
   * caller (TriggersService) 가 사용자 입력값을 직접 SecretResolver.rotate 로 보관
   * (UPSERT — `setupChannel` 은 생성 · `chatChannel` 이 실린 PATCH · 봇 토큰 재발급 세 갈래에서
   * 재호출되는 멱등 함수라 중복 시 throw 하는 `store` 로는 두 번째 호출부터 깨진다. 트리거를 켤
   * 때는 부르지 않는다 — [채팅 채널 「어댑터 라이프사이클」](CLE-CHAT-CORE#어댑터-라이프사이클) REQ-CHAT-003).
   */
  async setupChannel(
    config: ChatChannelConfig,
    _callbackUrl: string,
  ): Promise<SetupResult> {
    const botToken = await this.resolveBotToken(config);
    const result = await this.client.authTest(botToken);
    if (!result.ok) {
      const reason = result.error ?? 'unknown';
      const message = `Slack auth.test failed: ${reason}`;
      // 자격 증명 축만 `code` 로 선언 — 그 밖은 generic(호출자가 502).
      const rejected =
        SLACK_CREDENTIAL_REJECTED_ERRORS.has(reason) ||
        (result.status !== undefined &&
          SLACK_CREDENTIAL_REJECTED_STATUSES.includes(result.status));
      throw rejected ? credentialRejectedError(message) : new Error(message);
    }
    const botId = result.user_id ?? result.bot_id;
    const username = result.user ?? result.bot_id ?? 'slack-bot';
    if (!botId) {
      throw new Error('Slack auth.test 응답에 user_id / bot_id 모두 없음');
    }
    const botIdentity = {
      // Slack 의 user_id 는 'U...' / bot_id 는 'B...' 형식 문자열. types 의 botId 가 number 라
      // 의미상 맞지 않지만 botIdentity slot 의 SoT 인 Convention §2.3 의 number 약속을 깨지 않기
      // 위해 hashCode 로 변환 (provider 별 한정 — Slack identity 의 의미는 username + teamId).
      botId: hashStringToInt(botId),
      username,
      teamId: result.team_id,
    };
    return {
      registeredAt: new Date().toISOString(),
      identity: { botId: botIdentity.botId, username, teamId: result.team_id },
      configUpdates: { botIdentity },
      // Slack 은 provider-issued — 발급한 plaintext 없음.
    };
  }

  /**
   * Spec §3.2 — best-effort no-op. Slack 앱 uninstall 은 사용자가 workspace 에서 직접.
   * Bot token rotation 의 24h grace 종료 시 별 cron 이 `auth.revoke` 호출 — 본 함수 책임 아님.
   */
  teardownChannel(_config: ChatChannelConfig): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Spec §4 — Events API / Interactivity / Slash Commands 3종 envelope 분기.
   * 본 함수는 pure — DB 미접근, 외부 API 미호출 (Convention §1.1).
   * url_verification 케이스는 null 이다. `{ challenge }` 200 응답은 {@link handshakeResponse} 가 정한다.
   * file_shared 의 mimeType 은 placeholder 로 반환, caller 가 files.info 보강 (R-S-7).
   */
  parseUpdate(
    raw: unknown,
    _config: ChatChannelConfig,
  ): Promise<ChannelUpdate | null> {
    return Promise.resolve(parseSlackUpdate(raw));
  }

  /**
   * Spec §5 인터랙션 노드 UI 매핑 (Phase 3).
   * 본 함수는 pure — ChannelMessage 합성만, sendMessage 가 실제 외부 호출.
   * conversationKey 는 dispatcher 가 보정 (Telegram renderer 와 동일 패턴).
   */
  renderNode(
    event: EiaEvent | ChatChannelInternalEvent,
    config: ChatChannelConfig,
  ): Promise<ChannelMessage[]> {
    return Promise.resolve(renderSlackEvent(event, config));
  }

  /**
   * Spec §3 / §5 — ChannelMessage 를 Slack chat.postMessage 호출로 분기.
   * typing → no-op (R-S-5). image → v1 미지원 (fallbackText 로 text 발송).
   */
  async sendMessage(
    message: ChannelMessage,
    config: ChatChannelConfig,
  ): Promise<SendResult> {
    if (message.body.kind === 'typing') {
      // Slack 은 server-initiated typing indicator 미지원. silent skip + dummy SendResult.
      return { externalMsgId: '', sentAt: new Date().toISOString() };
    }
    const botToken = await this.resolveBotToken(config);
    const channel = message.conversationKey;
    if (!channel) {
      throw new Error('SlackAdapter.sendMessage: conversationKey 누락');
    }

    if (message.body.kind === 'text') {
      const res = await this.client.chatPostMessage(botToken, {
        channel,
        text: message.body.text,
      });
      return wrapSendResult(res, 'chat.postMessage');
    }
    if (message.body.kind === 'buttons') {
      const blocks = buildActionsBlocks(
        message.body.text,
        message.body.buttons,
      );
      const res = await this.client.chatPostMessage(botToken, {
        channel,
        text: message.body.text,
        blocks,
      });
      return wrapSendResult(res, 'chat.postMessage(buttons)');
    }
    if (message.body.kind === 'form_prompt') {
      // v1 다단계 — 단순 text prompt + hint 표기 (Block Kit input 은 v2 modal).
      const hintNote = message.body.hint ? `\n_(${message.body.hint})_` : '';
      const res = await this.client.chatPostMessage(botToken, {
        channel,
        text: `${message.body.label}${hintNote}`,
      });
      return wrapSendResult(res, 'chat.postMessage(form_prompt)');
    }
    if (message.body.kind === 'form_modal') {
      // §4.1 native modal 게이팅 — "양식 작성하기" 버튼 메시지. 클릭 시 openFormModal 가
      // views.open 으로 modal 을 연다 (action_id '__open_form__' 로 parseUpdate 가 분기).
      const openLabel = message.body.openLabel;
      const blocks = [
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: '__open_form__',
              text: { type: 'plain_text', text: openLabel },
            },
          ],
        },
      ];
      const res = await this.client.chatPostMessage(botToken, {
        channel,
        text: openLabel,
        blocks,
      });
      return wrapSendResult(res, 'chat.postMessage(form_modal)');
    }
    if (message.body.kind === 'image') {
      const imageBody = message.body;
      // 실 PNG 업로드 (files.uploadV2). 실패 시 fallbackText 로 text 발송 (R-S §5.4).
      const uploaded = await this.client.filesUploadV2(botToken, {
        channel_id: channel,
        filename: 'image.png',
        file: imageBody.bytes,
        initial_comment: imageBody.caption,
      });
      if (uploaded.ok) {
        return { externalMsgId: '', sentAt: new Date().toISOString() };
      }
      this.logger.warn(
        `files.uploadV2 실패 — text fallback: ${uploaded.error ?? 'unknown'}`,
      );
      const text = imageBody.caption ?? imageBody.fallbackText;
      const res = await this.client.chatPostMessage(botToken, {
        channel,
        text,
      });
      return wrapSendResult(res, 'chat.postMessage(image fallback)');
    }
    // exhaustive guard.
    return { externalMsgId: '', sentAt: new Date().toISOString() };
  }

  /**
   * Spec §4.2 — Slack Interactivity 의 3초 ack(HTTP 200 빈 본문)는 {@link defaultInteractionResponse}
   * 를 HooksService 가 응답에 싣는다. 본 함수는 비동기 후속 갱신: button_callback 의 response_url 로 replace_original POST
   * 하여 메시지를 "선택 완료" 로 갱신한다 (1시간 유효, response_url 자체가 인증된 URL —
   * botToken 불필요). responseUrl 부재 / button 외 command 면 noop.
   *
   * `response_url` 은 인바운드 본문에서 온 값이라 Slack 주소({@link checkSlackResponseUrl})가 아니면 요청하지 않고
   * 경고만 남긴다. 리다이렉트도 따라가지 않는다.
   *
   * SOP 확인 카드 · 선택지 버튼(`sc:` · `sp:`)은 예외다. 카드 문구(`section` 블록)를 남기고 `actions` 블록만
   * `<sopSelectedPrefix> <누른 버튼 글자>` 한 줄의 `context` 블록으로 바꾼다
   * ([Slack 어댑터 — 발송 「SOP 확인 카드와 선택지」](CLE-CHAT-SLACK-OUTBOUND#sop-확인-카드와-선택지)).
   * 원본 블록(`messageBlocks`)이 없으면 카드 문구를 지우지 않도록 고쳐 쓰지 않는다.
   */
  async ackInteraction(
    update: ChannelUpdate,
    config: ChatChannelConfig,
  ): Promise<void> {
    if (!update.responseUrl || update.command.kind !== 'button_callback') {
      return;
    }
    const check = checkSlackResponseUrl(update.responseUrl);
    if (!check.allowed) {
      this.logger.warn(
        `ackInteraction response_url 이 Slack 주소가 아니라 요청하지 않음: ${check.target}`,
      );
      return;
    }
    let payload: Record<string, unknown>;
    if (isSopCallbackData(update.command.callbackData)) {
      if (!Array.isArray(update.messageBlocks)) return;
      const selected = `${resolveSopText(
        'sopSelectedPrefix',
        config.languageHints,
        config.languageLocale,
      )} ${update.clickedLabel ?? ''}`.trim();
      payload = {
        replace_original: true,
        text: selected,
        blocks: replaceSopActionsBlocks(update.messageBlocks, selected),
      };
    } else {
      payload = {
        replace_original: true,
        text:
          readLanguageHintOverride(config.languageHints, 'selectionDone') ??
          '선택 완료',
      };
    }
    try {
      await fetch(update.responseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
      });
    } catch (err) {
      this.logger.warn(
        `ackInteraction response_url POST 실패: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * control-plane 안내 escape — slack mrkdwn 은 `<`, `>`, `&` 만 escape 대상 (renderNode 경로와
   * 동일 규칙, escapeSlackMrkdwn). 마침표 등 일반 문장부호는 그대로 렌더된다.
   */
  escapeControlText(text: string): string {
    return escapeSlackMrkdwn(text);
  }

  /**
   * §4.1 / R-S-7 — file_shared event 의 file_upload command 를 files.info 1회 호출로
   * 보강한다 (mimeType/filename/urlPrivate). parseUpdate 는 pure 계약상 외부 호출 불가라
   * placeholder mimeType 만 채우므로, HooksService 가 parseUpdate 직후 본 메서드를 호출한다.
   * file_upload 외 command 는 그대로 반환.
   */
  async enrichInbound(
    update: ChannelUpdate,
    config: ChatChannelConfig,
  ): Promise<ChannelUpdate> {
    if (update.command.kind !== 'file_upload') return update;
    try {
      const botToken = await this.resolveBotToken(config);
      const info = await this.client.filesInfo(botToken, update.command.fileId);
      if (info.ok && info.file) {
        return {
          ...update,
          command: {
            ...update.command,
            mimeType: info.file.mimetype ?? update.command.mimeType,
            filename: info.file.name ?? update.command.filename,
            urlPrivate: info.file.url_private ?? update.command.urlPrivate,
          },
        };
      }
    } catch (err) {
      this.logger.warn(
        `enrichInbound files.info 실패 — placeholder mimeType 유지: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return update;
  }

  /**
   * §4.1 native modal open — `open_form_modal` command 처리 시 HooksService 가 호출.
   * Slack 은 `views.open(trigger_id, view)` API 로 modal 을 즉시 연다 (HTTP 응답 body 아님 →
   * OpenFormModalResult.httpResponse 미설정). block_id = field name (parseUpdate 가 block_id 를
   * field name 으로 읽음). private_metadata = conversationKey (view_submission 에서 복원).
   * SoT: spec/conventions/chat-channel-adapter.md §4.1 / providers/slack §5.3.
   */
  async openFormModal(
    params: OpenFormModalParams,
  ): Promise<OpenFormModalResult> {
    const botToken = await this.resolveBotToken(params.config);
    const view = {
      type: 'modal',
      callback_id: 'clemvion_form',
      private_metadata: params.conversationKey,
      title: { type: 'plain_text', text: '양식' },
      submit: { type: 'plain_text', text: '제출' },
      close: { type: 'plain_text', text: '취소' },
      blocks: params.fields.map(toInputBlock),
    };
    await this.client.viewsOpen(botToken, {
      trigger_id: params.openContext.triggerId,
      view,
    });
    return {};
  }

  /**
   * §4.1 native modal 제출의 Slack HTTP 응답 합성. validationError 가 있으면
   * `{ response_action: 'errors', errors }` 로 modal 을 error 와 함께 재표시 (block_id 키),
   * 없으면 빈 body (Slack 이 modal 을 성공 close).
   * SoT: spec/conventions/chat-channel-adapter.md §4.1 step 5.
   */
  buildFormSubmissionResponse(params: {
    config: ChatChannelConfig;
    validationError?: { field?: string; message: string };
  }): FormSubmissionResult {
    if (params.validationError) {
      return {
        httpResponse: {
          response_action: 'errors',
          errors: {
            [params.validationError.field ?? 'form']:
              params.validationError.message,
          },
        },
      };
    }
    return {};
  }

  /**
   * [Convention chat-channel-adapter §1 revokeBotToken 옵션] Bot token rotation 24h grace
   * 종료 시점에 이전 token 을 Slack `auth.revoke` API 로 무효화.
   *
   * - 외부 API 실패는 caller 에 propagate 하지 않고 swallow — caller (TriggersService) 의
   *   secret_store cleanup 을 차단하지 않는 best-effort.
   * - Telegram / Discord 등 다른 provider 는 본 메서드 미구현 (`undefined`).
   */
  async revokeBotToken(oldBotToken: string): Promise<void> {
    try {
      await this.client.authRevoke(oldBotToken);
    } catch {
      // best-effort — caller 가 swallow 보장하지만 방어적으로도 swallow.
    }
  }

  /**
   * Request URL 을 등록할 때 오는 url_verification 에 challenge 를 그대로 돌려준다(Spec CLE-CHAT-SLACK).
   * challenge 가 비어 있지 않은 문자열일 때만 답한다. 그 밖의 본문은 `undefined` 라 update 처리로 간다.
   * pure — 외부 호출 없음.
   */
  handshakeResponse(
    raw: unknown,
    _config: ChatChannelConfig,
  ): InboundInteractionResponse | undefined {
    const challenge = extractSlackChallenge(raw);
    return challenge === null ? undefined : { body: { challenge } };
  }

  /**
   * Slack 이 3초 안 `200` 을 요구하는 요청의 기본 응답(Spec CLE-CHAT-SLACK 「인바운드 응답」).
   * 처리 결과와 무관하게 받았다는 것만 알린다. 트리거가 꺼져 있어도 HooksService 가 이 응답으로 답한다.
   *
   * - Interactivity(block_actions · view_submission): `200` 빈 본문. form `payload=<JSON>` 으로
   *   오므로 `payload` 문자열 필드로 가른다(`parseSlackUpdate` 와 같은 판정). 메시지 갱신은
   *   {@link ackInteraction} 이 `response_url` 로 따로 한다. view_submission 의 검증 실패 응답
   *   (`response_action: errors`)은 경로별 응답이 이 값보다 앞선다.
   * - DM 밖에서 친 슬래시 명령: 하위 명령과 상관없이 본인에게만 보이는 groupChatRefusal 안내
   *   (`languageHints.groupChatRefusal` 나 기본 문구)다. 파서는 이 명령을 실행으로 보내지 않는다
   *   (Spec CLE-CHAT-SLACK R-S-4, NERV Task `CLE-T-JK3ERX`).
   * - 슬래시 명령: 본인에게만 보이는 `{ response_type: 'ephemeral', text }`. `help` 는 도움말
   *   (`languageHints.help` 나 기본 문구), 나머지는 수신 문구(`languageHints.commandReceived` 나 기본
   *   문구)다. 슬래시 명령인지와 하위 명령은 {@link readSlackSlashInvocation} 이 파서와 같은 규칙으로
   *   정한다. Discord 슬래시 명령 선례(2026-11-12, NERV Task `CLE-T-TSEP9G`)를 따른다. NERV Task
   *   `CLE-T-MGZRRP`.
   * - Events API · url_verification 은 `undefined` 라 지금처럼 `202` · 핸드셰이크 응답이다.
   *
   * pure — 외부 호출 없음.
   */
  defaultInteractionResponse(
    raw: unknown,
    config: ChatChannelConfig,
  ): InboundInteractionResponse | undefined {
    if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as { payload?: unknown }).payload === 'string'
    ) {
      return {};
    }
    const slash = readSlackSlashInvocation(raw);
    if (!slash) return undefined;
    const text = !slash.directMessage
      ? (readLanguageHintOverride(config.languageHints, 'groupChatRefusal') ??
        GROUP_CHAT_REFUSAL_DEFAULT)
      : slash.subCommand === SLACK_SLASH_HELP_SUBCOMMAND
        ? resolveSlackHelpText(slash.command, config)
        : resolveCommandReceivedMessage(
            config.languageHints,
            config.languageLocale,
          );
    // 응답 text 는 mrkdwn 으로 렌더된다. 다른 안내 문구(escapeControlText)처럼 & < > 를 escape 한다.
    return {
      body: { response_type: 'ephemeral', text: escapeSlackMrkdwn(text) },
    };
  }
}

/**
 * 슬래시 명령 이름이 비어 있을 때 도움말에 넣을 이름. 가이드가 Slack 앱 manifest 에 등록하라고
 * 안내하는 기본값이다.
 */
const SLACK_DEFAULT_SLASH_COMMAND = 'workflow';

/**
 * `languageHints.help` 가 있으면 그 문구를 그대로 쓴다(`{prefix}` 를 바꾸지 않는다). 없으면 Discord 와
 * 같은 locale 기본 도움말({@link SLASH_HELP_DEFAULTS})에 요청의 명령 이름을 넣는다. Slack 은 명령 이름을 앱 manifest 에서 정하고
 * 요청마다 `command` 로 보내 주므로 `languageHints.slashPrefix` 대신 그 값을 쓴다.
 */
function resolveSlackHelpText(
  command: string,
  config: ChatChannelConfig,
): string {
  const override = readLanguageHintOverride(config.languageHints, 'help');
  if (override !== undefined) return override;
  const prefix = command.replace(/^\/+/, '') || SLACK_DEFAULT_SLASH_COMMAND;
  return pickLocaleDefault(SLASH_HELP_DEFAULTS, config.languageLocale)
    .split('{prefix}')
    .join(prefix);
}

/**
 * Slack 의 string id (`U...` / `B...`) 를 Convention 의 `botId: number` 슬롯에 채우기 위한
 * deterministic int hash. 충돌 가능성 무시할 수준 (32bit) + Slack workspace 내 unique 필요 없음
 * (caller 가 botId 를 키로 쓸 일 없음 — username + teamId 가 실제 식별자).
 */
function hashStringToInt(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/** Slack `actions` 블록 하나에 넣을 수 있는 요소 수. */
const SLACK_ACTIONS_BLOCK_ELEMENT_LIMIT = 25;

/**
 * Slack Block Kit actions block 으로 ChannelButton[] 변환 (Spec §5.2). Presentation 버튼은 25개까지
 * 넣는다. SOP 선택지 버튼(`sp:` · `sc:`)은 25개를 넘으면 다음 `actions` 블록으로 잇는다
 * ([Slack 어댑터 — 발송 「SOP 확인 카드와 선택지」](CLE-CHAT-SLACK-OUTBOUND#sop-확인-카드와-선택지)).
 */
function buildActionsBlocks(text: string, buttons: ChannelButton[]): unknown[] {
  const elements = buttons.map((b) => {
    if (b.type === 'link' && b.url) {
      return {
        type: 'button',
        text: { type: 'plain_text', text: b.label },
        url: b.url,
      };
    }
    return {
      type: 'button',
      text: { type: 'plain_text', text: b.label },
      value: b.id,
      action_id: `btn_${b.id}`,
      ...(b.style === 'primary' || b.style === 'danger'
        ? { style: b.style }
        : {}),
    };
  });
  const isSop =
    buttons.length > 0 &&
    buttons.every((b) => b.type === 'callback' && isSopCallbackData(b.id));
  const blocks: unknown[] = [
    { type: 'section', text: { type: 'mrkdwn', text } },
  ];
  if (!isSop) {
    blocks.push({
      type: 'actions',
      elements: elements.slice(0, SLACK_ACTIONS_BLOCK_ELEMENT_LIMIT),
    });
    return blocks;
  }
  for (let i = 0; i < elements.length; i += SLACK_ACTIONS_BLOCK_ELEMENT_LIMIT) {
    blocks.push({
      type: 'actions',
      elements: elements.slice(i, i + SLACK_ACTIONS_BLOCK_ELEMENT_LIMIT),
    });
  }
  return blocks;
}

/**
 * SOP 카드 · 선택지 클릭 뒤 원본 블록을 고쳐 쓴다. 첫 `actions` 블록 자리에 `selected` 한 줄의 `context`
 * 블록(`plain_text` 요소 하나, mrkdwn 으로 해석하지 않음)을 두고 나머지 `actions` 블록은 뺀다. 그 밖의 블록은
 * 그대로 둔다.
 */
export function replaceSopActionsBlocks(
  blocks: unknown[],
  selected: string,
): unknown[] {
  const out: unknown[] = [];
  let replaced = false;
  for (const block of blocks) {
    const isActions =
      typeof block === 'object' &&
      block !== null &&
      (block as { type?: unknown }).type === 'actions';
    if (!isActions) {
      out.push(block);
      continue;
    }
    if (replaced) continue;
    replaced = true;
    out.push({
      type: 'context',
      elements: [{ type: 'plain_text', text: selected }],
    });
  }
  return out;
}

/**
 * §4.1 FormModalField → Slack input block. block_id = field name (parseUpdate 가 block_id 를
 * field name 으로 읽음). element action_id 는 상수 'v' (parseUpdate 가 inner key 무관 값 읽음).
 * SoT: spec/conventions/chat-channel-adapter.md §4.1 / providers/slack §5.3.
 */
function toInputBlock(f: FormModalField): Record<string, unknown> {
  return {
    type: 'input',
    block_id: f.name,
    optional: !f.required,
    label: { type: 'plain_text', text: f.label },
    element: toInputElement(f),
  };
}

function toInputElement(f: FormModalField): Record<string, unknown> {
  switch (f.type) {
    case 'textarea':
      return { type: 'plain_text_input', action_id: 'v', multiline: true };
    case 'select':
    case 'radio':
      return {
        type: 'static_select',
        action_id: 'v',
        options: (f.options ?? []).map((o) => ({
          text: { type: 'plain_text', text: o.label },
          value: o.value,
        })),
      };
    case 'date':
      return { type: 'datepicker', action_id: 'v' };
    case 'checkbox':
      return {
        type: 'checkboxes',
        action_id: 'v',
        options: (f.options ?? []).map((o) => ({
          text: { type: 'plain_text', text: o.label },
          value: o.value,
        })),
      };
    // text / email / number / phone (+ unknown fallback)
    default:
      return { type: 'plain_text_input', action_id: 'v' };
  }
}

function wrapSendResult(
  res: { ok: boolean; ts?: string; channel?: string; error?: string },
  context: string,
): SendResult {
  if (!res.ok) {
    throw new Error(`Slack ${context} failed: ${res.error ?? 'unknown'}`);
  }
  return {
    externalMsgId: res.ts ?? '',
    sentAt: new Date().toISOString(),
  };
}
