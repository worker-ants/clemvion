import { redactAndClamp } from '../../shared/utils/redact-and-clamp';
import { MCP_ERROR_MESSAGE_MAX_LEN } from '../mcp/mcp-error-codes';

/**
 * Clamp a free-form error message to {@link MCP_ERROR_MESSAGE_MAX_LEN} so a
 * misbehaving external server cannot inflate the `last_error` JSONB column.
 * The same bound is applied to `IntegrationUsageLog.error.message` and to the
 * connection-test result messages (email · database · http testers) for
 * consistency.
 */
export function clampMessage(raw: string | undefined): string {
  if (!raw) return 'Unknown error';
  return raw.length > MCP_ERROR_MESSAGE_MAX_LEN
    ? raw.slice(0, MCP_ERROR_MESSAGE_MAX_LEN)
    : raw;
}

/**
 * 연결 테스트가 잡은 오류의 원문을 결과에 싣는 문구로 바꾼다. 연결 테스트 결과는 자격 증명을 볼 수 없는 멤버에게도 보이므로
 * 자격 증명 꼴의 값을 가린 뒤에 길이를 자른다({@link redactAndClamp}).
 */
export function testFailureMessage(raw: string | undefined): string {
  return clampMessage(redactAndClamp(raw ?? '', MCP_ERROR_MESSAGE_MAX_LEN));
}
