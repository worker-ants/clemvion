import type { ExecutionContext } from '../../core/node-handler.interface';

/**
 * 실행 맥락에 저장된 노드 출력을 읽는 함수. 출력은 옛 버전이 저장한 값일 수 있어 모양을 확인하고 읽는다.
 */

/** 0 이상의 정수만 읽는다. */
export function nonNegativeIntOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/** 이 노드가 앞서 남긴 출력. 처음 들어왔으면 null 이다. */
export function previousOutputOf(
  context: ExecutionContext,
): Record<string, unknown> | null {
  // 엔진이 만든 맥락에는 캐시가 늘 있다. 핸들러를 직접 부르는 시험은 뺄 수 있다.
  const outputs = context.structuredOutputCache as
    ExecutionContext['structuredOutputCache'] | undefined;
  return context.nodeId ? recordOf(outputs?.[context.nodeId]) : null;
}

/** 노드 출력의 `output.result` */
export function resultOf(
  output: Record<string, unknown>,
): Record<string, unknown> | null {
  return recordOf(recordOf(output.output)?.result);
}

export function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
