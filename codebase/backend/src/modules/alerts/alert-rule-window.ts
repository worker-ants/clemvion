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

/**
 * 평가 기간(`rule.window`, ISO 8601 기간)을 밀리초로 읽는다. `P?D` 와 `PT?H?M?S` 조합만 해석하고 해석할 수 없는
 * 문자열은 1시간으로 읽는다.
 */
export function parseIso8601Duration(input: string): number {
  // 앞보기는 숫자가 하나도 없는 `P` · `PT` · `P1DT` 를 거른다. 0 으로 읽으면 평가 구간이 빈다.
  const match =
    /^P(?=\d|T)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      input,
    );
  if (!match) return HOUR_MS;
  const [, d, h, m, s] = match;
  const days = Number(d ?? 0);
  const hours = Number(h ?? 0);
  const minutes = Number(m ?? 0);
  const seconds = Number(s ?? 0);
  return ((days * 24 + hours) * 60 + minutes) * 60 * 1000 + seconds * 1000;
}

/** SOP 유형의 평가 기간이 상한보다 길면 거부할 필드를 돌려준다. 다른 유형에는 상한이 없다. */
export function sopWindowProblem(
  type: AlertRuleType,
  window: string | undefined,
): InvalidReference | null {
  if (window === undefined || !isSopAlertRuleType(type)) return null;
  if (parseIso8601Duration(window) <= SOP_ALERT_WINDOW_MAX_MS) return null;
  return {
    field: 'window',
    message: 'window must be at most 7 days (P7D) for SOP alert rules',
  };
}
