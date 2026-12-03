import { Injectable, Logger } from '@nestjs/common';
import { describeClientFailure } from '../client-failure';

/**
 * Telegram Bot API HTTP client.
 *
 * Spec [providers/telegram §3] — `https://api.telegram.org/bot{token}/{method}` 위에 동작.
 * Phase 1 = method 시그니처와 단위 테스트만. Phase 2 가 본문 채움.
 *
 * 의도된 quirk:
 *   - 5초 timeout + 3회 지수 백오프 (CCH-SE-01) 는 sendMessage 등 구체 메서드에 적용 (Phase 2/PR-E).
 *   - SSRF 차단: URL 은 BASE 고정, 사용자 입력 미반영.
 *   - parse_mode 는 호출자가 결정 (renderer 가 MarkdownV2 escape 후 set).
 */
const TELEGRAM_API_BASE = 'https://api.telegram.org';
/** 재시도 끝의 실패가 `Error` 가 아닐 때 반환 `description` 에 쓰는 문장. */
const UNKNOWN_ERROR = 'Unknown error in TelegramClient';

export interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  /**
   * HTTP status. 클라이언트가 4xx 응답을 반환할 때 채운다. 본문이 JSON 이 아니면 `error_code` 가
   * 없으므로 어댑터는 이 값으로 자격 증명 거부(401 · 403)를 판정한다(NERV Task `CLE-T-PDWFV8`).
   * 재시도를 다 쓴 합성 실패에는 없다.
   */
  status?: number;
}

/** sendMessage 등의 공통 옵션. */
export interface TelegramSendMessageParams {
  chat_id: string | number;
  text: string;
  parse_mode?: 'MarkdownV2' | 'Markdown' | 'HTML';
  reply_markup?: unknown;
  reply_to_message_id?: number;
}

export interface TelegramSendPhotoParams {
  chat_id: string | number;
  /** URL string or multipart buffer reference. v1 은 buffer multipart (Phase 5/PR-D). */
  photo: string | Buffer;
  caption?: string;
  parse_mode?: 'MarkdownV2' | 'Markdown' | 'HTML';
  reply_markup?: unknown;
}

export interface TelegramSetWebhookParams {
  url: string;
  secret_token?: string;
  allowed_updates?: string[];
  drop_pending_updates?: boolean;
}

export interface TelegramAnswerCallbackQueryParams {
  callback_query_id: string;
  text?: string;
  show_alert?: boolean;
}

export interface TelegramEditMessageReplyMarkupParams {
  chat_id: string | number;
  message_id: number;
  /** 미지정/빈 inline_keyboard → 키보드 제거. */
  reply_markup?: { inline_keyboard: unknown[][] };
}

export interface TelegramGetMeResult {
  id: number;
  is_bot: boolean;
  first_name: string;
  username: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number };
  text?: string;
}

/** params 객체 → Record<string, unknown> 변환 (TS 의 structural type incompat 회피). */
function toRecord<T extends object>(params: T): Record<string, unknown> {
  return params as unknown as Record<string, unknown>;
}

/**
 * fetch error 를 사람이 읽을 수 있는 root cause 문자열로 풀어낸다.
 *
 * Node 의 global fetch (undici) 는 network/DNS/TLS/abort 실패를 `TypeError:
 * fetch failed` 단일 message 로 래핑하고 실제 원인은 `cause` 에 둔다 (예:
 * `Error: getaddrinfo ENOTFOUND api.telegram.org` / `Error: connect
 * ECONNREFUSED` / `UND_ERR_SOCKET` / `AbortError`). cause 까지 풀어서
 * log 에 노출해야 운영자가 네트워크 단절 vs DNS vs TLS vs timeout 을
 * 구분할 수 있다.
 */
export function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (!cause) return err.message;
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    const codeStr = typeof code === 'string' ? ` [${code}]` : '';
    return `${err.message} ← ${cause.name}: ${cause.message}${codeStr}`;
  }
  // non-Error cause — typeof primitive 만 직접 변환, 객체는 JSON 으로 (Object default stringify
  // `[object Object]` 회피).
  if (typeof cause === 'object') {
    try {
      return `${err.message} ← cause=${JSON.stringify(cause)}`;
    } catch {
      return `${err.message} ← cause=[unserializable object]`;
    }
  }
  // 위 `typeof cause === 'object'` 분기가 객체를 걸러냈지만 TS 는 `unknown` 에서
  // object 를 배제하는 방향으로 좁혀주지 않는다. 이 assertion 이 `String()` 을 안전하게
  // 만들며, 제거하면 no-base-to-string 이 발화한다(컴파일은 통과 — lint 만 잡는다).
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
  return `${err.message} ← cause=${String(cause as string | number | boolean | bigint | symbol | null | undefined)}`;
}

/** URL 의 host 부분만 안전하게 추출 (token 등 path/query 가 log 에 노출되지 않도록). */
export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown';
  }
}

/**
 * Phase 1 = 메서드 시그니처 + 본문 NotImplemented (sendMessage / setWebhook 등은 Phase 2 채움).
 *
 * NestJS provider — singleton. 토큰은 매 호출에 인자로 받는다 (provider별 instance 분리 X) —
 * 동일 backend 인스턴스가 여러 trigger 의 토큰을 다룬다.
 */
@Injectable()
export class TelegramClient {
  private readonly logger = new Logger(TelegramClient.name);
  /** override 가능 (e2e fake 등) — production 은 const. */
  protected baseUrl: string = TELEGRAM_API_BASE;

  async setWebhook(
    token: string,
    params: TelegramSetWebhookParams,
  ): Promise<TelegramApiResponse<true>> {
    return this.call<true>(token, 'setWebhook', toRecord(params));
  }

  async deleteWebhook(
    token: string,
    params: { drop_pending_updates?: boolean } = {},
  ): Promise<TelegramApiResponse<true>> {
    return this.call<true>(token, 'deleteWebhook', toRecord(params));
  }

  async getMe(
    token: string,
  ): Promise<TelegramApiResponse<TelegramGetMeResult>> {
    return this.call<TelegramGetMeResult>(token, 'getMe', {});
  }

  async sendMessage(
    token: string,
    params: TelegramSendMessageParams,
  ): Promise<TelegramApiResponse<TelegramMessage>> {
    return this.call<TelegramMessage>(token, 'sendMessage', toRecord(params));
  }

  async sendPhoto(
    token: string,
    params: TelegramSendPhotoParams,
  ): Promise<TelegramApiResponse<TelegramMessage>> {
    return this.call<TelegramMessage>(token, 'sendPhoto', toRecord(params));
  }

  async sendChatAction(
    token: string,
    params: { chat_id: string | number; action: 'typing' | 'upload_photo' },
  ): Promise<TelegramApiResponse<true>> {
    return this.call<true>(token, 'sendChatAction', toRecord(params));
  }

  async answerCallbackQuery(
    token: string,
    params: TelegramAnswerCallbackQueryParams,
  ): Promise<TelegramApiResponse<true>> {
    return this.call<true>(token, 'answerCallbackQuery', toRecord(params));
  }

  /**
   * §5.2(3) — button_callback ack 후 원본 메시지의 inline_keyboard 를 제거(또는 교체)해
   * 중복 클릭을 차단한다. reply_markup 미지정 시 키보드 완전 제거.
   */
  async editMessageReplyMarkup(
    token: string,
    params: TelegramEditMessageReplyMarkupParams,
  ): Promise<TelegramApiResponse<TelegramMessage>> {
    return this.call<TelegramMessage>(
      token,
      'editMessageReplyMarkup',
      toRecord(params),
    );
  }

  /**
   * Generic Bot API call. 5초 timeout, 3회 시도, 재시도 간 지수 백오프 (1s/2s) — CCH-SE-01.
   * 본 메서드는 단위 테스트에서 mock 하기 쉽도록 단일 진입점으로 격리.
   *
   * 재시도 조건: fetch throw (network/abort/TLS — `fetch failed` 의 정체) 또는 5xx
   * HTTP. 4xx 는 재시도 무의미하므로 즉시 반환. fetch error 의 `cause`
   * (Node undici 의 `ENOTFOUND` / `ECONNREFUSED` / `UND_ERR_*` 등) 가 진단의
   * 결정적 단서라 최종 warn 에 함께 노출 — message 만으로는 모두 동일하게
   * `fetch failed` 로 보여 root cause 식별이 불가능.
   */
  protected async call<T>(
    token: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<TelegramApiResponse<T>> {
    const url = `${this.baseUrl}/bot${token}/${method}`;
    const attempts = 3;
    let lastError: unknown = null;
    for (let i = 0; i < attempts; i += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(params),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
          // Telegram returns JSON even on 4xx/5xx — parse for description.
          const body = (await res
            .json()
            .catch(() => ({}))) as TelegramApiResponse<T>;
          if (res.status >= 400 && res.status < 500) {
            // 4xx 는 재시도 무의미 — 즉시 반환. 프로바이더 본문은 실패 판별 입력이라 토큰 치환을
            // 걸지 않는다(아래 실패 원문만 치환한다). 본문이 JSON 이 아니어도 판정할 수 있게
            // HTTP status 를 싣는다.
            return { ...body, ok: false, status: res.status };
          }
          lastError = new Error(
            `Telegram ${method} HTTP ${res.status} ${body.description ?? ''}`,
          );
        } else {
          const body = (await res.json()) as TelegramApiResponse<T>;
          return body;
        }
      } catch (err) {
        clearTimeout(timer);
        lastError = err;
        // 토큰이 URL 경로에 있다. 원문이나 cause 에 URL 이 실려도 로그에 닿지 않게 지운다.
        const attempt = describeClientFailure(err, token, {
          fallback: UNKNOWN_ERROR,
          detail: describeFetchError,
        });
        this.logger.warn(
          `TelegramClient.${method} attempt ${i + 1}/${attempts} 실패: ${attempt.log} (url host=${safeHost(url)})`,
        );
      }
      if (i < attempts - 1) {
        const delay = 1000 * Math.pow(2, i);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    // 로그는 cause 까지 푼 문장을, 반환값은 message 를 쓴다. 반환값은 어댑터를 거쳐
    // `chat_channel_last_error` 에 저장된다. 둘 다 그 호출에 쓴 토큰을 지운다.
    const failure = describeClientFailure(lastError, token, {
      fallback: UNKNOWN_ERROR,
      detail: describeFetchError,
    });
    this.logger.warn(
      `TelegramClient.${method} ${attempts}회 재시도 실패: ${failure.log}`,
    );
    return { ok: false, description: failure.reason };
  }
}
