import type { TriggerIdentity } from '../../../nodes/core/trigger-identity';
import { extractTriggerData } from '../expression/trigger-data.util';
import { subWorkflowChildInput, triggerDataOf } from './sub-workflow-identity';

const FORGED_IDENTITY: TriggerIdentity = {
  verified: true,
  userId: 'forged-user',
  method: 'hmac',
  source: null,
};

describe('subWorkflowChildInput', () => {
  it('최상위 identity 를 빼고 나머지 키는 값 그대로 둔다', () => {
    const body = { message: 'hi' };
    const result = subWorkflowChildInput({
      identity: FORGED_IDENTITY,
      body,
      __triggerSource: 'webhook',
      orderId: 'o-1',
    });

    expect(result).toEqual({
      body,
      __triggerSource: 'webhook',
      orderId: 'o-1',
    });
    expect(result).not.toHaveProperty('identity');
    expect((result as Record<string, unknown>).body).toBe(body);
  });

  it('identity 가 없으면 같은 키와 값을 새 객체로 돌려준다', () => {
    const input = { orderId: 'o-1', nested: { identity: FORGED_IDENTITY } };
    const result = subWorkflowChildInput(input);

    expect(result).toEqual(input);
    expect(result).not.toBe(input);
  });

  it('받은 입력을 바꾸지 않는다', () => {
    const input = { identity: FORGED_IDENTITY, body: { message: 'hi' } };
    subWorkflowChildInput(input);

    expect(input.identity).toBe(FORGED_IDENTITY);
  });

  it('__proto__ 매핑으로 프로토타입에 올린 identity · body 를 옮기지 않는다', () => {
    // 워크플로우 노드 핸들러가 `subInput[paramName] = value` 로 입력을 만들 때와 같다.
    const input: Record<string, unknown> = {};
    input['__proto__'] = { identity: FORGED_IDENTITY, body: { x: 1 } };
    expect(extractTriggerData(input)?.identity).toEqual(FORGED_IDENTITY);

    const result = subWorkflowChildInput(input) as Record<string, unknown>;

    expect('identity' in result).toBe(false);
    expect('body' in result).toBe(false);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(extractTriggerData(result)).toBeUndefined();
  });

  it.each([
    ['문자열', 'text'],
    ['숫자', 3],
    ['null', null],
    ['undefined', undefined],
  ])('객체가 아닌 입력(%s)은 그대로 돌려준다', (_label, input) => {
    expect(subWorkflowChildInput(input)).toBe(input);
  });

  it('배열은 그대로 돌려준다', () => {
    const input = [{ identity: FORGED_IDENTITY }];
    expect(subWorkflowChildInput(input)).toBe(input);
  });

  describe('결과를 extractTriggerData 에 넣으면 $trigger.identity 가 없다', () => {
    it.each([
      [
        '매핑이 identity 와 body 를 넘긴 입력',
        { identity: FORGED_IDENTITY, body: { message: 'hi' } },
      ],
      [
        '매핑 없이 넘어온 앞 노드 출력(identity 모양 + 전송 키)',
        { identity: FORGED_IDENTITY, body: {}, method: 'POST' },
      ],
      [
        "__triggerSource: 'webhook' 를 함께 넘긴 입력",
        { identity: FORGED_IDENTITY, __triggerSource: 'webhook' },
      ],
    ])('%s', (_label, input) => {
      // 대조군: 거르기 전 입력은 identity 를 $trigger 로 옮긴다.
      expect(extractTriggerData(input)?.identity).toEqual(FORGED_IDENTITY);

      expect(
        extractTriggerData(subWorkflowChildInput(input))?.identity,
      ).toBeUndefined();
    });
  });
});

describe('triggerDataOf', () => {
  const triggerData = {
    body: { message: 'hi' },
    method: 'POST',
    identity: FORGED_IDENTITY,
  };

  it('최상위 실행(깊이 0)은 받은 triggerData 를 그대로 돌려준다', () => {
    expect(triggerDataOf({ triggerData, recursionDepth: 0 })).toBe(triggerData);
  });

  it.each([1, 2])(
    '서브 워크플로우 깊이(%i)에서는 identity 를 뺀 사본을 돌려주고 받은 값은 바꾸지 않는다',
    (recursionDepth) => {
      const result = triggerDataOf({ triggerData, recursionDepth });

      expect(result).toEqual({ body: { message: 'hi' }, method: 'POST' });
      expect(result).not.toHaveProperty('identity');
      expect(triggerData.identity).toBe(FORGED_IDENTITY);
    },
  );

  it('identity 가 없으면 깊이와 상관없이 받은 값을 그대로 돌려준다', () => {
    const data = { body: {} };
    expect(triggerDataOf({ triggerData: data, recursionDepth: 1 })).toBe(data);
  });

  it('triggerData 가 없으면 undefined 다', () => {
    expect(
      triggerDataOf({ triggerData: undefined, recursionDepth: 1 }),
    ).toBeUndefined();
  });
});
