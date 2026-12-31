import { usedDefaultOutput } from './used-default-output';

describe('usedDefaultOutput', () => {
  it.each([
    [{ error: { message: 'upstream timed out' } }, true],
    [{ error: 'upstream timed out' }, true],
    [{ error: '' }, true],
    [{ error: null }, false],
    [{ error: undefined }, false],
    [{}, false],
  ])('%j → %s', (completed, expected) => {
    expect(usedDefaultOutput(completed)).toBe(expected);
  });
});
