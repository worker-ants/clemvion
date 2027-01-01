import { ForEachHandler } from './foreach.handler.js';
import { foreachNodeConfigSchema } from './foreach.schema.js';
import { ExecutionContext } from '../../core/node-handler.interface.js';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';

describe('ForEachHandler', () => {
  let handler: ForEachHandler;
  let context: ExecutionContext;

  beforeEach(() => {
    handler = new ForEachHandler();
    context = {
      executionId: 'exec-1',
      workflowId: 'wf-1',
      variables: {},
      nodeOutputCache: {},
      structuredOutputCache: {},
      engineResolvedConfigCache: {},
      conversationThread: createEmptyConversationThread(),
      recursionDepth: 0,
    };
  });

  describe('validate', () => {
    it('should accept a dot-path arrayField string', () => {
      const result = handler.validate({
        arrayField: 'items',
        errorPolicy: 'stop',
      });
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    // `collectResults` 는 지운 설정이다(NERV Task CLE-T-6EQG6E). 이미 저장된 그래프에는 남아 있을 수 있다.
    it('지운 설정 collectResults 가 남아 있어도 받아들인다', () => {
      const config = { arrayField: 'items', collectResults: false };
      expect(handler.validate(config).valid).toBe(true);
      expect(foreachNodeConfigSchema.parse(config)).toMatchObject(config);
    });

    it('should accept inline resolved array as arrayField', () => {
      const result = handler.validate({
        arrayField: [1, 2, 3],
        errorPolicy: 'skip',
      });
      expect(result.valid).toBe(true);
    });

    it('should reject missing arrayField', () => {
      const result = handler.validate({ errorPolicy: 'stop' });
      expect(result.valid).toBe(false);
      // Schema warningRule "Array field must be entered." fires.
      expect(result.errors.some((e) => e.includes('Array'))).toBe(true);
    });

    it('should reject empty string arrayField', () => {
      const result = handler.validate({ arrayField: '' });
      expect(result.valid).toBe(false);
    });

    it('should reject null arrayField', () => {
      const result = handler.validate({ arrayField: null });
      expect(result.valid).toBe(false);
    });

    it('should reject unknown errorPolicy', () => {
      const result = handler.validate({
        arrayField: 'items',
        errorPolicy: 'bogus',
      });
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        'errorPolicy must be one of: stop, skip, continue',
      );
    });

    it('should accept each valid errorPolicy', () => {
      for (const policy of ['stop', 'skip', 'continue']) {
        const result = handler.validate({
          arrayField: 'items',
          errorPolicy: policy,
        });
        expect(result.valid).toBe(true);
      }
    });

    it('should allow errorPolicy to be omitted', () => {
      const result = handler.validate({ arrayField: 'items' });
      expect(result.valid).toBe(true);
    });
  });

  describe('execute', () => {
    it('should resolve arrayField as path against input', async () => {
      const input = { items: [1, 2, 3] };
      const result = (await handler.execute(
        input,
        { arrayField: 'items' },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual([1, 2, 3]);
    });

    it('should resolve nested dot path', async () => {
      const input = { data: { list: ['a', 'b'] } };
      const result = (await handler.execute(
        input,
        { arrayField: 'data.list' },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual(['a', 'b']);
    });

    it('should accept inline resolved array value', async () => {
      const result = (await handler.execute(
        null,
        { arrayField: [10, 20, 30] },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual([10, 20, 30]);
    });

    it('should return empty array when resolved value is not an array', async () => {
      const result = (await handler.execute(
        { items: 'not-array' },
        { arrayField: 'items' },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual([]);
    });

    it('should return empty array when path does not exist', async () => {
      const result = (await handler.execute(
        { other: [] },
        { arrayField: 'items' },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual([]);
    });

    it('should handle empty array input', async () => {
      const result = (await handler.execute(
        { items: [] },
        { arrayField: 'items' },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual([]);
    });

    it('should return empty array when input is null', async () => {
      const result = (await handler.execute(
        null,
        { arrayField: 'items' },
        context,
      )) as unknown as { output: unknown[] };
      expect(result.output).toEqual([]);
    });

    it('should echo arrayField in config', async () => {
      const result = (await handler.execute(
        { items: [1] },
        { arrayField: 'items' },
        context,
      )) as unknown as { config: { arrayField: unknown } };
      expect(result.config.arrayField).toBe('items');
    });

    // ENG-RC-* — Phase 3 raw-echo migration.
    it('preserves `{{ ... }}` arrayField template on config', async () => {
      const result = (await handler.execute(
        { items: [1, 2] },
        { arrayField: 'items' },
        {
          ...context,
          rawConfig: Object.freeze({ arrayField: '{{ $input.items }}' }),
        },
      )) as unknown as { config: { arrayField: unknown }; output: unknown };
      expect(result.config.arrayField).toBe('{{ $input.items }}');
      expect(result.output).toEqual([1, 2]);
    });

    // D1 (2026-05-17) — errorPolicy joins the explicit echo set.
    it('echoes errorPolicy in config when set', async () => {
      const result = await handler.execute(
        { items: [1] },
        { arrayField: 'items', errorPolicy: 'skip' },
        context,
      );
      expect(result.config).toStrictEqual({
        arrayField: 'items',
        errorPolicy: 'skip',
      });
    });

    it('echoes rawConfig.errorPolicy when it differs from the evaluated config', async () => {
      const result = await handler.execute(
        { items: [1] },
        { arrayField: 'items', errorPolicy: 'continue' },
        {
          ...context,
          rawConfig: Object.freeze({
            arrayField: 'items',
            errorPolicy: '{{ $var.policy }}',
          }),
        },
      );
      expect(result.config).toHaveProperty('errorPolicy', '{{ $var.policy }}');
    });
  });

  // [Logic 노드 공통 「배열이 아닌 입력 처리」](CLE-NODE-LOGIC-COMMON#배열이-아닌-입력-처리) — 배열이 아닌 입력은 [] 로 대체하고 meta 로 알린다.
  describe('meta.fellBackToEmpty', () => {
    it.each([
      ['number', { items: 42 }, 'items'],
      ['string', { items: 'not-array' }, 'items'],
      ['object', { items: { a: 1 } }, 'items'],
      ['null', { items: null }, 'items'],
      ['missing path', { other: [] }, 'items'],
      ['null input', null, 'items'],
      ['inline number', null, 42],
      ['inline object', null, { a: 1 }],
    ])(
      'is true when arrayField resolves to a non-array (%s)',
      async (_label, input, arrayField) => {
        const result = await handler.execute(input, { arrayField }, context);
        expect(result.output).toEqual([]);
        expect(result.meta).toEqual({ fellBackToEmpty: true });
      },
    );

    it.each([
      ['non-empty array', { items: [1, 2] }, 'items'],
      ['empty array', { items: [] }, 'items'],
      ['inline resolved array', null, [10, 20, 30]],
    ])(
      'is false when arrayField resolves to an array (%s)',
      async (_label, input, arrayField) => {
        const result = await handler.execute(input, { arrayField }, context);
        expect(result.meta).toEqual({ fellBackToEmpty: false });
      },
    );
  });
});
