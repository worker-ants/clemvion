import { z } from 'zod';
import {
  customIssueParams,
  definitionErrorText,
} from './procedure-book-definition-messages';
import { isWorkflowLabel, WORKFLOW_LABEL_MAX_LENGTH } from './workflow-label';

/**
 * 절차집 정의 형식의 구조 스키마. 근거: NERV `CLE-SOP-BOOK-SCHEMA`.
 *
 * - 표에 없는 키와 형식이 틀린 값은 구조 에러다. 그래서 객체는 모두 `strictObject` 다.
 * - 기본값이 있는 키를 빼면 기본값을 채운다. 이 스키마의 출력(`z.output`)이 정규형이다.
 * - 저장 때는 구조만 본다. 항목 사이의 참조, 조건식 문법, 값 식 · 응답 경로의 뜻, 절차 ID 의 32자 · ASCII 규칙,
 *   예약어 같은 규칙은 승인 검증(`CLE-SOP-BOOK-CHECK`)이 본다. 여기서 막으면 운영자가 가져온 정의를 저장해 두고
 *   고쳐 나가지 못한다.
 */

/** 형식 버전. 1단계는 1만 받는다. */
export const PROCEDURE_BOOK_FORMAT_VERSION = 1;

const MAX_ID_LENGTH = 100;

/** 앞뒤 공백이 없는 1~100자. 글자 수는 코드 포인트로 센다. */
export function isValidIdOrName(value: string): boolean {
  const length = [...value].length;
  return length >= 1 && length <= MAX_ID_LENGTH && value.trim() === value;
}

const BAD_NAME = definitionErrorText('bad-name', { max: MAX_ID_LENGTH });

/**
 * ID 와 이름. 정의 형식 「공통 규칙」의 「ID 와 이름은 앞뒤 공백이 없는 1~100자 문자열이다」를 따른다.
 * 항목 자신의 ID 뿐 아니라 다른 항목의 ID 를 적는 필드, 관계 · 필요한 값 · 계약 필드 · 속성 · 역할 이름에도 쓴다.
 */
const idSchema = z.string().refine(isValidIdOrName, {
  error: BAD_NAME.message,
  params: customIssueParams(BAD_NAME),
});

/** 레코드 키로 쓰는 이름. 규칙은 {@link idSchema} 와 같다. */
const nameKeySchema = idSchema;

/**
 * 응답 경로. 점으로 조각을 나누고 조각마다 키 이름 하나와 `[n]` 0개 이상을 적는다. 빈 문자열은 응답 본문 전체다.
 * 점이나 대괄호가 들어간 키는 적지 못한다. 정의 형식 「응답 경로」.
 */
const RESPONSE_PATH_PATTERN =
  /^(?:[^.[\]]+(?:\[\d+\])*(?:\.[^.[\]]+(?:\[\d+\])*)*)?$/;

export function isValidResponsePath(value: string): boolean {
  return RESPONSE_PATH_PATTERN.test(value);
}

const BAD_RESPONSE_PATH = definitionErrorText('bad-response-path');
const responsePathSchema = z.string().refine(isValidResponsePath, {
  error: BAD_RESPONSE_PATH.message,
  params: customIssueParams(BAD_RESPONSE_PATH),
});

/** 조건식. JSONLogic 부분집합이고 문법은 승인 검증이 본다. 구조로는 JSON 값이면 된다. */
const conditionSchema = z.json();

const fieldKindSchema = z.enum(['string', 'number', 'boolean', 'enum', 'text']);
const actionTypeSchema = z.enum(['read', 'create', 'update', 'delete']);

// ── 개념 체계 ──

const classSchema = z.strictObject({
  id: idSchema,
  label: z.string().optional(),
  parent: idSchema.optional(),
  anchorable: z.boolean().default(false),
  identifier: idSchema.optional(),
  owner: idSchema.optional(),
  verifyTool: idSchema.optional(),
  properties: z.array(idSchema).default(() => []),
});

const instanceSchema = z.strictObject({
  id: idSchema,
  classId: idSchema,
  label: z.string(),
  description: z.string().optional(),
  guides: z.array(idSchema).default(() => []),
});

const relationSchema = z.strictObject({
  name: idSchema,
  traversable: z.boolean().default(false),
  direction: z.enum(['out', 'both']).default('out'),
  description: z.string().optional(),
});

const edgeSchema = z.strictObject({
  from: idSchema,
  to: idSchema,
  name: idSchema,
});

const ontologySchema = z.strictObject({
  classes: z.array(classSchema).default(() => []),
  instances: z.array(instanceSchema).default(() => []),
  relations: z.array(relationSchema).default(() => []),
  edges: z.array(edgeSchema).default(() => []),
});

// ── 절차 ──

/** 값 이름. 코드값(키)에 사람이 읽을 이름(값)을 붙인다. LLM 입력과 고객 화면에만 쓴다. 정의 형식 「값 이름」. */
const valueLabelsSchema = z.record(z.string(), z.string().min(1));

const fieldTypeSchema = z.strictObject({
  kind: fieldKindSchema,
  values: z.array(z.string()).optional(),
  labels: valueLabelsSchema.optional(),
});

/** 값을 얻는 단계 가운데 이름으로 적는 것. */
export const ACQUIRE_KEYWORDS = [
  'previous-output',
  'extract',
  'classify',
  'compose',
  'default',
  'ask',
] as const;

/** 조회 단계 `{ api, params, path, select, pick }`. `params` 값은 필요한 값 이름이거나 `$principal.userId` 다. */
const acquireApiStepSchema = z.strictObject({
  api: idSchema,
  params: z.record(nameKeySchema, z.string()).optional(),
  path: z.string().optional(),
  select: z.boolean().optional(),
  pick: idSchema.optional(),
});

const acquireStepSchema = z.union([
  z.string().pipe(z.enum(ACQUIRE_KEYWORDS)),
  acquireApiStepSchema,
]);

const needSchema = z.strictObject({
  type: fieldTypeSchema,
  required: z.boolean().default(true),
  grounding: z.enum(['strict', 'loose']).default('loose'),
  description: z.string().optional(),
  default: z.json().optional(),
  acquire: z.array(acquireStepSchema).default(() => ['ask' as const]),
  compose: z
    .strictObject({
      from: z.array(z.string()),
      maxLength: z.number().int().min(1).default(200),
    })
    .optional(),
});

const outcomeCheckSchema = z.strictObject({
  toolId: idSchema,
  params: z.record(nameKeySchema, z.string()).default(() => ({})),
  succeeded: conditionSchema,
  outputs: z.record(nameKeySchema, z.string()).default(() => ({})),
});

const actionSchema = z.strictObject({
  toolId: idSchema,
  type: actionTypeSchema,
  params: z.record(nameKeySchema, z.string()).default(() => ({})),
  idempotencyKey: z.array(idSchema).default(() => []),
  outcomeCheck: outcomeCheckSchema.optional(),
});

const procedureGuidesSchema = z.strictObject({
  inject: z.array(idSchema).default(() => []),
  search: z
    .strictObject({
      toolId: idSchema.optional(),
      topK: z.number().int().min(1).max(10).default(3),
    })
    .optional(),
});

const procedureSchema = z.strictObject({
  id: idSchema,
  label: z.string(),
  entry: z.boolean().default(false),
  extends: idSchema.optional(),
  semanticCondition: z.string().optional(),
  condition: conditionSchema.optional(),
  unavailable: z.string().optional(),
  needs: z.record(nameKeySchema, needSchema).default(() => ({})),
  automation: z.enum(['auto', 'confirm', 'approve']).default('auto'),
  escalateTo: z
    .strictObject({
      level: z.enum(['confirm', 'approve']),
      when: conditionSchema,
      reason: z.string(),
    })
    .optional(),
  action: actionSchema.optional(),
  outputs: z.record(nameKeySchema, z.string()).default(() => ({})),
  failure: z
    .strictObject({
      retries: z.number().int().min(0).default(0),
      onBusiness: idSchema.optional(),
    })
    .prefault(() => ({})),
  terminal: conditionSchema.optional(),
  next: z.array(idSchema).default(() => []),
  guides: procedureGuidesSchema.prefault(() => ({})),
});

// ── 바인딩 ──

/** 값 식 하나. `$input.<필드>` · `$principal.userId` · `$$…` · 그 밖의 리터럴. 뜻은 승인 검증이 본다. */
export type ValueExpression = string | number | boolean;

/** Cafe24 · MakeShop 입력, HTTP · 웹훅 본문, MCP 도구 인자, 워크플로우 파라미터의 값. 배열 · 객체 입력은 잎이 값 식인 JSON 값이다. */
export type BindingParamValue =
  ValueExpression | BindingParamValue[] | { [key: string]: BindingParamValue };

const valueExpressionSchema = z.union([z.string(), z.number(), z.boolean()]);

const bindingParamValueSchema: z.ZodType<BindingParamValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(bindingParamValueSchema),
    z.record(z.string(), bindingParamValueSchema),
  ]),
);

const bindingRowsSchema = z.strictObject({
  path: responsePathSchema,
  fields: z.record(nameKeySchema, responsePathSchema),
});

/** 소유자 확인. `{ path }` 또는 `{ check, params }` 가운데 하나다. 정의 형식 「소유자 확인」. */
const bindingOwnerSchema = z
  .strictObject({
    path: responsePathSchema.optional(),
    check: idSchema.optional(),
    params: z.record(nameKeySchema, valueExpressionSchema).optional(),
  })
  .superRefine((owner, ctx) => {
    const hasPath = owner.path !== undefined;
    const hasCheck = owner.check !== undefined;
    if (hasPath === hasCheck) {
      const text = definitionErrorText('owner-path-or-check');
      ctx.addIssue({
        code: 'custom',
        message: text.message,
        params: customIssueParams(text),
      });
    } else if (hasPath && owner.params !== undefined) {
      const text = definitionErrorText('params-without-check');
      ctx.addIssue({
        code: 'custom',
        path: ['params'],
        message: text.message,
        params: customIssueParams(text),
      });
    }
  });

const commonBindingShape = {
  output: z.record(nameKeySchema, responsePathSchema).optional(),
  rows: bindingRowsSchema.optional(),
  owner: bindingOwnerSchema.optional(),
};

const operationBindingShape = {
  operation: z.string(),
  params: z.record(z.string(), bindingParamValueSchema).optional(),
  ...commonBindingShape,
};

const cafe24BindingSchema = z.strictObject({
  service: z.literal('cafe24'),
  ...operationBindingShape,
});

const makeshopBindingSchema = z.strictObject({
  service: z.literal('makeshop'),
  ...operationBindingShape,
});

const httpBindingSchema = z.strictObject({
  service: z.literal('http'),
  method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string(),
  params: z
    .strictObject({
      path: z.record(z.string(), valueExpressionSchema).optional(),
      query: z.record(z.string(), valueExpressionSchema).optional(),
      body: z.record(z.string(), bindingParamValueSchema).optional(),
    })
    .optional(),
  responseExample: z.json().optional(),
  ...commonBindingShape,
});

/** MCP 도구 이름의 최대 길이 */
const MAX_MCP_TOOL_NAME_LENGTH = 200;

/** 메일 한 통에 적는 받는 주소의 최대 개수 */
const MAX_EMAIL_RECIPIENTS = 10;

/** 이메일 한 통. 보내는 주소는 연결의 기본 주소이고 HTML 본문 · 첨부 · 참조를 적는 자리는 없다. */
const emailBindingSchema = z.strictObject({
  service: z.literal('email'),
  params: z.strictObject({
    to: z.array(valueExpressionSchema).min(1).max(MAX_EMAIL_RECIPIENTS),
    subject: valueExpressionSchema,
    text: valueExpressionSchema,
  }),
  ...commonBindingShape,
});

/** 웹훅 요청 하나. URL · 메서드 · 헤더 · 서명 키는 연결에서 오므로 적는 자리가 없다. */
const webhookBindingSchema = z.strictObject({
  service: z.literal('webhook'),
  params: z.strictObject({
    body: z.record(z.string(), bindingParamValueSchema),
  }),
  responseExample: z.json().optional(),
  ...commonBindingShape,
});

/**
 * MCP 서버의 도구 하나. 서버 주소와 자격 증명은 연결에서 온다. `inputSchema` 는 편집기가 서버에서 가져온 도구 입력 규격의
 * 사본이다. 사본이 있는지, 객체 규격인지, 크기가 한도 안인지는 승인 검증이 본다.
 */
const mcpBindingSchema = z.strictObject({
  service: z.literal('mcp'),
  operation: z.string().min(1).max(MAX_MCP_TOOL_NAME_LENGTH),
  params: z.record(z.string(), bindingParamValueSchema).optional(),
  inputSchema: z.record(z.string(), z.json()).optional(),
  responseExample: z.json().optional(),
  ...commonBindingShape,
});

const BAD_WORKFLOW_LABEL = definitionErrorText('bad-workflow-label', {
  max: WORKFLOW_LABEL_MAX_LENGTH,
});
const BAD_PARAMETER_NAME = definitionErrorText('bad-parameter-name');

/** 수동 트리거 파라미터의 이름 */
const workflowParameterNameSchema = z
  .string()
  .refine((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name), {
    error: BAD_PARAMETER_NAME.message,
    params: customIssueParams(BAD_PARAMETER_NAME),
  });

/**
 * 같은 워크스페이스의 다른 워크플로우 하나. `operation` 은 워크플로우의 이름표이고 실제 워크플로우는 노드 설정 `workflows` 가 이름표마다
 * 고른다. 통합 연결은 쓰지 않는다.
 */
const workflowBindingSchema = z.strictObject({
  service: z.literal('workflow'),
  operation: z.string().refine(isWorkflowLabel, {
    error: BAD_WORKFLOW_LABEL.message,
    params: customIssueParams(BAD_WORKFLOW_LABEL),
  }),
  params: z
    .record(workflowParameterNameSchema, bindingParamValueSchema)
    .optional(),
  responseExample: z.json().optional(),
  ...commonBindingShape,
});

/**
 * 바인딩의 종류. 워크플로우를 뺀 나머지는 `../sop-connections` 의 `SOP_CONNECTION_SERVICES` 와 같아야 한다
 * (`sop-connections.spec.ts`).
 */
export const bindingSchema = z.discriminatedUnion('service', [
  cafe24BindingSchema,
  makeshopBindingSchema,
  httpBindingSchema,
  emailBindingSchema,
  webhookBindingSchema,
  mcpBindingSchema,
  workflowBindingSchema,
]);

// ── 도구 계약 · 안내 문서 ──

const toolInputFieldSchema = z.strictObject({
  kind: fieldKindSchema,
  values: z.array(z.string()).optional(),
  optional: z.boolean().optional(),
});

const toolOutputFieldSchema = fieldTypeSchema.extend({
  optional: z.boolean().optional(),
  internal: z.boolean().optional(),
});

const toolSchema = z.strictObject({
  id: idSchema,
  type: actionTypeSchema,
  description: z.string().optional(),
  access: z.enum(['public', 'owner', 'role']).default('public'),
  owner: z.strictObject({ class: idSchema, via: idSchema }).optional(),
  requiredRoles: z.array(idSchema).default(() => []),
  input: z.record(nameKeySchema, toolInputFieldSchema).default(() => ({})),
  output: z.record(nameKeySchema, toolOutputFieldSchema).default(() => ({})),
  rows: z.record(nameKeySchema, toolOutputFieldSchema).optional(),
  returns: z.enum(['data', 'guides']).default('data'),
  /**
   * 안내 문서 검색 계약(`returns: guides`)이 찾는 곳. 없으면 절차집에 등록한 안내 문서를 찾는다. 기본값을 채우지 않으므로
   * 이 필드가 생기기 전의 정의 · 승인 버전과 정규형이 같다.
   */
  source: z.enum(['knowledge_base']).optional(),
  binding: bindingSchema.optional(),
});

const guideSchema = z.strictObject({
  id: idSchema,
  title: z.string(),
  body: z.string(),
  acl: z
    .strictObject({ roles: z.array(idSchema).default(() => []) })
    .prefault(() => ({})),
});

// ── 최상위 ──

export const procedureBookDefinitionSchema = z.strictObject({
  formatVersion: z.literal(PROCEDURE_BOOK_FORMAT_VERSION),
  ontology: ontologySchema.prefault(() => ({})),
  procedures: z.array(procedureSchema).default(() => []),
  tools: z.array(toolSchema).default(() => []),
  guides: z.array(guideSchema).default(() => []),
});

/** 정규형 정의. 기본값을 모두 채운 모양이다. */
export type ProcedureBookDefinition = z.output<
  typeof procedureBookDefinitionSchema
>;
/** 정규형이 되기 전의 정의. 기본값이 있는 키를 뺄 수 있다. */
export type ProcedureBookDefinitionInput = z.input<
  typeof procedureBookDefinitionSchema
>;

export type ProcedureBookProcedure =
  ProcedureBookDefinition['procedures'][number];
export type ProcedureBookNeed = ProcedureBookProcedure['needs'][string];
export type ProcedureBookAcquireStep = ProcedureBookNeed['acquire'][number];
export type ProcedureBookTool = ProcedureBookDefinition['tools'][number];
export type ProcedureBookBinding = NonNullable<ProcedureBookTool['binding']>;
export type ProcedureBookGuide = ProcedureBookDefinition['guides'][number];
export type ProcedureBookOntology = ProcedureBookDefinition['ontology'];

/** 노드가 고른 지식 저장소에서 찾는 안내 문서 검색 계약인가. */
export function searchesKnowledgeBase(
  tool: Pick<ProcedureBookTool, 'returns' | 'source'>,
): boolean {
  return tool.returns === 'guides' && tool.source === 'knowledge_base';
}
