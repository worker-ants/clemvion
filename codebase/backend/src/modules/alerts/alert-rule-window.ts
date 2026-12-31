import { InvalidReference } from '../../common/utils/reference-in-scope';
import {
  type AlertRuleType,
  isSopAlertRuleType,
} from './entities/alert-rule.entity';

const HOUR_MS = 60 * 60 * 1000;

/**
 * SOP 유형의 평가 기간 상한(7일). 5분마다 모든 규칙을 차례로 평가하므로 긴 기간의 SOP 지표 계산이 쌓이면 다른 규칙이
 * 밀린다. 근거: NERV `CLE-OBS-NOTIFY-RULES` 「SOP 유형은 둘만 더하고 제품 지표와 같은 계산을 쓴다」.
 */
export const SOP_ALERT_WINDOW_MAX_MS = 7 * 24 * HOUR_MS;

/** ISO 8601 기간의 밀리초. `P?D` 와 `PT?H?M?S` 조합만 해석하고 해석할 수 없으면 `null` 이다. */
function readDuration(input: string): number | null {
  // 앞보기는 `P` 나 `T` 바로 뒤가 비어 있는 값을 거른다. `P` · `PT` 에는 숫자가 하나도 없고 `P1DT` 는 숫자가 있지만
  // `T` 뒤가 비어 있다. 앞보기가 없던 때에는 `P` · `PT` 를 0 으로, `P1DT` 를 1일로 읽었다.
  const match =
    /^P(?=\d|T)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      input,
    );
  if (!match) return null;
  const [, d, h, m, s] = match;
  const days = Number(d ?? 0);
  const hours = Number(h ?? 0);
  const minutes = Number(m ?? 0);
  const seconds = Number(s ?? 0);
  return ((days * 24 + hours) * 60 + minutes) * 60 * 1000 + seconds * 1000;
}

/**
 * 평가 기간(`rule.window`)을 밀리초로 읽는다. 해석할 수 없는 문자열과 길이가 0 인 값은 1시간으로 읽는다. 0 으로 읽으면
 * 평가 구간이 비고 재발사 억제도 없어진다.
 */
export function parseIso8601Duration(input: string): number {
  return readDuration(input) || HOUR_MS;
}

/**
 * 저장하지 않을 평가 기간이면 거부할 필드를 돌려준다. 길이가 0 인 값은 모든 유형에서, 상한보다 긴 값은 SOP 유형에서만
 * 거부한다. 해석할 수 없는 문자열은 거부하지 않는다. 근거: NERV `CLE-OBS-NOTIFY-RULES` 「API」.
 */
export function windowProblem(
  type: AlertRuleType,
  window: string | undefined,
): InvalidReference | null {
  if (window === undefined) return null;
  const ms = readDuration(window);
  if (ms === 0) {
    return { field: 'window', message: 'window must be longer than 0' };
  }
  if (!isSopAlertRuleType(type)) return null;
  if (ms === null || ms <= SOP_ALERT_WINDOW_MAX_MS) return null;
  return {
    field: 'window',
    message: 'window must be at most 7 days (P7D) for SOP alert rules',
  };
}
