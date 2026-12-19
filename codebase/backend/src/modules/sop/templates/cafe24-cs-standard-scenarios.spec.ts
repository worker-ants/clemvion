import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  compileProcedureBook,
  type ProcedureBookBinding,
  type ProcedureBookTool,
} from '../book';
import { readResponsePath } from '../tool/response-path';
import {
  loadSopGoldenScenarios,
  SOP_GOLDEN_EVAL_DIR,
  sopGoldenTurnSchema,
  type SopGoldenScenario,
} from '../eval/sop-golden-scenario';
import { itemAlreadyClaimed } from '../tool/sop-tool-claim-state';
import { mapToolOutput } from '../tool/field-spec';
import { findProcedureBookTemplate } from './procedure-book-templates';

/**
 * 템플릿 시나리오(`eval/sop/scenarios/template.yaml`)와 그 Cafe24 응답 픽스처(`eval/sop/fixtures/template/cafe24.yaml`)가
 * 템플릿 정의와 맞는지 본다. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「파일 구성」, `CLE-SOP-BOOK-UI` 「템플릿」.
 *
 * 여기서는 대본을 돌리지 않고 다음만 확인한다. 대본의 기대가 지금 runner 에서 나오는지는
 * `cafe24-cs-standard-scenarios-run.spec.ts` 가 가짜 모델로 보고, 실제 모델 평가(`eval:sop --live --scenarios template`)는
 * 사용자가 직접 돌린다. 재생 기록은 없다.
 *
 * - 대본이 골든셋과 같은 형식 검증을 통과하고, 결정 · 거절 · 실패 주입 · 기대가 가리키는 절차 · 개념 · 도구 계약 · 필드가
 *   템플릿에 있는지.
 * - 고객이 말하는 주문번호가 픽스처에 있는지.
 * - 픽스처의 응답이 템플릿 바인딩의 출력 경로 · 출력 종류로 읽히는지(실행기의 `mapToolOutput`).
 */

interface FixtureOrder {
  orderDateOffset: number;
  order: Record<string, unknown>;
  items: Record<string, unknown>[];
  shipments: Record<string, unknown>[];
}

interface Cafe24Fixture {
  mallId: string;
  orders: FixtureOrder[];
  products: Record<string, unknown>[];
}

const fixture = parse(
  readFileSync(
    join(SOP_GOLDEN_EVAL_DIR, 'fixtures', 'template', 'cafe24.yaml'),
    'utf8',
  ),
) as Cafe24Fixture;
const principals = (
  parse(
    readFileSync(
      join(SOP_GOLDEN_EVAL_DIR, 'fixtures', 'principals.yaml'),
      'utf8',
    ),
  ) as { principals: Record<string, { userId: string }> }
).principals;

const template = findProcedureBookTemplate('cafe24-cs-standard')!;
const compiled = compileProcedureBook(template.definition);
const procedures = new Map(compiled.procedures.map((p) => [p.id, p]));
const conceptIds = new Set(compiled.concepts.map((c) => c.id));
const tools = new Map(template.definition.tools.map((t) => [t.id, t]));

function boundTool(id: string): {
  tool: ProcedureBookTool;
  binding: ProcedureBookBinding;
} {
  const tool = tools.get(id);
  if (!tool?.binding) throw new Error(`no bound tool ${id}`);
  return { tool, binding: tool.binding };
}

/** 픽스처 머리말의 규칙대로 주문일을 채운다. 오늘(2026-12-12 KST) 기준 오프셋이다. */
function orderWithDate(entry: FixtureOrder): Record<string, unknown> {
  const day = new Date(Date.UTC(2026, 11, 12 + entry.orderDateOffset));
  const date = day.toISOString().slice(0, 10);
  return { ...entry.order, order_date: `${date}T00:00:00+09:00` };
}

type GoldenTurn = SopGoldenScenario['turns'][number];
type GoldenCase = NonNullable<GoldenTurn['expect']['cases']>[number];

/** 빠진 참조를 `at` 을 앞에 붙여 모은다. */
function refCollector(at: string): {
  missing: string[];
  need: (ok: boolean, what: string) => void;
} {
  const missing: string[] = [];
  const need = (ok: boolean, what: string) => {
    if (!ok) missing.push(`${at} ${what}`);
  };
  return { missing, need };
}

/**
 * 기대 케이스 하나가 가리키는 것 중 템플릿에 없는 것을 돌려준다.
 * @param at 보고 문구 앞에 붙일 위치. `<시나리오 id>#<턴 인덱스>` 형식이다.
 */
function missingRefsOfCase(at: string, c: GoldenCase): string[] {
  const { missing, need } = refCollector(at);
  if (c.concept) need(conceptIds.has(c.concept), `concept ${c.concept}`);
  for (const id of [
    ...(c.path ?? []),
    ...(c.excluded ?? []),
    ...(c.options ?? []),
  ]) {
    need(procedures.has(id), `procedure ${id}`);
  }
  if (c.pendingAction) {
    need(
      tools.has(c.pendingAction.toolContractId),
      `contract ${c.pendingAction.toolContractId}`,
    );
  }
  if (!c.procedure) return missing;
  const procedure = procedures.get(c.procedure);
  need(procedure !== undefined, `procedure ${c.procedure}`);
  if (!procedure) return missing;
  const fields = new Set([
    ...Object.keys(procedure.needs),
    ...Object.keys(procedure.outputs),
  ]);
  for (const field of [...(c.asks ?? []), ...Object.keys(c.collected ?? {})]) {
    need(fields.has(field), `${c.procedure}.${field}`);
  }
  return missing;
}

/**
 * 턴 하나가 가리키는 것 중 템플릿에 없는 것을 돌려준다.
 * @param at 보고 문구 앞에 붙일 위치. `<시나리오 id>#<턴 인덱스>` 형식이다.
 */
function missingRefsOfTurn(at: string, turn: GoldenTurn): string[] {
  const { missing, need } = refCollector(at);
  const decisionCase = turn.decision?.case;
  if (decisionCase) {
    need(conceptIds.has(decisionCase), `decision ${decisionCase}`);
  }
  for (const id of turn.expect.declined ?? []) {
    need(procedures.has(id), `declined ${id}`);
  }
  for (const failure of turn.failures ?? []) {
    need(tools.has(failure.tool), `failure ${failure.tool}`);
  }
  for (const c of turn.expect.cases ?? []) {
    missing.push(...missingRefsOfCase(at, c));
  }
  return missing;
}

describe('template scenarios (eval/sop/scenarios/template.yaml)', () => {
  const scenarios: SopGoldenScenario[] = loadSopGoldenScenarios(
    join(SOP_GOLDEN_EVAL_DIR, 'scenarios', 'template.yaml'),
  );

  it('parses with the golden scenario schema and has unique ids', () => {
    expect(scenarios.length).toBeGreaterThan(0);
    const ids = scenarios.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^tpl-/);
  });

  it('only points at procedures, concepts, contracts and fields of the template', () => {
    const missing = scenarios.flatMap((scenario) =>
      scenario.turns.flatMap((turn, index) =>
        missingRefsOfTurn(`${scenario.id}#${index}`, turn),
      ),
    );
    expect(missing).toEqual([]);
  });

  it('reports every reference the template does not have', () => {
    const known = compiled.procedures[0].id;
    const turn = sopGoldenTurnSchema.parse({
      decision: { case: 'no-decision-concept', decision: 'confirm' },
      failures: [{ tool: 'no.failure', kind: 'transient', message: 'x' }],
      expect: {
        declined: ['no-declined'],
        cases: [
          {
            concept: 'no-concept',
            path: ['no-path'],
            excluded: ['no-excluded'],
            options: ['no-option'],
            pendingAction: { toolContractId: 'no.contract' },
            procedure: known,
            asks: ['no-ask'],
            collected: { 'no-collected': { value: 'x' } },
          },
          { procedure: 'no-procedure', asks: ['ignored'] },
        ],
      },
    });
    expect(missingRefsOfTurn('s#0', turn)).toEqual([
      's#0 decision no-decision-concept',
      's#0 declined no-declined',
      's#0 failure no.failure',
      's#0 concept no-concept',
      's#0 procedure no-path',
      's#0 procedure no-excluded',
      's#0 procedure no-option',
      's#0 contract no.contract',
      `s#0 ${known}.no-ask`,
      `s#0 ${known}.no-collected`,
      's#0 procedure no-procedure',
    ]);
  });

  it('only mentions order numbers that the fixture has', () => {
    const known = new Set(fixture.orders.map((o) => String(o.order.order_id)));
    const mentioned = scenarios.flatMap((s) =>
      s.turns.flatMap((t) => t.user?.match(/\d{8}-\d{7}/g) ?? []),
    );
    expect(mentioned.length).toBeGreaterThan(0);
    expect(mentioned.filter((id) => !known.has(id))).toEqual([]);
  });

  it('runs every scenario as a principal of principals.yaml', () => {
    for (const scenario of scenarios) {
      expect(principals[scenario.principal]).toBeDefined();
    }
  });
});

describe('template Cafe24 fixture (eval/sop/fixtures/template/cafe24.yaml)', () => {
  const userIds = new Set(Object.values(principals).map((p) => p.userId));

  it('gives every order to a golden principal and leaves jung without orders', () => {
    for (const entry of fixture.orders) {
      expect(userIds).toContain(entry.order.member_id);
    }
    expect(
      fixture.orders.some((o) => o.order.member_id === principals.jung.userId),
    ).toBe(false);
  });

  it.each(fixture.orders.map((o) => [String(o.order.order_id), o] as const))(
    'order %s reads through orders.get, orders.listItems and orders.track',
    (_id, entry) => {
      const order = orderWithDate(entry);
      const get = boundTool('orders.get');
      const read = mapToolOutput(get.tool, get.binding, { order });
      expect(read).toMatchObject({ ok: true });
      expect(readResponsePath({ order }, get.binding.owner!.path!)).toEqual({
        found: true,
        value: entry.order.member_id,
      });

      const items = boundTool('orders.listItems');
      const rows = mapToolOutput(items.tool, items.binding, {
        items: entry.items,
      });
      expect(rows).toMatchObject({ ok: true, droppedRows: 0 });

      const track = boundTool('orders.track');
      expect(
        mapToolOutput(track.tool, track.binding, {
          shipments: entry.shipments,
        }),
      ).toMatchObject({ ok: true });
    },
  );

  it("reads each principal's order list through orders.listByCustomer", () => {
    const list = boundTool('orders.listByCustomer');
    for (const userId of userIds) {
      const orders = fixture.orders
        .filter((o) => o.order.member_id === userId)
        .map(orderWithDate);
      expect(mapToolOutput(list.tool, list.binding, { orders })).toMatchObject({
        ok: true,
        droppedRows: 0,
      });
    }
  });

  it('reads every product through products.get', () => {
    const product = boundTool('products.get');
    for (const row of fixture.products) {
      expect(
        mapToolOutput(product.tool, product.binding, { product: row }),
      ).toMatchObject({ ok: true });
    }
  });

  it.each([
    ['orders.cancel', 'cancellationrequests'],
    ['orders.createReturn', 'returnrequests'],
    ['orders.createExchange', 'exchangerequests'],
  ])('%s reads the order number from the %s response', (id, key) => {
    const claim = boundTool(id);
    const body = {
      [key]: [
        {
          order_id: '20261201-0000011',
          items: [{ order_item_code: '20261201-0000011-01', quantity: 1 }],
        },
      ],
    };
    expect(mapToolOutput(claim.tool, claim.binding, body)).toMatchObject({
      ok: true,
      output: { 주문번호: '20261201-0000011' },
    });
  });

  it('marks exactly one item as already in a claim, as the claim state check reads it', () => {
    const claimed = fixture.orders.flatMap((o) =>
      o.items.filter((item) => itemAlreadyClaimed(item)),
    );
    expect(claimed.map((item) => item.order_item_code)).toEqual([
      '20261201-0000032-01',
    ]);
  });
});
