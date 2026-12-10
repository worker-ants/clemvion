/**
 * SOP 도구 실행기의 서버 설정. 근거: NERV `CLE-SOP-TOOL-CALL` 「대상 잠금」.
 */

/** 대상 잠금 시간(ms)의 기본값. */
export const SOP_TOOL_TARGET_LOCK_MS_DEFAULT = 120_000;

/**
 * SOP 에이전트 노드가 허용하는 도구 호출 시한(`toolTimeoutSec`)의 최댓값(초). 노드 설정 스키마의 상한과 같아야 한다.
 * 이 모듈이 노드 스키마를 런타임에 읽지 않도록 값으로 두고, 두 값이 같은지는 단위 테스트가 본다.
 */
export const SOP_TOOL_TIMEOUT_MAX_SEC = 120;

/** Nest 주입 토큰. 값은 `sopToolTargetLockMs()` 다. */
export const SOP_TOOL_TARGET_LOCK_MS = Symbol('SOP_TOOL_TARGET_LOCK_MS');

/**
 * `SOP_TOOL_TARGET_LOCK_MS` 를 읽는다. 비어 있으면 기본 120초다.
 *
 * 양의 정수가 아니거나 도구 호출 시한 최댓값보다 짧으면 던진다. 모듈이 서버 시작 때 이 함수를 불러 설정 에러로
 * 멈춘다. 시한 안에 끝나지 않은 호출이 잠금을 놓으면 같은 대상에 다른 쓰기가 겹친다(`CLE-SOP-TOOL-CALL`
 * 「대상 잠금」).
 */
export function sopToolTargetLockMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.SOP_TOOL_TARGET_LOCK_MS?.trim();
  if (!raw) return SOP_TOOL_TARGET_LOCK_MS_DEFAULT;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(
      `SOP_TOOL_TARGET_LOCK_MS must be a positive integer (ms), got "${raw}"`,
    );
  }
  const minimum = SOP_TOOL_TIMEOUT_MAX_SEC * 1000;
  if (value < minimum) {
    throw new Error(
      `SOP_TOOL_TARGET_LOCK_MS (${value}) must not be shorter than the maximum SOP tool timeout (${minimum} ms)`,
    );
  }
  return value;
}
