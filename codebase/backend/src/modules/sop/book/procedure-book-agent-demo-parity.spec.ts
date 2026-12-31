import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { convertAgentDemoBundle } from './agent-demo-format';
import { checkProcedureBookDefinition } from './procedure-book-check';
import { compileProcedureBook } from './procedure-book-compile';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';
import { importProcedureBookYaml } from './procedure-book-yaml';

/**
 * agent-demo 데이터를 clemvion 이 컴파일 · 검사한 결과가 agent-demo builder 결과와 같은지 본다.
 * 기대값 `__fixtures__/agent-demo/expected/builder-result.json` 은 agent-demo `SnapshotBuilder.preview()` 의
 * 출력이다. 만드는 방법은 `__fixtures__/agent-demo/README.md` 에 있다.
 *
 * 스펙이 일부러 agent-demo 와 다르게 정한 곳은 기대값을 바꾸지 않고 테스트 안에서 그 이유와 함께 맞춘다.
 */

interface BuilderIssue {
  severity: 'error' | 'warning';
  code: string;
  target: string;
  message: string;
  path?: string;
}

interface BuilderResult {
  issues: BuilderIssue[];
  models: ({ id: string; inheritedFrom: string[] } & Record<string, unknown>)[];
  entryModelIds: string[];
  adjacency: Record<string, { name: string; to: string }[]>;
}

const fixtureDir = join(__dirname, '__fixtures__', 'agent-demo');
const fixtureNames = [
  'ontology/domain.yaml',
  'models/cs.yaml',
  'tools/catalog.yaml',
  'knowledge/docs.yaml',
];

function loadFixtures() {
  const files = fixtureNames.map((name) => ({
    name,
    content: readFileSync(join(fixtureDir, name), 'utf8'),
  }));
  const imported = importProcedureBookYaml(files);
  if (!imported.ok) {
    throw new Error(
      `agent-demo 픽스처를 가져오지 못했습니다: ${JSON.stringify(imported.errors)}`,
    );
  }
  const bundle = Object.assign(
    {},
    ...files.map((file) => parse(file.content) as object),
  ) as Record<string, unknown>;
  const builder = JSON.parse(
    readFileSync(join(fixtureDir, 'expected', 'builder-result.json'), 'utf8'),
  ) as BuilderResult;
  return { definition: imported.definition, bundle, builder };
}

type Procedures = ProcedureBookDefinition['procedures'];

/**
 * 조회 단계의 `select: false` · `params: {}` 를 뗀다. agent-demo 스키마는 이 둘을 기본값으로 채우지만 clemvion 정의
 * 형식의 조회 단계에는 기본값이 없다(`CLE-SOP-BOOK-SCHEMA` 「필요한 값」). 뜻은 같으므로 양쪽에 똑같이 적용해 견준다.
 */
function withoutStepDefaults<T extends Procedures[number]>(procedure: T): T {
  const needs = Object.fromEntries(
    Object.entries(procedure.needs).map(([name, need]) => [
      name,
      {
        ...need,
        acquire: need.acquire.map((step) => {
          if (typeof step === 'string') return step;
          const { select, params, ...rest } = step;
          return {
            ...rest,
            ...(select === false ? {} : { select }),
            ...(params === undefined || Object.keys(params).length === 0
              ? {}
              : { params }),
          };
        }),
      },
    ]),
  );
  return { ...procedure, needs };
}

/**
 * builder 가 컴파일한 모델을 clemvion 정규형 절차로 바꾼다. 가져오기와 같은 이름 대응(`convertAgentDemoBundle`)과
 * 정규화(기본값 채우기)를 거친다. `inheritedFrom` 은 정의 형식에 없는 컴파일 결과 필드라 떼었다가 다시 붙인다.
 */
function builderModelsAsProcedures(
  builder: BuilderResult,
  bundle: Record<string, unknown>,
) {
  const models = builder.models.map(
    ({ inheritedFrom: _drop, ...model }) => model,
  );
  const { definition } = convertAgentDemoBundle({ ...bundle, models });
  const normalized = normalizeProcedureBookDefinition(definition);
  if (!normalized.ok) {
    throw new Error(
      `builder 결과를 정규화하지 못했습니다: ${JSON.stringify(normalized.errors)}`,
    );
  }
  return normalized.definition.procedures.map((procedure, index) =>
    withoutStepDefaults({
      ...procedure,
      inheritedFrom: builder.models[index].inheritedFrom,
    }),
  );
}

describe('agent-demo builder 결과와 같은 컴파일', () => {
  let definition: ProcedureBookDefinition;
  let bundle: Record<string, unknown>;
  let builder: BuilderResult;

  beforeAll(() => {
    ({ definition, bundle, builder } = loadFixtures());
  });

  it('상속을 푼 절차가 builder 모델과 같다', () => {
    const compiled = compileProcedureBook(definition);
    expect(compiled.procedures.map(withoutStepDefaults)).toEqual(
      builderModelsAsProcedures(builder, bundle),
    );
  });

  it('시작 절차 목록이 builder 의 entryModelIds 와 같다', () => {
    expect(compileProcedureBook(definition).entryProcedureIds).toEqual(
      builder.entryModelIds,
    );
  });

  it('개념 체계 인접 목록이 builder 의 adjacency 와 같다', () => {
    expect(compileProcedureBook(definition).adjacency).toEqual(
      builder.adjacency,
    );
  });

  it('개념 목록은 anchorable 클래스의 인스턴스 뒤에 「해당 없음」이 붙는다 (REQ-SOPBOOK-011)', () => {
    // agent-demo 는 「해당 없음」을 runner 상수로 두고 스냅샷에 넣지 않았다. clemvion 은 컴파일 결과에 넣는다.
    const { concepts } = compileProcedureBook(definition);
    const anchorable = new Set(
      definition.ontology.classes
        .filter((item) => item.anchorable)
        .map((item) => item.id),
    );
    expect(concepts.map((concept) => concept.id)).toEqual([
      ...definition.ontology.instances
        .filter((instance) => anchorable.has(instance.classId))
        .map((instance) => instance.id),
      'NONE',
    ]);
    expect(concepts.at(-1)).toEqual({
      id: 'NONE',
      label: '해당 없음',
      guides: [],
      system: true,
    });
  });
});

describe('agent-demo builder 결과와 같은 정의 검사', () => {
  it('발견이 builder 발견과 같다. 바꾼 코드 이름과 clemvion 에만 있는 검사만 다르다', () => {
    const { definition, builder } = loadFixtures();
    const result = checkProcedureBookDefinition(definition);

    // 「agent-demo 와 다른 점」 표: anchor-* 는 concept-* 로 부른다.
    const renamed: Record<string, string> = {
      'anchor-to-non-entry': 'concept-to-non-entry',
    };
    const fromBuilder = builder.issues.map((issue) => ({
      severity: issue.severity,
      code: renamed[issue.code] ?? issue.code,
      target: issue.target,
      ...(issue.path === undefined ? {} : { path: issue.path }),
    }));
    // `terminal-unfillable-field` 는 clemvion 에만 있다. 가져오기가 검색 action 을 빼서 그 결과를 읽던 종료 조건이 남는다.
    // `unknown-role` 도 clemvion 에만 있다(「agent-demo 와 다른 점」). agent-demo 데이터의 `approver` · `admin` 은
    // 도구 실행기 역할 표(`customer` · `agent`)에 없어 어떤 고객과도 맞지 않는다. 계약 다음 안내 문서 순서다.
    const clemvionOnly = [
      {
        severity: 'warning',
        code: 'terminal-unfillable-field',
        target: 'model.product.ask',
        path: 'terminal',
      },
      {
        severity: 'warning',
        code: 'unknown-role',
        target: 'accounts.unlock',
        path: 'requiredRoles',
      },
      {
        severity: 'warning',
        code: 'unknown-role',
        target: 'accounts.updateInfo',
        path: 'requiredRoles',
      },
      {
        severity: 'warning',
        code: 'unknown-role',
        target: 'kb.internal-escalation',
        path: 'acl.roles',
      },
    ];
    expect(
      result.issues.map(({ severity, code, target, path }) => ({
        severity,
        code,
        target,
        ...(path === undefined ? {} : { path }),
      })),
    ).toEqual([...fromBuilder, ...clemvionOnly]);
    expect(result).toMatchObject({ ok: true, errorCount: 0, warningCount: 6 });
  });

  // 작성 재료 예약어 `conversation` 이 같은 이름의 값을 가리지 않는다(CLE-T-JGYZER). 위 전체 비교도 막지만 의도를 따로 적는다.
  it('작성 재료의 conversation 항목이 같은 이름의 값을 가리지 않는다', () => {
    const { definition } = loadFixtures();
    expect(
      checkProcedureBookDefinition(definition).issues.filter(
        (issue) => issue.code === 'compose-conversation-shadows-need',
      ),
    ).toEqual([]);
  });
});
