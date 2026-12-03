import { IfElseHandler } from './if-else.handler.js';
import { ExecutionContext } from '../../core/node-handler.interface.js';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';

describe('IfElseHandler', () => {
  let handler: IfElseHandler;
  let context: ExecutionContext;

  beforeEach(() => {
    handler = new IfElseHandler();
    context = {
      executionId: 'test-exec-1',
      workflowId: 'test-wf-1',
      variables: {},
      nodeOutputCache: {},
      structuredOutputCache: {},
      engineResolvedConfigCache: {},
      conversationThread: createEmptyConversationThread(),
      recursionDepth: 0,
    };
  });

  describe('validate', () => {
    it('should return valid for correct config', () => {
      const result = handler.validate({
        conditions: [{ field: 'age', operator: 'gt', value: 18 }],
        combineMode: 'and',
      });
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should return invalid when conditions is missing', () => {
      const result = handler.validate({ combineMode: 'and' });
      expect(result.valid).toBe(false);
      // Schema warningRule "At least one condition must be added." fires.
      expect(result.errors.some((e) => e.includes('condition'))).toBe(true);
    });

    it('should return invalid when conditions is empty', () => {
      const result = handler.validate({
        conditions: [],
        combineMode: 'and',
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.includes('condition'))).toBe(true);
    });

    it('should return invalid for missing field in condition', () => {
      const result = handler.validate({
        conditions: [{ operator: 'eq', value: 1 }],
        combineMode: 'and',
      });
      expect(result.valid).toBe(false);
    });

    it('should return invalid for unknown operator', () => {
      const result = handler.validate({
        conditions: [{ field: 'x', operator: 'unknown', value: 1 }],
        combineMode: 'and',
      });
      expect(result.valid).toBe(false);
    });

    it('should return invalid for bad combineMode', () => {
      const result = handler.validate({
        conditions: [{ field: 'x', operator: 'eq', value: 1 }],
        combineMode: 'invalid',
      });
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('combineMode must be "and" or "or"');
    });
  });

  describe('execute', () => {
    it('should route to "true" port when eq condition passes', async () => {
      const result = await handler.execute(
        { status: 'active' },
        {
          conditions: [{ field: 'status', operator: 'eq', value: 'active' }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { status: 'active' },
        meta: {
          conditionResult: true,
          matchedConditions: [
            {
              index: 0,
              field: 'status',
              operator: 'eq',
              value: 'active',
              result: true,
            },
          ],
        },
      });
    });

    // C-4 regression guard: regex operator must actually evaluate (previously
    // a no-op that always returned false because options.regex was never set).
    it('should route to "true" when regex condition matches', async () => {
      const result = await handler.execute(
        { email: 'alice@example.com' },
        {
          conditions: [
            {
              field: 'email',
              operator: 'regex',
              value: '^[^@]+@example\\.com$',
            },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        meta: { conditionResult: true },
      });
    });

    it('should route to "false" when regex condition does not match', async () => {
      const result = await handler.execute(
        { email: 'bob@other.org' },
        {
          conditions: [
            {
              field: 'email',
              operator: 'regex',
              value: '^[^@]+@example\\.com$',
            },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'false',
        meta: { conditionResult: false },
      });
    });

    it('should route to "false" when regex pattern is invalid (no throw)', async () => {
      const result = await handler.execute(
        { email: 'alice@example.com' },
        {
          conditions: [{ field: 'email', operator: 'regex', value: '([' }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'false' });
    });

    it('should route to "false" port when eq condition fails', async () => {
      const result = await handler.execute(
        { status: 'inactive' },
        {
          conditions: [{ field: 'status', operator: 'eq', value: 'active' }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'false',
        output: { status: 'inactive' },
        meta: {
          conditionResult: false,
          matchedConditions: [
            {
              index: 0,
              field: 'status',
              operator: 'eq',
              value: 'active',
              result: false,
            },
          ],
        },
      });
    });

    it('should handle neq operator', async () => {
      const result = await handler.execute(
        { value: 5 },
        {
          conditions: [{ field: 'value', operator: 'neq', value: 10 }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { value: 5 } });
    });

    it('should handle gt operator', async () => {
      const result = await handler.execute(
        { age: 25 },
        {
          conditions: [{ field: 'age', operator: 'gt', value: 18 }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { age: 25 } });
    });

    it('should handle gte operator', async () => {
      const result = await handler.execute(
        { age: 18 },
        {
          conditions: [{ field: 'age', operator: 'gte', value: 18 }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { age: 18 } });
    });

    it('should handle lt operator', async () => {
      const result = await handler.execute(
        { score: 3 },
        {
          conditions: [{ field: 'score', operator: 'lt', value: 5 }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { score: 3 } });
    });

    it('should handle lte operator', async () => {
      const result = await handler.execute(
        { score: 5 },
        {
          conditions: [{ field: 'score', operator: 'lte', value: 5 }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { score: 5 } });
    });

    it('should handle contains operator', async () => {
      const result = await handler.execute(
        { name: 'hello world' },
        {
          conditions: [{ field: 'name', operator: 'contains', value: 'world' }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { name: 'hello world' },
      });
    });

    it('should handle not_contains operator', async () => {
      const result = await handler.execute(
        { name: 'hello' },
        {
          conditions: [
            { field: 'name', operator: 'not_contains', value: 'world' },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { name: 'hello' } });
    });

    it('should handle starts_with operator', async () => {
      const result = await handler.execute(
        { url: 'https://example.com' },
        {
          conditions: [
            { field: 'url', operator: 'starts_with', value: 'https' },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { url: 'https://example.com' },
      });
    });

    it('should handle ends_with operator', async () => {
      const result = await handler.execute(
        { file: 'document.pdf' },
        {
          conditions: [{ field: 'file', operator: 'ends_with', value: '.pdf' }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { file: 'document.pdf' },
      });
    });

    it('should handle is_empty operator with empty string', async () => {
      const result = await handler.execute(
        { field: '' },
        {
          conditions: [{ field: 'field', operator: 'is_empty', value: null }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { field: '' } });
    });

    it('should handle is_empty operator with null', async () => {
      const result = await handler.execute(
        { field: null },
        {
          conditions: [{ field: 'field', operator: 'is_empty', value: null }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { field: null } });
    });

    it('should handle is_empty operator with empty array', async () => {
      const result = await handler.execute(
        { items: [] },
        {
          conditions: [{ field: 'items', operator: 'is_empty', value: null }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { items: [] } });
    });

    it('should handle is_not_empty operator', async () => {
      const result = await handler.execute(
        { name: 'test' },
        {
          conditions: [
            { field: 'name', operator: 'is_not_empty', value: null },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { name: 'test' } });
    });

    it('should handle is_null operator', async () => {
      const result = await handler.execute(
        { value: null },
        {
          conditions: [{ field: 'value', operator: 'is_null', value: null }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: { value: null } });
    });

    it('should handle is_null with undefined field', async () => {
      const result = await handler.execute(
        {},
        {
          conditions: [{ field: 'missing', operator: 'is_null', value: null }],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({ port: 'true', output: {} });
    });

    it('should combine conditions with "and" mode', async () => {
      const result = await handler.execute(
        { age: 25, status: 'active' },
        {
          conditions: [
            { field: 'age', operator: 'gt', value: 18 },
            { field: 'status', operator: 'eq', value: 'active' },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { age: 25, status: 'active' },
      });
    });

    it('should fail "and" mode when one condition fails', async () => {
      const result = await handler.execute(
        { age: 15, status: 'active' },
        {
          conditions: [
            { field: 'age', operator: 'gt', value: 18 },
            { field: 'status', operator: 'eq', value: 'active' },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'false',
        output: { age: 15, status: 'active' },
      });
    });

    it('keeps every condition result in matchedConditions when the first "and" condition fails', async () => {
      // `and` mode must not short-circuit: matchedConditions lists all
      // per-condition results even after the first false (CONVENTIONS
      // Principle 2; spec §5.1).
      const result = await handler.execute(
        { age: 15, status: 'active' },
        {
          conditions: [
            { field: 'age', operator: 'gt', value: 18 },
            { field: 'status', operator: 'eq', value: 'active' },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result.port).toBe('false');
      expect(result.meta?.conditionResult).toBe(false);
      expect(result.meta?.matchedConditions).toEqual([
        { index: 0, field: 'age', operator: 'gt', value: 18, result: false },
        {
          index: 1,
          field: 'status',
          operator: 'eq',
          value: 'active',
          result: true,
        },
      ]);
    });

    it('should pass "or" mode when one condition passes', async () => {
      const result = await handler.execute(
        { age: 15, status: 'active' },
        {
          conditions: [
            { field: 'age', operator: 'gt', value: 18 },
            { field: 'status', operator: 'eq', value: 'active' },
          ],
          combineMode: 'or',
        },
        context,
      );
      // `or` mode still evaluates every condition, so `matchedConditions`
      // surfaces both per-condition results for downstream debugging
      // (CONVENTIONS Principle 2; spec §5.1).
      expect(result).toMatchObject({
        port: 'true',
        output: { age: 15, status: 'active' },
        meta: {
          conditionResult: true,
          matchedConditions: [
            {
              index: 0,
              field: 'age',
              operator: 'gt',
              value: 18,
              result: false,
            },
            {
              index: 1,
              field: 'status',
              operator: 'eq',
              value: 'active',
              result: true,
            },
          ],
        },
      });
    });

    it('should handle nested field access', async () => {
      const result = await handler.execute(
        { user: { profile: { age: 30 } } },
        {
          conditions: [
            { field: 'user.profile.age', operator: 'gte', value: 21 },
          ],
          combineMode: 'and',
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { user: { profile: { age: 30 } } },
      });
    });

    it('should default combineMode to "and"', async () => {
      const result = await handler.execute(
        { a: 1, b: 2 },
        {
          conditions: [
            { field: 'a', operator: 'eq', value: 1 },
            { field: 'b', operator: 'eq', value: 2 },
          ],
        },
        context,
      );
      expect(result).toMatchObject({
        port: 'true',
        output: { a: 1, b: 2 },
      });
    });

    describe('strictComparison (spec §3.2.1)', () => {
      it('loose mode (default) treats "42" and 42 as equal', async () => {
        const result = await handler.execute(
          { n: '42' },
          {
            conditions: [{ field: 'n', operator: 'eq', value: 42 }],
            combineMode: 'and',
          },
          context,
        );
        expect(result).toMatchObject({ port: 'true' });
      });

      it('strict mode rejects cross-type equality', async () => {
        const result = await handler.execute(
          { n: '42' },
          {
            conditions: [{ field: 'n', operator: 'eq', value: 42 }],
            combineMode: 'and',
            strictComparison: true,
          },
          context,
        );
        expect(result).toMatchObject({ port: 'false' });
      });

      it('strict mode still matches equal primitives of the same type', async () => {
        const result = await handler.execute(
          { n: 42 },
          {
            conditions: [{ field: 'n', operator: 'eq', value: 42 }],
            combineMode: 'and',
            strictComparison: true,
          },
          context,
        );
        expect(result).toMatchObject({ port: 'true' });
      });
    });
  });

  describe('validate — strictComparison', () => {
    it('returns invalid when strictComparison is not a boolean', () => {
      const result = handler.validate({
        conditions: [{ field: 'x', operator: 'eq', value: 1 }],
        combineMode: 'and',
        strictComparison: 'yes',
      });
      expect(result.valid).toBe(false);
      expect(result.errors).toContain('strictComparison must be a boolean');
    });

    it('accepts a valid boolean strictComparison', () => {
      const result = handler.validate({
        conditions: [{ field: 'x', operator: 'eq', value: 1 }],
        combineMode: 'and',
        strictComparison: true,
      });
      expect(result.valid).toBe(true);
    });
  });

  // ENG-RC-* — Phase 3 raw-echo migration.
  describe('config echoes rawConfig templates over evaluated config', () => {
    it('preserves `{{ ... }}` template strings in conditions', async () => {
      const rawConditions = [
        { field: 'amount', operator: 'gt', value: '{{ $threshold }}' },
      ];
      const evaluatedConditions = [
        { field: 'amount', operator: 'gt', value: 100 },
      ];
      const result = (await handler.execute(
        { amount: 200 },
        { conditions: evaluatedConditions, combineMode: 'and' },
        {
          ...context,
          rawConfig: Object.freeze({
            conditions: rawConditions,
            combineMode: 'and',
          }),
        },
      )) as unknown as { config: { conditions: unknown }; port: string };

      expect(result.port).toBe('true');
      expect(result.config.conditions).toEqual(rawConditions);
    });
  });
});
