import { Logger } from '@nestjs/common';
import type Mail from 'nodemailer/lib/mailer';
import {
  findConnectTimeBlock,
  runSsrfPreflight,
} from '../../../common/utils/ssrf/guard-outcome.js';
import { SSRF_GUARD_FAILED_CLIENT_MESSAGE } from '../../../common/utils/ssrf/outbound-guard.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import { isUpstreamAbort } from '../_base/abort-cascade.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import { toLogError } from '../_base/log-error.util.js';
import {
  EMAIL_HOST_BLOCKED_MESSAGE,
  checkSmtpHost,
} from '../send-email/smtp-host-guard.js';
import {
  type SmtpCredentials,
  type SmtpTransportPool,
  missingSmtpFields,
} from './email-transport.js';
import type {
  ApiIdentity,
  EmailOpMessage,
  EmailOpResponse,
  EmailOpTarget,
  OpContext,
  OpFailure,
} from './integration-ops.types.js';
import {
  type OpFailureInput,
  MessageOpCall,
  notSent,
} from './message-op-call.js';
import {
  deadlineMessage,
  isDeadlineInterruption,
  isDeadlineSignal,
} from './op-deadline.js';
import { classifySmtpFailure } from './smtp-failure.js';

const logger = new Logger('EmailOperation');

export const EMAIL_SEND_FAILED = 'EMAIL_SEND_FAILED';
export const EMAIL_LABEL = 'Email';
/** 경고 로그에서 어느 경로인지 가리는 이름. 노드가 쓰던 이름 그대로다. */
const EMAIL_SITE = 'send-email';

/** 호출자 시한으로 끊긴 결과. */
function deadlineFailure(requestSent: boolean): OpFailureInput {
  return {
    code: EMAIL_SEND_FAILED,
    message: deadlineMessage(EMAIL_LABEL),
    requestSent,
    timedOut: true,
  };
}

/**
 * 메일 한 통을 보내는 호출([CLE-NODE-INT-COMMON-OPS-MSG] 「이메일」). 보내는 주소와 서버는 붙인 통합에서만 읽는다. 다시
 * 보내지 않는다.
 */
export class EmailOperationCall extends MessageOpCall<EmailOpResponse> {
  private host: string | null = null;

  constructor(
    private readonly target: EmailOpTarget,
    ctx: OpContext,
    integrationsService: IntegrationsService | undefined,
    private readonly pool: SmtpTransportPool,
  ) {
    super('email', ctx, integrationsService);
  }

  /** `path` 는 SMTP host 다. 쓸 수 있는 통합을 붙이기 전에는 모른다. */
  get api(): ApiIdentity {
    return { method: 'SEND', path: this.host };
  }

  /** 메일 본문은 싣지 않는다. */
  preview(): Record<string, unknown> {
    const { to, subject } = this.target.message;
    return { to, subject };
  }

  protected checkInput(): OpFailure | null {
    if (this.target.message.to.length > 0) return null;
    return {
      kind: 'failed',
      ...notSent(
        new IntegrationError(
          'EMAIL_NO_RECIPIENTS',
          'No valid recipients after normalizing the `to` field',
        ),
      ),
    };
  }

  protected onAttached(integration: Integration): void {
    const { host } = integration.credentials as Partial<SmtpCredentials>;
    this.host = host ?? null;
  }

  protected async deliver(
    integration: Integration,
  ): Promise<EmailOpResponse | OpFailure> {
    const credentials = integration.credentials as Partial<SmtpCredentials>;
    const problem = await this.checkServer(credentials);
    if (problem) return this.fail(integration, notSent(problem));

    // 보내기 전에 시한이 지났으면 보내지 않고 활동 로그도 남기지 않는다.
    const { signal } = this.ctx;
    if (isDeadlineSignal(signal)) {
      return { kind: 'failed', ...deadlineFailure(false) };
    }

    const sent = await this.pool.send(
      integration.id,
      credentials as SmtpCredentials,
      toMailOptions(this.target.message),
      signal,
    );
    if (!sent.ok) {
      if (isDeadlineInterruption(sent.error, signal)) {
        return this.fail(integration, deadlineFailure(true));
      }
      // 취소는 결과가 아니다. 활동 로그를 남기지 않고 그대로 던진다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류)).
      if (isUpstreamAbort(sent.error, signal)) throw sent.error;
      return this.fail(
        integration,
        sendFailure(sent.error, sent.contentStarted),
      );
    }

    const durationMs = Date.now() - this.startedAt;
    await this.recordSuccess(integration, durationMs);
    const { messageId, accepted, rejected } = sent.info;
    return {
      kind: 'response',
      body: { messageId, accepted, rejected },
      meta: {},
      durationMs,
    };
  }

  /**
   * 자격 증명이 다 있는지, SMTP host 가 사설망 차단에 걸리지 않는지 본다. 판정 원문(host · IP)은 헬퍼가 서버 경고 로그에만
   * 남긴다. 이 검사와 연결 사이에 DNS 응답이 바뀌는 경우는 소켓을 열 때 다시 본다({@link sendFailure}).
   */
  private async checkServer(
    credentials: Partial<SmtpCredentials>,
  ): Promise<IntegrationError | null> {
    const missing = missingSmtpFields(credentials);
    if (missing.length > 0) {
      return new IntegrationError(
        'INTEGRATION_INCOMPLETE',
        `SMTP integration is missing fields: ${missing.join(', ')}`,
      );
    }
    const preflight = await runSsrfPreflight(
      () => checkSmtpHost(credentials.host as string),
      logger,
      EMAIL_SITE,
    );
    if (preflight === 'blocked') return hostBlocked();
    if (preflight === 'guard_failed') {
      // 판정이 아닌 오류는 가드의 고장이다. 원문에 host · IP 가 있을 수 있어 고정 문구만 낸다(CLE-T-PTCRM4).
      return new IntegrationError(
        'EMAIL_SEND_FAILED',
        SSRF_GUARD_FAILED_CLIENT_MESSAGE,
      );
    }
    return null;
  }
}

function hostBlocked(): IntegrationError {
  return new IntegrationError('EMAIL_HOST_BLOCKED', EMAIL_HOST_BLOCKED_MESSAGE);
}

/** 전송 오류를 결과로 바꾼다. 연결할 때 사설망 차단에 걸렸으면 보내기 전 차단과 같은 결과다. */
function sendFailure(err: unknown, contentStarted: boolean): OpFailureInput {
  if (findConnectTimeBlock(err, logger, EMAIL_SITE)) {
    return notSent(hostBlocked());
  }
  return {
    code: EMAIL_SEND_FAILED,
    message: toLogError(err).message,
    ...classifySmtpFailure(err, contentStarted),
  };
}

function toMailOptions(message: EmailOpMessage): Mail.Options {
  const { to, cc, bcc, subject, text, html, attachments, messageId } = message;
  return {
    to,
    cc: cc && cc.length > 0 ? cc : undefined,
    bcc: bcc && bcc.length > 0 ? bcc : undefined,
    subject,
    ...(html !== undefined ? { html } : { text }),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(messageId !== undefined ? { messageId } : {}),
  };
}
