import { ManualTriggerHandler } from './manual-trigger.handler';
import type { ExecutionContext } from '../../core/node-handler.interface';
import { extractTriggerData } from '../../../modules/execution-engine/expression/trigger-data.util';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';

function makeContext(rawConfig?: Record<string, unknown>): ExecutionContext {
  return {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    variables: {},
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
    ...(rawConfig ? { rawConfig: Object.freeze({ ...rawConfig }) } : {}),
  };
}

describe('ManualTriggerHandler', () => {
  let handler: ManualTriggerHandler;

  // Reuse the local makeContext factory rather than duplicating the literal
  // — single update point when ExecutionContext gains a new required field.
  const mockContext: ExecutionContext = makeContext();

  beforeEach(() => {
    handler = new ManualTriggerHandler();
  });

  describe('validate', () => {
    it('returns valid when parameters is undefined (backward compat)', () => {
      expect(handler.validate({})).toEqual({ valid: true, errors: [] });
    });

    it('returns valid for a well-formed parameters schema', () => {
      const result = handler.validate({
        parameters: [
          { name: 'orderId', type: 'string', required: true },
          { name: 'amount', type: 'number' },
        ],
      });
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it('returns invalid for duplicate parameter names', () => {
      const result = handler.validate({
        parameters: [
          { name: 'x', type: 'string' },
          { name: 'x', type: 'number' },
        ],
      });
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('parameters.x');
    });

    it('returns invalid for invalid identifier', () => {
      const result = handler.validate({
        parameters: [{ name: '1bad', type: 'string' }],
      });
      expect(result.valid).toBe(false);
    });

    it('returns invalid when parameters is not an array', () => {
      const result = handler.validate({ parameters: { not: 'array' } });
      expect(result.valid).toBe(false);
    });
  });

  describe('execute', () => {
    it('exposes resolved parameters on structured output', async () => {
      const result = (await handler.execute(
        { parameters: { name: 'Alice', count: 3 } },
        { parameters: [{ name: 'name', type: 'string' }] },
        mockContext,
      )) as unknown as {
        config: unknown;
        output: { parameters: Record<string, unknown> };
      };

      expect(result.output.parameters).toEqual({ name: 'Alice', count: 3 });
    });

    it('groups webhook transport fields under output.request and tags meta.source: webhook', async () => {
      const result = (await handler.execute(
        {
          __triggerSource: 'webhook',
          parameters: { orderId: 'abc' },
          body: { raw: true },
          headers: { 'x-source': 'github' },
          query: { q: '1' },
          method: 'POST',
        },
        { parameters: [{ name: 'orderId', type: 'string' }] },
        mockContext,
      )) as unknown as {
        output: {
          parameters: Record<string, unknown>;
          request: {
            method: string;
            headers: Record<string, string>;
            query: Record<string, string>;
            body: unknown;
          };
          // Flat webhook transport fields must NOT spread on output anymore
          body?: unknown;
          headers?: unknown;
          query?: unknown;
          method?: unknown;
        };
        meta: { source: string };
      };

      expect(result.output.parameters).toEqual({ orderId: 'abc' });
      expect(result.output.request).toEqual({
        method: 'POST',
        headers: { 'x-source': 'github' },
        query: { q: '1' },
        body: { raw: true },
      });
      expect(result.output.body).toBeUndefined();
      expect(result.output.headers).toBeUndefined();
      expect(result.output.query).toBeUndefined();
      expect(result.output.method).toBeUndefined();
      expect(result.meta.source).toBe('webhook');
    });

    it('detects webhook by transport-shape when __triggerSource is absent', async () => {
      // Backward-resilient detection — if an adapter forgets to stamp the
      // marker but the input clearly carries HTTP transport fields, treat it
      // as a webhook so output.request is still produced.
      const result = (await handler.execute(
        {
          parameters: { orderId: 'abc' },
          body: { raw: true },
          headers: { 'x-source': 'github' },
          query: {},
          method: 'POST',
        },
        { parameters: [{ name: 'orderId', type: 'string' }] },
        mockContext,
      )) as unknown as {
        output: {
          parameters: Record<string, unknown>;
          request: { method: string; body: unknown };
        };
        meta: { source: string };
      };
      expect(result.output.request.method).toBe('POST');
      expect(result.output.request.body).toEqual({ raw: true });
      expect(result.meta.source).toBe('webhook');
    });

    it('emits meta.source: schedule when __triggerSource is schedule', async () => {
      const result = (await handler.execute(
        { __triggerSource: 'schedule', parameters: { foo: 1 } },
        {},
        mockContext,
      )) as unknown as {
        output: { parameters: Record<string, unknown>; request?: unknown };
        meta: { source: string };
      };
      expect(result.output.parameters).toEqual({ foo: 1 });
      expect(result.output.request).toBeUndefined();
      expect(result.meta.source).toBe('schedule');
    });

    it('emits meta.source: manual when __triggerSource is manual', async () => {
      const result = (await handler.execute(
        { __triggerSource: 'manual', parameters: { foo: 1 } },
        {},
        mockContext,
      )) as unknown as {
        output: { parameters: Record<string, unknown>; request?: unknown };
        meta: { source: string };
      };
      expect(result.output.request).toBeUndefined();
      expect(result.meta.source).toBe('manual');
    });

    it('defaults meta.source to manual when no marker and no transport fields', async () => {
      const result = (await handler.execute(
        { parameters: { foo: 1 } },
        {},
        mockContext,
      )) as unknown as {
        output: { parameters: Record<string, unknown>; request?: unknown };
        meta: { source: string };
      };
      expect(result.meta.source).toBe('manual');
      expect(result.output.request).toBeUndefined();
    });

    it('does not leak the __triggerSource marker onto output', async () => {
      const result = (await handler.execute(
        { __triggerSource: 'webhook', parameters: {}, method: 'GET' },
        {},
        mockContext,
      )) as unknown as {
        output: Record<string, unknown>;
      };
      expect(result.output.__triggerSource).toBeUndefined();
    });

    it('returns parameters: {} when input is null/undefined', async () => {
      const result = (await handler.execute(
        null,
        {},
        mockContext,
      )) as unknown as {
        output: { parameters: Record<string, unknown> };
        meta: { source: string };
      };
      expect(result.output.parameters).toEqual({});
      expect(result.meta.source).toBe('manual');
    });

    it('echoes declared schema under config.parameters', async () => {
      const schema = [{ name: 'x', type: 'string' }];
      const result = (await handler.execute(
        { parameters: { x: 'y' } },
        { parameters: schema },
        mockContext,
      )) as unknown as { config: { parameters: unknown } };
      expect(result.config.parameters).toEqual(schema);
    });

    it('echoes rawConfig.parameters (raw defaultValue templates) over evaluated config', async () => {
      // Workflow author entered `defaultValue: '{{ $today }}'`; engine
      // evaluated it to a concrete date before dispatching. Principle 7
      // requires `config` echo to keep the raw template.
      const rawSchema = [
        { name: 'date', type: 'string', defaultValue: '{{ $today }}' },
      ];
      const evaluatedSchema = [
        { name: 'date', type: 'string', defaultValue: '2026-05-08' },
      ];
      const result = (await handler.execute(
        { parameters: { date: '2026-05-08' } },
        { parameters: evaluatedSchema },
        makeContext({ parameters: rawSchema }),
      )) as unknown as { config: { parameters: unknown } };
      expect(result.config.parameters).toEqual(rawSchema);
    });
  });

  // REQ-MANUAL-026 — 웹훅 진입 입력의 최상위 `identity` 를 바꾸지 않고 `output.identity` 로 싣는다.
  // 수동 · 스케줄 · 수동 재실행(`inputOverride`) 경로에는 싣지 않는다.
  describe('execute — output.identity (REQ-MANUAL-026)', () => {
    type IdentityResult = {
      output: Record<string, unknown> & { identity?: unknown };
      meta: { source: string };
    };

    const verified = () => ({
      userId: '10293',
      verified: true,
      method: 'hmac',
      source: { service: 'cafe24', mallId: 'mall-1' },
    });

    const webchatInput = (identity: unknown): Record<string, unknown> => ({
      __triggerSource: 'webhook',
      parameters: {},
      body: { profile: { name: '홍길동' } },
      headers: { 'content-type': 'application/json' },
      query: {},
      method: 'POST',
      identity,
    });

    async function run(
      input: unknown,
      context: ExecutionContext = mockContext,
    ): Promise<IdentityResult> {
      return (await handler.execute(
        input,
        {},
        context,
      )) as unknown as IdentityResult;
    }

    it('웹훅 입력의 검증 성공 identity 를 같은 값 그대로 싣는다', async () => {
      const identity = verified();
      const result = await run(webchatInput(identity));

      expect(result.output.identity).toBe(identity);
      expect(result.output.identity).toEqual({
        userId: '10293',
        verified: true,
        method: 'hmac',
        source: { service: 'cafe24', mallId: 'mall-1' },
      });
      expect(result.meta.source).toBe('webhook');
    });

    it('검증 실패 identity 도 reason 까지 그대로 싣는다', async () => {
      const identity = {
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'bad_signature',
      };
      const result = await run(webchatInput(identity));

      expect(result.output.identity).toBe(identity);
      expect(result.output.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'bad_signature',
      });
    });

    it('받은 identity 객체를 바꾸지 않는다', async () => {
      const identity = Object.freeze({
        ...verified(),
        source: Object.freeze({ service: 'cafe24', mallId: 'mall-1' }),
      });
      const result = await run(webchatInput(identity));

      expect(result.output.identity).toBe(identity);
    });

    it('마커 없이 전송 필드로 웹훅을 판정한 입력에도 싣는다', async () => {
      const identity = verified();
      const { __triggerSource: _marker, ...input } = webchatInput(identity);
      void _marker;
      const result = await run(input);

      expect(result.meta.source).toBe('webhook');
      expect(result.output.identity).toBe(identity);
    });

    it('웹채팅이 아닌 웹훅 입력(identity 없음)에는 identity 키가 없다', async () => {
      const { identity: _identity, ...input } = webchatInput(verified());
      void _identity;
      const result = await run(input);

      expect(result.meta.source).toBe('webhook');
      expect(result.output).not.toHaveProperty('identity');
    });

    it('수동 경로 입력에 identity 가 있어도 싣지 않는다', async () => {
      const result = await run({
        __triggerSource: 'manual',
        parameters: {},
        identity: verified(),
      });

      expect(result.meta.source).toBe('manual');
      expect(result.output).not.toHaveProperty('identity');
    });

    it('스케줄 경로 입력에 identity 가 있어도 싣지 않는다', async () => {
      const result = await run({
        __triggerSource: 'schedule',
        parameters: {},
        identity: verified(),
      });

      expect(result.meta.source).toBe('schedule');
      expect(result.output).not.toHaveProperty('identity');
    });

    // 수동 재실행(`inputOverride`)은 `{ __triggerSource: 'manual', parameters }` 를 새로 만든다
    // (`ExecutionsService.resolveManualOverrideInput`). 원래 실행이 웹채팅이어도 그 모양이다.
    it('수동 재실행(inputOverride) 입력 모양이면 싣지 않는다', async () => {
      const result = await run({
        __triggerSource: 'manual',
        parameters: { orderId: 'A-1' },
        identity: verified(),
      });

      expect(result.output).toEqual({ parameters: { orderId: 'A-1' } });
      expect(result.meta.source).toBe('manual');
    });

    // `$trigger.identity`(`extractTriggerData`)와 같은 모양 확인을 거친다. 두 값이 어긋나지 않게 한다.
    it.each([
      ['문자열', 'forged'],
      ['null', null],
      ['verified 가 boolean 이 아님', { ...verified(), verified: 'true' }],
      ['method 가 규격 밖', { ...verified(), method: 'cafe24' }],
      ['reason 이 규격 밖', { ...verified(), reason: 'nope' }],
    ])(
      'TriggerIdentity 모양이 아니면(%s) 싣지 않는다',
      async (_label, identity) => {
        const result = await run(webchatInput(identity));

        expect(result.meta.source).toBe('webhook');
        expect(result.output).not.toHaveProperty('identity');
      },
    );

    // 핸들러는 `$trigger.identity` 와 같은 함수(`visibleTriggerIdentityOf`)로 고른다. 같은 입력에서
    // `output.identity` 가 `extractTriggerData` 의 `identity` 와 어긋나지 않게 고정한다(깊이 0).
    // 깊이 1 이상과 `$trigger` · SOP 고객 식별까지 맞춘 대조는 `sub-workflow-identity.spec.ts` 에 있다.
    it.each<[string, Record<string, unknown>]>([
      ['검증 성공 identity', webchatInput(verified())],
      [
        '검증 실패 identity',
        webchatInput({
          userId: null,
          verified: false,
          method: null,
          source: null,
          reason: 'bad_signature',
        }),
      ],
      [
        '모양이 틀린 identity',
        webchatInput({ ...verified(), verified: 'yes' }),
      ],
      [
        '마커 없이 전송 필드만 있는 웹훅',
        {
          parameters: {},
          body: {},
          headers: {},
          query: {},
          method: 'POST',
          identity: verified(),
        },
      ],
      [
        'manual 마커',
        { __triggerSource: 'manual', parameters: {}, identity: verified() },
      ],
      [
        'schedule 마커',
        { __triggerSource: 'schedule', parameters: {}, identity: verified() },
      ],
      // 규격 밖 마커는 `meta.source` 를 전송 필드로 'webhook' 이라 판정하지만 `$trigger` 는 비운다.
      // `output.identity` 도 `$trigger.identity` 를 따라 싣지 않는다.
      [
        '규격 밖 마커와 전송 필드',
        { ...webchatInput(verified()), __triggerSource: 'other' },
      ],
      [
        'null 마커와 전송 필드',
        { ...webchatInput(verified()), __triggerSource: null },
      ],
    ])(
      '깊이 0 에서 output.identity 가 $trigger.identity 와 같다(%s)',
      async (_label, input) => {
        const result = await run(input);

        expect(result.output.identity).toEqual(
          extractTriggerData(input)?.identity,
        );
      },
    );

    // 서브 워크플로우 안(깊이 1 이상)에서는 `$trigger.identity` · SOP 고객 식별이 identity 를 보지 않는다
    // (`triggerDataOf`). 트리거 출력도 같은 규칙을 따른다.
    it('서브 워크플로우 깊이(recursionDepth 1 이상)에서는 싣지 않는다', async () => {
      const result = await run(webchatInput(verified()), {
        ...makeContext(),
        recursionDepth: 1,
      });

      expect(result.meta.source).toBe('webhook');
      expect(result.output).not.toHaveProperty('identity');
    });
  });
});
