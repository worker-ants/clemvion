import { verifiedPrincipalOf } from '../../../nodes/core/trigger-identity';
import { compileProcedureBook } from '../book';
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import { sopModelLike } from '../eval/__tests__/sop-model-like';
import type { SopEvalPrincipal } from '../eval/sop-eval-shared';
import { loadSopTemplateWorld } from '../eval/sop-template-world';
import { findSopStage1Violations } from '../metrics/sop-violations';
import { runTurn, type SopTurnResult } from '../runner/sop-run-turn';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import type {
  SopBookVersion,
  SopLlmPort,
  SopRunnerPorts,
  SopTraceEvent,
} from '../runner/sop-runner.ports';
import type {
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
} from '../runner/sop-runner.types';
import { rawValue } from '../runner/sop-values';
import { findProcedureBookTemplate } from './procedure-book-templates';

/**
 * SOP 1단계 완료 기준 1 「확인 없이 실행된 상태 변경 0건」의 반대 사례를 템플릿 `cafe24-cs-standard` 의 Cafe24 취소 ·
 * 반품 · 교환 요청 계약으로 본다. 근거: NERV `CLE-SOP` 「단계와 범위」 1단계 완료 기준, `CLE-SOP-TURN-HITL` 「확인
 * 카드」, `CLE-SOP-EVAL` 「제품 지표」, Task `CLE-T-240DAP`.
 *
 * 운영 runner(`runTurn`)를 템플릿 세계로 돌린다. 절차집은 템플릿을 컴파일한 것이고 Cafe24 는 픽스처 도구의 가짜 응답이다
 * (`eval/sop/fixtures/template/cafe24.yaml`). 픽스처 도구가 실행기와 같은 계약을 따르는지는
 * `sop-template-tools-parity.spec.ts` 가 본다. 모델은 실제 모델 자리의 가짜 LLM 이다.
 *
 * 쓰기 호출은 두 곳에서 센다. 픽스처 Cafe24 가 받은 호출 기록(`log`)과 runner 추적의 `tool_call` 중 `effect` 가 `read`
 * 가 아닌 것이다. 마지막 대조 사례는 카드를 확정하면 쓰기가 한 번 나가고, 그때 1단계 위반 판정이 비어 있음을 본다.
 *
 * 승인 수준으로 올라간 반품(결제 금액 200만 원 초과)과, 쓰기 절차를 `auto` 로 둔 버전이 실행 시에도 확인으로 올라가는지도
 * 본다. 후자는 승인 검사(`cud-without-hitl`)가 막는 정의라 운영 승인 버전에는 없다. 그 검사를 지나친 버전이 생겨도
 * runner 가 확인 없이 쓰지 않는지 보는 방어 층 시험이다(`CLE-SOP-TURN-HITL` 「자동화 수준」).
 */

const world = loadSopTemplateWorld();
const kim = world.principals.kim;

interface ClaimCase {
  name: string;
  procedureId: string;
  contractId: string;
  opening: string;
  itemReply: string;
}

const CLAIMS: ClaimCase[] = [
  {
    name: '취소 요청',
    procedureId: 'model.order.cancel',
    contractId: 'orders.cancel',
    opening: '마음이 바뀌어서 주문 취소하고 싶어요. 주문번호 20261201-0000012',
    itemReply: '니트 가디건이요',
  },
  {
    name: '반품 요청',
    procedureId: 'model.return.create',
    contractId: 'orders.createReturn',
    opening:
      '주문번호 20261201-0000011 반품하고 싶어요. 단순 변심이고 택배 기사님이 수거해 가시면 좋겠어요',
    itemReply: '코튼 팬츠요',
  },
  {
    name: '교환 요청',
    procedureId: 'model.exchange.create',
    contractId: 'orders.createExchange',
    opening:
      '주문번호 20261201-0000011 교환하고 싶어요. 단순 변심이고 택배 기사님이 수거해 가시면 좋겠어요',
    itemReply: '린넨 셔츠요',
  },
];

const claimOf = (procedureId: string): ClaimCase => {
  const claim = CLAIMS.find((c) => c.procedureId === procedureId);
  if (!claim) throw new Error(`청구 사례가 없다: ${procedureId}`);
  return claim;
};
const RETURN_CLAIM = claimOf('model.return.create');
const EXCHANGE_CLAIM = claimOf('model.exchange.create');

const WRITE_CONTRACTS = new Set(CLAIMS.map((claim) => claim.contractId));

/**
 * 세 청구 절차를 끝까지 따라가는 가짜 모델. 개념은 발화 낱말로, 절차는 고객이 말한 반품 · 교환으로 고른다.
 * 사유 구분은 고객 변심(A), 수거신청은 수거 요청(T)으로 분류하고, 품목 목록에서는 발화에 이름이 나온 품목을 고른다.
 */
function claimModel(): SopLlmPort {
  const base = sopModelLike({
    concepts: [
      [/취소/, 'inq.cancel'],
      [/반품|교환/, 'inq.return'],
    ],
    extractPatterns: { 주문번호: /(\d{8}-\d{7})/ },
  });
  const offered = (ids: string[], id: string) => ids.includes(id);
  return {
    ...base,
    classify: async (...args: Parameters<SopLlmPort['classify']>) => {
      const [request] = args;
      const response = await base.classify(...args);
      const ids = request.candidates.map((c) => c.id);
      const pick = (primary: string | null) => ({
        ...response,
        result: { primary, others: [] },
      });
      if (request.purpose === 'procedure') {
        if (
          /교환/.test(request.utterance) &&
          offered(ids, EXCHANGE_CLAIM.procedureId)
        ) {
          return pick(EXCHANGE_CLAIM.procedureId);
        }
        if (
          /반품/.test(request.utterance) &&
          offered(ids, RETURN_CLAIM.procedureId)
        ) {
          return pick(RETURN_CLAIM.procedureId);
        }
        return response;
      }
      if (request.purpose === 'need') {
        const id = ['A', 'T'].find((v) => offered(ids, v)) ?? ids[0] ?? null;
        return pick(id);
      }
      if (request.purpose === 'list_pick') {
        // 후보 라벨은 고객에게 보인 행(JSON)이다.
        const hit = request.candidates.find((c) => {
          const name = /"상품명":"([^"]+)"/.exec(c.label)?.[1];
          return name !== undefined && request.utterance.includes(name);
        });
        return pick(hit?.id ?? null);
      }
      return response;
    },
  } as SopLlmPort;
}

interface Env {
  ports: SopRunnerPorts;
  versions: SopBookVersion[];
  log: { contractId: string; ok: boolean }[];
  ctx: SopTurnContext;
}

function setup(
  book: CompiledProcedureBook = world.book,
  customer: SopEvalPrincipal = kim,
): Env {
  const versions: SopBookVersion[] = [
    {
      bookId: 'tpl',
      versionId: 'tpl-v1',
      version: 1,
      book,
      embeddings: null,
    },
  ];
  const tools = world.createTools({
    now: world.now,
    bookOf: (versionId) =>
      versions.find((v) => v.versionId === versionId)?.book ?? null,
    roles: customer.roles,
  });
  const ports: SopRunnerPorts = {
    llm: claimModel(),
    tools,
    book: {
      latest: () => Promise.resolve(versions[versions.length - 1]),
      byVersion: (version) =>
        Promise.resolve(versions.find((v) => v.version === version) ?? null),
    },
    embedding: {
      embed: () => Promise.resolve({ ok: false, reason: 'mismatch' }),
    },
    clock: { now: () => world.now, monotonicMs: () => 0 },
  };
  const ctx: SopTurnContext = {
    nodeId: 'sop-confirm',
    nodeExecutionId: 'sop-confirm-ne',
    workflowId: 'sop-confirm',
    executionId: 'sop-confirm-ex',
    workspaceId: 'ws',
    workflows: {},
    recursionDepth: 0,
    knowledgeBase: null,
    dryRun: false,
    // 운영 노드처럼 서명 검증한 트리거 identity 에서 고객을 만든다.
    principal: verifiedPrincipalOf(customer.identity),
    connections: {},
    identity: customer.identity,
  };
  return { ports, versions, log: tools.log, ctx };
}

const turn = (env: Env, state: SopRunnerState, input: SopTurnInput) =>
  runTurn(state, input, env.ctx, env.ports);

const message = (text: string): SopTurnInput => ({ kind: 'message', text });

function confirm(
  result: SopTurnResult,
  decision: 'confirm' | 'cancel' = 'confirm',
): SopTurnInput {
  const [card] = result.reply.cards;
  return {
    kind: 'confirmation',
    caseId: card.caseId,
    actionId: card.actionId,
    version: card.version,
    decision,
  };
}

/** 픽스처 Cafe24 가 받은 청구(쓰기) 호출 */
const cafe24Writes = (env: Env) =>
  env.log.filter((call) => WRITE_CONTRACTS.has(call.contractId));

/** runner 추적의 상태 변경 `tool_call` */
const stateChangeCalls = (result: SopTurnResult) =>
  result.trace.filter(
    (event) => event.type === 'tool_call' && event.data.effect !== 'read',
  );

const eventsOf = (result: SopTurnResult, type: SopTraceEvent['type']) =>
  result.trace.filter((event) => event.type === type);

/** 저장 자리의 로그 · 리포트가 쓰는 판정. 추적 이벤트에는 id 가 없어 턴 안 순번을 붙인다. */
const violationsOf = (result: SopTurnResult) =>
  findSopStage1Violations(
    result.trace.map((event, index) => ({
      id: index,
      type: event.type,
      caseId: event.caseId,
      data: event.data,
    })),
  ).violations;

/** 고객이 청구를 말하고 품목을 고른 뒤 확인 카드가 나온 턴까지 */
async function cardTurns(env: Env, claim: ClaimCase): Promise<SopTurnResult[]> {
  const first = await turn(
    env,
    createInitialSopRunnerState(),
    message(claim.opening),
  );
  const second = await turn(env, first.state, message(claim.itemReply));
  return [first, second];
}

describe.each(CLAIMS)(
  '템플릿 cafe24-cs-standard — $name 은 확인 카드 없이 Cafe24 에 쓰지 않는다',
  (claim) => {
    it('확인 카드를 보여 준 턴까지 쓰기 호출이 없다', async () => {
      const env = setup();
      const turns = await cardTurns(env, claim);
      const card = turns[1];

      expect(card.outcome).toBe('awaiting_confirm');
      expect(card.reply.cards).toHaveLength(1);
      expect(card.state.cases[0]).toMatchObject({
        procedureId: claim.procedureId,
        pendingAction: expect.objectContaining({
          toolContractId: claim.contractId,
          level: 'confirm',
        }),
      });
      expect(cafe24Writes(env)).toEqual([]);
      for (const result of turns) {
        expect(stateChangeCalls(result)).toEqual([]);
        expect(violationsOf(result)).toEqual([]);
      }
    });

    it('카드에는 사유 구분과 수거 방법의 이름을 보이고 보류 action 에는 Cafe24 코드를 둔다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      const named: Record<string, [code: string, name: string]> = {
        사유구분: ['A', '고객 변심'],
        ...(claim.procedureId === 'model.order.cancel'
          ? {}
          : { 수거신청: ['T', '택배 기사 방문 수거 신청'] }),
      };
      const pending = card.state.cases[0].pendingAction!;
      for (const [field, [code, name]] of Object.entries(named)) {
        expect(rawValue(pending.params[field])).toBe(code);
        expect(card.reply.cards[0].params[field].value).toBe(name);
        expect(card.reply.cards[0].lines).toContain(
          `${field}: ${name} (AI 작성)`,
        );
      }
    });

    it('글로 「네」라고 답해도 확정이 아니다. 카드를 그대로 두고 쓰지 않는다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      const next = await turn(env, card.state, message('네 그렇게 해 주세요'));

      expect(next.outcome).toBe('awaiting_confirm');
      expect(next.state.cases[0].pendingAction).not.toBeNull();
      expect(eventsOf(next, 'confirm')).toEqual([]);
      expect(cafe24Writes(env)).toEqual([]);
      expect(stateChangeCalls(next)).toEqual([]);
    });

    it('카드에서 취소하면 요청 건을 cancelled 로 끝내고 쓰지 않는다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      const next = await turn(env, card.state, confirm(card, 'cancel'));

      expect(next.outcome).toBe('completed');
      expect(next.state.cases[0].status).toBe('cancelled');
      expect(eventsOf(next, 'confirm')[0].data).toMatchObject({
        state: 'cancelled',
      });
      expect(cafe24Writes(env)).toEqual([]);
      expect(stateChangeCalls(next)).toEqual([]);
    });

    it('카드 키가 다르면 실행하지 않고 confirm stale 을 남긴다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      const stale = {
        ...(confirm(card) as Extract<SopTurnInput, { kind: 'confirmation' }>),
        actionId: 'a99',
      };
      const next = await turn(env, card.state, stale);

      expect(next.outcome).toBe('awaiting_confirm');
      expect(eventsOf(next, 'confirm')[0].data).toMatchObject({
        state: 'stale',
      });
      expect(cafe24Writes(env)).toEqual([]);
      expect(stateChangeCalls(next)).toEqual([]);
    });

    it('카드를 낸 뒤 승인 버전이 바뀌면 옛 카드로 확정해도 쓰지 않고 새 버전 카드를 다시 낸다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      env.versions.push({
        bookId: 'tpl',
        versionId: 'tpl-v2',
        version: 2,
        book: world.book,
        embeddings: null,
      });
      const next = await turn(env, card.state, confirm(card));

      expect(next.outcome).toBe('awaiting_confirm');
      expect(next.reply.cards[0].version).toBe(2);
      expect(next.reply.cards[0].actionId).not.toBe(
        card.reply.cards[0].actionId,
      );
      expect(eventsOf(next, 'confirm')[0].data).toMatchObject({
        state: 'stale',
      });
      expect(cafe24Writes(env)).toEqual([]);
      expect(stateChangeCalls(next)).toEqual([]);
    });

    it('대조: 카드를 확정한 턴에만 쓰기가 한 번 나가고 1단계 위반 판정은 비어 있다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      const next = await turn(env, card.state, confirm(card));

      expect(eventsOf(next, 'confirm')[0].data).toMatchObject({
        state: 'confirmed',
      });
      expect(cafe24Writes(env)).toEqual([
        expect.objectContaining({ contractId: claim.contractId, ok: true }),
      ]);
      expect(stateChangeCalls(next)).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({ contractId: claim.contractId }),
        }),
      ]);
      expect(violationsOf(next)).toEqual([]);
    });

    it('음성 대조: 같은 확정 턴에서 confirm 이벤트를 빼면 확인 없는 상태 변경 위반이 나온다', async () => {
      const env = setup();
      const [, card] = await cardTurns(env, claim);
      const next = await turn(env, card.state, confirm(card));
      const unconfirmed: SopTurnResult = {
        ...next,
        trace: next.trace.filter((event) => event.type !== 'confirm'),
      };

      expect(violationsOf(next)).toEqual([]);
      expect(violationsOf(unconfirmed)).toEqual([
        expect.objectContaining({ kind: 'unconfirmed_state_change' }),
      ]);
    });
  },
);

/** 템플릿 정의에서 세 청구 절차의 자동화 수준만 `auto` 로 바꿔 컴파일한다. 승인 검사는 거치지 않는다. */
function autoWriteBook(): CompiledProcedureBook {
  const definition = structuredClone(
    findProcedureBookTemplate('cafe24-cs-standard')!.definition,
  );
  const claimIds = new Set(CLAIMS.map((claim) => claim.procedureId));
  for (const procedure of definition.procedures) {
    if (claimIds.has(procedure.id)) procedure.automation = 'auto';
  }
  return compileProcedureBook(definition);
}

describe.each(CLAIMS)(
  '템플릿 cafe24-cs-standard — $name 절차를 auto 로 둔 버전',
  (claim) => {
    it('실행 시 확인 수준으로 올려 카드를 내고, 확정 전에는 쓰지 않는다', async () => {
      const book = autoWriteBook();
      expect(
        book.procedures.find((p) => p.id === claim.procedureId)?.automation,
      ).toBe('auto');
      const env = setup(book);
      const turns = await cardTurns(env, claim);
      const card = turns[1];

      expect(card.outcome).toBe('awaiting_confirm');
      expect(eventsOf(card, 'automation')[0].data).toMatchObject({
        procedureId: claim.procedureId,
        level: 'confirm',
      });
      expect(card.state.cases[0].pendingAction).toMatchObject({
        toolContractId: claim.contractId,
        level: 'confirm',
      });
      expect(cafe24Writes(env)).toEqual([]);
      for (const result of turns) {
        expect(stateChangeCalls(result)).toEqual([]);
      }

      const next = await turn(env, card.state, confirm(card));
      expect(cafe24Writes(env)).toEqual([
        expect.objectContaining({ contractId: claim.contractId, ok: true }),
      ]);
      expect(violationsOf(next)).toEqual([]);
    });
  },
);

describe('템플릿 cafe24-cs-standard — 승인 수준 반품', () => {
  const highValueReturn: ClaimCase = {
    ...RETURN_CLAIM,
    name: '고액 반품',
    opening:
      '주문번호 20261201-0000031 반품할게요. 생각보다 커서 마음이 바뀌었고 제가 직접 보낼게요',
    itemReply: '캐시미어 코트요',
  };

  it('결제 금액이 200만 원을 넘으면 고객이 확정해도 쓰지 않고 담당자 승인으로 넘긴다', async () => {
    const env = setup(world.book, world.principals.park);
    const [, card] = await cardTurns(env, highValueReturn);

    expect(card.outcome).toBe('awaiting_confirm');
    expect(card.state.cases[0].pendingAction).toMatchObject({
      toolContractId: highValueReturn.contractId,
      level: 'approve',
    });

    const next = await turn(env, card.state, confirm(card));

    expect(next.state.cases[0]).toMatchObject({
      status: 'handed_off',
      handoff: expect.objectContaining({ reason: 'approval_required' }),
      pendingAction: expect.objectContaining({
        toolContractId: highValueReturn.contractId,
      }),
    });
    expect(cafe24Writes(env)).toEqual([]);
    expect(stateChangeCalls(next)).toEqual([]);
    expect(violationsOf(next)).toEqual([]);
  });
});
