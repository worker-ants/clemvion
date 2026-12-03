import { ForEachExecutor } from './foreach-executor';
import { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import {
  ExecutionCancelledError,
  ExecutionTimeLimitError,
} from '../workflow-errors';
import { SubWorkflowTimeoutAbortReason } from '../sub-workflow-timeout';

describe('ForEachExecutor', () => {
  let executor: ForEachExecutor;
  let context: ExecutionContext;

  beforeEach(() => {
    executor = new ForEachExecutor();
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

  it('returns success items with empty skipped[] on the happy path', async () => {
    const result = await executor.execute(
      { array: [1, 2, 3], errorPolicy: 'stop', collectResults: true },
      context,
      async (item) => ({ value: (item as number) * 10 }),
    );
    expect(result.items).toEqual([{ value: 10 }, { value: 20 }, { value: 30 }]);
    expect(result.skipped).toEqual([]);
    expect(result.skippedCount).toBe(0);
  });

  it('throws on the first error when errorPolicy = stop', async () => {
    await expect(
      executor.execute(
        { array: [1, 2, 3], errorPolicy: 'stop', collectResults: true },
        context,
        async (item) => {
          if (item === 2) throw new Error('boom');
          return item;
        },
      ),
    ).rejects.toThrow('boom');
  });

  // Phase 1 (D — spec/4-nodes/1-logic/9-foreach.md §5.3): skip / continue
  // separate failed iterations into `skipped[]` and leave `null` in
  // `items[index]` to preserve index alignment with the input array.
  describe.each(['skip', 'continue'] as const)('errorPolicy = %s', (policy) => {
    it(`leaves null placeholder in items[index] and records skipped[] (${policy})`, async () => {
      const result = await executor.execute(
        { array: [1, 2, 3, 4], errorPolicy: policy, collectResults: true },
        context,
        async (item) => {
          if (item === 2 || item === 4) throw new Error(`bad-${String(item)}`);
          return { ok: item };
        },
      );
      expect(result.items).toEqual([{ ok: 1 }, null, { ok: 3 }, null]);
      expect(result.skipped).toEqual([
        { index: 1, error: { code: 'UNKNOWN_ERROR', message: 'bad-2' } },
        { index: 3, error: { code: 'UNKNOWN_ERROR', message: 'bad-4' } },
      ]);
      expect(result.skippedCount).toBe(2);
    });

    it(`passes a catalog code through and maps AbortError by name (${policy})`, async () => {
      const result = await executor.execute(
        { array: [1, 2, 3], errorPolicy: policy, collectResults: true },
        context,
        async (item) => {
          if (item === 1) {
            throw Object.assign(new Error('limited'), {
              code: 'MAKESHOP_RATE_LIMITED',
            });
          }
          if (item === 2) {
            const abort = new Error('aborted');
            abort.name = 'AbortError';
            throw abort;
          }
          return { ok: item };
        },
      );
      expect(result.skipped).toEqual([
        {
          index: 0,
          error: { code: 'MAKESHOP_RATE_LIMITED', message: 'limited' },
        },
        { index: 1, error: { code: 'AbortError', message: 'aborted' } },
      ]);
    });

    it(`captures non-Error throwables with UNKNOWN_ERROR code (${policy})`, async () => {
      const result = await executor.execute(
        { array: [1, 2], errorPolicy: policy, collectResults: true },
        context,
        async (item) => {
          if (item === 1) {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- intentionally exercises the non-Error branch (executor coerces to UNKNOWN_ERROR)
            throw 'plain-string';
          }
          return { ok: item };
        },
      );
      expect(result.items).toEqual([null, { ok: 2 }]);
      expect(result.skipped).toEqual([
        {
          index: 0,
          error: { code: 'UNKNOWN_ERROR', message: 'plain-string' },
        },
      ]);
      expect(result.skippedCount).toBe(1);
    });

    it(`returns empty struct for empty input array (${policy})`, async () => {
      const result = await executor.execute(
        { array: [], errorPolicy: policy, collectResults: true },
        context,
        async () => ({ never: true }),
      );
      expect(result.items).toEqual([]);
      expect(result.skipped).toEqual([]);
      expect(result.skippedCount).toBe(0);
    });
  });

  it('omits items / skipped accumulation when collectResults = false', async () => {
    const seen: unknown[] = [];
    const result = await executor.execute(
      { array: [1, 2, 3], errorPolicy: 'skip', collectResults: false },
      context,
      async (item) => {
        seen.push(item);
        if (item === 2) throw new Error('boom');
        return item;
      },
    );
    expect(seen).toEqual([1, 2, 3]);
    // collectResults: false suppresses both success and skip recording so the
    // executor stays a pure side-effect driver (e.g. fire-and-forget loops).
    expect(result.items).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.skippedCount).toBe(0);
  });

  it('binds itemContext (item / index / isFirst / isLast) per iteration', async () => {
    const observed: Array<{
      item: unknown;
      index: number;
      isFirst: boolean;
      isLast: boolean;
    }> = [];
    await executor.execute(
      { array: ['a', 'b', 'c'], errorPolicy: 'stop', collectResults: true },
      context,
      async (_item, ctx) => {
        observed.push({ ...(ctx.itemContext as (typeof observed)[number]) });
        return null;
      },
    );
    expect(observed).toEqual([
      { item: 'a', index: 0, isFirst: true, isLast: false },
      { item: 'b', index: 1, isFirst: false, isLast: false },
      { item: 'c', index: 2, isFirst: false, isLast: true },
    ]);
  });

  it('restores prior itemContext after execution (nested-container safe)', async () => {
    const outer = { item: 'outer', index: 99, isFirst: true, isLast: true };
    context.itemContext = outer;
    await executor.execute(
      { array: [1], errorPolicy: 'stop', collectResults: true },
      context,
      async () => null,
    );
    expect(context.itemContext).toEqual(outer);
  });

  it('restores prior itemContext even when errorPolicy = stop throws', async () => {
    const outer = { item: 'outer', index: 99, isFirst: true, isLast: true };
    context.itemContext = outer;
    await expect(
      executor.execute(
        { array: [1, 2], errorPolicy: 'stop', collectResults: true },
        context,
        async () => {
          throw new Error('boom');
        },
      ),
    ).rejects.toThrow('boom');
    expect(context.itemContext).toEqual(outer);
  });

  // ai-review C3 (2026-07-26) — 엔진의 §2.3 iteration-boundary 가드
  // (`executeContainerBody`)가 외부 cancel 관측 시 던지는 `ExecutionCancelledError`
  // 는 `errorPolicy` 와 무관하게 즉시 전파돼야 한다. default('stop')는 기존
  // switch 로도 재throw 되지만, 'skip'/'continue' 는 원래 이 클래스의 에러를
  // "아이템 실패"로 흡수해 다음 아이템으로 계속 진행한다 — 취소를 그렇게 삼키면
  // 안 된다(다음 아이템도 즉시 재실패하는 no-op 반복 + skipped[] 오염).
  describe.each(['stop', 'skip', 'continue'] as const)(
    'ExecutionCancelledError bypasses errorPolicy = %s',
    (policy) => {
      it(`re-throws immediately and does not run remaining items (${policy})`, async () => {
        const seen: unknown[] = [];
        await expect(
          executor.execute(
            { array: [1, 2, 3], errorPolicy: policy, collectResults: true },
            context,
            async (item) => {
              seen.push(item);
              if (item === 1) {
                throw new ExecutionCancelledError(
                  'Execution exec-1 cancelled externally',
                );
              }
              return item;
            },
          ),
        ).rejects.toBeInstanceOf(ExecutionCancelledError);
        // 아이템 1(첫 아이템)만 시도되고, 남은 아이템(2, 3)은 절대 dispatch 되지
        // 않는다 — errorPolicy 가 'skip'/'continue' 여도 흡수해 다음으로 넘어가지
        // 않는다.
        expect(seen).toEqual([1]);
      });

      // CLE-T-6WSCPE — 서버 쪽 중단(시간 한도 · 안전 종료)도 정책과 무관하게 바로 다시 던진다([노드 취소] 규칙 23).
      it(`re-throws a server interruption immediately (${policy})`, async () => {
        const seen: unknown[] = [];
        await expect(
          executor.execute(
            { array: [1, 2, 3], errorPolicy: policy, collectResults: true },
            context,
            async (item) => {
              seen.push(item);
              if (item === 1) throw new ExecutionTimeLimitError(10, 5);
              return item;
            },
          ),
        ).rejects.toBeInstanceOf(ExecutionTimeLimitError);
        expect(seen).toEqual([1]);
      });
    },
  );

  // REQ-SUBWF-012 — 동기 서브 워크플로우 시간 한도로 끊긴 취소는 항목 에러 정책이 흡수하지 않는다. 흡수하면
  // 한도를 넘긴 뒤에도 남은 아이템을 계속 돈다([노드 취소] 규칙 21).
  describe.each(['skip', 'continue'] as const)(
    'sub-workflow time limit abort bypasses errorPolicy = %s',
    (policy) => {
      it(`re-throws and does not run remaining items (${policy})`, async () => {
        const controller = new AbortController();
        context.abortSignal = controller.signal;
        const seen: unknown[] = [];
        await expect(
          executor.execute(
            { array: [1, 2, 3], errorPolicy: policy, collectResults: true },
            context,
            async (item) => {
              seen.push(item);
              if (item === 1) {
                const reason = new SubWorkflowTimeoutAbortReason(1_000);
                controller.abort(reason);
                throw reason;
              }
              return item;
            },
          ),
        ).rejects.toBeInstanceOf(SubWorkflowTimeoutAbortReason);
        expect(seen).toEqual([1]);
      });

      it(`still absorbs an AbortError whose signal reason is not the time limit (${policy})`, async () => {
        const controller = new AbortController();
        context.abortSignal = controller.signal;
        controller.abort();
        const abort = Object.assign(new Error('aborted'), {
          name: 'AbortError',
        });
        const result = await executor.execute(
          { array: [1, 2], errorPolicy: policy, collectResults: true },
          context,
          async (item) => {
            if (item === 1) throw abort;
            return item;
          },
        );
        expect(result.items).toEqual([null, 2]);
        expect(result.skipped).toHaveLength(1);
      });
    },
  );
});
