import { IntegrationError } from '../../nodes/integration/_base/integration-error';
import { discardBody } from '../../nodes/integration/_ops/http-redirect';
import { readWebhookSettings } from '../../nodes/integration/_ops/webhook-settings';
import { sendTestRequest } from './http-test-request';
import type { IntegrationTestResult } from './integrations.service';

/**
 * 웹훅 통합 연결 테스트([CLE-INT-AUTH] 「Webhook (Outbound)」, NERV Task `CLE-T-6ZE6TF`). `url` 에 `HEAD` 를 한 번 보내 서버에
 * 닿는지만 본다. 시험용 본문을 보내면 받는 쪽이 실제 알림으로 처리할 수 있어서 보내지 않는다. 본문이 없으니 서명도 없고,
 * 기본 헤더에는 인증 값이 들어 있을 수 있어 싣지 않는다. 그래서 기본 헤더의 `Content-Length` 가 본문 길이와 다른 경우는
 * 여기서 걸리지 않고 보낼 때만 걸린다.
 *
 * - HTTP 응답을 받음 → 성공. 상태 코드와 상관없고 리다이렉트는 따라가지 않는다. 받은 코드를 `statusCode` 로 싣는다
 * - 웹훅 발송이 보내기 전에 거르는 값 → `INTEGRATION_INCOMPLETE`. 요청하지 않는다
 * - 닿지 못함 → {@link sendTestRequest} 의 코드
 *
 * URL 경로와 질의에 비밀값을 넣는 서비스가 많아 결과와 로그에 싣지 않는다. 던지지 않는다.
 */
export async function testWebhookConnection(
  _authType: string,
  credentials: Record<string, unknown>,
): Promise<IntegrationTestResult> {
  const settings = readWebhookSettings(credentials);
  if (settings instanceof IntegrationError) {
    return {
      success: false,
      code: 'INTEGRATION_INCOMPLETE',
      message: settings.message,
    };
  }
  return sendTestRequest(
    settings.endpoint.url.toString(),
    { method: 'HEAD' },
    async (response) => {
      await discardBody(response);
      return {
        success: true,
        message: `Reached the server (HTTP ${response.status}). The path and credentials were not checked.`,
        statusCode: response.status,
      };
    },
  );
}
