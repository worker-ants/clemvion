import { parseIso8601Duration } from './alert-rule-window';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('parseIso8601Duration', () => {
  it.each([
    ['P7D', 7 * DAY],
    ['PT1H', HOUR],
    ['PT15M', 15 * MINUTE],
    ['PT30S', 30 * 1000],
    ['P1DT2H3M4S', DAY + 2 * HOUR + 3 * MINUTE + 4000],
  ])('%s 를 읽는다', (window, expected) => {
    expect(parseIso8601Duration(window)).toBe(expected);
  });

  // 근거: NERV `CLE-OBS-NOTIFY-RULES` 「평가 기간 해석」, REQ-NOTIFY-050. `P` 와 `PT` 를 0 으로 읽으면 구간이 비어 알림이 오지 않는다.
  it.each(['P', 'PT', 'P1DT', 'P5W', 'P1M', '7 days', ''])(
    '해석할 수 없는 문자열 "%s" 은 1시간으로 읽는다',
    (window) => {
      expect(parseIso8601Duration(window)).toBe(HOUR);
    },
  );

  // 새로 저장하는 값은 `windowProblem` 이 막는다. 이미 저장된 0 은 고치지 않고 여기서 1시간으로 읽는다.
  it.each(['P0D', 'PT0S', 'PT0H0M0S', 'P0DT0H', 'PT00M'])(
    '길이가 0 인 "%s" 은 1시간으로 읽는다',
    (window) => {
      expect(parseIso8601Duration(window)).toBe(HOUR);
    },
  );
});
