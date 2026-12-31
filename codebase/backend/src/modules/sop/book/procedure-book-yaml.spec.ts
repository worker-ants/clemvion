import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { definitionErrorText } from './procedure-book-definition-messages';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';
import {
  exportProcedureBookYaml,
  importProcedureBookYaml,
  ProcedureBookDefinitionInvalidError,
  type ProcedureBookYamlFile,
} from './procedure-book-yaml';

/**
 * 절차집 정의의 YAML 가져오기 · 내보내기. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「가져오기와 내보내기」,
 * `CLE-SOP-BOOK` REQ-SOPBOOK-007 ~ 009.
 */

function file(name: string, lines: string[]): ProcedureBookYamlFile {
  return { name, content: `${lines.join('\n')}\n` };
}

function importOk(files: ProcedureBookYamlFile[]) {
  const result = importProcedureBookYaml(files);
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result.errors)}`);
  }
  return result;
}

function importErrors(files: ProcedureBookYamlFile[]) {
  const result = importProcedureBookYaml(files);
  if (result.ok) {
    throw new Error('expected import errors');
  }
  return result.errors;
}

describe('importProcedureBookYaml — 에러의 한도', () => {
  const failedImport = (files: ProcedureBookYamlFile[]) => {
    const result = importProcedureBookYaml(files);
    if (result.ok) throw new Error('expected import errors');
    return result;
  };
  /** 사용자 정의 태그가 `count` 개 있는 파일 */
  const tagged = (name: string, count: number) =>
    file(name, [
      'formatVersion: 1',
      'guides:',
      ...Array.from({ length: count }, () => '  - !custom a'),
    ]);
  const summary = (result: ReturnType<typeof failedImport>) => ({
    shown: result.errors.length,
    totalErrors: result.totalErrors,
    totalErrorsExact: result.totalErrorsExact,
  });

  it('한도까지는 여러 파일의 에러를 모두 싣는다', () => {
    const result = failedImport([tagged('a.yaml', 150), tagged('b.yaml', 50)]);
    expect(summary(result)).toEqual({
      shown: 200,
      totalErrors: 200,
      totalErrorsExact: true,
    });
    expect(result.errors.at(-1)).toMatchObject({ file: 'b.yaml', line: 52 });
  });

  it('YAML 노드를 보다가 한도를 넘으면 뒤 파일까지 읽지 않고 그 수 이상이라고 알린다', () => {
    const result = failedImport([
      tagged('a.yaml', 150),
      tagged('b.yaml', 90),
      // 읽었으면 문법 에러가 하나 더 세어진다.
      file('c.yaml', ['procedures: [']),
    ]);
    expect(summary(result)).toEqual({
      shown: 200,
      totalErrors: 201,
      totalErrorsExact: false,
    });
    expect(result.errors[150]).toMatchObject({ file: 'b.yaml', line: 3 });
  });

  it('YAML 문법 에러도 한도를 넘으면 멈춘다', () => {
    const result = failedImport([
      file(
        'a.yaml',
        Array.from({ length: 230 }, () => 'tools: []'),
      ),
    ]);
    expect(summary(result)).toEqual({
      shown: 200,
      totalErrors: 201,
      totalErrorsExact: false,
    });
  });

  it('두 파일에 같은 최상위 키가 많으면 앞에서부터 싣고 모두 센다', () => {
    const keys = Array.from({ length: 230 }, (_, index) => `extra${index}: 1`);
    const result = failedImport([file('a.yaml', keys), file('b.yaml', keys)]);
    expect(summary(result)).toEqual({
      shown: 200,
      totalErrors: 230,
      totalErrorsExact: true,
    });
  });

  it('구조 에러도 앞에서부터 싣고 모두 센다', () => {
    const result = failedImport([
      file('a.yaml', [
        'formatVersion: 1',
        ...Array.from({ length: 230 }, (_, index) => `extra${index}: 1`),
      ]),
    ]);
    expect(summary(result)).toEqual({
      shown: 200,
      totalErrors: 230,
      totalErrorsExact: true,
    });
    expect(result.errors[199]).toMatchObject({ path: 'extra199', line: 201 });
  });

  it('긴 경로를 잘라도 줄과 열은 원래 자리다', () => {
    const key = 'k'.repeat(1_001);
    const result = failedImport([
      file('a.yaml', ['formatVersion: 1', `${key}: 1`]),
    ]);
    expect(result.errors).toEqual([
      {
        file: 'a.yaml',
        line: 2,
        column: 1,
        path: `${'k'.repeat(999)}…`,
        pathTruncated: true,
        ...definitionErrorText('unknown-key'),
      },
    ]);
  });
});

describe('importProcedureBookYaml — clemvion 형식', () => {
  it('파일들의 최상위 키를 합쳐 정규형으로 만든다', () => {
    const result = importOk([
      file('book.yaml', [
        'formatVersion: 1',
        'ontology:',
        '  classes: [{ id: 주문 }]',
      ]),
      file('procedures.yaml', [
        'procedures:',
        '  - id: p.return',
        '    label: 반품',
      ]),
      file('guides.yaml', [
        'guides:',
        '  - { id: kb.return, title: 반품, body: 14일 }',
      ]),
    ]);
    expect(result.format).toBe('clemvion');
    expect(result.definition).toEqual({
      formatVersion: 1,
      ontology: {
        classes: [{ id: '주문', anchorable: false, properties: [] }],
        instances: [],
        relations: [],
        edges: [],
      },
      procedures: [
        {
          id: 'p.return',
          label: '반품',
          entry: false,
          needs: {},
          automation: 'auto',
          outputs: {},
          failure: { retries: 0 },
          next: [],
          guides: { inject: [] },
        },
      ],
      tools: [],
      guides: [
        { id: 'kb.return', title: '반품', body: '14일', acl: { roles: [] } },
      ],
    });
  });

  it('같은 최상위 키가 두 파일에 있으면 뒤 파일의 키 위치로 알린다', () => {
    expect(
      importErrors([
        file('a.yaml', ['formatVersion: 1', 'tools: []']),
        file('b.yaml', ['guides: []', 'tools: []']),
      ]),
    ).toEqual([
      {
        file: 'b.yaml',
        line: 2,
        column: 1,
        path: 'tools',
        ...definitionErrorText('duplicate-top-level-key', {
          key: 'tools',
          file: 'a.yaml',
        }),
      },
    ]);
  });

  it('구조 에러는 파일 이름 · 줄 · 열 · 정의 안 경로로 알린다', () => {
    expect(
      importErrors([
        file('book.yaml', [
          'formatVersion: 1',
          'procedures:',
          '  - id: p',
          '    label: P',
          '    entry: yes',
          '    knowledge: { inject: [] }',
          '  - id: q',
        ]),
      ]),
    ).toEqual([
      {
        file: 'book.yaml',
        line: 5,
        column: 12,
        path: 'procedures[0].entry',
        ...definitionErrorText('wrong-type', {
          expected: 'boolean',
          received: 'string',
        }),
      },
      {
        file: 'book.yaml',
        line: 6,
        column: 5,
        path: 'procedures[0].knowledge',
        ...definitionErrorText('unknown-key'),
      },
      {
        file: 'book.yaml',
        line: 7,
        column: 5,
        path: 'procedures[1].label',
        ...definitionErrorText('missing-required'),
      },
    ]);
  });

  it('formatVersion 이 1 이 아니면 그 값의 위치로 알린다', () => {
    expect(importErrors([file('book.yaml', ['formatVersion: 2'])])).toEqual([
      {
        file: 'book.yaml',
        line: 1,
        column: 16,
        path: 'formatVersion',
        ...definitionErrorText('fixed-value', { value: '1' }),
      },
    ]);
  });

  it('agent-demo 형식의 최상위 키를 함께 쓰면 구조 에러다', () => {
    expect(
      importErrors([
        file('book.yaml', ['formatVersion: 1', 'procedures: []']),
        file('legacy.yaml', ['knowledge: []', 'models: []']),
      ]),
    ).toEqual([
      {
        file: 'legacy.yaml',
        line: 2,
        column: 1,
        path: 'models',
        ...definitionErrorText('mixed-formats'),
      },
      {
        file: 'legacy.yaml',
        line: 1,
        column: 1,
        path: 'knowledge',
        ...definitionErrorText('mixed-formats'),
      },
    ]);
  });
});

describe('importProcedureBookYaml — agent-demo 형식', () => {
  const ontology = file('ontology.yaml', [
    'ontology:',
    '  classes:',
    '    - { id: 문의유형, anchorable: true }',
    '  instances:',
    '    - id: c.return',
    '      classId: 문의유형',
    '      label: 반품',
    '      knowledge: [kb.return]',
  ]);
  const tools = file('tools.yaml', [
    'tools:',
    '  - id: kb.search',
    '    type: read',
    '    returns: knowledge',
    '    input: { query: { kind: string } }',
    '  - id: orders.get',
    '    type: read',
  ]);
  const knowledge = file('knowledge.yaml', [
    'knowledge:',
    '  - { id: kb.return, title: 반품, body: 14일 }',
  ]);

  it('formatVersion 이 없으면 이름 대응표대로 바꾼다', () => {
    const result = importOk([
      ontology,
      tools,
      knowledge,
      file('models.yaml', [
        'models:',
        '  - id: p.ask',
        '    version: 3',
        '    label: 상품 문의',
        '    action: { toolId: kb.search, type: read, params: { query: 질의 } }',
        '    knowledge: { inject: [kb.return], search: { topK: 5 } }',
        '  - id: p.ask2',
        '    label: 검색 선언 없이 검색 계약 호출',
        '    action: { toolId: kb.search, type: read }',
        '  - id: p.ask3',
        '    label: 검색만 선언',
        '    knowledge: { search: {} }',
        '  - id: p.order',
        '    label: 주문 조회',
        '    action: { toolId: orders.get, type: read }',
      ]),
    ]);
    expect(result.format).toBe('agent-demo');

    const definition = result.definition;
    expect(definition.formatVersion).toBe(1);
    expect(definition.ontology.instances[0].guides).toEqual(['kb.return']);
    expect(definition.tools.map((tool) => tool.returns)).toEqual([
      'guides',
      'data',
    ]);
    expect(definition.guides).toEqual([
      { id: 'kb.return', title: '반품', body: '14일', acl: { roles: [] } },
    ]);

    const [ask, ask2, ask3, order] = definition.procedures;
    expect(ask).not.toHaveProperty('version');
    expect(ask).not.toHaveProperty('action');
    expect(ask.guides).toEqual({
      inject: ['kb.return'],
      search: { topK: 5, toolId: 'kb.search' },
    });
    expect(ask2).not.toHaveProperty('action');
    expect(ask2.guides).toEqual({
      inject: [],
      search: { toolId: 'kb.search', topK: 3 },
    });
    // 검색 action 이 없으면 toolId 를 비워 둔다. 승인 검증(search-without-tool)이 알린다.
    expect(ask3.guides).toEqual({ inject: [], search: { topK: 3 } });
    expect(order.action).toEqual({
      toolId: 'orders.get',
      type: 'read',
      params: {},
      idempotencyKey: [],
    });
  });

  it('clemvion 형식의 최상위 키를 함께 쓰면 formatVersion 을 적으라고 알린다', () => {
    expect(
      importErrors([knowledge, file('procedures.yaml', ['procedures: []'])]),
    ).toEqual([
      {
        file: 'procedures.yaml',
        line: 1,
        column: 1,
        path: 'procedures',
        ...definitionErrorText('missing-format-version'),
      },
    ]);
  });

  it('구조 에러의 경로와 위치는 원래 파일의 이름으로 알린다', () => {
    expect(
      importErrors([
        ontology,
        tools,
        file('knowledge.yaml', [
          'knowledge:',
          '  - { id: kb.return, title: 반품 }',
        ]),
        file('models.yaml', [
          'models:',
          '  - id: p.ask',
          '    label: 상품 문의',
          '    knowledge: { inject: [" kb.return"] }',
          '  - id: p.search',
          '    label: 검색',
          '    action: { toolId: kb.search, type: read }',
          '    knowledge: { search: { topK: 0 } }',
        ]),
      ]),
    ).toEqual([
      {
        file: 'models.yaml',
        line: 4,
        column: 27,
        path: 'models[0].knowledge.inject[0]',
        ...definitionErrorText('bad-name', { max: 100 }),
      },
      {
        file: 'models.yaml',
        line: 8,
        column: 34,
        path: 'models[1].knowledge.search.topK',
        ...definitionErrorText('below-minimum', { min: 1 }),
      },
      {
        file: 'knowledge.yaml',
        line: 2,
        column: 5,
        path: 'knowledge[0].body',
        ...definitionErrorText('missing-required'),
      },
    ]);
  });

  it('빈 파일만 가져오면 빈 정의가 된다', () => {
    const result = importOk([file('empty.yaml', ['# 주석만 있다'])]);
    expect(result.format).toBe('agent-demo');
    expect(result.definition).toEqual({
      formatVersion: 1,
      ontology: { classes: [], instances: [], relations: [], edges: [] },
      procedures: [],
      tools: [],
      guides: [],
    });
  });
});

describe('importProcedureBookYaml — YAML 읽기', () => {
  it('문법 오류는 그 위치로 알린다', () => {
    const errors = importErrors([
      file('broken.yaml', ['formatVersion: 1', 'procedures: [', '  { id: p']),
    ]);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatchObject({ file: 'broken.yaml', path: '' });
    expect(errors[0].line).toBeGreaterThanOrEqual(2);
    // YAML 라이브러리가 낸 문구는 번역하지 않고 그대로 싣는다.
    expect(errors[0]).toMatchObject({
      code: 'yaml-syntax',
      params: { detail: expect.stringMatching(/^Flow /) as string },
    });
  });

  it('한 맵 안의 같은 키는 구조 에러다', () => {
    expect(
      importErrors([
        file('dup.yaml', ['formatVersion: 1', 'tools: []', 'tools: []']),
      ]),
    ).toEqual([
      {
        file: 'dup.yaml',
        line: 3,
        column: 1,
        path: '',
        ...definitionErrorText('yaml-duplicate-key'),
      },
    ]);
  });

  it('파일 하나에 문서가 여럿이면 구조 에러다', () => {
    expect(
      importErrors([
        file('multi.yaml', ['formatVersion: 1', '---', 'tools: []']),
      ]),
    ).toEqual([
      expect.objectContaining({
        file: 'multi.yaml',
        ...definitionErrorText('yaml-multiple-documents'),
      }),
    ]);
  });

  it.each([
    ['지역 태그', 'label: !secret 반품', '!secret'],
    [
      'core 스키마 밖의 표준 태그',
      'label: !!binary aGVsbG8=',
      'tag:yaml.org,2002:binary',
    ],
  ])('%s 는 사용자 정의 태그로 보고 받지 않는다', (_kind, line, tag) => {
    const errors = importErrors([
      file('tag.yaml', [
        'formatVersion: 1',
        'procedures:',
        '  - id: p',
        `    ${line}`,
      ]),
    ]);
    expect(errors).toEqual([
      expect.objectContaining({
        file: 'tag.yaml',
        line: 4,
        path: '',
        ...definitionErrorText('yaml-custom-tag', { tag }),
      }),
    ]);
  });

  it('core 스키마의 태그는 받는다', () => {
    const result = importOk([
      file('tag.yaml', [
        'formatVersion: 1',
        'procedures:',
        '  - id: p',
        '    label: !!str 123',
      ]),
    ]);
    expect(result.definition.procedures[0].label).toBe('123');
  });

  function needsWithAliases(count: number): ProcedureBookYamlFile {
    const lines = [
      'formatVersion: 1',
      'procedures:',
      '  - id: p',
      '    label: P',
      '    needs:',
      '      n0: { type: &t { kind: string } }',
    ];
    for (let index = 1; index <= count; index += 1) {
      lines.push(`      n${index}: { type: *t }`);
    }
    return file('alias.yaml', lines);
  }

  it('별칭은 파일 하나에 100개까지 받는다', () => {
    const result = importOk([needsWithAliases(100)]);
    expect(Object.keys(result.definition.procedures[0].needs)).toHaveLength(
      101,
    );
    // 별칭이 가리키던 값도 정규형에서는 각자 다른 객체다.
    const needs = result.definition.procedures[0].needs;
    expect(needs.n1.type).not.toBe(needs.n2.type);
  });

  it('별칭이 100개를 넘으면 101번째 별칭 위치로 알린다', () => {
    expect(importErrors([needsWithAliases(101)])).toEqual([
      {
        file: 'alias.yaml',
        line: 107,
        column: 21,
        path: '',
        ...definitionErrorText('yaml-too-many-aliases', { max: 100 }),
      },
    ]);
  });

  it('별칭을 겹쳐 써도 별칭이 100개 이하면 받는다', () => {
    // yaml 의 기본 별칭 판정은 앵커 t 의 누적 별칭 수(61)를 앵커 m 의 별칭 수(2)에 곱해 막는다. 스펙의 한도는 별칭 수다.
    const lines = [
      'formatVersion: 1',
      'procedures:',
      '  - id: p',
      '    label: P',
      '    needs:',
      '      n0: { type: &t { kind: string } }',
    ];
    for (let index = 1; index <= 60; index += 1) {
      lines.push(`      n${index}: { type: *t }`);
    }
    lines.push(
      '      m0: &m { type: *t, required: false }',
      '      m1: *m',
      '      m2: *m',
    );
    const result = importOk([file('nested.yaml', lines)]);
    const needs = result.definition.procedures[0].needs;
    expect(Object.keys(needs)).toHaveLength(64);
    expect(needs.m2).toEqual({
      type: { kind: 'string' },
      required: false,
      grounding: 'loose',
      acquire: ['ask'],
    });
  });

  it('별칭을 겹쳐 펼친 값이 100만 개를 넘으면 펼친 자리로 알린다', () => {
    // 별칭 70개로 값 1,000만 개 남짓을 만든다. 펼친 값을 끝까지 돌지 않고 한도에서 멈춰야 한다.
    const anchors = [`l0: &l0 [${new Array(10).fill(0).join(', ')}]`];
    for (let level = 1; level <= 6; level += 1) {
      anchors.push(
        `l${level}: &l${level} [${new Array(10).fill(`*l${level - 1}`).join(', ')}]`,
      );
    }
    const errors = importErrors([
      file('bomb.yaml', [
        'formatVersion: 1',
        'procedures:',
        '  - id: p',
        '    label: P',
        '    condition:',
        '      - {',
        ...anchors.map((anchor) => `        ${anchor},`),
        '        }',
        ...new Array(10).fill('      - *l6'),
      ]),
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual(
      expect.objectContaining({
        file: 'bomb.yaml',
        ...definitionErrorText('too-many-values', { max: '1,000,000' }),
      }),
    );
    expect(errors[0].path).toMatch(/^procedures\[0\]\.condition\[\d+\]/);
    expect(errors[0].line).toBeGreaterThan(0);
  });

  it('자기 자신을 가리키는 별칭은 구조 에러다', () => {
    const errors = importErrors([
      file('cycle.yaml', [
        'formatVersion: 1',
        'procedures:',
        '  - id: p',
        '    label: P',
        '    condition: &c { and: [*c] }',
      ]),
    ]);
    expect(errors).toEqual([
      expect.objectContaining({
        file: 'cycle.yaml',
        path: 'procedures[0].condition.and[0]',
        ...definitionErrorText('self-reference'),
      }),
    ]);
  });

  it('병합 키(<<)는 일반 키로 읽혀 표에 없는 키가 된다', () => {
    expect(
      importErrors([
        file('merge.yaml', [
          'formatVersion: 1',
          'procedures:',
          '  - &base { id: p, label: P }',
          '  - <<: *base',
          '    id: q',
        ]),
      ]),
    ).toEqual([
      expect.objectContaining({
        path: 'procedures[1].label',
        ...definitionErrorText('missing-required'),
      }),
      expect.objectContaining({
        path: 'procedures[1].<<',
        ...definitionErrorText('unknown-key'),
      }),
    ]);
  });

  it('최상위가 맵이 아니면 구조 에러다', () => {
    expect(importErrors([file('list.yaml', ['- formatVersion: 1'])])).toEqual([
      {
        file: 'list.yaml',
        line: 1,
        column: 1,
        path: '',
        ...definitionErrorText('yaml-root-not-map'),
      },
    ]);
  });

  it('컬렉션 키는 구조 에러다', () => {
    expect(
      importErrors([file('key.yaml', ['formatVersion: 1', '? [a, b]', ': 1'])]),
    ).toEqual([
      {
        file: 'key.yaml',
        line: 2,
        column: 3,
        path: '',
        ...definitionErrorText('yaml-non-string-key'),
      },
    ]);
  });
});

describe('exportProcedureBookYaml', () => {
  const definition = {
    formatVersion: 1,
    procedures: [
      {
        id: 'p',
        label: '  앞뒤 공백 있는 표시 이름  ',
        semanticCondition: 'true',
        unavailable: '여러 줄\n둘째 줄\n',
        needs: {
          n: {
            type: { kind: 'enum', values: ['yes', 'no', '123', 'null', '~'] },
            default: '$input.x',
            description: `${'긴 설명 '.repeat(40)}끝`,
          },
        },
        condition: { '==': [{ var: 'collected.n' }, '#해시: 콜론'] },
        outputs: { 전체: '' },
      },
    ],
    tools: [
      {
        id: 't',
        type: 'read',
        binding: {
          service: 'http',
          method: 'GET',
          path: '/a/{id}',
          params: { path: { id: '$$literal' }, query: { n: 1.5, flag: false } },
          responseExample: { list: [{ id: 1 }, null], empty: {} },
          output: { 아이디: 'list[0].id' },
        },
      },
      { id: 'kb', type: 'read', returns: 'guides', source: 'knowledge_base' },
    ],
    guides: [
      { id: 'g', title: '제목', body: '첫 줄\n\n  들여쓴 줄\n끝 공백 ' },
    ],
  };

  it('formatVersion 을 붙인 정규형 YAML 하나를 낸다', () => {
    const yaml = exportProcedureBookYaml({ formatVersion: 1 });
    expect(yaml.startsWith('formatVersion: 1\n')).toBe(true);
    expect(parse(yaml)).toEqual({
      formatVersion: 1,
      ontology: { classes: [], instances: [], relations: [], edges: [] },
      procedures: [],
      tools: [],
      guides: [],
    });
  });

  it('다시 가져오면 같은 정규형이 된다', () => {
    const yaml = exportProcedureBookYaml(definition);
    const reimported = importOk([{ name: 'export.yaml', content: yaml }]);
    expect(reimported.format).toBe('clemvion');
    expect(reimported.definition).toEqual(
      importOk([{ name: 'export.yaml', content: yaml }]).definition,
    );
    expect(exportProcedureBookYaml(reimported.definition)).toBe(yaml);
    expect(reimported.definition.procedures[0].label).toBe(
      definition.procedures[0].label,
    );
    expect(reimported.definition.guides[0].body).toBe(
      definition.guides[0].body,
    );
    expect(reimported.definition.tools.map((tool) => tool.source)).toEqual([
      undefined,
      'knowledge_base',
    ]);
    expect(reimported.definition.procedures[0].needs.n.type.values).toEqual([
      'yes',
      'no',
      '123',
      'null',
      '~',
    ]);
  });

  it('긴 문자열을 접지 않는다', () => {
    const yaml = exportProcedureBookYaml(definition);
    const description = definition.procedures[0].needs.n.description;
    expect(yaml).toContain(description);
  });

  it('같은 객체가 여러 번 나와도 앵커 · 별칭을 만들지 않는다', () => {
    const shared = { kind: 'string' };
    const needs = Object.fromEntries(
      Array.from({ length: 150 }, (_, index) => [
        `n${index}`,
        { type: shared },
      ]),
    );
    const yaml = exportProcedureBookYaml({
      formatVersion: 1,
      procedures: [{ id: 'p', label: 'P', needs }],
    });
    expect(yaml).not.toMatch(/[&*]a\d/);
    expect(
      importProcedureBookYaml([{ name: 'x.yaml', content: yaml }]).ok,
    ).toBe(true);
  });

  it('구조가 틀린 정의는 내보내지 않는다', () => {
    let thrown: unknown;
    try {
      exportProcedureBookYaml({ formatVersion: 1, extra: true });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ProcedureBookDefinitionInvalidError);
    const invalid = thrown as ProcedureBookDefinitionInvalidError;
    expect(invalid.code).toBe('PROCEDURE_BOOK_DEFINITION_INVALID');
    expect(invalid.errors.length).toBeGreaterThan(0);
    for (const item of invalid.errors) {
      expect(typeof item.path).toBe('string');
      expect(typeof item.message).toBe('string');
      expect(invalid.message).toContain(item.message);
    }
    expect(invalid.message).toMatch(/^procedure book definition is invalid: /);
  });

  it('에러 메시지는 앞 3건만 싣고 빈 경로는 (root) 로 적는다', () => {
    const error = new ProcedureBookDefinitionInvalidError([
      { path: '', code: 'unknown-key', message: 'm0' },
      { path: 'a', code: 'unknown-key', message: 'm1' },
      { path: 'b', code: 'unknown-key', message: 'm2' },
      { path: 'c', code: 'unknown-key', message: 'm3' },
    ]);
    expect(error.message).toBe(
      'procedure book definition is invalid: (root) m0; a m1; b m2',
    );
    expect(error.errors).toHaveLength(4);
  });
});

describe('agent-demo 데이터 왕복', () => {
  const fixtureDir = join(__dirname, '__fixtures__', 'agent-demo');
  const fixtureFiles = [
    'ontology/domain.yaml',
    'models/cs.yaml',
    'tools/catalog.yaml',
    'knowledge/docs.yaml',
  ].map((name) => ({
    name,
    content: readFileSync(join(fixtureDir, name), 'utf8'),
  }));

  let imported: ProcedureBookDefinition;

  beforeAll(() => {
    const result = importOk(fixtureFiles);
    expect(result.format).toBe('agent-demo');
    imported = result.definition;
  });

  it('절차 · 개념 · 도구 · 안내 문서를 모두 가져온다', () => {
    const source = Object.assign(
      {},
      ...fixtureFiles.map((fixture) => parse(fixture.content) as object),
    ) as {
      models: { id: string }[];
      tools: { id: string }[];
      knowledge: { id: string }[];
      ontology: { classes: { id: string }[]; instances: { id: string }[] };
    };
    expect(imported.procedures.map((procedure) => procedure.id)).toEqual(
      source.models.map((model) => model.id),
    );
    expect(imported.tools.map((tool) => tool.id)).toEqual(
      source.tools.map((tool) => tool.id),
    );
    expect(imported.guides.map((guide) => guide.id)).toEqual(
      source.knowledge.map((doc) => doc.id),
    );
    expect(imported.ontology.classes.map((item) => item.id)).toEqual(
      source.ontology.classes.map((item) => item.id),
    );
    expect(imported.ontology.instances.map((item) => item.id)).toEqual(
      source.ontology.instances.map((item) => item.id),
    );
  });

  it('검색 계약을 부르던 절차는 action 을 빼고 guides.search.toolId 로 옮긴다', () => {
    const ask = imported.procedures.find(
      (procedure) => procedure.id === 'model.product.ask',
    );
    expect(ask?.action).toBeUndefined();
    expect(ask?.guides).toEqual({
      inject: [],
      search: { topK: 3, toolId: 'knowledge.search' },
    });
    // 뺀 action 의 결과를 읽던 필드는 지우지 않는다. 승인 검증이 `terminal-unfillable-field` 로 알린다.
    expect(ask?.outputs).toEqual({ 검색결과: '' });
    expect(ask?.terminal).toEqual({ '!!': { var: 'collected.검색결과' } });
    expect(
      imported.tools.find((tool) => tool.id === 'knowledge.search')?.returns,
    ).toBe('guides');
    expect(
      imported.procedures.filter(
        (procedure) => procedure.action?.toolId === 'knowledge.search',
      ),
    ).toEqual([]);
  });

  it('내보냈다가 다시 가져오면 같은 정의가 된다', () => {
    const yaml = exportProcedureBookYaml(imported);
    const reimported = importOk([{ name: 'book.yaml', content: yaml }]);
    expect(reimported.format).toBe('clemvion');
    expect(reimported.definition).toEqual(imported);
    expect(exportProcedureBookYaml(reimported.definition)).toBe(yaml);
  });
});
