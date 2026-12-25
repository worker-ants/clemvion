import { compileProcedureBook } from '../book';
import { automationStage } from '../runner/sop-action';
import { acquireNeeds } from '../runner/sop-acquire';
import { replyPrompts } from '../runner/sop-reply';
import { resolveSopRunnerLimits } from '../runner/sop-runner-limits';
import type {
  SopClassifyRequest,
  SopComposeRequest,
} from '../runner/sop-runner.ports';
import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from '../runner/sop-runner-state';
import type { SopCase, SopRunnerState } from '../runner/sop-runner.types';
import { SopTraceRecorder } from '../runner/sop-trace';
import { SopTurnRuntime } from '../runner/sop-turn-runtime';
import {
  fakePorts,
  type FakePorts,
  testContext,
  toolOk,
} from '../runner/__tests__/sop-fakes';
import { findProcedureBookTemplate } from './procedure-book-templates';

/**
 * 템플릿 `cafe24-cs-standard` 의 취소 · 반품 · 교환 요청 절차가 품목코드(주문 품목 계약의 내부용 행 필드)를 고객에게
 * 묻지 않고 품목 목록에서 고르는지, 확인 카드에 품목코드 대신 고른 품목을 보이는지 본다. 근거: NERV
 * `CLE-SOP-BOOK-UI` 「템플릿 · 계약과 operation」, `CLE-SOP-TURN-VALID` 「함께 묻기」, `CLE-SOP-TURN-HITL-CARD`
 * 「고른 행 표시」, Task `CLE-T-CBCKNT` · `CLE-T-SKZ5C5`.
 *
 * 같은 절차의 사유 작성 단계가 분류한 사유 구분을 재료로 받는지도 본다. 근거: NERV `CLE-SOP-BOOK-SCHEMA`
 * 「필요한 값」의 `compose.from`, Task `CLE-T-MYGAXW`.
 */

const template = findProcedureBookTemplate('cafe24-cs-standard')!;
const book = compileProcedureBook(template.definition);

const ORDER_ID = '20261201-0000012';
const ROWS = [
  {
    품목코드: `${ORDER_ID}-01`,
    상품명: '니트 가디건',
    옵션: '아이보리',
    수량: 1,
    주문상태: '배송준비중',
  },
  {
    품목코드: `${ORDER_ID}-02`,
    상품명: '울 양말',
    옵션: '블랙',
    수량: 2,
    주문상태: '배송준비중',
  },
];

/** 울 양말 행에서 내부용 필드(품목코드)를 뺀 행. 고객이 본 목록의 그 행이다. */
const SOCKS_SHOWN = {
  상품명: '울 양말',
  옵션: '블랙',
  수량: 2,
  주문상태: '배송준비중',
};

const CLAIM_PROCEDURES = [
  'model.order.cancel',
  'model.return.create',
  'model.exchange.create',
];

function setup(): FakePorts {
  const ports = fakePorts(book);
  ports.tools.handlers['orders.listItems'] = () => toolOk({ rows: ROWS });
  ports.llm.classifyBy.list_pick = (request) => {
    const hit = request.candidates.find(
      (candidate) =>
        request.utterance.includes('양말') && candidate.label.includes('양말'),
    );
    return { primary: hit?.id ?? null, others: [] };
  };
  return ports;
}

function claimCase(procedureId: string): SopCase {
  return {
    id: 'c1',
    concept: 'inq.cancel',
    dependsOn: null,
    origin: { turn: 1, text: '주문 요청이요' },
    procedureId,
    completedProcedureId: null,
    requested: null,
    stated: null,
    values: { 주문번호: { value: ORDER_ID, source: 'api' } },
    path: [{ procedureId, kind: 'entry', turn: 1 }],
    status: 'active',
    counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 0 },
    asking: null,
    pendingChoice: null,
    pendingAction: null,
    actions: [],
    handoff: null,
  };
}

async function runtime(
  ports: FakePorts,
  state: SopRunnerState,
  turnIndex: number,
): Promise<SopTurnRuntime> {
  const ctx = testContext();
  const version = (await ports.book.latest())!;
  return new SopTurnRuntime(
    state,
    version,
    ctx,
    ports,
    resolveSopRunnerLimits(ctx.limits),
    new SopTraceRecorder(ctx, turnIndex, ports.clock, ports.trace),
    turnIndex,
  );
}

function stateWith(item: SopCase): SopRunnerState {
  const state = createInitialSopRunnerState();
  state.cases.push(item);
  return state;
}

function listPickLabels(ports: FakePorts): string[] {
  return ports.llm
    .callsOf('classify', 'list_pick')
    .flatMap((call) =>
      (call.request as SopClassifyRequest).candidates.map((c) => c.label),
    );
}

describe.each(CLAIM_PROCEDURES)(
  '템플릿 cafe24-cs-standard — %s 의 품목코드',
  (procedureId) => {
    it('고객이 상품을 말하면 품목 목록에서 골라 내부용 값으로 받는다', async () => {
      const ports = setup();
      const rt = await runtime(ports, stateWith(claimCase(procedureId)), 1);
      const item = rt.state.cases[0];
      const needs = rt.procedure(procedureId)!.needs;

      const result = await acquireNeeds(rt, item, needs, {
        messages: [{ text: '울 양말을 요청할게요' }],
        allowAsk: true,
        only: ['품목코드'],
      });

      expect(result).toEqual({ kind: 'filled' });
      expect(item.values['품목코드']).toEqual({
        value: `${ORDER_ID}-02`,
        source: 'api',
        readFromResponse: true,
        internal: true,
        pickedRow: SOCKS_SHOWN,
      });
      expect(item.counters.reasks).toEqual({});
      expect(listPickLabels(ports).join('\n')).not.toContain(`${ORDER_ID}-0`);
    });

    it('상품을 말하지 않았으면 목록을 보여 주고, 다음 턴에 그 목록에서 고른다', async () => {
      const ports = setup();
      const first = await runtime(ports, stateWith(claimCase(procedureId)), 1);
      const needs = first.procedure(procedureId)!.needs;
      const asked = await acquireNeeds(first, first.state.cases[0], needs, {
        messages: [{ text: '요청하고 싶어요' }],
        allowAsk: true,
        only: ['품목코드'],
      });

      expect(asked.kind).toBe('asking');
      const offered = first.state.cases[0].asking?.needs[0].offered;
      expect(offered).toHaveLength(2);
      expect(JSON.stringify(offered)).not.toContain('품목코드');
      expect(JSON.stringify(offered)).not.toContain(`${ORDER_ID}-0`);

      const saved = readSopRunnerState(
        JSON.parse(JSON.stringify(serializeSopRunnerState(first.state))),
      )!;
      const second = await runtime(ports, saved, 2);
      const item = second.state.cases[0];
      const picked = await acquireNeeds(second, item, needs, {
        messages: [{ text: '울 양말이요' }],
        allowAsk: true,
        only: ['품목코드'],
      });

      expect(picked).toEqual({ kind: 'filled' });
      expect(item.values['품목코드']).toEqual({
        value: `${ORDER_ID}-02`,
        source: 'api',
        readFromResponse: true,
        internal: true,
        pickedRow: SOCKS_SHOWN,
      });
      // 처음 목록을 보여 준 한 번만 셌다. 고객에게 품목코드를 다시 묻지 않는다.
      expect(item.counters.reasks).toEqual({ 품목코드: 1 });
      expect(item.asking).toBeNull();
      expect(listPickLabels(ports).join('\n')).not.toContain(`${ORDER_ID}-0`);
    });

    it('확인 카드에는 품목코드 대신 고른 품목을 보이고, 실행할 품목코드는 보류 action 에 남긴다', async () => {
      const ports = setup();
      const claim = claimCase(procedureId);
      // 절차 조건(배송 전 · 주문 14일 이내)을 맞춘다.
      claim.values['배송상태'] = { value: 'F', source: 'api' };
      claim.values['주문일'] = { value: '2026-12-01', source: 'api' };
      const rt = await runtime(ports, stateWith(claim), 1);
      const item = rt.state.cases[0];
      const procedure = rt.procedure(procedureId)!;
      await acquireNeeds(rt, item, procedure.needs, {
        messages: [{ text: '울 양말을 요청할게요' }],
        allowAsk: true,
        only: ['품목코드'],
      });

      expect(await automationStage(rt, item, procedure)).toBe('blocked');
      const [card] = replyPrompts(rt).cards;
      expect(card.params['품목코드']).toEqual({
        value: '울 양말 · 블랙 · 2 · 배송준비중',
        source: 'api',
        label: '품목코드',
        aiGenerated: false,
        needsReview: false,
      });
      expect(card.lines).toContain('품목코드: 울 양말 · 블랙 · 2 · 배송준비중');
      expect(JSON.stringify(card)).not.toContain(`${ORDER_ID}-0`);
      expect(item.pendingAction?.params['품목코드']).toMatchObject({
        value: `${ORDER_ID}-02`,
        internal: true,
      });

      const [summary] = ports.llm.callsOf('compose', 'card_summary');
      expect(
        (summary.request as SopComposeRequest).materials['values'],
      ).toMatchObject({ 품목코드: { value: SOCKS_SHOWN } });
      expect(
        JSON.stringify(ports.llm.calls.map((call) => call.request)),
      ).not.toContain(`${ORDER_ID}-0`);
    });
  },
);

/** 청구 절차마다 사유 구분(분류) 값과 그 값을 재료로 쓰는 사유(작성) 값의 이름 */
const REASON_NEEDS: Record<string, { kind: string; text: string }> = {
  'model.order.cancel': { kind: '취소사유구분', text: '취소사유' },
  'model.return.create': { kind: '반품사유구분', text: '반품사유' },
  'model.exchange.create': { kind: '교환사유구분', text: '교환사유' },
};

describe.each(CLAIM_PROCEDURES)(
  '템플릿 cafe24-cs-standard — %s 의 사유 작성',
  (procedureId) => {
    it('분류한 사유 구분이 사유 작성 단계의 재료(compose.from 의 collected.<사유구분>)로 들어간다', async () => {
      const { kind, text } = REASON_NEEDS[procedureId];
      const ports = setup();
      ports.llm.classifyBy.need = () => ({ primary: 'A', others: [] });
      const rt = await runtime(ports, stateWith(claimCase(procedureId)), 1);
      const item = rt.state.cases[0];

      const result = await acquireNeeds(
        rt,
        item,
        rt.procedure(procedureId)!.needs,
        {
          messages: [{ text: '마음이 바뀌었어요' }],
          allowAsk: true,
          only: [kind, text],
        },
      );

      expect(result).toEqual({ kind: 'filled' });
      expect(item.values[kind]).toMatchObject({
        value: 'A',
        source: 'user-classified',
      });
      expect(item.values[text]).toMatchObject({ source: 'llm-composed' });
      const [needText] = ports.llm.callsOf('compose', 'need_text');
      const materials = (needText.request as SopComposeRequest).materials;
      expect(materials['need']).toBe(text);
      expect(materials['from']).toEqual({ [kind]: '고객 변심' });
    });
  },
);
