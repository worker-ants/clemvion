import { attachTurnErrorOutput, turnErrorOutputOf } from './turn-error-output';

describe('turn-error-output', () => {
  const value = { output: { port: 'error' }, hasReply: true };

  describe('attachTurnErrorOutput', () => {
    it('같은 에러를 돌려주고 붙은 값을 읽을 수 있다', () => {
      const err = new Error('boom');
      expect(attachTurnErrorOutput(err, value)).toBe(err);
      expect(turnErrorOutputOf(err)).toBe(value);
    });

    it('붙은 값은 열거되지 않고 다시 쓸 수 없다', () => {
      const err = attachTurnErrorOutput(new Error('boom'), value);
      expect(Object.getOwnPropertySymbols(err)).toHaveLength(1);
      expect(Object.keys(err)).not.toContain('output');
      expect(JSON.stringify(err)).toBe('{}');
      const sym = Object.getOwnPropertySymbols(err)[0];
      const desc = Object.getOwnPropertyDescriptor(err, sym);
      expect(desc).toMatchObject({
        enumerable: false,
        writable: false,
        configurable: false,
      });
    });

    it('이미 붙은 에러에 다시 붙이면 던진다', () => {
      const err = attachTurnErrorOutput(new Error('boom'), value);
      expect(() =>
        attachTurnErrorOutput(err, { output: {}, hasReply: false }),
      ).toThrow(TypeError);
    });
  });

  describe('turnErrorOutputOf', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['문자열', 'boom'],
      ['Error 가 아닌 객체', { message: 'boom' }],
      ['붙은 값이 없는 Error', new Error('boom')],
    ])('%s 는 null 이다', (_label, input) => {
      expect(turnErrorOutputOf(input)).toBeNull();
    });

    it('붙은 값의 모양이 맞지 않으면 null 이다', () => {
      const bad: unknown[] = [
        { output: null, hasReply: true },
        { output: 'x', hasReply: true },
        { output: {}, hasReply: 'yes' },
        { output: {} },
        'string',
      ];
      for (const v of bad) {
        const err = attachTurnErrorOutput(
          new Error('boom'),
          v as { output: Record<string, unknown>; hasReply: boolean },
        );
        expect(turnErrorOutputOf(err)).toBeNull();
      }
    });

    it('hasReply 가 false 인 값도 그대로 돌려준다', () => {
      const v = { output: {}, hasReply: false };
      expect(turnErrorOutputOf(attachTurnErrorOutput(new Error('x'), v))).toBe(
        v,
      );
    });
  });
});
