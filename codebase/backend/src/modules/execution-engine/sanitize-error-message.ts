/**
 * 실행 실패 에러 메시지를 **알림 표면**(인앱 알림 / 이메일)에 노출하기 전 정리한다.
 *
 * **적용 범위를 좁혀 적는다.** 호출부는 실측 **3곳**이다:
 *
 * | 호출부 | 무엇에 쓰나 |
 * |---|---|
 * | `execution-engine.service` 실패 알림 | 알림 문구 |
 * | `schedule-runner.service` | 알림 문구 |
 * | `background-execution.processor` | 알림 문구 **+ 내부 WS 채널** `background:run:<id>` 의 `errorMessage` |
 *
 * 종전 첫 줄은 "WS 이벤트 / 알림 / 이메일" 이라고 썼다. 그건 **종결 3종**(`execution.failed`
 * 등)을 보호한다는 뜻으로 읽혔는데 사실이 아니다 — 그 경로는 이 함수를 거치지 않고
 * `shared/utils/terminal-error-payload.ts` 의 `toTerminalErrorPayload` 가 egress 초크포인트에서
 * `deepRedactSecrets` 로 마스킹한다(EIA §R17 egress-only 원칙).
 *
 * **그 정정도 한 번 더 좁아야 했다** (`11_04_07` requirement W1): 고치면서 "3곳 전부 알림
 * 조립" 이라고 썼는데 `background-execution.processor` 는 결과를 WS 에도 싣는다. 다만 그
 * 채널은 `background:run:<id>` 로 **격리된 내부 채널**이고 SSE/webhook 으로 나가지 않는다 —
 * 종결 3종의 외부 노출과는 다른 표면이다.
 *
 * 두 경로가 쓰는 마스킹 SoT 는 `shared/utils/sanitize-error-message.ts` 로 같다. 연결 문자열
 * 정의(`CONNECTION_STRING_PATTERN`)도 그 파일에서 가져온다. 응답 오류 표면은 같은 정의를 마커
 * `***` 로 바꾸고 여기서는 `[REDACTED_URI]` 로 바꾼다. 알림 문구는 폼 프리필 · 재실행 입력으로
 * 다시 쓰이지 않아 마커일 필요가 없고 수신자에게 무엇을 가렸는지 보여 준다(NERV Task `CLE-T-MEA38B`).
 *
 * 길이 제한 + stack trace · connection string 패턴 제거 + **secret 토큰 마스킹**.
 * Error.message 안에 평문으로 들어온 내부 호스트명·연결 문자열·파일 경로, 그리고
 * 노드 예외가 echo 한 Bearer/API 키/Authorization 헤더 값이 인앱/이메일(외부 SMTP)로
 * 흘러가지 않도록 하는 defense in depth.
 *
 * (종전엔 "webhook 알림" 도 적혀 있었으나 실측하면 호출부 3곳이 전부
 * `channel: 'in_app'|'email'|'both'` 다 — webhook 채널 0건. 여기서도 범위를 좁혀 적는다.)
 *
 * secret 마스킹은 shared SoT `shared/utils/sanitize-error-message.ts` 의
 * `redactSecrets`(SECRET_LEAK_PATTERNS) 를 재사용한다 — WS 경로의 key-name 기반
 * `sanitizePayloadForWs` 는 자유 텍스트 message 내부의 값-embedded 토큰을 못 잡으므로,
 * 알림/이메일 경로는 본 값-패턴 마스킹이 유일한 방어다 (EIA §R17 잔여 하드닝).
 *
 * Background 본문 실패(`BackgroundExecutionProcessor`)와 top-level 실행 실패
 * (`ExecutionEngineService.dispatchExecutionFailedNotification`) 양 경로가 공유한다
 * — 한쪽만 적용돼 방어 심도가 갈리는 일을 막기 위해 단일 util 로 둔다.
 */
import {
  CONNECTION_STRING_PATTERN,
  redactSecrets,
} from '../../shared/utils/sanitize-error-message';

const ERROR_MESSAGE_MAX_LENGTH = 500;
/**
 * 알림 경로 전용이다. 응답 오류 표면에는 넣지 않았다. « at noon (KST) » 같은 평범한 문장도
 * 지우기 때문이다(NERV Task `CLE-T-MEA38B`).
 */
const STACK_TRACE_PATTERN = /\s+at\s+.*\(.+\)/g;

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const stripped = redactSecrets(
    raw
      .replace(STACK_TRACE_PATTERN, '')
      .replace(CONNECTION_STRING_PATTERN, '[REDACTED_URI]')
      .trim(),
  );
  return stripped.length > ERROR_MESSAGE_MAX_LENGTH
    ? `${stripped.slice(0, ERROR_MESSAGE_MAX_LENGTH)}…`
    : stripped;
}
