import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { checkProcedureBook } from '../book/procedure-book-check';
import type { ProcedureBookDefinition } from '../book/procedure-book-definition.schema';
import { importProcedureBookYaml } from '../book/procedure-book-yaml';

/**
 * `codebase/backend/eval/sop/` 픽스처가 NERV `CLE-SOP-EVAL-GOLDEN` 「파일 구성」 · 「대본 형식」 · 「변환 규칙」을
 * 지키는지 본다. 픽스처를 만든 방법과 출처는 `codebase/backend/eval/sop/README.md` 에 있다.
 * 대본을 재생해 판정하는 일은 골든셋 재생 하네스가 한다.
 */

const evalDir = join(__dirname, '..', '..', '..', '..', 'eval', 'sop');
const agentDemoBookDir = join(
  __dirname,
  '..',
  'book',
  '__fixtures__',
  'agent-demo',
);

function readYaml(path: string): unknown {
  return parse(readFileSync(join(evalDir, path), 'utf8'));
}

interface Scenario {
  id: string;
  description?: string;
  principal: string;
  adapted?: { reason?: unknown };
  turns: Record<string, unknown>[];
}

const scenarios = (
  readYaml('scenarios/golden.yaml') as { scenarios: Scenario[] }
).scenarios;
const principals = (
  readYaml('fixtures/principals.yaml') as {
    principals: Record<string, Record<string, unknown>>;
  }
).principals;
const customers = (
  readYaml('fixtures/customers.yaml') as { customers: { id: string }[] }
).customers;

function importGoldenBook(): ProcedureBookDefinition {
  const result = importProcedureBookYaml(
    ['fixtures/book.yaml', 'fixtures/knowledge.yaml'].map((name) => ({
      name,
      content: readFileSync(join(evalDir, name), 'utf8'),
    })),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  expect(result.format).toBe('clemvion');
  return result.definition;
}

/** 대본의 모든 키 경로. 변환 표시 · id · 설명 아래는 사람이 쓴 글이라 뺀다. */
function keysOf(value: unknown, path: string[] = []): string[][] {
  if (Array.isArray(value)) return value.flatMap((item) => keysOf(item, path));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) =>
    ['adapted', 'id', 'description'].includes(key)
      ? []
      : [[...path, key], ...keysOf(item, [...path, key])],
  );
}

function valuesAt(value: unknown, key: string): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => valuesAt(item, key));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, item]) => [
    ...(name === key ? [item] : []),
    ...valuesAt(item, key),
  ]);
}

describe('SOP 골든셋 대본', () => {
  it('agent-demo 시나리오 56개를 모두 옮겼고 id 가 겹치지 않는다', () => {
    expect(scenarios).toHaveLength(56);
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(56);
  });

  it('바꾼 시나리오 14개에만 변환 표시와 이유가 있다', () => {
    const adapted = scenarios.filter((s) => s.adapted !== undefined);
    expect(adapted.map((s) => s.id).sort()).toEqual(
      [
        'agent-changes-member-contact',
        'anchor-none',
        'approve-account-unlock',
        'cancel-rejected-while-shipping',
        'decline-unlock-when-not-locked',
        'demo-3-approve-and-escalate',
        'demo-3b-role-escalates',
        'deny-cancels',
        'high-value-return-approval',
        'human-request',
        'rag-product-question',
        'reject-other-customers-order',
        'role-blocks-unlock',
        'tool-failure-retry-exceeded',
      ].sort(),
    );
    for (const s of adapted) {
      expect(typeof s.adapted?.reason).toBe('string');
      expect((s.adapted?.reason as string).trim().length).toBeGreaterThan(0);
    }
  });

  it('agent-demo 용어 키와 값이 남지 않았다', () => {
    const agentDemoKeys = new Set([
      'threads',
      'thread',
      'anchor',
      'anchorNone',
      'threadCount',
      'model',
      'modelId',
      'escalation',
      'maxActiveThreads',
    ]);
    const leftover = keysOf(scenarios).filter((path) =>
      agentDemoKeys.has(path[path.length - 1]),
    );
    expect(leftover).toEqual([]);

    for (const status of new Set(valuesAt(scenarios, 'status'))) {
      expect([
        'pending',
        'active',
        'asking',
        'awaiting_choice',
        'awaiting_confirm',
        'blocked_on_lock',
        'idle',
        'done',
        'cancelled',
        'handed_off',
      ]).toContain(status);
    }
    for (const turnEnd of new Set(valuesAt(scenarios, 'turnEnd'))) {
      expect([
        'handoff',
        'awaiting_confirm',
        'awaiting_choice',
        'asking',
        'blocked_on_lock',
        'completed',
        'answered',
        'user_ended',
        'max_turns',
        'error',
      ]).toContain(turnEnd);
    }
    // 확인 카드 응답(confirm · cancel)과 선택지 응답(choose). agent-demo 의 deny 는 cancel 로 바꿨다.
    const decisions = valuesAt(scenarios, 'decision').filter(
      (value): value is string => typeof value === 'string',
    );
    expect([...new Set(decisions)].sort()).toEqual([
      'cancel',
      'choose',
      'confirm',
    ]);
    for (const reason of new Set(valuesAt(scenarios, 'handoff'))) {
      expect([
        'customer_request',
        'approval_required',
        'validation_failed',
        'tool_failed',
        'unavailable',
        'limit',
      ]).toContain(reason);
    }
  });

  it('대본의 고객 이름은 모두 principals.yaml 에 있고 고객 id 는 customers.yaml 에 있다', () => {
    const customerIds = new Set(customers.map((c) => c.id));
    for (const s of scenarios) {
      expect(Object.keys(principals)).toContain(s.principal);
    }
    for (const [name, identity] of Object.entries(principals)) {
      expect({ name, ...identity }).toEqual({
        name,
        userId: expect.any(String),
        verified: true,
        method: 'hmac',
        source: null,
        roles: expect.any(Array),
      });
      expect(customerIds).toContain(identity.userId);
    }
  });

  it('픽스처 역할은 agent 만 customer · agent 이고 나머지 고객은 customer 하나다', () => {
    expect(
      Object.fromEntries(
        Object.entries(principals).map(([name, identity]) => [
          name,
          identity.roles,
        ]),
      ),
    ).toEqual({
      kim: ['customer'],
      lee: ['customer'],
      park: ['customer'],
      choi: ['customer'],
      jung: ['customer'],
      agent: ['customer', 'agent'],
    });
  });

  it('대본이 가리키는 개념 · 절차 · 도구 계약은 픽스처 절차집에 있다', () => {
    const book = importGoldenBook();
    const conceptIds = new Set(book.ontology.instances.map((c) => c.id));
    const procedureIds = new Set(book.procedures.map((p) => p.id));
    const toolIds = new Set(book.tools.map((t) => t.id));

    for (const concept of valuesAt(scenarios, 'concept')) {
      expect(conceptIds).toContain(concept);
    }
    const procedureRefs = [
      ...valuesAt(scenarios, 'procedure'),
      ...valuesAt(scenarios, 'procedureId'),
      ...valuesAt(scenarios, 'options').flat(),
      ...valuesAt(scenarios, 'excluded').flat(),
      ...valuesAt(scenarios, 'rejected').flat(),
      ...valuesAt(scenarios, 'path').flat(),
    ].filter((ref) => ref !== null);
    expect(procedureRefs.length).toBeGreaterThan(50);
    for (const procedure of procedureRefs) {
      expect(procedureIds).toContain(procedure);
    }
    for (const toolId of valuesAt(scenarios, 'toolContractId')) {
      expect(toolIds).toContain(toolId);
    }
  });
});

/**
 * agent-demo 도구 계약의 승인자 역할 `approver` 는 픽스처 절차집에서 `agent` 로 바꿨다
 * (CLE-SOP-EVAL-GOLDEN-SCRIPT 「변환 규칙」 역할 행). 안내 문서의 `acl.roles` 는 도구 계약이 아니라서 그대로 둔다.
 */
function withAgentRole(
  definition: ProcedureBookDefinition,
): ProcedureBookDefinition {
  return {
    ...definition,
    tools: definition.tools.map((tool) =>
      tool.requiredRoles === undefined
        ? tool
        : {
            ...tool,
            requiredRoles: tool.requiredRoles.map((role) =>
              role === 'approver' ? 'agent' : role,
            ),
          },
    ),
  };
}

/**
 * agent-demo 의 목록 도구는 배열을 그대로 돌려주어 선택 단계에 경로가 없다. clemvion 목록 계약은 행을
 * `output.rows` 에 싣는다(CLE-SOP-TOOL-STEPS 「행 매핑」). 그래서 픽스처 절차집만 선택 단계에 `path: rows` 를 적었다.
 */
function withRowsPath(
  definition: ProcedureBookDefinition,
): ProcedureBookDefinition {
  return {
    ...definition,
    procedures: definition.procedures.map((procedure) => ({
      ...procedure,
      needs: Object.fromEntries(
        Object.entries(procedure.needs).map(([name, need]) => [
          name,
          {
            ...need,
            acquire: need.acquire.map((step) =>
              typeof step !== 'string' &&
              step.select === true &&
              step.path === undefined
                ? { ...step, path: 'rows' }
                : step,
            ),
          },
        ]),
      ),
    })),
  };
}

/**
 * agent-demo 의 상품 문의 절차는 `knowledge.search` 를 action 으로 불러 결과를 `검색결과` 값으로 받고 이 값으로 절차를
 * 마쳤다. clemvion 가져오기는 그 action 을 `guides.search` 로 옮긴다. 검색 결과는 값으로 남지 않으므로
 * (CLE-SOP-TURN-LLM-REPLY 「안내 문서 검색」) 채워지지 않는 `outputs` 의 `검색결과` 와 이를 읽는 `terminal` 을 이 절차에서만 뺐다.
 */
function withoutSearchOutput(
  definition: ProcedureBookDefinition,
): ProcedureBookDefinition {
  return {
    ...definition,
    procedures: definition.procedures.map((procedure) => {
      if (procedure.id !== 'model.product.ask') return procedure;
      const { terminal: _terminal, ...rest } = procedure;
      const { 검색결과: _searchResult, ...outputs } = procedure.outputs;
      return { ...rest, outputs };
    }),
  };
}

describe('SOP 골든셋 픽스처 절차집', () => {
  it('book.yaml 과 knowledge.yaml 을 함께 가져오면 승인 검증 오류가 없다', () => {
    const book = importGoldenBook();
    const result = checkProcedureBook(book, {
      operations: { describe: () => null },
    });
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual(
      [],
    );
  });

  // 작성 재료 예약어 `conversation` 이 같은 이름의 값을 가리지 않는다(CLE-T-JGYZER).
  it('작성 재료의 conversation 항목이 같은 이름의 값을 가리지 않는다', () => {
    const result = checkProcedureBook(importGoldenBook(), {
      operations: { describe: () => null },
    });
    expect(
      result.issues.filter(
        (issue) => issue.code === 'compose-conversation-shadows-need',
      ),
    ).toEqual([]);
  });

  it('바인딩 · 목록 선택 단계의 행 경로 · 승인자 역할 이름 · 상품 문의의 검색결과와 마침 조건만 빼면 agent-demo 정의를 가져온 것과 같다', () => {
    const book = importGoldenBook();
    const agentDemo = importProcedureBookYaml(
      [
        'ontology/domain.yaml',
        'models/cs.yaml',
        'tools/catalog.yaml',
        'knowledge/docs.yaml',
      ].map((name) => ({
        name,
        content: readFileSync(join(agentDemoBookDir, name), 'utf8'),
      })),
    );
    if (!agentDemo.ok) throw new Error(JSON.stringify(agentDemo.errors));
    expect(agentDemo.format).toBe('agent-demo');

    const withoutBindings: ProcedureBookDefinition = {
      ...book,
      tools: book.tools.map((tool) => {
        const { binding: _binding, ...rest } = tool as typeof tool & {
          binding?: unknown;
        };
        return rest as typeof tool;
      }),
    };
    expect(withoutBindings).toEqual(
      withoutSearchOutput(withAgentRole(withRowsPath(agentDemo.definition))),
    );
    expect(
      book.tools.flatMap((tool) => tool.requiredRoles ?? []),
    ).not.toContain('approver');
    expect(
      book.tools
        .filter((tool) => tool.returns === 'data')
        .every((tool) => (tool as { binding?: unknown }).binding !== undefined),
    ).toBe(true);
  });
});
