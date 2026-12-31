import { RESERVED_ERROR_PORT_ID } from '../../../nodes/core/port-id.util';
import type { NodeHandlerOutput } from '../../../nodes/core/node-handler.interface';
import type {
  RestoredCall,
  RestoredRouting,
  RestoredStep,
} from '../../../shared/execution-resume/restored-call.types';
import { usedDefaultOutput } from '../../../shared/utils/used-default-output';
import type { GraphEdge } from '../graph/graph-builder';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import {
  adaptHandlerReturn,
  defaultOutputCaches,
  isCanonicalHandlerOutput,
  toRoutedFlatOutput,
  wrapBareAsNodeHandlerOutput,
} from '../handler-output.adapter';
import { isDisabled, type CallRow } from './node-execution-rows';
import { RETRY_STATE_KEY } from './resume-state.schema';

/** 저장된 출력에서 되살린 두 캐시의 값. */
export interface StoredOutput {
  structured: NodeHandlerOutput;
  flat: unknown;
}

/** 끝난 행 하나에서 되살린 단계와, 두 캐시에 넣을 출력. */
export interface RestoredRow {
  step: RestoredStep;
  /** 건너뛴 노드와 비활성 노드에는 없다. */
  stored?: StoredOutput;
}

/**
 * DB 에 저장한 완료 노드 출력(`NodeExecution.outputData`)으로 두 캐시의 값을 만든다. 정상 실행의 노드 완료와 같은
 * 값이다. 구조화 캐시에는 핸들러 반환값을, 평면 캐시에는 그 값의 평면 모양에 고른 포트를 붙인 값을 쓴다. 그래서 다음 노드
 * `$input` · 포트 라우팅 · `$node[X].output` 이 재개 전과 같다(NERV Task CLE-T-JDYHCF).
 *
 * 저장 값은 다섯 필드 정본 `{ config, output, … }` 이라 `adaptHandlerReturn` 으로 정규화한다. 정본이 아닌 옛 행(배포
 * 이전 · 원시값 · 배열)은 `wrapBareAsNodeHandlerOutput` 으로 감싼다. 어떤 모양도 예외 없이 받는다. 완료한 행은 기본
 * 출력일 수 있으므로 이 함수를 바로 부르지 않고 {@link readCompletedOutput} 으로 읽는다.
 */
function readStoredOutput(raw: unknown): StoredOutput {
  const structured = isCanonicalHandlerOutput(raw)
    ? adaptHandlerReturn(raw)
    : wrapBareAsNodeHandlerOutput(raw);
  return {
    structured,
    flat: toRoutedFlatOutput(structured),
  };
}

/**
 * 완료한 행의 출력을 두 캐시의 값으로 읽는다. 기본 출력으로 끝난 행에 저장된 값은 사용자가 적은 데이터라 포트를 고르거나
 * 입력을 기다리지 않는다. 재개 복원과 단일 노드 실행의 앞 노드 출력 채우기가 쓴다.
 */
export function readCompletedOutput(
  row: Pick<NodeExecution, 'outputData' | 'error'>,
): StoredOutput {
  return usedDefaultOutput(row)
    ? defaultOutputCaches(row.outputData)
    : readStoredOutput(row.outputData);
}

/**
 * 행이 끝난 노드의 것이면 되살린 단계를, 끝나지 않은 노드의 것이면 `null` 을 돌려준다.
 *
 * - **완료**: 저장한 출력을 쓴다({@link readCompletedOutput}).
 * - **실패**: 에러 포트로 끝난 것만 끝난 노드다. 에러 처리 정책 「에러 포트로 라우팅」은 `{ error: { code, message } }` 만
 *   저장하므로 에러 포트를 붙인다. 실행을 멈춘 실패와 서버가 죽어서 닫은 행에는 출력이 없다.
 * - **건너뜀**: 정책 「건너뛰기」는 에러를 남기고 다음 노드로 이어 간다. 비활성 노드는 에러가 없고 이어 가지 않는다.
 */
export function restoreRow({
  row,
  withinRowId,
}: CallRow<NodeExecution>): RestoredRow | null {
  const base = {
    rowId: row.id,
    nodeId: row.nodeId,
    ...(withinRowId ? { withinRowId } : {}),
  };
  if (row.status === NodeExecutionStatus.SKIPPED) {
    return { step: { ...base, opensNext: !isDisabled(row) } };
  }
  if (row.status === NodeExecutionStatus.COMPLETED) {
    if (row.outputData === null || row.outputData === undefined) {
      return { step: { ...base, opensNext: true } };
    }
    const stored = readCompletedOutput(row);
    return {
      step: { ...base, routing: routingOf(stored.flat), opensNext: true },
      stored,
    };
  }
  const stored = readErrorPortOutput(row.outputData);
  if (!stored) return null;
  return {
    step: {
      ...base,
      routing: routingOf(stored.flat),
      opensNext: true,
      failed: true,
    },
    stored,
  };
}

/** 평면 출력에서 다음 노드를 정할 때 읽는 값만 꺼낸다. 노드 종류를 가리지 않으며 `branchCount` 는 Parallel 에서만 쓰인다. */
export function routingOf(flat: unknown): RestoredRouting {
  if (!flat || typeof flat !== 'object' || Array.isArray(flat)) return {};
  const { _selectedPort, count, branches } = flat as Record<string, unknown>;
  const branchCount =
    typeof count === 'number'
      ? count
      : Array.isArray(branches)
        ? branches.length
        : undefined;
  return {
    ...(_selectedPort === undefined ? {} : { _selectedPort }),
    ...(branchCount === undefined ? {} : { branchCount }),
  };
}

function readErrorPortOutput(raw: unknown): StoredOutput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (isCanonicalHandlerOutput(raw)) {
    return raw.port === RESERVED_ERROR_PORT_ID ? readStoredOutput(raw) : null;
  }
  if (!('error' in raw)) return null;
  return {
    structured: { config: {}, output: raw, port: RESERVED_ERROR_PORT_ID },
    flat: { ...raw, _selectedPort: RESERVED_ERROR_PORT_ID },
  };
}

/**
 * `depth` 번째 호출에서 끝난 노드. 맨 바깥이 0 이다. 행에서 알아낸 호출 수가 `callCount` 와 다르면 부모를 저장하지 않던 옛
 * 행이라 호출을 나눌 수 없다. 그때는 모든 호출의 노드를 함께 돌려준다.
 */
export function restoredCallOf(
  calls: RestoredCall[] | undefined,
  depth: number,
  callCount: number,
): RestoredCall {
  if (!calls) return { steps: [] };
  return calls.length === callCount
    ? calls[depth]
    : { steps: calls.flatMap(({ steps }) => steps) };
}

/** 호출에서 처음 시작한 노드(비활성 노드 제외)의 입력. 재시도가 입력에 넣어 둔 상태는 뺀다. */
export function firstInputOf(
  row: Pick<NodeExecution, 'nodeId' | 'inputData'>,
): NonNullable<RestoredCall['firstInput']> {
  const { [RETRY_STATE_KEY]: _retryState, ...input } = row.inputData ?? {};
  return { nodeId: row.nodeId, input };
}

/**
 * 서브 워크플로우 호출의 입력. 트리거는 행을 남기지 않으므로 그 호출에서 처음 시작한 노드(비활성 노드 제외)의
 * 입력에서 읽는다. 들어오는 연결선이 여럿인 노드의 입력은 앞 노드 ID 로 나뉘어 있어서 트리거의 몫만 꺼낸다. 알 수 없으면 `undefined` 를 돌려준다.
 */
export function callInputOf(
  firstInput: RestoredCall['firstInput'],
  triggerIds: string[],
  incomingEdgeMap: Map<string, GraphEdge[]>,
): Record<string, unknown> | undefined {
  if (!firstInput) return undefined;
  const { nodeId, input } = firstInput;
  if ((incomingEdgeMap.get(nodeId)?.length ?? 0) <= 1) return input;
  const triggerId = triggerIds.find((id) => id in input);
  return triggerId === undefined
    ? undefined
    : (input[triggerId] as Record<string, unknown>);
}
