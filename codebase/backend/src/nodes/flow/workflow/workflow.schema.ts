import { z } from 'zod';
import { isPlainRecord } from '../../../common/utils/plain-record';
import {
  NodeComponentMetadata,
  NodePorts,
} from '../../core/node-component.interface';

/** sync 호출 시간 한도 기본값(초, CLE-NODE-SUBWF 「설정」). 설정에 `timeout` 이 없을 때 핸들러도 이 값을 쓴다. */
export const SUB_WORKFLOW_DEFAULT_TIMEOUT_SECONDS = 300;

export const mappingDefSchema = z
  .object({
    paramName: z
      .string()
      .default('')
      .meta({
        ui: {
          label: 'Parameter Name',
          widget: 'text',
          placeholder: 'param1',
        },
      }),
    expression: z
      .string()
      .default('')
      .meta({
        ui: {
          label: 'Expression',
          widget: 'expression',
          placeholder: '{{ $input.data }}',
        },
      }),
  })
  .passthrough();

/**
 * Sub-Workflow output is the invoked workflow's final output (sync mode) or
 * a tracking envelope (async mode). Since the nested workflow can be any
 * user-defined workflow, the concrete shape of the sync result is unknowable
 * from this node's config alone — Tier 3 per node-jazzy-liskov plan.
 *
 *  - sync  → `output: { result: <nested workflow final output> }` (1-level wrap)
 *  - async → `output: { executionId, workflowId, status: 'started' }` + top-level `status: 'started'`
 *  - error → `output: { error: { code, message, details? } }` + `port: 'error'`
 *
 * Error codes (CONVENTIONS §3.2):
 *  - `SUB_WORKFLOW_NOT_FOUND` — target workflow does not exist
 *  - `SUB_WORKFLOW_TIMEOUT` — sync call ran longer than `timeout` (time spent waiting for input is not counted)
 *  - `SUB_WORKFLOW_QUEUE_FAILED` — async enqueue failed
 *  - `SUB_WORKFLOW_FAILED` — generic runtime failure (default)
 */
export const workflowNodeOutputSchema = z
  .object({
    config: z
      .object({
        workflowId: z.string().optional(),
        mode: z.enum(['sync', 'async']).optional(),
      })
      .partial()
      .passthrough()
      .optional(),
    output: z.unknown().optional(),
    // `meta` carries handler-measured metrics (e.g. `durationMs`, set by
    // WorkflowHandler on sync success; the engine only rewrites it on Form
    // resume).
    // Async progress markers live on the top-level `status` field instead
    // of `meta.status`, so we do not declare a `status` shape here.
    meta: z.object({}).partial().passthrough().optional(),
    port: z.enum(['out', 'error']).optional(),
    status: z.string().optional(),
  })
  .passthrough();

export const workflowNodeConfigSchema = z
  .object({
    workflowId: z
      .string()
      .default('')
      .meta({
        ui: {
          label: 'Target Workflow',
          widget: 'workflow-selector',
          placeholder: 'Select a workflow or enter UUID',
        },
      }),
    workflowName: z
      .string()
      .optional()
      .meta({
        ui: {
          label: 'Workflow Name',
          widget: 'text',
          hidden: true,
        },
      }),
    mode: z
      .enum(['sync', 'async'])
      .default('sync')
      .meta({ ui: { label: 'Mode', widget: 'select' } }),
    inputMapping: z
      .array(mappingDefSchema)
      .default([])
      .meta({
        ui: {
          label: 'Input Mapping',
          widget: 'field-array',
          itemLabel: 'Parameter',
        },
      }),
    timeout: z
      .number()
      .int()
      .default(SUB_WORKFLOW_DEFAULT_TIMEOUT_SECONDS)
      .meta({
        ui: {
          label: 'Timeout (seconds)',
          widget: 'number',
          hint: 'Counts only the time the sub-workflow actually runs, not the time it waits for user input. Raise the limit or set 0 (no limit) for long conversations.',
          visibleWhen: { field: 'mode', equals: 'sync' },
        },
      }),
  })
  .passthrough();
export type WorkflowConfig = z.infer<typeof workflowNodeConfigSchema>;

export const workflowNodePorts: NodePorts = {
  inputs: [{ id: 'in', label: 'Input', type: 'data' }],
  outputs: [
    { id: 'out', label: 'Output', type: 'data' },
    { id: 'error', label: 'Error', type: 'error' },
  ],
};

/**
 * Imperative escape hatch — `inputMapping` per-item `paramName` requires
 * array iteration, and `timeout` numeric range needs `>= 0` AND non-numeric
 * type guard the mini-DSL can't model in a single rule. Single-field
 * "is workflowId set?" lives in `warningRules` so the canvas badge fires.
 */
export function validateWorkflowConfig(config: unknown): string[] {
  const c = (config ?? {}) as Record<string, unknown>;
  const errors: string[] = [];

  if (
    c.timeout !== undefined &&
    (typeof c.timeout !== 'number' || c.timeout < 0)
  ) {
    errors.push('timeout must be a non-negative number (0 = no timeout)');
  }

  const inputMapping = c.inputMapping;
  if (inputMapping !== undefined) {
    if (!Array.isArray(inputMapping)) {
      errors.push('inputMapping must be an array');
    } else {
      for (let i = 0; i < inputMapping.length; i++) {
        const m = inputMapping[i] as Record<string, unknown>;
        if (
          !m ||
          typeof m !== 'object' ||
          typeof m.paramName !== 'string' ||
          !m.paramName
        ) {
          errors.push(
            `inputMapping[${i}].paramName is required and must be a string`,
          );
        }
      }
    }
  }

  return errors;
}

/**
 * 입력 매핑에 쓸 수 없는 `paramName`(CLE-NODE-SUBWF REQ-SUBWF-033 「고객 식별」). 엔진은 실행 때 이 키를 서브 워크플로우 입력에서
 * 뺀다(REQ-SUBWF-005). 말없이 빠지면 작성자가 원인을 찾기 어려워 저장 때 거부한다.
 */
export const RESERVED_INPUT_MAPPING_PARAM_NAME = 'identity';

export const RESERVED_INPUT_MAPPING_PARAM_MESSAGE = `Parameter name "${RESERVED_INPUT_MAPPING_PARAM_NAME}" is reserved. Use a different name.`;

/** 저장을 거부할 설정 문제 하나. `field` 는 노드 기준 경로(`config.…`)다. */
export interface WorkflowConfigSaveIssue {
  field: string;
  message: string;
}

/**
 * 저장 때 거부할 설정 문제를 모은다(REQ-SUBWF-033). `paramName` 이 정확히 `identity` 인 매핑마다 하나다. 대소문자나 앞뒤 공백이
 * 다른 이름은 엔진이 빼는 키가 아니라 거부하지 않는다. 배열이 아닌 `inputMapping` · 객체가 아닌 항목은 핸들러 검증
 * (`validateWorkflowConfig`)이 실행 때 맡는다. 실행 때는 이 검사를 하지 않는다.
 */
export function collectWorkflowConfigSaveIssues(
  config: unknown,
): WorkflowConfigSaveIssue[] {
  if (!isPlainRecord(config) || !Array.isArray(config.inputMapping)) return [];
  return config.inputMapping.flatMap((mapping: unknown, index) =>
    isPlainRecord(mapping) &&
    mapping.paramName === RESERVED_INPUT_MAPPING_PARAM_NAME
      ? [
          {
            field: `config.inputMapping[${index}].paramName`,
            message: RESERVED_INPUT_MAPPING_PARAM_MESSAGE,
          },
        ]
      : [],
  );
}

export const workflowNodeMetadata: NodeComponentMetadata = {
  type: 'workflow',
  category: 'flow',
  label: 'Sub-Workflow',
  description: 'Call another workflow',
  icon: 'Workflow',
  color: '#8B5CF6',
  executionMetadata: { kind: 'standard' },
  // Canvas one-liner: resolved workflow name (or the raw id when only a
  // manual UUID was entered) · execution mode. `fallback:workflowId`
  // resolves the *value* of the workflowId field — unlike `default:`, which
  // would emit the literal string "workflowId". `warnWhen` surfaces the
  // "missing workflow" badge: a `workflowId` set without a `workflowName`
  // means the reference is not backed by a known workflow in the catalog
  // (the selector always co-writes `workflowName` on pick; only manual /
  // since-deleted references leave it empty). `no-workflow-selected`
  // (warningRules, blocking) wins first when there is no id at all, so this
  // warn channel only fires for the set-id-but-unresolved case.
  summaryTemplate: {
    template: '{{workflowName|fallback:workflowId}} · {{mode|default:sync}}',
    warnWhen: 'workflowId && !workflowName',
    warnMessage: 'Missing workflow',
  },
  // SSOT for warnings (frontend canvas + backend handler.validate).
  // Mirror points:
  //  - frontend `workflowSummary` warning ("Workflow not selected")
  //  - backend handler.validate's "workflowId is required" rule.
  // `mode` enum is bounded by zod, so no rule is needed there. `timeout`
  // and per-item inputMapping validation live in `validateConfig` because
  // they need numeric range / array iteration.
  warningRules: [
    {
      id: 'workflow:no-workflow-selected',
      when: '!workflowId',
      message: 'Target workflow must be selected.',
    },
  ],
  validateConfig: validateWorkflowConfig,
};
