import { z } from 'zod';
import { normalizeProcedureBookDefinition } from '../procedure-book-definition';
import {
  formatDefinitionPath,
  issuesFromZod,
  type ProcedureBookDefinitionErrorItem,
} from '../procedure-book-errors';
import {
  importProcedureBookYaml,
  type ProcedureBookYamlFile,
} from '../procedure-book-yaml';

/**
 * 정의 형식 에러의 문장이 모두 한 번 이상 나오는 입력 묶음. `procedure-book-definition-messages.spec.ts` 가 영문 표의
 * 문장이 실제 검사에서 나오는지와 끼우는 값이 맞는지 볼 때 쓴다. 영문 표에 문장을 더하면 그 문장이 나오는 입력을
 * 여기에 더한다. 입력을 바꾸면 `definition-message-expected.ts` 의 같은 이름 배열도 함께 고친다.
 */

/** 값의 종류 · 허용 값 · 범위 · 이름 형식 */
const VALUES: unknown = {
  formatVersion: 2,
  bogus: true,
  ontology: {
    classes: [{ id: ' a', anchorable: 'yes' }],
    relations: [{ name: 'r', direction: 'in' }],
    edges: 'none',
  },
  procedures: [
    {
      id: 'p',
      label: 1,
      needs: {
        ' n': { type: { kind: 'string' } },
        n: {
          type: { kind: 'enum', labels: { A: '' } },
          compose: { from: [null], maxLength: 1.5 },
          acquire: [3, 'guess', { api: 't', pick: ['x'] }],
        },
      },
      guides: { search: { topK: 11 } },
      failure: { retries: -1 },
    },
    { label: '이름만 있다' },
  ],
  guides: [{ id: 'g', title: '제목', body: '본문', acl: [] }],
};

/** 바인딩: 서비스 · 응답 경로 · 소유자 확인 · 입력 값 */
const BINDINGS: unknown = {
  formatVersion: 1,
  tools: [
    { id: 't.service', type: 'read', binding: { service: 'shopify' } },
    {
      id: 't.owner-both',
      type: 'read',
      output: [],
      binding: {
        service: 'cafe24',
        operation: 'order_get',
        params: { a: null, b: [{ c: null }] },
        output: { status: 'orders[x]' },
        owner: { path: 'member', check: 't' },
      },
    },
    {
      id: 't.owner-params',
      type: 'read',
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        params: { query: { q: {} } },
        owner: { path: 'member', params: { id: '1' } },
      },
    },
    {
      id: 't.no-recipient',
      type: 'create',
      binding: {
        service: 'email',
        params: { to: [], subject: 'a', text: 'b' },
      },
    },
    {
      id: 't.many-recipients',
      type: 'create',
      binding: {
        service: 'email',
        params: {
          to: Array.from({ length: 11 }, () => 'cs@shop.example'),
          subject: 'a',
          text: 'b',
        },
      },
    },
    {
      id: 't.workflow',
      type: 'create',
      binding: {
        service: 'workflow',
        operation: '접수!',
        params: { 'order id': '1' },
      },
    },
  ],
};

function selfReferencing(): unknown {
  const definition: Record<string, unknown> = { formatVersion: 1 };
  definition.guides = [definition];
  return definition;
}

function nested(depth: number): unknown {
  let value: unknown = 0;
  for (let index = 0; index < depth; index += 1) value = [value];
  return value;
}

/** zod 검사 앞에서 막는 값 */
const PRECHECKS: readonly unknown[] = [
  { formatVersion: 1, tools: new Array<number>(1_000_000).fill(0) },
  selfReferencing(),
  { formatVersion: 1, procedures: nested(101) },
  JSON.parse('{"formatVersion":1,"guides":[{"__proto__":{}}]}'),
];

const file = (name: string, ...lines: string[]): ProcedureBookYamlFile => ({
  name,
  content: `${lines.join('\n')}\n`,
});

/** YAML 문법 · 별칭 · 태그 · 최상위 키 */
const YAML_FILES: readonly (readonly ProcedureBookYamlFile[])[] = [
  [
    file('duplicate.yaml', 'formatVersion: 1', 'tools: []', 'tools: []'),
    file('documents.yaml', 'tools: []', '---', 'guides: []'),
    file('syntax.yaml', 'procedures: [', '  { id: p'),
    file(
      'aliases.yaml',
      'a: &a 1',
      `b: [${new Array<string>(101).fill('*a').join(', ')}]`,
    ),
    file('keys.yaml', '? [a, b]', ': 1'),
    file('tags.yaml', 'label: !secret 반품'),
    file('unresolved.yaml', 'a: *missing'),
    file('list.yaml', '- formatVersion: 1'),
  ],
  [file('mixed.yaml', 'formatVersion: 1', 'models: []', 'knowledge: []')],
  [file('unversioned.yaml', 'procedures: []')],
  [file('first.yaml', 'models: []'), file('second.yaml', 'models: []')],
  [
    file(
      'positions.yaml',
      'formatVersion: 1',
      'procedures:',
      '  - id: p',
      '    label: 반품',
      '    entry: 아니요',
      '    needs:',
      '      " 주문번호": { type: { kind: string } }',
      '    nextt: []',
    ),
  ],
];

/**
 * 지금 정의 스키마로는 나오지 않는 두 문장. 스키마가 바뀌어 새 zod 이슈가 들어와도 빈 설명이 나가지 않게 둔 자리라서
 * 작은 스키마로 변환기를 직접 부른다.
 */
const FALLBACK_SCHEMA = z.strictObject({
  union: z.union([z.string().startsWith('a'), z.string().startsWith('b')]),
  other: z.string().startsWith('a'),
});
const FALLBACK_INPUT = { union: 'c', other: 'c' };

function definitionErrors(input: unknown): ProcedureBookDefinitionErrorItem[] {
  const result = normalizeProcedureBookDefinition(input);
  if (result.ok) throw new Error('scenario must be an invalid definition');
  return result.errors;
}

function yamlErrors(
  files: readonly ProcedureBookYamlFile[],
): ProcedureBookDefinitionErrorItem[] {
  const result = importProcedureBookYaml(files);
  if (result.ok) throw new Error('scenario must be an invalid definition');
  return result.errors;
}

function fallbackErrors(): ProcedureBookDefinitionErrorItem[] {
  const parsed = FALLBACK_SCHEMA.safeParse(FALLBACK_INPUT);
  if (parsed.success) throw new Error('scenario must be invalid');
  return issuesFromZod(parsed.error.issues, FALLBACK_INPUT).items.map(
    ({ path, text }) => ({ path: formatDefinitionPath(path), ...text }),
  );
}

/** 입력 묶음을 모두 검사한 에러. 적은 순서로 잇는다. */
export function definitionMessageScenarios(): ProcedureBookDefinitionErrorItem[] {
  return [
    ...[VALUES, BINDINGS, ...PRECHECKS].flatMap(definitionErrors),
    ...YAML_FILES.flatMap(yamlErrors),
    ...fallbackErrors(),
  ];
}
