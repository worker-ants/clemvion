import { z } from 'zod';
import { sopAgentGraphWarningRules } from '@workflow/graph-warning-rules';
import { isUuidShaped } from '../../../common/utils/uuid';
import { isWorkflowLabel } from '../../../modules/sop/book/workflow-label';
import {
  SOP_APPROVER_ROLES,
  type SopApproverRole,
} from '../../../modules/sop/runner/sop-runner.types';
import {
  SOP_CONNECTION_SERVICES,
  type SopConnectionService,
} from '../../../modules/sop/sop-connections';
import {
  NodeComponentMetadata,
  NodePorts,
} from '../../core/node-component.interface';

/*
 * SOP 에이전트 노드(`sop_agent`)의 설정 · 포트 · 메타데이터(CLE-NODE-SOP 「노드 등록」, CLE-NODE-SOP-CONFIG).
 *
 * 노드 설정은 무엇으로 처리할지(절차집 · 연결 · 지식 저장소 · 모델)와 얼마나 처리할지(한도 셋), 다른 노드와 대화를 주고받을지(대화
 * 넘기기 둘), 승인이 필요한 요청을 기다릴지(승인 처리 셋)만 정한다. 어떻게 처리할지는 절차집에 있다.
 * 다른 AI 노드와 달리 대화 맥락 · 메모리 · 시스템 컨텍스트 필드가 없다(CLE-NODE-AI-COMMON 「SOP 에이전트 노드」).
 */

/** 지식 저장소 검색의 점수 하한 기본값. AI 에이전트 노드의 `ragThreshold` 기본값과 같다. */
export const DEFAULT_RAG_THRESHOLD = 0.7;

/**
 * 고객이 확정한 승인 수준 action 의 처리. `handoff` 는 담당자에게 넘기고 `wait` 는 담당자의 결정을 기다려 이어서 처리한다
 * (CLE-SOP-APPROVAL 「노드 설정」).
 */
export const SOP_APPROVAL_ACTIONS = ['handoff', 'wait'] as const;
export type SopApprovalAction = (typeof SOP_APPROVAL_ACTIONS)[number];
export const DEFAULT_APPROVAL_ACTION: SopApprovalAction = 'handoff';

/** 승인 시한(시간)의 범위와 기본값 */
export const APPROVAL_TIMEOUT_HOURS = { min: 1, max: 72, default: 24 } as const;

/** 승인을 결정할 수 있는 역할의 기본값. 목록의 정본은 `SOP_APPROVER_ROLES` 다. */
export const DEFAULT_APPROVER_ROLE: SopApproverRole = 'editor';

/** 승인을 기다릴 때만 보이는 설정의 표시 조건 */
const WHEN_WAITING_FOR_APPROVAL = {
  field: 'approvalAction',
  equals: 'wait' satisfies SopApprovalAction,
};

/** `config.connections` 의 키. 키마다 그 서비스 유형의 통합 하나를 고른다. 목록의 정본은 `SOP_CONNECTION_SERVICES` 다. */
export const SOP_AGENT_CONNECTION_KEYS = SOP_CONNECTION_SERVICES;

/** 화면 번역의 키라 원문 그대로 적는다(`backend-labels.test.ts`). 목록과 같은지는 `sop-agent.schema.spec.ts` 가 본다. */
const UNKNOWN_CONNECTION_KEY =
  'Unknown connection key. Use http, cafe24, makeshop, email, webhook or mcp.';

/** 화면 번역의 키라 원문 그대로 적는다. 길이가 상수와 같은지는 `sop-agent.schema.spec.ts` 가 본다. */
const BAD_WORKFLOW_LABEL =
  'Not a workflow label. Use 1 to 40 letters, digits, spaces, _ or -, starting and ending with a letter or digit.';

/** 표현식을 평가하는 필드. 나머지 필드는 리터럴만 받는다(REQ-SOPNODE-008). */
const EXPRESSION_FIELDS: ReadonlySet<string> = new Set(['model', 'replyModel']);

const EXPRESSION_NOT_ALLOWED =
  'Expressions are not allowed here. Only the two model ID fields accept expressions.';

/**
 * 고르지 않은 자리(빈 문자열 · `null` · 키 없음)이거나 UUID 모양의 문자열. 비어 있어도 저장은 받는다. 절차집이 비면 노드 경고가
 * 실행을 막고, 복제 · 가져오기 · 버전 복원이 참조를 비운 노드도 저장할 수 있어야 한다(CLE-PLAT-DATA-INTREF).
 * 표현식은 {@link collectSopAgentConfigIssues} 가 따로 짚으므로 여기서는 UUID 문제로 한 번 더 세지 않는다.
 */
function optionalId(meta: Record<string, unknown>) {
  return z
    .string()
    .refine(
      (value) => value === '' || value.includes('{{') || isUuidShaped(value),
      {
        message: 'Must be a UUID.',
      },
    )
    .nullish()
    .meta(meta);
}

function connectionField(label: string, order: number) {
  return optionalId({
    ui: { label, widget: 'integration-selector', order },
  });
}

/** 서비스 유형마다 연결 칸 하나. 목록에 있는데 칸이 없으면 타입 오류가 난다. */
const CONNECTION_FIELDS = {
  http: connectionField('HTTP Connection', 2),
  cafe24: connectionField('Cafe24 Connection', 3),
  makeshop: connectionField('MakeShop Connection', 4),
  email: connectionField('Email Connection', 5),
  webhook: connectionField('Webhook Connection', 6),
  mcp: connectionField('MCP Connection', 7),
} satisfies Record<SopConnectionService, ReturnType<typeof connectionField>>;

export const sopAgentNodeConfigSchema = z
  .object({
    procedureBookId: optionalId({
      ui: { label: 'Procedure Book', widget: 'text', order: 1 },
    }),
    /** 고를 때 함께 저장하는 표시용 이름. 캔버스 요약에만 쓴다. */
    procedureBookName: z
      .string()
      .nullish()
      .meta({ ui: { label: 'Procedure Book', widget: 'text', hidden: true } }),
    connections: z.object(CONNECTION_FIELDS).strict().nullish(),
    /**
     * 절차집이 정한 이름표마다 고른 워크플로우. 저장할 때는 모양만 보고 있는지 · 부를 수 있는지는 그래프 경고와 실행할 때
     * 본다(CLE-NODE-SOP-WF 「검증」).
     */
    workflows: z
      .record(
        z.string().refine(isWorkflowLabel, { message: BAD_WORKFLOW_LABEL }),
        optionalId({}),
      )
      .nullish(),
    /** 안내 문서를 찾을 지식 저장소. 저장할 때는 모양만 보고 있는지는 그래프 경고와 실행기가 본다(CLE-NODE-SOP-KB 「검증」). */
    knowledgeBaseId: optionalId({
      ui: { label: 'Knowledge Base', widget: 'text', order: 8 },
    }),
    /** 점수 하한. 0 도 그대로 쓴다. AI 에이전트 노드의 같은 이름 필드는 0 을 비운 값으로 본다. */
    ragThreshold: z
      .number()
      .min(0)
      .max(1)
      .default(DEFAULT_RAG_THRESHOLD)
      .meta({ ui: { label: 'RAG Threshold', widget: 'number', order: 9 } }),
    llmConfigId: optionalId({
      ui: { label: 'LLM Provider', widget: 'llm-config-selector', order: 10 },
    }),
    model: z
      .string()
      .nullish()
      .meta({ ui: { label: 'Model', widget: 'text', order: 11 } }),
    replyLlmConfigId: optionalId({
      ui: {
        label: 'Reply LLM Provider',
        widget: 'llm-config-selector',
        order: 12,
      },
    }),
    replyModel: z
      .string()
      .nullish()
      .meta({ ui: { label: 'Reply Model', widget: 'text', order: 13 } }),
    maxTransitionsPerTurn: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .meta({
        ui: { label: 'Max Transitions per Turn', widget: 'number', order: 14 },
      }),
    maxTurns: z
      .number()
      .int()
      .min(0)
      .max(200)
      .default(30)
      .meta({ ui: { label: 'Max Turns', widget: 'number', order: 15 } }),
    toolTimeoutSec: z
      .number()
      .int()
      .min(5)
      .max(120)
      .default(30)
      .meta({
        ui: { label: 'Tool Timeout (sec)', widget: 'number', order: 16 },
      }),
    /** 켜면 `out_of_scope` 포트가 보이고, 포트가 이어졌을 때 범위 밖 문의를 답하지 않고 넘긴다(REQ-SOPNODE-044 · 045). */
    outOfScopePort: z
      .boolean()
      .default(false)
      .meta({
        ui: {
          label: 'Pass Out-of-Scope Inquiries',
          widget: 'checkbox',
          order: 17,
        },
      }),
    /** 켜면 앞 노드가 답하지 않고 넘긴 고객 메시지로 첫 턴을 바로 돌린다(CLE-NODE-SOP-CARRY). */
    carryOverMessage: z
      .boolean()
      .default(false)
      .meta({
        ui: {
          label: 'Start with Passed Message',
          widget: 'checkbox',
          order: 18,
        },
      }),
    /** 값이 없으면 `handoff` 다. 시한과 결정할 역할은 `wait` 일 때만 쓴다(CLE-SOP-APPROVAL 「노드 설정」). */
    approvalAction: z
      .enum(SOP_APPROVAL_ACTIONS)
      .default(DEFAULT_APPROVAL_ACTION)
      .meta({
        ui: {
          label: 'Approval Handling',
          widget: 'select',
          options: [
            { value: 'handoff', label: 'Hand Off to Staff' },
            { value: 'wait', label: 'Wait for Approval' },
          ],
          order: 19,
        },
      }),
    approvalTimeoutHours: z
      .number()
      .int()
      .min(APPROVAL_TIMEOUT_HOURS.min)
      .max(APPROVAL_TIMEOUT_HOURS.max)
      .default(APPROVAL_TIMEOUT_HOURS.default)
      .meta({
        ui: {
          label: 'Approval Time Limit (hours)',
          widget: 'number',
          order: 20,
          visibleWhen: WHEN_WAITING_FOR_APPROVAL,
        },
      }),
    approverRole: z
      .enum(SOP_APPROVER_ROLES)
      .default(DEFAULT_APPROVER_ROLE)
      .meta({
        ui: {
          label: 'Approver Role',
          widget: 'select',
          options: [
            { value: 'editor', label: 'Editor or Above' },
            { value: 'admin', label: 'Admin or Above' },
          ],
          order: 21,
          visibleWhen: WHEN_WAITING_FOR_APPROVAL,
        },
      }),
  })
  .passthrough();
export type SopAgentConfig = z.infer<typeof sopAgentNodeConfigSchema>;

/**
 * 출력 포트. `out_of_scope` 는 `outOfScopePort` 를 켰을 때만 보이고 나머지 다섯 개는 늘 보인다(REQ-SOPNODE-012 · 044).
 * 시스템 포트는 파란색, `error` 는 빨간색으로 그린다(CLE-NODE-OUTPUT-FLOW).
 * 포트 ID 는 종료 사유 `SopAgentEndReason`(`@workflow/ai-end-reason`) 값과 같다.
 */
export const sopAgentNodePorts: NodePorts = {
  inputs: [{ id: 'in', label: 'Input', type: 'data' }],
  outputs: [
    { id: 'completed', label: 'Completed', type: 'system' },
    { id: 'handoff', label: 'Handoff', type: 'system' },
    { id: 'user_ended', label: 'User Ended', type: 'system' },
    { id: 'max_turns', label: 'Max Turns', type: 'system' },
    { id: 'out_of_scope', label: 'Out of Scope', type: 'system' },
    { id: 'error', label: 'Error', type: 'error' },
  ],
};

/** 설정의 모양 문제 하나. `field` 는 노드 안의 경로(`config.` 로 시작)다. */
export interface SopAgentConfigIssue {
  field: string;
  message: string;
}

function fieldPath(path: ReadonlyArray<PropertyKey>): string {
  return ['config', ...path.map(String)].join('.');
}

/** 칸마다 ID 하나를 고르는 필드와 그 칸의 키. `workflows` 의 키는 절차집이 정하므로 설정에 적힌 것을 모두 본다. */
const ID_MAP_FIELDS: Readonly<
  Record<'connections' | 'workflows', (value: object) => readonly string[]>
> = {
  connections: () => SOP_AGENT_CONNECTION_KEYS,
  workflows: (value) => Object.keys(value),
};

/** 표현식을 받지 않는 문자열 필드의 경로와 값. 객체가 아닌 `connections` · `workflows` 는 zod 가 따로 짚는다. */
function literalOnlyStrings(
  config: Record<string, unknown>,
): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = Object.keys(
    sopAgentNodeConfigSchema.shape,
  )
    .filter(
      (key) =>
        !Object.hasOwn(ID_MAP_FIELDS, key) && !EXPRESSION_FIELDS.has(key),
    )
    .map((key) => [`config.${key}`, config[key]]);
  for (const [field, keysOf] of Object.entries(ID_MAP_FIELDS)) {
    const value = config[field];
    if (typeof value !== 'object' || value === null) continue;
    for (const key of keysOf(value)) {
      entries.push([
        `config.${field}.${key}`,
        (value as Record<string, unknown>)[key],
      ]);
    }
  }
  return entries;
}

/**
 * 설정의 모양 문제를 모두 모은다(CLE-NODE-SOP-CONFIG 「저장 검증」). 노드 스키마(zod)가 타입 · 범위 · `connections` 와 `workflows` 의 키를
 * 보고, 이 함수가 표현식이 모델 ID 두 필드에만 있는지 본다. 저장 서비스는 이 결과로 400 `VALIDATION_ERROR` 를 내고 핸들러의
 * `validateConfig` 는 메시지만 쓴다. 필수 필드가 비어 있는 것은 여기서 보지 않는다(노드 경고가 맡는다).
 */
export function collectSopAgentConfigIssues(
  config: unknown,
): SopAgentConfigIssue[] {
  const record =
    typeof config === 'object' && config !== null && !Array.isArray(config)
      ? (config as Record<string, unknown>)
      : {};
  const issues: SopAgentConfigIssue[] = [];
  for (const [field, value] of literalOnlyStrings(record)) {
    if (typeof value === 'string' && value.includes('{{')) {
      issues.push({ field, message: EXPRESSION_NOT_ALLOWED });
    }
  }
  const parsed = sopAgentNodeConfigSchema.safeParse(record);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.code === 'unrecognized_keys') {
        for (const key of issue.keys) {
          issues.push({
            field: fieldPath([...issue.path, key]),
            message: UNKNOWN_CONNECTION_KEY,
          });
        }
        continue;
      }
      if (issue.code === 'invalid_key' && issue.path[0] === 'workflows') {
        issues.push({
          field: fieldPath(issue.path),
          message: BAD_WORKFLOW_LABEL,
        });
        continue;
      }
      issues.push({ field: fieldPath(issue.path), message: issue.message });
    }
  }
  return issues;
}

/** 핸들러 `validate` · 어시스턴트 검토가 쓰는 메시지 목록. 경로를 앞에 붙여 어느 필드인지 보인다. */
export function validateSopAgentConfig(config: unknown): string[] {
  return collectSopAgentConfigIssues(config).map(
    (issue) => `${issue.field.replace(/^config\./, '')}: ${issue.message}`,
  );
}

export const sopAgentNodeMetadata: NodeComponentMetadata = {
  type: 'sop_agent',
  category: 'ai',
  label: 'SOP Agent',
  description: 'Handles requests by your approved procedures',
  icon: 'ListChecks',
  color: '#10B981',
  executionMetadata: { kind: 'standard' },
  supportsConversation: true,
  supportsLastTurnRetry: true,
  isDynamicPorts: true,
  dynamicPorts: {
    kind: 'config-gated',
    gates: [{ portId: 'out_of_scope', field: 'outOfScopePort' }],
  },
  // 절차집 이름이 없으면 절차집 ID 를 경고 색으로 보인다. 절차집이 비면 아래 노드 경고가 요약보다 먼저 보인다.
  summaryTemplate: {
    template: '{{procedureBookName|fallback:procedureBookId}} · {{model}}',
    warnWhen: '!procedureBookName',
  },
  warningRules: [
    {
      id: 'sop_agent:no-procedure-book',
      when: '!procedureBookId',
      message: 'Procedure book must be selected.',
    },
  ],
  graphWarningRules: sopAgentGraphWarningRules,
  validateConfig: validateSopAgentConfig,
};
