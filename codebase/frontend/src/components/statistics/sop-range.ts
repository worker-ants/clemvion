/** SOP 통계와 보강함이 받는 사용자 지정 범위의 상한. 서버도 같은 값으로 거른다. */
const SOP_MAX_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 날짜로 고른 범위가 상한보다 긴지. 종료일 당일도 집계하므로 두 날을 넣어 센다. */
export function isSopRangeTooLong({
  startDate,
  endDate,
}: {
  startDate?: string;
  endDate?: string;
}): boolean {
  if (!startDate || !endDate) return false;
  return (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS + 1 > SOP_MAX_RANGE_DAYS;
}
