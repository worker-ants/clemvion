import type { Integration } from '../../../../modules/integrations/entities/integration.entity';
import { makeHttpIntegration } from '../../ops-pin/__test-utils__/ops-pin-fixtures';

/** 이메일 · 웹훅 · MCP 통합 픽스처. HTTP 픽스처에서 유형과 자격 증명만 바꾼다. */
export function makeEmailIntegration(
  credentials: Record<string, unknown>,
  overrides: Partial<Integration> = {},
): Integration {
  return makeHttpIntegration({
    id: 'mailpin000000001',
    name: 'Pin SMTP',
    serviceType: 'email',
    authType: 'smtp',
    credentials,
    ...overrides,
  });
}

export function makeWebhookIntegration(
  credentials: Record<string, unknown>,
  overrides: Partial<Integration> = {},
): Integration {
  return makeHttpIntegration({
    id: 'hookpin000000001',
    name: 'Pin Webhook',
    serviceType: 'webhook',
    authType: 'webhook_outbound',
    credentials,
    ...overrides,
  });
}

export function makeMcpIntegration(
  credentials: Record<string, unknown>,
  overrides: Partial<Integration> = {},
): Integration {
  return makeHttpIntegration({
    id: 'mcppin0000000001',
    name: 'Pin MCP',
    serviceType: 'mcp',
    authType: 'none',
    credentials,
    ...overrides,
  });
}
