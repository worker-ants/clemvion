import { redactSecrets } from '../../shared/utils/sanitize-error-message';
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

/** 마스킹에 넘기는 원문의 최대 길이. 마스킹은 동기로 돌아서 외부가 정하는 길이를 그대로 넘기지 않는다. */
const REDACT_INPUT_MAX_LEN = 65_536;

/**
 * 연결 테스트가 잡은 오류의 원문을 결과에 싣는 문구로 바꾼다. 연결 테스트 결과는 자격 증명을 볼 수 없는 멤버에게도 보이므로
 * 자격 증명 꼴의 값을 가린 뒤에 길이를 자른다. 원문이 {@link REDACT_INPUT_MAX_LEN} 보다 길면 그 앞부분만 본다.
 */
export function testFailureMessage(raw: string | undefined): string {
  return clampMessage(
    redactSecrets((raw ?? '').slice(0, REDACT_INPUT_MAX_LEN)),
  );
}
