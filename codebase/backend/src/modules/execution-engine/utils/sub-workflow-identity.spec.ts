import type { ConfigService } from '@nestjs/config';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import type { TriggerIdentity } from '../../../nodes/core/trigger-identity';
import { ManualTriggerHandler } from '../../../nodes/trigger/manual-trigger/manual-trigger.handler';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import { ExpressionResolverService } from '../expression/expression-resolver.service';
import { extractTriggerData } from '../expression/trigger-data.util';
import { SOP_AGENT_NODE_TYPE, sopEntryContextFields } from './sop-agent-engine';
import {
  subWorkflowChildInput,
  triggerDataOf,
  visibleTriggerIdentityOf,
} from './sub-workflow-identity';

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

describe('visibleTriggerIdentityOf', () => {
  const webchat = {
    __triggerSource: 'webhook',
    body: {},
    identity: FORGED_IDENTITY,
  };

  it('최상위 실행(깊이 0)의 웹훅 입력이면 입력의 identity 객체를 그대로 돌려준다', () => {
    expect(visibleTriggerIdentityOf(webchat, 0)).toBe(FORGED_IDENTITY);
  });

  it.each([1, 2])('서브 워크플로우 깊이(%i)에서는 undefined 다', (depth) => {
    expect(visibleTriggerIdentityOf(webchat, depth)).toBeUndefined();
  });

  it('받은 입력을 바꾸지 않는다', () => {
    visibleTriggerIdentityOf(webchat, 1);
    expect(webchat.identity).toBe(FORGED_IDENTITY);
  });
});

/**
 * 같은 실행 입력과 깊이에서 세 소비처가 같은 identity 를 본다(NERV Task `CLE-T-8Y9B9S`).
 * - 수동 트리거 노드 `output.identity`(REQ-MANUAL-026)
 * - 표현식 `$trigger.identity`(`ExpressionResolverService`)
 * - SOP 에이전트 노드 핸들러 맥락의 `identity`(`sopEntryContextFields`)
 *
 * context 의 `triggerData` 는 엔진처럼 실행 입력에서 뽑는다(`extractTriggerData`). 깊이 1 이상은 서브 워크플로우 안이다.
 */
describe('세 소비처의 identity 대조', () => {
  const verified: TriggerIdentity = {
    userId: '10293',
    verified: true,
    method: 'hmac',
    source: { service: 'cafe24', mallId: 'mall-1' },
  };
  const failed: TriggerIdentity = {
    userId: null,
    verified: false,
    method: null,
    source: null,
    reason: 'bad_signature',
  };
  const transport = {
    parameters: {},
    body: { message: 'hi' },
    headers: { 'content-type': 'application/json' },
    query: {},
    method: 'POST',
  };

  const resolver = new ExpressionResolverService({
    get: () => undefined,
  } as unknown as ConfigService);
  const handler = new ManualTriggerHandler();

  function contextFor(
    input: unknown,
    recursionDepth: number,
  ): ExecutionContext {
    const triggerData = extractTriggerData(input);
    return {
      executionId: 'exec-1',
      workflowId: 'wf-1',
      variables: {},
      nodeOutputCache: {},
      structuredOutputCache: {},
      engineResolvedConfigCache: {},
      conversationThread: createEmptyConversationThread(),
      recursionDepth,
      ...(triggerData ? { triggerData } : {}),
    };
  }

  async function identitiesSeenBy(
    input: unknown,
    context: ExecutionContext,
  ): Promise<{ trigger: unknown; expression: unknown; sop: unknown }> {
    const result = (await handler.execute(input, {}, context)) as unknown as {
      output: Record<string, unknown>;
    };
    const expression = resolver.buildExpressionContext(
      input,
      context,
      new Map(),
    ).$trigger as Record<string, unknown>;
    return {
      trigger: result.output.identity,
      expression: expression.identity,
      // SOP 쪽은 값이 없으면 `null` 이다. 다른 둘과 맞춰 `undefined` 로 읽는다.
      sop:
        sopEntryContextFields(SOP_AGENT_NODE_TYPE, context).identity ??
        undefined,
    };
  }

  const inputs: Array<[string, unknown]> = [
    [
      '검증 성공 웹채팅',
      { __triggerSource: 'webhook', ...transport, identity: verified },
    ],
    [
      '검증 실패 웹채팅',
      { __triggerSource: 'webhook', ...transport, identity: failed },
    ],
    [
      '모양이 틀린 identity',
      {
        __triggerSource: 'webhook',
        ...transport,
        identity: { ...verified, verified: 'yes' },
      },
    ],
    ['identity 없는 웹훅', { __triggerSource: 'webhook', ...transport }],
    ['마커 없이 전송 필드만 있는 웹훅', { ...transport, identity: verified }],
    [
      'manual 마커',
      { __triggerSource: 'manual', parameters: {}, identity: verified },
    ],
    [
      'schedule 마커',
      { __triggerSource: 'schedule', parameters: {}, identity: verified },
    ],
    [
      '규격 밖 마커와 전송 필드',
      { __triggerSource: 'other', ...transport, identity: verified },
    ],
    [
      'null 마커와 전송 필드',
      { __triggerSource: null, ...transport, identity: verified },
    ],
    ['객체가 아닌 입력', null],
  ];
  const cases = [0, 1, 2].flatMap((depth) =>
    inputs.map(([label, input]) => [label, depth, input] as const),
  );

  it.each(cases)(
    '%s · 깊이 %i 에서 세 값이 같다',
    async (_label, depth, input) => {
      const seen = await identitiesSeenBy(input, contextFor(input, depth));
      const expected = visibleTriggerIdentityOf(input, depth);

      expect(seen).toEqual({
        trigger: expected,
        expression: expected,
        sop: expected,
      });
      if (depth > 0) expect(expected).toBeUndefined();
    },
  );

  // 위 대조의 기대값은 구현과 같은 함수에서 나온다. 세 소비처가 함께 거치는 `extractTriggerData` 가 검증 실패 결과를
  // 잘못 버려도 대조는 통과한다. 그래서 값이 보여야 하는 두 입력은 기대값을 직접 적어 고정한다.
  it.each([
    ['검증 성공', verified],
    ['검증 실패', failed],
  ])(
    '[전제] 깊이 0 의 웹채팅 입력(%s)은 세 값 모두 identity 를 본다',
    async (_label, identity) => {
      const input = { __triggerSource: 'webhook', ...transport, identity };
      const seen = await identitiesSeenBy(input, contextFor(input, 0));

      expect(visibleTriggerIdentityOf(input, 0)).toBe(identity);
      expect(seen).toEqual({
        trigger: identity,
        expression: identity,
        sop: identity,
      });
    },
  );

  it('부모의 검증된 identity 가 context 에 남고 자식 입력에 위조 identity 가 있어도 깊이 1 에서는 셋 다 보지 않는다', async () => {
    const parentInput = {
      __triggerSource: 'webhook',
      ...transport,
      identity: verified,
    };
    const childInput = {
      __triggerSource: 'webhook',
      ...transport,
      identity: FORGED_IDENTITY,
    };
    const context = { ...contextFor(parentInput, 1) };
    expect(context.triggerData?.identity).toBe(verified);

    const seen = await identitiesSeenBy(childInput, context);

    expect(seen).toEqual({
      trigger: undefined,
      expression: undefined,
      sop: undefined,
    });
  });
});
