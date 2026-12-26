import type { ProcedureBookDefinitionErrorItem } from '../procedure-book-errors';

type ExpectedError = Omit<ProcedureBookDefinitionErrorItem, 'message'>;

/** 값의 종류 · 허용 값 · 범위 · 이름 형식 */
const EXPECTED_VALUES: ReadonlyArray<ExpectedError> = [
  { path: 'formatVersion', code: 'fixed-value', params: { value: '1' } },
  { path: 'ontology.classes[0].id', code: 'bad-name', params: { max: 100 } },
  {
    path: 'ontology.classes[0].anchorable',
    code: 'wrong-type',
    params: { expected: 'boolean', received: 'string' },
  },
  {
    path: 'ontology.relations[0].direction',
    code: 'unlisted-value',
    params: { allowed: '"out", "both"' },
  },
  {
    path: 'ontology.edges',
    code: 'wrong-type',
    params: { expected: 'array', received: 'string' },
  },
  {
    path: 'procedures[0].label',
    code: 'wrong-type',
    params: { expected: 'string', received: 'number' },
  },
  { path: 'procedures[0].needs. n', code: 'bad-name', params: { max: 100 } },
  {
    path: 'procedures[0].needs.n.type.labels.A',
    code: 'too-short',
    params: { min: 1 },
  },
  {
    path: 'procedures[0].needs.n.acquire[0]',
    code: 'unlisted-type',
    params: { expected: 'string, object', received: 'number' },
  },
  {
    path: 'procedures[0].needs.n.acquire[1]',
    code: 'unlisted-value',
    params: {
      allowed:
        '"previous-output", "extract", "classify", "compose", "default", "ask"',
    },
  },
  {
    path: 'procedures[0].needs.n.acquire[2].pick',
    code: 'wrong-type',
    params: { expected: 'string', received: 'array' },
  },
  {
    path: 'procedures[0].needs.n.compose.from[0]',
    code: 'wrong-type',
    params: { expected: 'string', received: 'null' },
  },
  {
    path: 'procedures[0].needs.n.compose.maxLength',
    code: 'wrong-type',
    params: { expected: 'integer', received: 'number' },
  },
  {
    path: 'procedures[0].failure.retries',
    code: 'below-minimum',
    params: { min: 0 },
  },
  {
    path: 'procedures[0].guides.search.topK',
    code: 'above-maximum',
    params: { max: 10 },
  },
  { path: 'procedures[1].id', code: 'missing-required' },
  {
    path: 'guides[0].acl',
    code: 'wrong-type',
    params: { expected: 'object', received: 'array' },
  },
  { path: 'bogus', code: 'unknown-key' },
];

/** 바인딩: 서비스 · 응답 경로 · 소유자 확인 · 입력 값 */
const EXPECTED_BINDINGS: ReadonlyArray<ExpectedError> = [
  {
    path: 'tools[0].binding.service',
    code: 'unlisted-value',
    params: {
      allowed:
        '"cafe24", "makeshop", "http", "email", "webhook", "mcp", "workflow"',
    },
  },
  {
    path: 'tools[1].output',
    code: 'wrong-type',
    params: { expected: 'object', received: 'array' },
  },
  {
    path: 'tools[1].binding.params.a',
    code: 'unlisted-type',
    params: {
      expected: 'string, number, boolean, array, object',
      received: 'null',
    },
  },
  {
    path: 'tools[1].binding.params.b[0].c',
    code: 'unlisted-type',
    params: {
      expected: 'string, number, boolean, array, object',
      received: 'null',
    },
  },
  { path: 'tools[1].binding.output.status', code: 'bad-response-path' },
  { path: 'tools[1].binding.owner', code: 'owner-path-or-check' },
  {
    path: 'tools[2].binding.params.query.q',
    code: 'unlisted-type',
    params: { expected: 'string, number, boolean', received: 'object' },
  },
  { path: 'tools[2].binding.owner.params', code: 'params-without-check' },
  {
    path: 'tools[3].binding.params.to',
    code: 'too-few-items',
    params: { min: 1 },
  },
  {
    path: 'tools[4].binding.params.to',
    code: 'too-many-items',
    params: { max: 10 },
  },
  {
    path: 'tools[5].binding.operation',
    code: 'bad-workflow-label',
    params: { max: 40 },
  },
  {
    path: 'tools[5].binding.params.order id',
    code: 'bad-parameter-name',
  },
];

/** zod 검사 앞에서 막는 값 */
const EXPECTED_PRECHECKS: ReadonlyArray<ExpectedError> = [
  {
    path: 'tools[999997]',
    code: 'too-many-values',
    params: { max: '1,000,000' },
  },
  { path: 'guides[0]', code: 'self-reference' },
  {
    path: `procedures${'[0]'.repeat(100)}`,
    code: 'too-deep',
    params: { max: 100 },
  },
  {
    path: 'guides[0].__proto__',
    code: 'forbidden-key',
    params: { key: '__proto__' },
  },
];

/** YAML 문법 · 별칭 · 태그 · 최상위 키 */
const EXPECTED_YAML: ReadonlyArray<ExpectedError> = [
  {
    file: 'duplicate.yaml',
    line: 3,
    column: 1,
    path: '',
    code: 'yaml-duplicate-key',
  },
  {
    file: 'documents.yaml',
    line: 2,
    column: 1,
    path: '',
    code: 'yaml-multiple-documents',
  },
  {
    file: 'syntax.yaml',
    line: 3,
    column: 1,
    path: '',
    code: 'yaml-syntax',
    params: {
      detail:
        'Flow map in block collection must be sufficiently indented and end with a }',
    },
  },
  {
    file: 'syntax.yaml',
    line: 3,
    column: 1,
    path: '',
    code: 'yaml-syntax',
    params: {
      detail:
        'Flow sequence in block collection must be sufficiently indented and end with a ]',
    },
  },
  {
    file: 'aliases.yaml',
    line: 2,
    column: 405,
    path: '',
    code: 'yaml-too-many-aliases',
    params: { max: 100 },
  },
  {
    file: 'keys.yaml',
    line: 1,
    column: 3,
    path: '',
    code: 'yaml-non-string-key',
  },
  {
    file: 'tags.yaml',
    line: 1,
    column: 16,
    path: '',
    code: 'yaml-custom-tag',
    params: { tag: '!secret' },
  },
  {
    file: 'unresolved.yaml',
    line: 1,
    column: 1,
    path: '',
    code: 'yaml-conversion',
    params: {
      detail:
        'Unresolved alias (the anchor must be set before the alias): missing',
    },
  },
  {
    file: 'list.yaml',
    line: 1,
    column: 1,
    path: '',
    code: 'yaml-root-not-map',
  },
  {
    file: 'mixed.yaml',
    line: 2,
    column: 1,
    path: 'models',
    code: 'mixed-formats',
  },
  {
    file: 'mixed.yaml',
    line: 3,
    column: 1,
    path: 'knowledge',
    code: 'mixed-formats',
  },
  {
    file: 'unversioned.yaml',
    line: 1,
    column: 1,
    path: 'procedures',
    code: 'missing-format-version',
  },
  {
    file: 'second.yaml',
    line: 1,
    column: 1,
    path: 'models',
    code: 'duplicate-top-level-key',
    params: { key: 'models', file: 'first.yaml' },
  },
  {
    file: 'positions.yaml',
    line: 5,
    column: 12,
    path: 'procedures[0].entry',
    code: 'wrong-type',
    params: { expected: 'boolean', received: 'string' },
  },
  {
    file: 'positions.yaml',
    line: 7,
    column: 7,
    path: 'procedures[0].needs. 주문번호',
    code: 'bad-name',
    params: { max: 100 },
  },
  {
    file: 'positions.yaml',
    line: 8,
    column: 5,
    path: 'procedures[0].nextt',
    code: 'unknown-key',
  },
];

/** 지금 정의 스키마로는 나오지 않는 두 문장 */
const EXPECTED_FALLBACK: ReadonlyArray<ExpectedError> = [
  { path: 'union', code: 'unsupported-shape' },
  {
    path: 'other',
    code: 'invalid-value',
    params: { detail: 'Invalid string: must start with "a"' },
  },
];

/**
 * `definitionMessageScenarios()` 가 내는 에러의 기대표. `procedure-book-definition-messages.spec.ts` 가 `toEqual` 로 견준다.
 * 에러마다 어느 위치에서 어느 문장(`code`)을 고르고 어떤 값을 끼우는지 고정한다. 순서는 검사가 낸 순서다.
 * 배열은 `definition-message-scenarios.ts` 의 입력 묶음마다 하나다. 입력이나 검사를 바꾸면 여기도 함께 고친다.
 * 영문 문장(`message`)은 적지 않는다.
 */
export const EXPECTED_DEFINITION_ERRORS: ReadonlyArray<ExpectedError> = [
  ...EXPECTED_VALUES,
  ...EXPECTED_BINDINGS,
  ...EXPECTED_PRECHECKS,
  ...EXPECTED_YAML,
  ...EXPECTED_FALLBACK,
];
