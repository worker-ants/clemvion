import { TRIGGER_SOURCE_INPUT_KEY } from '../../../nodes/trigger/manual-trigger/manual-trigger.handler';
import {
  TriggerParameterValidationException,
  type TriggerParameterDefinition,
} from '../../execution-engine/types/trigger-parameter.types';
import { resolveTriggerParameters } from '../../execution-engine/utils/resolve-trigger-parameters';
import { bindingOperationName, type ProcedureBookBinding } from '../book';
import { readsOutputOrOwner } from '../book/procedure-book-response-path';
import type { BindingAdapter, WorkflowBindingRequest } from './binding-adapter';
import type { SopToolCode } from './sop-tool-codes';
import { resolveBindingJson, SopBindingInvalidError } from './value-expression';

/**
 * 워크플로우 바인딩의 입력 조립과 최종 출력 읽기. 정본은 NERV `CLE-SOP-TOOL-SERVICE-WF` 다. 바인딩에는 이름표만 있고 부를
 * 워크플로우는 노드가 고른다. 고른 워크플로우의 확인은 `sop-tool-workflows.ts`, 자식 실행은 `sop-workflow-runner.port.ts` 가
 * 맡는다. 실행 층은 거치지 않는다.
 */

export type WorkflowBinding = Extract<
  ProcedureBookBinding,
  { service: 'workflow' }
>;

/** 워크플로우 바인딩 어댑터. */
export const workflowBindingAdapter: BindingAdapter<WorkflowBinding> = (
  binding,
) => ({
  operation: bindingOperationName(binding),
  operationWrite: false,
  // 부르는 워크플로우가 조회만 하는지 알 수 없다.
  mocksReadInDryRun: true,
  scopeOperation: null,
  mainWriteContext: {},
  buildTarget: (ctx) => {
    const params = binding.params ?? {};
    const resolved = resolveBindingJson(params, ctx);
    if (resolved.kind !== 'value') {
      throw new SopBindingInvalidError('workflow params are not an object');
    }
    return {
      service: 'workflow',
      label: binding.operation,
      names: Object.keys(params),
      params: resolved.value as Record<string, unknown>,
    };
  },
  readBody: (raw) =>
    readsOutputOrOwner(binding)
      ? { ok: true, body: raw }
      : { ok: true, body: {} },
});

/** 바인딩의 값을 워크플로우의 파라미터에 맞춘 결과. `reason` 은 서버 로그에만 쓰고 값을 싣지 않는다. */
export type FittedWorkflowParameters =
  | { ok: true; parameters: Record<string, unknown> }
  | {
      ok: false;
      code: Extract<
        SopToolCode,
        'SOP_TOOL_BINDING_INVALID' | 'SOP_TOOL_INVALID_INPUT'
      >;
      reason: string;
    };

/**
 * 바인딩이 만든 값을 고른 워크플로우의 수동 트리거 파라미터에 맞춘다. 기본값과 형 변환은 수동 실행과 같다.
 *
 * - 정의에 없는 이름이 있거나 필수 파라미터를 바인딩에 적지 않았으면 바인딩이 어긋난 것이다. 어떤 값으로 불러도 실패한다.
 * - 적었지만 값이 비었거나 형 변환에 실패했으면 이번 입력의 문제다.
 */
export function fitWorkflowParameters(
  definitions: TriggerParameterDefinition[],
  { names, params }: Pick<WorkflowBindingRequest, 'names' | 'params'>,
): FittedWorkflowParameters {
  const { unknown, missing } = mismatchedParameterNames(definitions, names);
  if (unknown.length > 0 || missing.length > 0) {
    return {
      ok: false,
      code: 'SOP_TOOL_BINDING_INVALID',
      reason: [
        'workflow-params',
        ...(unknown.length > 0 ? [`unknown=${unknown.join(',')}`] : []),
        ...(missing.length > 0 ? [`missing=${missing.join(',')}`] : []),
      ].join(' '),
    };
  }
  try {
    return {
      ok: true,
      parameters: resolveTriggerParameters(definitions, params),
    };
  } catch (err) {
    if (!(err instanceof TriggerParameterValidationException)) throw err;
    return {
      ok: false,
      code: 'SOP_TOOL_INVALID_INPUT',
      reason: [
        'workflow-params',
        ...err.errors.map(({ field, reason }) => `${field}:${reason}`),
      ].join(' '),
    };
  }
}

/** 바인딩이 적은 이름과 정의의 어긋남. 그래프 경고(`sop_agent:workflow-params`)도 같은 판정을 쓴다. */
export function mismatchedParameterNames(
  definitions: readonly TriggerParameterDefinition[],
  names: readonly string[],
): { unknown: string[]; missing: string[] } {
  const defined = new Set(definitions.map(({ name }) => name));
  const written = new Set(names);
  return {
    unknown: names.filter((name) => !defined.has(name)),
    missing: definitions
      .filter(({ name, required }) => required === true && !written.has(name))
      .map(({ name }) => name),
  };
}

/** 자식 실행의 입력. 수동 실행이 만드는 것과 같은 모양이다. 회원 정보(`identity`)는 싣지 않는다. */
export function workflowRunInput(
  parameters: Record<string, unknown>,
): Record<string, unknown> {
  return { [TRIGGER_SOURCE_INPUT_KEY]: 'manual', parameters };
}
