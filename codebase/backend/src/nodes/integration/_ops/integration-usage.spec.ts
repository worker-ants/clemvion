/**
 * `integration-usage.ts` 의 3단계 검사와 6단계 기록 규칙 단위 테스트.
 */
import { Logger } from '@nestjs/common';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import {
  checkIntegrationUsable,
  recordIntegrationUsage,
} from './integration-usage';

function integration(overrides: Partial<Integration> = {}): Integration {
  return {
    id: 'int-1',
    name: 'My Shop',
    serviceType: 'cafe24',
    status: 'connected',
    statusReason: null,
    ...overrides,
  } as Integration;
}

let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {
    return undefined;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('checkIntegrationUsable', () => {
  it('유형이 맞고 연결된 통합이면 null 이다', () => {
    expect(checkIntegrationUsable(integration(), 'cafe24')).toBeNull();
  });

  it('유형이 다르면 INTEGRATION_TYPE_MISMATCH 다', () => {
    const err = checkIntegrationUsable(integration(), 'makeshop');
    expect(err?.code).toBe('INTEGRATION_TYPE_MISMATCH');
    expect(err?.message).toBe(
      'Integration int-1 is type "cafe24", not "makeshop"',
    );
  });

  it('연결되지 않았으면 INTEGRATION_NOT_CONNECTED 이고 사유가 있으면 괄호로 붙인다', () => {
    expect(
      checkIntegrationUsable(
        integration({ status: 'error' as never }),
        'cafe24',
      )?.message,
    ).toBe('Integration "My Shop" is error');
    const withReason = checkIntegrationUsable(
      integration({
        status: 'error' as never,
        statusReason: 'token_revoked' as never,
      }),
      'cafe24',
    );
    expect(withReason?.code).toBe('INTEGRATION_NOT_CONNECTED');
    expect(withReason?.message).toBe(
      'Integration "My Shop" is error (token_revoked)',
    );
  });

  it('유형 검사가 연결 상태 검사보다 먼저다', () => {
    const err = checkIntegrationUsable(
      integration({ status: 'error' as never }),
      'makeshop',
    );
    expect(err?.code).toBe('INTEGRATION_TYPE_MISMATCH');
  });
});

describe('recordIntegrationUsage', () => {
  const params = { status: 'success', durationMs: 5 } as const;

  it('서비스가 없으면 기록하지 않고 경고도 없다', async () => {
    await expect(
      recordIntegrationUsage(
        undefined,
        integration(),
        { workflowId: 'wf' },
        params,
      ),
    ).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('nodeExecutionId 가 있으면 전체 페이로드로 logUsage 를 부른다', async () => {
    const service = makeIntegrationsServiceMock();
    const target = integration();
    await recordIntegrationUsage(
      asIntegrationsService(service),
      target,
      { nodeExecutionId: 'ne-1', workflowId: 'wf-1' },
      {
        status: 'failed',
        durationMs: 9,
        error: { code: 'X', message: 'oops' },
        api: { label: 'l', method: 'GET', path: 'p' },
      },
    );
    expect(service.logUsage).toHaveBeenCalledWith(target, {
      nodeExecutionId: 'ne-1',
      workflowId: 'wf-1',
      status: 'failed',
      durationMs: 9,
      error: { code: 'X', message: 'oops' },
      api: { label: 'l', method: 'GET', path: 'p' },
    });
  });

  it('error 를 주지 않으면 null 로 넘긴다', async () => {
    const service = makeIntegrationsServiceMock();
    await recordIntegrationUsage(
      asIntegrationsService(service),
      integration(),
      { nodeExecutionId: 'ne-1', workflowId: 'wf-1' },
      params,
    );
    expect(service.logUsage.mock.calls[0][1]).toMatchObject({ error: null });
  });

  it('nodeExecutionId 가 없으면 기록하지 않고, 경고는 프로세스에서 한 번만 낸다', async () => {
    const service = makeIntegrationsServiceMock();
    const svc = asIntegrationsService(service);
    const missing = (): Promise<void> =>
      recordIntegrationUsage(svc, integration(), {}, params);
    const missingWarnings = (): number =>
      warn.mock.calls.filter(([m]) =>
        String(m).includes('nodeExecutionId missing'),
      ).length;

    // 모듈 공유 플래그라 앞선 테스트가 이미 냈을 수 있다. 첫 호출 뒤 몇 번째든 이후 호출은 더하지 않는다.
    await missing();
    const afterFirst = missingWarnings();
    expect(afterFirst).toBeLessThanOrEqual(1);
    await missing();
    await missing();
    expect(missingWarnings()).toBe(afterFirst);
    expect(service.logUsage).not.toHaveBeenCalled();
  });

  it('logUsage 가 실패해도 삼키고 경고만 남긴다', async () => {
    const service = makeIntegrationsServiceMock();
    service.logUsage.mockRejectedValueOnce(new Error('db down'));
    await expect(
      recordIntegrationUsage(
        asIntegrationsService(service),
        integration(),
        { nodeExecutionId: 'ne-1', workflowId: 'wf-1' },
        params,
      ),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('logUsage failed for integration int-1'),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'));
  });
});
