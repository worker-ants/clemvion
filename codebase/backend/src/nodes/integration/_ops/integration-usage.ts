import { Logger } from '@nestjs/common';
import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { IntegrationError } from '../_base/integration-error.js';

/**
 * 6단계 계약의 3단계(쓸 수 있는 통합인지)와 6단계(활동 로그) 규칙. 통합 operation 실행 층
 * ([CLE-NODE-INT-COMMON-OPS] 「6단계 계약과 맞물리는 방식」)이 이 규칙을 쓰고, 실행 층을 쓰지 않는 다른 통합
 * 노드는 `IntegrationHandlerBase` 의 `assertUsable` · `logUsage` 를 거쳐 같은 규칙을 쓴다.
 */

const logger = new Logger('IntegrationUsage');
let warnedMissingNodeExecutionId = false;

export interface IntegrationUsageParams {
  status: 'success' | 'failed';
  durationMs: number;
  error?: { code?: string; message?: string } | null;
  /**
   * API 식별 정보(INT-US-05).
   *  - `label`: catalog key (e.g., `cafe24.<resource>.<operation>`). 통합별로 NULL 가능.
   *  - `method`: HTTP method / SQL 동사 / `SEND` 등 (의미 통합별 상이).
   *  - `path`: host+path / driver / SMTP host 등 (의미 통합별 상이).
   * 길이 한도 (label 128, method 8, path 256) 초과 시 서비스 레이어가
   * 끝에 `…` 를 붙여 자른다.
   * 빈 문자열·`undefined` 는 서비스 레이어에서 `null` 로 coerce 된다.
   */
  api?: {
    label?: string | null;
    method?: string | null;
    path?: string | null;
  };
}

/** 활동 로그 행을 어느 실행에 묶을지. 노드는 `ExecutionContext` 를 그대로 넘긴다. */
export interface UsageRecordContext {
  nodeExecutionId?: string;
  workflowId?: string;
}

/**
 * 얻은 통합이 기대한 유형이고 연결된 상태인지 본다(3단계). 쓸 수 있으면 `null` 이다.
 * 코드는 `INTEGRATION_TYPE_MISMATCH` · `INTEGRATION_NOT_CONNECTED` 다. 다른 통합 노드는 돌려받은 에러를 그대로
 * 던지므로(`assertUsable`) 코드를 `new IntegrationError('…')` 리터럴로 둔다. 반복 실패 코드 허용 목록의 소스 스캔
 * (`iteration-error-code.spec.ts`)이 이 형태로 코드를 찾는다.
 */
export function checkIntegrationUsable(
  integration: Integration,
  expectedServiceType: string,
): IntegrationError | null {
  if (integration.serviceType !== expectedServiceType) {
    return new IntegrationError(
      'INTEGRATION_TYPE_MISMATCH',
      `Integration ${integration.id} is type "${integration.serviceType}", not "${expectedServiceType}"`,
    );
  }
  if (integration.status !== 'connected') {
    return new IntegrationError(
      'INTEGRATION_NOT_CONNECTED',
      `Integration "${integration.name}" is ${integration.status}${
        integration.statusReason ? ` (${integration.statusReason})` : ''
      }`,
    );
  }
  return null;
}

/**
 * 활동 로그(`integration_usage_log`)에 한 줄 남긴다(6단계). `integration` 은 호출자가 얻은 통합이다. 얻기 전에 끝난
 * 실패는 넘길 통합이 없어 기록되지 않는다(REQ-INTMGMT-053 · 062).
 *
 * - 서비스가 없으면 기록하지 않는다.
 * - `nodeExecutionId` 가 없으면 기록하지 않고 프로세스마다 한 번 경고한다. 기록 조건은 이것 하나다
 *   ([MCP 클라이언트 — 에러 처리 「활동 로그」](CLE-INT-MCP-ERROR#활동-로그)).
 * - 기록 실패는 경고만 남기고 삼킨다. 기록은 관측용이라 실행 결과를 바꾸지 않는다.
 */
export async function recordIntegrationUsage(
  integrationsService: IntegrationsService | undefined,
  integration: Integration,
  context: UsageRecordContext,
  params: IntegrationUsageParams,
): Promise<void> {
  if (!integrationsService) return;
  if (!context.nodeExecutionId) {
    // 엔진은 핸들러를 부르기 전에 nodeExecutionId 를 채운다. 운영에서 이 경고가 나오면 활동 로그 행이 조용히
    // 빠지고 있다는 뜻이라 한 번은 드러낸다.
    if (!warnedMissingNodeExecutionId) {
      warnedMissingNodeExecutionId = true;
      logger.warn(
        'ExecutionContext.nodeExecutionId missing — IntegrationUsageLog rows will be skipped for this call.',
      );
    }
    return;
  }
  try {
    await integrationsService.logUsage(integration, {
      nodeExecutionId: context.nodeExecutionId,
      // 노드 · 브리지 실행에는 늘 있다. 기록 조건은 nodeExecutionId 하나만 본다.
      workflowId: context.workflowId as string,
      status: params.status,
      durationMs: params.durationMs,
      error: params.error ?? null,
      api: params.api,
    });
  } catch (err) {
    logger.warn(
      `logUsage failed for integration ${integration.id} (status=${params.status}) — swallowing to avoid crashing node execution: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
