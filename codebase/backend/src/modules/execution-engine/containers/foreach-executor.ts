import { Injectable } from '@nestjs/common';
import { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import {
  ExecutionCancelledError,
  ExecutionInterruptedError,
  InputWaitEndSignal,
} from '../workflow-errors';
import { rethrowAwaitedChildAbort } from '../awaited-child';
import { rethrowSubWorkflowTimeout } from '../sub-workflow-timeout';
import { resolveIterationErrorCode } from './iteration-error-code';

export type ForEachErrorPolicy = 'stop' | 'skip' | 'continue';

export interface ForEachConfig {
  array: unknown[];
  errorPolicy?: ForEachErrorPolicy;
  collectResults?: boolean;
}

/**
 * Per-iteration error captured for `errorPolicy = 'skip' | 'continue'`.
 *
 * The `index` corresponds to the original input array index (preserved even
 * though `items[index]` is set to `null` placeholder rather than holding an
 * inline `_skipped` marker).
 */
export interface ForEachSkippedEntry {
  index: number;
  error: { code: string; message: string };
}

/**
 * Result returned by {@link ForEachExecutor.execute}.
 *
 * - `items[i]` — successful body emit at index `i`, or `null` placeholder when
 *   that iteration was skipped (`errorPolicy = 'skip' | 'continue'`). The array
 *   length always equals the input array length so downstream callers can
 *   correlate by index.
 * - `skipped` — separated per-iteration error records. Empty when no skips.
 * - `skippedCount` — `skipped.length`, surfaced for `meta.skippedCount`
 *   without forcing callers to walk the array.
 *
 * **Migration note (Phase 1 — D, no backwards compat)**: prior to this change
 * the executor returned `unknown[]` with inline `{ _skipped: true, error }`
 * markers mixed into the success array. Callers that need that legacy shape
 * (e.g. `map` finalises as `{ mapped, count }` with inline markers per
 * spec/4-nodes/1-logic/7-map.md §5.4) must reconstruct it from this struct.
 */
export interface ForEachExecutionResult {
  items: unknown[];
  skipped: ForEachSkippedEntry[];
  skippedCount: number;
}

/**
 * Execute a ForEach container: iterate over an array, manage $item context.
 */
@Injectable()
export class ForEachExecutor {
  /**
   * Execute the ForEach loop over items.
   *
   * @param config - ForEach configuration
   * @param context - Current execution context (will be mutated with itemContext)
   * @param executeBody - Function that executes the body for a single item
   * @returns Separated success / skip results. See {@link ForEachExecutionResult}.
   */
  async execute(
    config: ForEachConfig,
    context: ExecutionContext,
    executeBody: (item: unknown, context: ExecutionContext) => Promise<unknown>,
  ): Promise<ForEachExecutionResult> {
    const { array, errorPolicy = 'stop', collectResults = true } = config;
    const items: unknown[] = [];
    const skipped: ForEachSkippedEntry[] = [];

    // Save prior itemContext so nested ForEach containers restore outer state
    // when they finish instead of wiping it.
    const prevItemContext = context.itemContext;

    try {
      for (let i = 0; i < array.length; i++) {
        const item = array[i];

        // Set $item context
        context.itemContext = {
          item,
          index: i,
          isFirst: i === 0,
          isLast: i === array.length - 1,
        };

        try {
          const output = await executeBody(item, context);
          if (collectResults) {
            items.push(output);
          }
        } catch (err: unknown) {
          // ai-review C3 (2026-07-26) — §2.3 executeContainerBody(engine)가 매
          // iteration 경계에서 던지는 외부 cancel sentinel은 `errorPolicy` 가
          // 'skip'|'continue' 여도 삼키면 안 된다. 삼키면 다음 iteration 으로
          // 계속 진행하며 매번 즉시 재실패하는 no-op 을 반복하고(비용은 작지만),
          // 취소가 "N건 실패"로 오분류되어 진짜 원인(외부 cancel)이 skipped[]
          // 에 묻힌다. `errorPolicy: 'stop'`(default)은 이미 아래 switch 로
          // 재throw 하지만, 다른 정책에서도 대칭적으로 즉시 전파한다.
          // 서버 쪽 중단(안전 종료 · 시간 한도)도 같은 이유로 바로 다시 던진다([노드 취소] 규칙 23).
          if (
            err instanceof ExecutionCancelledError ||
            err instanceof ExecutionInterruptedError ||
            // 입력을 기다릴 수 없는 자식 실행은 그 자리에서 끝난다(CLE-EXEC-AWAIT).
            err instanceof InputWaitEndSignal
          ) {
            throw err;
          }
          // 동기 서브 워크플로우 시간 한도로 끊긴 아이템도 흡수하지 않는다. 흡수하면 한도를 넘긴 뒤에도 남은
          // 아이템을 돈다. 호출 노드가 한도 이유를 `SUB_WORKFLOW_TIMEOUT` 으로 바꾼다(REQ-SUBWF-012).
          // Parallel 은 분기가 모두 끝난 뒤 실패가 있을 때만 던지고, 여기는 아이템마다 즉시 던진다.
          rethrowSubWorkflowTimeout(context.abortSignal);
          // 결과를 기다리던 쪽이 끊은 자식 실행도 남은 아이템을 돌지 않는다(CLE-EXEC-AWAIT).
          rethrowAwaitedChildAbort(context.abortSignal);
          const errorMessage = err instanceof Error ? err.message : String(err);
          // Map 과 Parallel 이 같은 규칙을 쓴다(NERV Task `CLE-T-REC4X3`).
          const errorCode = resolveIterationErrorCode(err);

          switch (errorPolicy) {
            case 'stop':
              throw err;

            case 'skip':
            case 'continue':
              if (collectResults) {
                // Index-preserving placeholder — `null` marks the slot so
                // `items[i]` still aligns with the input array index. Detail
                // moves to `skipped[]` (Phase 1 — D, spec §5.3).
                items.push(null);
                skipped.push({
                  index: i,
                  error: { code: errorCode, message: errorMessage },
                });
              }
              break;
          }
        }
      }
    } finally {
      context.itemContext = prevItemContext;
    }

    return { items, skipped, skippedCount: skipped.length };
  }
}
