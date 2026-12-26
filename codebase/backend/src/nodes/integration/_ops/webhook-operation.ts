import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import {
  buildSignatureHeader,
  computeHmacSignature,
} from '../../../modules/external-interaction/notification-signature.util.js';
import { parseRetryAfterHeader } from '../../../shared/utils/retry-after.js';
import { ErrorCode } from '../../core/error-codes.js';
import { IntegrationError } from '../_base/integration-error.js';
import {
  type HttpFetchOptions,
  checkOutboundAddress,
  exchangeHttp,
  httpDeadlineFailure,
} from './http-transport.js';
import type {
  ApiIdentity,
  OpContext,
  OpFailure,
  OpResponse,
  WebhookOpTarget,
} from './integration-ops.types.js';
import {
  type OpFailureInput,
  MessageOpCall,
  notSent,
} from './message-op-call.js';
import { isDeadlineSignal } from './op-deadline.js';
import {
  type WebhookEndpoint,
  type WebhookSettings,
  DEFAULT_WEBHOOK_METHOD,
  IDEMPOTENCY_HEADER,
  incomplete,
  readWebhookEndpoint,
  readWebhookSettings,
} from './webhook-settings.js';

export const WEBHOOK_LABEL = 'Webhook';
const WEBHOOK_SITE = 'webhook';

const BODY_PREVIEW_LIMIT = 200;

/**
 * 웹훅 하나를 보내는 호출([CLE-NODE-INT-COMMON-OPS-MSG] 「웹훅」). URL · 메서드 · 기본 헤더 · 서명 키는 붙인 통합에서만
 * 읽는다. 리다이렉트를 따라가지 않고 다시 보내지 않는다. URL 경로에 비밀 토큰을 넣는 서비스가 많아 결과와 활동 로그에는
 * 경로 · 질의를 싣지 않는다.
 */
export class WebhookOperationCall extends MessageOpCall {
  private readonly body: string;
  /** 읽을 수 있는 URL · 메서드. 통합을 붙이기 전이거나 값이 잘못됐으면 없다. */
  private endpoint: WebhookEndpoint | undefined;

  constructor(
    private readonly target: WebhookOpTarget,
    ctx: OpContext,
    integrationsService: IntegrationsService | undefined,
  ) {
    super('webhook', ctx, integrationsService);
    this.body = JSON.stringify(target.body);
  }

  get api(): ApiIdentity {
    return {
      method: this.endpoint?.method ?? DEFAULT_WEBHOOK_METHOD,
      path: this.endpoint?.url.host ?? null,
    };
  }

  preview(): Record<string, unknown> {
    return { bodyPreview: this.body.slice(0, BODY_PREVIEW_LIMIT) };
  }

  protected checkInput(): OpFailure | null {
    return null;
  }

  protected onAttached(integration: Integration): void {
    this.endpoint = readWebhookEndpoint(integration.credentials);
  }

  protected async deliver(
    integration: Integration,
  ): Promise<OpResponse | OpFailure> {
    const settings = readWebhookSettings(integration.credentials);
    if (settings instanceof IntegrationError) {
      return this.fail(integration, notSent(settings));
    }
    const { endpoint, defaultHeaders } = settings;
    // 본문마다 달라서 통합을 읽을 때는 알 수 없다. 길이가 다르면 `fetch` 는 요청을 끝맺지 못한다.
    const length = defaultHeaders.get('Content-Length');
    if (length !== null && Number(length) !== Buffer.byteLength(this.body)) {
      return this.fail(
        integration,
        notSent(incomplete('Webhook Content-Length does not match the body')),
      );
    }

    const url = endpoint.url.toString();
    const blocked = await checkOutboundAddress(url, WEBHOOK_SITE);
    if (blocked) return this.fail(integration, this.located(blocked));

    // 보내기 전에 시한이 지났으면 보내지 않고 활동 로그도 남기지 않는다.
    if (isDeadlineSignal(this.ctx.signal)) {
      return {
        kind: 'failed',
        ...this.located(httpDeadlineFailure(WEBHOOK_LABEL, false)),
      };
    }

    const fetchOptions: HttpFetchOptions = {
      method: endpoint.method,
      headers: this.buildHeaders(settings),
      body: this.body,
    };
    const exchanged = await exchangeHttp(
      {
        url,
        fetchOptions,
        signal: this.ctx.signal,
        timeoutMs: this.ctx.timeoutMs,
        label: WEBHOOK_LABEL,
        site: WEBHOOK_SITE,
      },
      (response) => this.receive(response),
    );
    if (!exchanged.ok) {
      return this.fail(integration, this.located(exchanged.failure));
    }

    const { response, durationMs, body } = exchanged.value;
    if (!response.ok) {
      return this.fail(
        integration,
        this.located(responseFailure(response), {
          statusCode: response.status,
        }),
        // 활동 로그는 상태 번호를 그대로 코드로 쓴다. HTTP 전송 경로와 같다.
        { code: `HTTP_${response.status}`, message: response.statusText },
        durationMs,
      );
    }
    await this.recordSuccess(integration, durationMs);
    return {
      kind: 'response',
      status: response.status,
      body,
      meta: {},
      durationMs,
    };
  }

  /** 걸린 시간은 응답 헤더를 받은 때까지다. 쓰지 않을 본문은 읽지 않고 버린다. */
  private async receive(
    response: Response,
  ): Promise<{ response: Response; durationMs: number; body: unknown }> {
    const durationMs = Date.now() - this.startedAt;
    if (response.ok && this.target.readResponseBody) {
      return { response, durationMs, body: await response.text() };
    }
    await response.body?.cancel();
    return { response, durationMs, body: {} };
  }

  /** 기본 헤더 위에 `Content-Type` · `Idempotency-Key` · 서명을 덮는다. */
  private buildHeaders({ defaultHeaders, signing }: WebhookSettings): Headers {
    const headers = new Headers(defaultHeaders);
    headers.set('Content-Type', 'application/json');
    if (this.target.idempotencyKey !== undefined) {
      headers.set(IDEMPOTENCY_HEADER, this.target.idempotencyKey);
    }
    if (signing) {
      const timestamp = Math.floor(Date.now() / 1000);
      headers.set(
        signing.headerName,
        buildSignatureHeader(
          timestamp,
          computeHmacSignature(
            'hmac-sha256',
            signing.secret,
            timestamp,
            this.body,
          ),
        ),
      );
    }
    return headers;
  }

  /** 실패에 어디로 보내던 것인지 싣는다. URL 은 origin 까지만 싣는다. */
  private located(
    failure: OpFailureInput,
    extra: Record<string, unknown> = {},
  ): OpFailureInput {
    return {
      ...failure,
      details: {
        url: this.endpoint?.url.origin,
        method: this.endpoint?.method,
        ...extra,
      },
    };
  }
}

/** 2xx 밖의 응답. 따라가지 않은 3xx 도 여기로 오고 코드는 HTTP 전송 경로와 같은 `HTTP_4XX` 다. */
function responseFailure(response: Response): OpFailureInput {
  const retryAfterMs =
    response.status === 429
      ? parseRetryAfterHeader(response.headers.get('retry-after') ?? undefined)
      : undefined;
  return {
    code: response.status >= 500 ? ErrorCode.HTTP_5XX : ErrorCode.HTTP_4XX,
    message: `HTTP ${response.status} ${response.statusText}`.trimEnd(),
    requestSent: true,
    status: response.status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}
