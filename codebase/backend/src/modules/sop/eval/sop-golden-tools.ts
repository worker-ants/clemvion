/**
 * SOP 골든셋 픽스처 도구. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」.
 *
 * [SOP 도구 실행기](CLE-SOP-TOOL)의 입력 · 결과 형식을 그대로 따르고, 외부 API 대신 시나리오마다 새로 만든 픽스처 행을
 * 읽고 바꾼다. 검사 순서는 실행기와 같다(계약 찾기 → 쓰기의 action 키 → principal · 역할 → 입력 규격 → 호출).
 * 연산 처리기는 agent-demo `MockToolBackend`(커밋 2bf41b0)를 옮겼다. 바꾼 점은 아래와 같다.
 *
 * - 남의 주문이나 없는 주문은 실행기의 소유권 실패처럼 `SOP_TOOL_NOT_FOUND` 로 돌려준다(agent-demo 는 업무 실패였다).
 * - 업무 거절은 `SOP_TOOL_REJECTED`, 주입한 일시 실패는 `SOP_TOOL_UNAVAILABLE` 이다(「변환 규칙」).
 * - 결과는 계약 출력 규격에 있는 필드만 담는다. 목록 계약은 실행기처럼 `rows` 에 담는다.
 * - 안내 문서 검색은 운영 승인 경로의 문서 글(`guideEmbeddingText`)을 agent-demo 의 결정적 가짜 임베딩으로 견준다.
 */
import { guideEmbeddingText } from '../book/procedure-book-approval-inputs';
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import type { ProcedureBookTool } from '../book';
import { checkToolInput, referenceFieldNames } from '../tool/field-spec';
import {
  canSeeGuide,
  rankGuides,
  readGuideSearchInput,
  truncateQuery,
} from '../tool/sop-guide-search';
import { sopToolFailure, type SopToolCode } from '../tool/sop-tool-codes';
import { actionKeyString } from '../tool/sop-tool-keys';
import { effectivePrincipal } from '../tool/sop-tool-owner';
import type {
  SopPrincipal,
  SopToolCall,
  SopToolCallRecord,
  SopToolFailure,
  SopToolOwner,
  SopToolResult,
} from '../tool/sop-tool.types';
import type { SopToolPort } from '../runner/sop-runner.ports';
import type {
  SopGoldenCustomer,
  SopGoldenData,
  SopGoldenOrder,
} from './sop-golden-world';

/** 대본 `failures` 한 줄. 그 도구의 다음 호출 `times` 번을 실패시킨다. */
export interface SopGoldenInjectedFailure {
  tool: string;
  kind: 'transient' | 'business';
  message: string;
  times: number;
}

/** 대본 `failures` 를 도구마다 쌓아 두는 차례. 골든셋 · 템플릿 픽스처 도구가 함께 쓴다. */
export class SopInjectedFailureQueue {
  private readonly queues = new Map<string, SopGoldenInjectedFailure[]>();

  /** 같은 도구에 여러 번 넣으면 넣은 순서대로 쓴다. */
  inject(failure: SopGoldenInjectedFailure): void {
    const queue = this.queues.get(failure.tool) ?? [];
    for (let i = 0; i < failure.times; i++) queue.push(failure);
    this.queues.set(failure.tool, queue);
  }

  /** 그 도구의 다음 실패. 없으면 `null` 이다. 주입 종류는 「변환 규칙」대로 실행기 실패 코드로 바꾼다. */
  next(toolId: string): SopToolFailure | null {
    const injected = this.queues.get(toolId)?.shift();
    if (!injected) return null;
    return sopToolFailure(
      injected.kind === 'transient'
        ? 'SOP_TOOL_UNAVAILABLE'
        : 'SOP_TOOL_REJECTED',
    );
  }
}

/**
 * 픽스처 안내 문서 검색. 운영 승인 경로의 문서 글(`guideEmbeddingText`)을 결정적 가짜 임베딩으로 견준다.
 * 안내 문서 `acl.roles` 는 principal 의 픽스처 역할로 본다.
 */
export function searchFixtureGuides(
  args: SopToolCall['args'],
  book: CompiledProcedureBook,
  roles: readonly string[],
):
  | { ok: true; output: Record<string, unknown>; replayed: boolean }
  | SopToolFailure {
  const input = readGuideSearchInput(args);
  if (input === null) return sopToolFailure('SOP_TOOL_INVALID_INPUT');
  const candidates = book.guides
    .map((guide, order) => ({
      guide,
      order,
      vector: sopGoldenFakeEmbedding(guideEmbeddingText(guide)),
    }))
    .filter((candidate) => canSeeGuide(candidate.guide, roles));
  const rows = rankGuides(
    candidates,
    sopGoldenFakeEmbedding(truncateQuery(input.query)),
    input.topK,
  );
  return { ok: true, output: { rows }, replayed: false };
}

/** 처리기 안에서 던지는 실패. 호출 경계에서 실행기 실패 결과로 바뀐다. */
class FixtureFailure extends Error {
  constructor(
    readonly code: SopToolCode,
    message: string,
  ) {
    super(message);
  }
}

const notFound = (): FixtureFailure =>
  new FixtureFailure('SOP_TOOL_NOT_FOUND', '해당 주문을 찾을 수 없습니다');
const rejected = (message: string): FixtureFailure =>
  new FixtureFailure('SOP_TOOL_REJECTED', message);

type Handler = (
  input: Record<string, unknown>,
  principal: SopPrincipal | null,
) => Record<string, unknown> | Record<string, unknown>[];

/** 도구 호출 기록. 판정에는 쓰지 않고 테스트와 리포트가 읽는다. */
export interface SopGoldenToolCallLog {
  contractId: string;
  input: Record<string, unknown>;
  ok: boolean;
  code?: string;
}

/** 결정적 가짜 임베딩. agent-demo `FakeEmbedding`(64차원, 문자 unigram · bigram 해시)과 같은 벡터를 낸다. */
export function sopGoldenFakeEmbedding(
  text: string,
  dimensions = 64,
): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const s = text.toLowerCase().replace(/\s+/g, ' ');
  for (let i = 0; i < s.length; i++) {
    const uni = s.slice(i, i + 1);
    const bi = s.slice(i, i + 2);
    vector[fnv1a(uni) % dimensions] += 0.5;
    if (bi.length === 2) vector[fnv1a(bi) % dimensions] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vector.map((x) => x / norm);
}

function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * 시나리오 하나의 픽스처 도구. 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다.
 *
 * @param bookOf 승인 버전 id → 절차집. 모르는 버전이면 `null`
 * @param roles 시나리오 principal 의 픽스처 역할(`principals.yaml`). 운영 실행기의 역할 표 자리를 대신한다
 */
export class SopGoldenTools implements SopToolPort {
  readonly log: SopGoldenToolCallLog[] = [];
  private readonly failures = new SopInjectedFailureQueue();
  private readonly ledger = new Map<string, Record<string, unknown>>();
  private readonly handlers = new Map<string, Handler>();
  private seq = 0;

  constructor(
    private readonly data: SopGoldenData,
    private readonly bookOf: (
      versionId: string,
    ) => CompiledProcedureBook | null,
    private readonly roles: readonly string[],
  ) {
    this.registerHandlers();
  }

  /** 대본 `failures` 를 넣는다. 같은 도구에 여러 번 넣으면 넣은 순서대로 쓴다. */
  inject(failure: SopGoldenInjectedFailure): void {
    this.failures.inject(failure);
  }

  /**
   * principal 에 붙는 픽스처 역할(CLE-SOP-EVAL-GOLDEN 「픽스처 역할」). runner 의 절차 진입 확인과
   * 이 도구의 `requiredRoles` · 안내 문서 `acl.roles` 확인이 함께 쓴다. principal 이 없으면 역할도 없다.
   */
  principalRoles(principal: SopPrincipal | null): readonly string[] {
    return effectivePrincipal(principal) ? this.roles : [];
  }

  /** 처리기가 있는 계약 id. 테스트가 픽스처 절차집의 계약과 견준다. */
  implemented(): string[] {
    return [...this.handlers.keys()];
  }

  call(call: SopToolCall): Promise<SopToolResult> {
    return Promise.resolve(this.run(call));
  }

  private run(call: SopToolCall): SopToolResult {
    const owner: SopToolOwner = { required: false, method: null, result: null };
    const calls: SopToolCallRecord[] = [];
    let effect: SopToolResult['effect'] = 'read';
    const finish = (
      body:
        | { ok: true; output: Record<string, unknown>; replayed: boolean }
        | SopToolFailure,
      input: Record<string, unknown> = {},
    ): SopToolResult => {
      this.log.push({
        contractId: call.contractId,
        input,
        ok: body.ok,
        ...(body.ok ? {} : { code: body.code }),
      });
      const common = {
        effect,
        owner,
        dryRun: call.dryRun,
        durationMs: 0,
        calls,
      };
      return body.ok
        ? { ...body, droppedRows: 0, ...common }
        : { ...body, ...common };
    };

    const book = this.bookOf(call.bookVersionId);
    const tool = book?.tools.find((t) => t.id === call.contractId);
    if (!book || !tool)
      return finish(sopToolFailure('SOP_TOOL_CONTRACT_NOT_FOUND'));
    effect = tool.type;
    if (tool.type !== 'read' && !call.actionKey) {
      return finish(sopToolFailure('SOP_TOOL_CALL_INVALID'));
    }

    const principal = effectivePrincipal(call.principal);
    owner.required = tool.access === 'owner';
    owner.method =
      tool.binding?.owner?.check !== undefined
        ? 'check'
        : tool.binding?.owner?.path !== undefined
          ? 'path'
          : null;
    if (tool.access === 'owner' && principal === null) {
      owner.result = 'no_principal';
      return finish(sopToolFailure('SOP_TOOL_NOT_FOUND'));
    }
    if (tool.requiredRoles.length > 0) {
      const roles = this.principalRoles(principal);
      if (!tool.requiredRoles.some((role) => roles.includes(role))) {
        return finish(sopToolFailure('SOP_TOOL_ROLE_DENIED'));
      }
    }

    if (tool.returns === 'guides') {
      return finish(
        searchFixtureGuides(call.args, book, this.principalRoles(principal)),
      );
    }

    const checked = checkToolInput(
      tool,
      call.args,
      referenceFieldNames(book.ontology),
    );
    if (!checked.ok) return finish(sopToolFailure('SOP_TOOL_INVALID_INPUT'));
    const input = checked.input;

    const key = call.actionKey ? actionKeyString(call.actionKey) : null;
    if (key !== null && this.ledger.has(key)) {
      return finish(
        { ok: true, output: this.ledger.get(key)!, replayed: true },
        input,
      );
    }

    const record = (
      outcome: SopToolCallRecord['outcome'],
      code?: string,
    ): void => {
      calls.push({
        purpose: 'main',
        contractId: tool.id,
        service: tool.binding?.service ?? 'http',
        operation:
          tool.binding?.service === 'http'
            ? `${tool.binding.method} ${tool.binding.path}`
            : (tool.binding?.operation ?? tool.id),
        outcome,
        ...(code !== undefined ? { code } : {}),
        durationMs: 0,
      });
    };

    const injected = this.failures.next(tool.id);
    if (injected) {
      record('failed', injected.code);
      return finish(injected, input);
    }

    const handler = this.handlers.get(tool.id);
    if (!handler) {
      throw new Error(`픽스처 도구에 처리기가 없습니다: ${tool.id}`);
    }
    let raw: ReturnType<Handler>;
    try {
      raw = handler(input, principal);
    } catch (err) {
      if (!(err instanceof FixtureFailure)) throw err;
      if (err.code === 'SOP_TOOL_NOT_FOUND' && owner.required) {
        owner.result = 'mismatched';
      }
      const failure = sopToolFailure(err.code);
      record('failed', failure.code);
      return finish(failure, input);
    }
    // 목록은 행이 하나 이상일 때만 소유권이 맞았다고 본다(CLE-SOP-TOOL-OWNER 「목록의 소유권」).
    if (owner.required && !(Array.isArray(raw) && raw.length === 0)) {
      owner.result = 'matched';
    }
    record('response');
    const output = mapOutput(tool, raw);
    if (key !== null) this.ledger.set(key, output);
    return finish({ ok: true, output, replayed: false }, input);
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${String(this.seq).padStart(4, '0')}`;
  }

  /** principal 의 회원 행. principal 의 회원 ID 가 픽스처 고객 id 다. */
  private self(principal: SopPrincipal | null): SopGoldenCustomer {
    const row = this.data.customers.find((c) => c.id === principal?.userId);
    if (!row)
      throw new FixtureFailure('SOP_TOOL_NOT_FOUND', '계정을 찾을 수 없습니다');
    return row;
  }

  /** 소유권 판정. 없는 주문과 남의 주문을 구분하지 않는다. */
  private ownedOrder(
    orderNo: unknown,
    principal: SopPrincipal | null,
  ): SopGoldenOrder {
    const row = this.data.orders.find((o) => o.주문번호 === String(orderNo));
    if (!row || principal === null || row.customerId !== principal.userId) {
      throw notFound();
    }
    return row;
  }

  private registerHandlers(): void {
    const on = (id: string, handler: Handler): void => {
      this.handlers.set(id, handler);
    };

    on('orders.get', (p, pr) => ({ ...this.ownedOrder(p['주문번호'], pr) }));

    on('orders.listByCustomer', (_p, pr) =>
      this.data.orders
        .filter((o) => o.customerId === pr?.userId)
        .map((o) => ({
          id: o.주문번호,
          주문번호: o.주문번호,
          상품: o.상품,
          구매일: o.구매일,
          결제수단: o.결제수단,
          상태: o.상태,
        })),
    );

    on('orders.createReturn', (p, pr) => {
      const order = this.ownedOrder(p['orderId'], pr);
      // agent-demo 처리기의 상태 값을 그대로 둔다. 대본 기대가 이 동작으로 만들어졌다.
      if (order.상태 === 'returned') throw rejected('이미 반품된 주문입니다');
      order.상태 = 'returned';
      return { id: this.nextId('RT') };
    });

    on('orders.createExchange', (p, pr) => {
      this.ownedOrder(p['orderId'], pr);
      return { id: this.nextId('EX') };
    });

    on('service.createRepair', (p, pr) => {
      this.ownedOrder(p['orderId'], pr);
      return { id: this.nextId('AS') };
    });

    on('logistics.schedulePickup', (p, pr) => {
      this.ownedOrder(p['orderId'], pr);
      return { id: this.nextId('PU'), 날짜: p['date'] ?? '2026-09-12' };
    });

    on('orders.track', (p, pr) => {
      const o = this.ownedOrder(p['주문번호'], pr);
      return {
        주문번호: o.주문번호,
        상태: o.상태,
        운송장: o.운송장 ?? '',
        배송지: o.배송지 ?? '',
      };
    });

    on('orders.changeAddress', (p, pr) => {
      const o = this.ownedOrder(p['orderId'], pr);
      if (!['결제완료', '배송준비'].includes(o.상태)) {
        throw rejected('배송이 시작되어 배송지를 바꿀 수 없습니다');
      }
      o.배송지 = textOf(p['address'], '');
      return { id: this.nextId('AD'), 배송지: o.배송지 };
    });

    on('orders.cancel', (p, pr) => {
      const o = this.ownedOrder(p['orderId'], pr);
      if (o.상태 === '취소됨') throw rejected('이미 취소된 주문입니다');
      if (!['결제완료', '배송준비', '결제실패'].includes(o.상태)) {
        throw rejected('배송이 시작되어 취소할 수 없습니다');
      }
      o.상태 = '취소됨';
      return { id: this.nextId('CN'), 환불예정액: o.금액 ?? 0 };
    });

    on('orders.createPartialReturn', (p, pr) => {
      const o = this.ownedOrder(p['orderId'], pr);
      const want = Number(p['quantity'] ?? 0);
      if (want < 1 || want > (o.수량 ?? 1)) {
        throw rejected(`반품 수량은 1개에서 ${o.수량 ?? 1}개 사이여야 합니다`);
      }
      o.상태 = '반품접수';
      return { id: this.nextId('PR'), 반품수량: want };
    });

    on('refunds.status', (p, pr) => {
      const o = this.ownedOrder(p['주문번호'], pr);
      if (!['반품접수', '취소됨'].includes(o.상태)) {
        throw rejected('환불 진행 중인 건이 아닙니다');
      }
      return { 단계: '환불 처리 중', 예상완료일: '영업일 기준 3~5일' };
    });

    on('service.trackRepair', (p, pr) => {
      this.ownedOrder(p['주문번호'], pr);
      return { 단계: '점검 중', 예상완료일: '영업일 기준 5~7일' };
    });

    on('products.get', (p) => {
      const row = this.data.products.find((x) => x.상품 === String(p['상품']));
      if (!row) throw rejected('해당 상품을 찾을 수 없습니다');
      return { ...row };
    });

    on('stock.notify', (p) => {
      const row = this.data.products.find(
        (x) => x.상품 === String(p['product']),
      );
      if (!row) throw rejected('해당 상품을 찾을 수 없습니다');
      if (row.재고 > 0) throw rejected('재고가 있어 알림이 필요하지 않습니다');
      return { id: this.nextId('NT'), 상품: row.상품 };
    });

    on('payments.retry', (p, pr) => {
      const o = this.ownedOrder(p['orderId'], pr);
      if (o.상태 !== '결제실패') throw rejected('결제 실패 상태가 아닙니다');
      o.상태 = '결제완료';
      o.결제수단 = textOf(p['method'], o.결제수단);
      return { id: this.nextId('PY'), 상태: o.상태 };
    });

    on('receipts.issue', (p, pr) => {
      const o = this.ownedOrder(p['orderId'], pr);
      if (o.상태 === '결제실패')
        throw rejected('결제가 끝나지 않아 발급할 수 없습니다');
      return { id: this.nextId('RC'), 종류: textOf(p['form'], '소득공제') };
    });

    on('accounts.get', (_p, pr) => {
      const me = this.self(pr);
      return {
        id: me.id,
        계정상태: me.계정상태 ?? '정상',
        등급: me.등급 ?? '일반',
      };
    });

    // 역할 계약은 실행기의 역할 검사가 먼저 막는다. 처리기는 담당자 역할로 들어온 호출만 받는다.
    on('accounts.unlock', (p) => {
      const row = this.data.customers.find(
        (c) => c.id === String(p['customerId']),
      );
      if (!row) throw rejected('계정을 찾을 수 없습니다');
      if (row.계정상태 !== '잠김') throw rejected('잠긴 계정이 아닙니다');
      row.계정상태 = '정상';
      return { id: this.nextId('UL'), 계정상태: row.계정상태 };
    });

    on('accounts.updateInfo', (p) => {
      const row = this.data.customers.find(
        (c) => c.id === String(p['customerId']),
      );
      if (!row) throw rejected('계정을 찾을 수 없습니다');
      return { id: this.nextId('UI'), 바뀐필드: textOf(p['field'], '') };
    });

    on('coupons.listByCustomer', (_p, pr) =>
      this.data.coupons
        .filter((c) => c.customerId === pr?.userId)
        .map((c) => ({
          id: c.코드,
          코드: c.코드,
          이름: c.이름,
          할인: c.할인,
          만료일: c.만료일,
          상태: c.상태,
        })),
    );

    on('points.get', (_p, pr) => {
      const me = this.self(pr);
      return { 적립금: me.적립금 ?? 0, 등급: me.등급 ?? '일반' };
    });
  }
}

/**
 * 처리기 결과를 계약 출력 규격으로 옮긴다. 규격에 없는 필드는 버리고, 목록 계약은 `rows` 에 담는다. 규격의 필수 필드가
 * 없으면 픽스처 결함이라 던진다.
 */
function mapOutput(
  tool: ProcedureBookTool,
  raw: Record<string, unknown> | Record<string, unknown>[],
): Record<string, unknown> {
  if (tool.rows !== undefined) {
    if (!Array.isArray(raw)) {
      throw new Error(`픽스처 도구 ${tool.id} 는 목록을 돌려줘야 합니다`);
    }
    return { rows: raw.map((row) => pick(tool.id, tool.rows!, row)) };
  }
  if (Array.isArray(raw)) {
    throw new Error(`픽스처 도구 ${tool.id} 는 목록 계약이 아닙니다`);
  }
  return pick(tool.id, tool.output, raw);
}

function pick(
  toolId: string,
  specs: ProcedureBookTool['output'],
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(specs)) {
    const value = raw[field];
    if (value === undefined || value === null) {
      if (spec.optional) continue;
      throw new Error(`픽스처 도구 ${toolId} 결과에 ${field} 가 없습니다`);
    }
    out[field] = value;
  }
  return out;
}

/** 입력 규격 검사를 지난 글자 · 숫자 값. 값이 없으면 기본값이다. */
function textOf(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return fallback;
}
