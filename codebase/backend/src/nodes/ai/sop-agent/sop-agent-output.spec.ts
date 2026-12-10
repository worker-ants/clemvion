import { buildConfigEcho } from './sop-agent-output';
import { readSettings } from './sop-agent-state';

describe('buildConfigEcho', () => {
  it('한도가 비정상이면 실제 동작(readSettings)과 같은 기본값을 에코한다', () => {
    const raw = {
      maxTurns: -1,
      maxTransitionsPerTurn: 'x',
      toolTimeoutSec: 1.5,
    };
    const echo = buildConfigEcho(raw);
    const settings = readSettings(raw);
    expect(echo.maxTurns).toBe(settings.maxTurns);
    expect(echo.maxTransitionsPerTurn).toBe(settings.maxTransitionsPerTurn);
    expect(echo.toolTimeoutSec).toBe(settings.toolTimeoutSec);
    expect(echo.maxTurns).toBe(30);
  });

  it('올바른 한도는 그대로 에코한다', () => {
    const echo = buildConfigEcho({ maxTurns: 5 });
    expect(echo.maxTurns).toBe(5);
  });
});
