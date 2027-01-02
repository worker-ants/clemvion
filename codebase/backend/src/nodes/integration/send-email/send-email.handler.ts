import { Logger } from '@nestjs/common';
import type Mail from 'nodemailer/lib/mailer';
import {
  ExecutionContext,
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
} from '../../core/node-handler.interface.js';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation.js';
import {
  IntegrationError,
  IntegrationHandlerBase,
  toLogError,
} from '../_base/integration-handler-base.js';
import { truncateBodyForOutput } from '../../core/truncate-output.util.js';
import { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import { truncateForErrorDetails } from '../../core/error-codes.js';
import { maskEmail } from '../../../shared/utils/mask-email.js';
import { sendEmailNodeMetadata } from './send-email.schema.js';
import { buildDryRunMock, isDryRun } from '../../core/dry-run.util.js';
import { EMAIL_SEND_FAILED } from '../_ops/email-operation.js';
import { IntegrationOps } from '../_ops/integration-ops.js';
import type { OpFailure } from '../_ops/integration-ops.types.js';

/**
 * Send Email 노드. 통합 확인 · 자격 증명 · 사설망 차단 · 전송 · 활동 로그는 실행 층(`_ops/email-operation.ts`)이 하고
 * 여기서는 설정을 메일로 바꾸고 결과를 노드 출력으로 바꾼다.
 */
export class SendEmailHandler
  extends IntegrationHandlerBase
  implements NodeHandler
{
  /** SMTP 연결 풀은 이 인스턴스에 있다. {@link shutdown} 이 닫는다. */
  private readonly ops: IntegrationOps;

  constructor(integrationsService?: IntegrationsService) {
    super(integrationsService);
    this.ops = new IntegrationOps({ integrationsService });
  }

  metadata = sendEmailNodeMetadata;

  validate(config: Record<string, unknown>): ValidationResult {
    // Schema SSOT (warningRules + validateConfig) covers integrationId / to /
    // subject / body required + cc/bcc array-only guards (2026-05-19 정준화,
    // spec 4-nodes/4-integration/3-send-email.md §8.1). Handler retains the
    // string type guards for subject/body and the bodyType enum guard
    // because zod narrows them at parse time only.
    const errors = [...evaluateMetadataBlockingErrors(this.metadata, config)];
    if (config.subject !== undefined && typeof config.subject !== 'string') {
      errors.push('subject is required and must be a string');
    }
    if (config.body !== undefined && typeof config.body !== 'string') {
      errors.push('body is required and must be a string');
    }
    if (
      config.bodyType !== undefined &&
      !['text', 'html'].includes(config.bodyType as string)
    ) {
      errors.push('bodyType must be either "text" or "html"');
    }
    return { valid: errors.length === 0, errors };
  }

  async execute(
    _input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    // 취소는 보내기 전에만 본다. 보내는 중의 취소 신호는 실행 층에 넘기지 않는다([노드 취소](CLE-EXEC-CANCEL)).
    if (context.abortSignal?.aborted) {
      const err = new Error('Operation was aborted before email send');
      err.name = 'AbortError';
      throw err;
    }

    const integrationId = config.integrationId as string;
    const to = normalizeRecipients(config.to);
    const cc = normalizeRecipients(config.cc);
    const bcc = normalizeRecipients(config.bcc);
    const subject = config.subject as string;
    const body = config.body as string;
    const bodyType = (config.bodyType as string) ?? 'text';
    const attachments = mapAttachmentsForNodemailer(config.attachments);

    // CONVENTIONS Principle 7 — `config` echo is the **raw** template the
    // workflow author entered (`{{ ... }}` preserved). evaluated bodies are
    // surfaced on `output.subject` / `output.body` so downstream nodes can
    // read either side without ambiguity. Engine populates `rawConfig` for
    // every dispatch (Phase 1); the `?? config` fallback is solely for unit
    // tests that don't go through the engine.
    const rawConfig = context.rawConfig ?? config;
    const configEcho: Record<string, unknown> = {
      integrationId: rawConfig.integrationId,
      to: rawConfig.to,
      cc: rawConfig.cc,
      bcc: rawConfig.bcc,
      subject: rawConfig.subject,
      body: rawConfig.body,
      bodyType: rawConfig.bodyType,
      attachments: rawConfig.attachments,
    };

    // Cap the evaluated body before it lands on `output.body` — multi-MB
    // HTML bodies would balloon NodeExecution rows otherwise.
    const cappedBody = truncateBodyForOutput(body);

    const emailFields = {
      subject,
      body: cappedBody.value,
      bodyType,
      ...(cappedBody.truncated ? { bodyTruncated: true } : {}),
    };

    const start = Date.now();
    const failed = ({
      code,
      message,
      details,
    }: Pick<OpFailure, 'code' | 'message' | 'details'>): NodeHandlerOutput => ({
      config: configEcho,
      output: {
        ...emailFields,
        error: {
          code,
          message,
          // CONVENTIONS §7 — error details must not leak full recipient lists
          // or arbitrarily large subject lines. Mask addresses and truncate
          // subject before echoing for downstream consumption.
          details: {
            to: to.map(maskEmail),
            subject: truncateForErrorDetails(subject, 200),
            ...details,
          },
        },
      },
      meta: { durationMs: Date.now() - start, deliveryStatus: 'failed' },
      port: 'error',
    });

    const call = this.ops.begin(
      {
        service: 'email',
        message: {
          to,
          cc,
          bcc,
          subject,
          ...(bodyType === 'html' ? { html: body } : { text: body }),
          attachments,
        },
      },
      {
        nodeExecutionId: context.nodeExecutionId,
        workflowId: context.workflowId,
        nodeId: context.nodeId,
        dryRun: isDryRun(context) ? 'all' : 'off',
      },
    );

    // 빈 수신자는 에러 포트(`EMAIL_NO_RECIPIENTS`)로 보낸다(REQ-EMAIL-010). 순서는 본문 제한 · 빈 수신자 확인 → dry-run →
    // 서비스 미주입 확인이라 dry-run 과 서비스 미주입 환경에서도 같은 에러 포트로 나간다. 통합을 얻기 전이라 활동 로그는
    // 남지 않는다.
    const invalid = await call.validate();
    if (invalid) return failed(invalid);

    // 재실행 dry-run([dry-run](CLE-EXEC-RERUN-DRYRUN))에서는 보내지 않고 성공 포트의 모의 출력을 낸다. `wouldHaveCalled`
    // 에는 수신자(to)와 subject 만 싣는다.
    if (call.shouldMock()) {
      return {
        config: configEcho,
        output: buildDryRunMock('send_email', call.preview()),
        meta: { deliveryStatus: 'sent' },
      };
    }

    if (!this.integrationsService) {
      return {
        config: configEcho,
        output: emailFields,
        status: 'requires_integration',
      };
    }

    try {
      // 활동 로그는 얻은 통합에만 남는다. 얻기 전에 끝난 실패(워크스페이스 확인 · 조회 거절 · 조회 중 일시 오류)는
      // 기록하지 않는다(REQ-INTMGMT-053 · 062).
      const integration = await this.acquireIntegration(integrationId, context);
      const unusable = await call.attach(integration);
      if (unusable) return failed(unusable);
      const result = await call.send();
      if (result.kind === 'failed') return failed(result);
      return {
        config: configEcho,
        output: { ...result.body, ...emailFields },
        meta: { durationMs: result.durationMs, deliveryStatus: 'sent' },
        port: 'out',
      };
    } catch (err) {
      // 실행 층은 전송 실패를 던지지 않는다. 여기로 오는 것은 통합을 얻지 못한 실패다.
      const { message } = toLogError(err);
      return failed(
        err instanceof IntegrationError
          ? { code: err.code, message, details: { integrationCode: err.code } }
          : { code: EMAIL_SEND_FAILED, message },
      );
    }
  }

  /** 통합 하나의 SMTP 연결을 닫는다. */
  invalidateTransport(integrationId: string): void {
    this.ops.closeEmailTransport(integrationId);
  }

  /** 열어 둔 SMTP 연결을 모두 닫는다. */
  shutdown(): void {
    this.ops.close();
  }
}

// `isOptionalRecipientSet` / `isRecipientsLike` were removed from this file
// when the inline validate() was replaced with the schema SSOT helper —
// send-email.schema.ts owns the canonical implementations now.
//
// `to/cc/bcc` are array-only as of the 2026-05-19 정준화 (spec
// 4-nodes/4-integration/3-send-email.md §8 Rationale). Both zod schema and
// validateSendEmailConfig reject raw `string`, so non-array inputs cannot
// reach this handler through the standard execution path. The defensive
// `return []` for non-array input remains as the runtime safety net for
// legacy data (pre-정준화 workflows) or direct handler invocation that
// bypassed schema parsing — it produces an empty recipient list, which the
// downstream `to.length === 0` guard converts into `EMAIL_NO_RECIPIENTS`.
//
// The `logger.warn` on the defensive branch makes the legacy / bypass path
// observable so an empty `[]` doesn't disguise itself as "user simply
// omitted recipients" in logs. Once production has no legacy string-shaped
// data this branch can be tightened to throw at the engine boundary.
const normalizeRecipientsLogger = new Logger('send-email.normalizeRecipients');
function normalizeRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) {
    if (value !== undefined && value !== null) {
      normalizeRecipientsLogger.warn(
        `recipient field is not an array (type=${typeof value}) — defensive [] returned. ` +
          'spec §8: raw must be string[]. Likely legacy data or schema-bypass path.',
      );
    }
    return [];
  }
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

/**
 * Map the `config.attachments` array (validated by `attachmentSchema` in
 * send-email.schema.ts) to nodemailer's `Attachment[]` shape.
 *
 * Security boundary — only an explicit allow-list of safe properties is
 * forwarded. Crucially `path` (local file read) and `href` (URL fetch) are
 * **not** part of the schema and are stripped here as a second defence even
 * if a future schema change accidentally introduces them. Combined with the
 * `disableFileAccess: true` / `disableUrlAccess: true` flags on `sendMail`,
 * sandbox the attachment surface so a malicious workflow author cannot use
 * an SMTP send to exfiltrate `/etc/passwd` or similar.
 *
 * Empty / non-array input returns `[]` — silent no-op preserved for
 * non-breaking migration (Phase 4 § "비-breaking" note).
 */
function mapAttachmentsForNodemailer(value: unknown): Mail.Attachment[] {
  if (!Array.isArray(value)) return [];
  const out: Mail.Attachment[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const att: Mail.Attachment = {};
    if (typeof item.filename === 'string' && item.filename.length > 0) {
      att.filename = item.filename;
    }
    if (typeof item.content === 'string') {
      att.content = item.content;
    }
    if (typeof item.contentType === 'string' && item.contentType.length > 0) {
      att.contentType = item.contentType;
    }
    if (typeof item.encoding === 'string' && item.encoding.length > 0) {
      att.encoding = item.encoding;
    }
    if (typeof item.cid === 'string' && item.cid.length > 0) {
      att.cid = item.cid;
    }
    // Skip entries that have neither a filename nor any content — they would
    // be useless to nodemailer and a no-op at best, mis-encoded at worst.
    if (att.filename === undefined && att.content === undefined) continue;
    out.push(att);
  }
  return out;
}
