/**
 * 템플릿 픽스처 도구(`SopTemplateTools`)가 실행기(`SopToolExecutor`)의 판정 차례를 따라가는지 지키는 패리티 테스트.
 * 픽스처 도구는 실행기의 단계를 다시 구현하므로(`CLE-SOP-EVAL-GOLDEN` 「템플릿 픽스처 도구는 실행기 판정 차례를
 * 복제한다」) 실행기의 차례나 판정이 바뀌면 이 표가 먼저 어긋난다.
 *
 * 같은 호출 표를 두 쪽에 넣어 `ok` · `errorClass` · `code` 와 소유권 · 호출 기록이 같은지 본다. 실행기 쪽은 실제
 * `SopToolExecutor` 이고 의존성만 가짜다. 계약 찾기는 템플릿 승인 절차집을 주고, 실행 층 `run` 은 픽스처 도구와 같은
 * 응답을 돌려주고, operation 메타데이터 · 권한 범위 판정은 실제 `IntegrationOps` 를 쓴다. 호출 기록(ledger) · 통합은
 * 가짜다. 호출 기록 가짜는 실행 키마다 성공한 출력을 기억했다가 다음 시작에서 되돌려 준다. 픽스처 도구가 메모리에서
 * 하는 실행 키 재생과 같은 규칙이라 재생 행(`repeat`)을 두 쪽에 같이 돌릴 수 있다.
 *
 * 표에 넣지 않은 경우:
 * - 실행기 쪽 시한 · 취소 · 호출 기록 충돌(`target_busy` 등) · 연결 없음 · 바인딩 충돌 검사: 픽스처 도구가 하지 않는다
 *   (픽스처 도구 머리말). 실행기 테스트가 본다.
 * - dry-run: 실행기는 실행 층이 모의 응답을 만들고 픽스처 도구는 늘 픽스처 응답이라 결과 꼴이 다르다.
 */
import { Logger } from '@nestjs/common';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { isOpFailure } from '../../../nodes/integration/_ops/integration-ops.types';
import type { Integration } from '../../integrations/entities/integration.entity';
import type { IntegrationsService } from '../../integrations/integrations.service';
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import type { SopGuideSearch } from '../tool/sop-guide-search';
import type { SopKnowledgeSearch } from '../tool/sop-knowledge-search';
import { CLAIM_STATE_CHECK_OPERATION } from '../tool/sop-tool-claim-state';
import type { SopToolContracts } from '../tool/sop-tool-contracts';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import type { SopToolWorkflows } from '../tool/sop-tool-workflows';
import type {
  LedgerStart,
  LedgerStartInput,
  SopToolLedger,
} from '../tool/sop-tool-ledger';
import type {
  SopPrincipal,
  SopToolCall,
  SopToolResult,
} from '../tool/sop-tool.types';
import type { SopTemplateTools } from './sop-template-tools';
import { loadSopTemplateWorld } from './sop-template-world';

const world = loadSopTemplateWorld();
const MALL = world.raw.mallId;
const kim: SopPrincipal = {
  userId: 'cus_kim',
  source: { service: 'cafe24', mallId: MALL },
};
const park: SopPrincipal = {
  userId: 'cus_park',
  source: { service: 'cafe24', mallId: MALL },
};

const actionKey = (pendingActionId: string) => ({
  executionId: 'ex',
  nodeId: 'n',
  caseId: 'c1',
  pendingActionId,
});

function claimArgs(orderId: string, itemCode: string) {
  return {
    주문번호: orderId,
    품목코드: itemCode,
    수량: 1,
    사유구분: 'A',
    사유: '단순 변심',
  };
}

interface Row {
  name: string;
  contractId: string;
  args: Record<string, unknown>;
  principal?: SopPrincipal | null;
  withActionKey?: boolean;
  /** 두 쪽에 같은 변형 절차집을 준다 */
  tweak?: (book: CompiledProcedureBook) => void;
  /** 같은 쪽에 같은 호출을 두 번 넣고 두 번째 결과를 견준다. 실행 키 재생을 본다 */
  repeat?: boolean;
  /** 두 쪽의 클레임 상태 확인(`order_items_list`) 응답 본문을 이 값으로 바꾼다 */
  claimStateBody?: Record<string, unknown>;
  expectFailure?: string;
}

const rows: Row[] = [
  {
    name: '쓰기 계약에 실행 키가 없다(CALL_INVALID)',
    contractId: 'orders.cancel',
    args: claimArgs('20261201-0000012', '20261201-0000012-01'),
    expectFailure: 'SOP_TOOL_CALL_INVALID',
  },
  {
    name: 'principal 이 없다',
    contractId: 'orders.get',
    args: { 주문번호: '20261201-0000011' },
    principal: null,
    expectFailure: 'SOP_TOOL_NOT_FOUND',
  },
  {
    name: '회원 ID 출처가 쇼핑몰과 다르다',
    contractId: 'orders.get',
    args: { 주문번호: '20261201-0000011' },
    principal: {
      userId: 'cus_kim',
      source: { service: 'cafe24', mallId: 'x' },
    },
    expectFailure: 'SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH',
  },
  {
    name: '계약 역할을 만족하지 못한다',
    contractId: 'orders.get',
    args: { 주문번호: '20261201-0000011' },
    tweak: (book) => {
      book.tools.find((t) => t.id === 'orders.get')!.requiredRoles = ['staff'];
    },
    expectFailure: 'SOP_TOOL_ROLE_DENIED',
  },
  {
    name: '남의 주문(owner.path 불일치)',
    contractId: 'orders.get',
    args: { 주문번호: '20261201-0000021' },
    expectFailure: 'SOP_TOOL_NOT_FOUND',
  },
  {
    name: '남의 주문(사전 조회 owner.check 불일치)',
    contractId: 'orders.track',
    args: { 주문번호: '20261201-0000021' },
    expectFailure: 'SOP_TOOL_NOT_FOUND',
  },
  {
    name: '없는 주문(404)',
    contractId: 'orders.get',
    args: { 주문번호: '20261201-9999999' },
    expectFailure: 'SOP_TOOL_NOT_FOUND',
  },
  {
    name: '입력 규격 위반',
    contractId: 'orders.get',
    args: {},
    expectFailure: 'SOP_TOOL_INVALID_INPUT',
  },
  {
    name: '모르는 계약',
    contractId: 'orders.nope',
    args: {},
    expectFailure: 'SOP_TOOL_CONTRACT_NOT_FOUND',
  },
  {
    name: '클레임 상태가 막는다(이미 접수한 품목)',
    contractId: 'orders.createReturn',
    args: {
      ...claimArgs('20261201-0000032', '20261201-0000032-01'),
      수거신청: 'T',
    },
    principal: park,
    withActionKey: true,
    expectFailure: 'SOP_TOOL_ALREADY_APPLIED',
  },
  {
    name: '클레임 상태 확인 응답에 품목 목록이 없다(malformed)',
    contractId: 'orders.cancel',
    args: claimArgs('20261201-0000012', '20261201-0000012-01'),
    withActionKey: true,
    claimStateBody: {},
    expectFailure: 'SOP_TOOL_OUTPUT_MISMATCH',
  },
  {
    name: '주문에 없는 품목은 400 거절',
    contractId: 'orders.cancel',
    args: claimArgs('20261201-0000012', '20261201-0000011-01'),
    withActionKey: true,
    expectFailure: 'SOP_TOOL_REJECTED',
  },
  {
    name: '성공(조회)',
    contractId: 'orders.get',
    args: { 주문번호: '20261201-0000011' },
  },
  {
    name: '성공(목록, 사전 조회 없음)',
    contractId: 'orders.listByCustomer',
    args: { 시작일: '2026-12-01', 종료일: '2026-12-12' },
  },
  {
    name: '성공(사전 조회 뒤 조회)',
    contractId: 'orders.listItems',
    args: { 주문번호: '20261201-0000011' },
  },
  {
    name: '성공(클레임 요청)',
    contractId: 'orders.cancel',
    args: claimArgs('20261201-0000012', '20261201-0000012-01'),
    withActionKey: true,
  },
  {
    // 첫 호출이 클레임 번호를 적으므로 재생하지 않고 다시 보내면 상태 확인이 ALREADY_APPLIED 로 막는다
    name: '같은 실행 키로 다시 부르면 첫 출력을 재생한다',
    contractId: 'orders.cancel',
    args: claimArgs('20261201-0000012', '20261201-0000012-01'),
    withActionKey: true,
    repeat: true,
  },
];

function bookFor(row: Row): CompiledProcedureBook {
  const book = structuredClone(world.book);
  row.tweak?.(book);
  return book;
}

function callOf(row: Row): SopToolCall {
  return {
    workspaceId: 'ws',
    bookVersionId: 'v1',
    contractId: row.contractId,
    args: Object.fromEntries(
      Object.entries(row.args).map(([name, value]) => [
        name,
        { value, source: 'user' as const },
      ]),
    ),
    principal: row.principal === undefined ? kim : row.principal,
    connections: {
      cafe24: { integrationId: 'int-c', fromExpression: false, mallId: MALL },
    },
    workflows: {},
    knowledgeBase: null,
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne',
    executionId: 'e',
    recursionDepth: 0,
    workflowId: 'wf',
    nodeId: 'n',
    ...(row.withActionKey ? { actionKey: actionKey('p1') } : {}),
  };
}

/** 클레임 상태 확인 응답만 `row.claimStateBody` 로 바꾼다. 나머지 operation 은 픽스처 응답 그대로다 */
function overrideClaimState(tools: SopTemplateTools, row: Row): void {
  const body = row.claimStateBody;
  if (body === undefined) return;
  const respond = tools.respond.bind(tools);
  jest
    .spyOn(tools, 'respond')
    .mockImplementation((operation, params) =>
      operation === CLAIM_STATE_CHECK_OPERATION
        ? { kind: 'response' as const, status: 200, body }
        : respond(operation, params),
    );
}

function templateSide(row: Row): SopTemplateTools {
  const book = bookFor(row);
  const tools = world.createTools({
    now: world.now,
    bookOf: () => book,
    roles: ['customer'],
  });
  overrideClaimState(tools, row);
  return tools;
}

/**
 * 실행 키마다 성공한 출력을 기억하는 호출 기록 가짜. 실제 기록처럼 `succeeded` 면 다음 시작에서 재생한다. 그 밖의 상태는
 * 기억하지 않고 늘 새로 시작한다(`already_started` · `target_busy` 는 표 밖이다).
 */
function memoryLedger(): SopToolLedger {
  const keyOf = new Map<string, string>();
  const outputs = new Map<string, Record<string, unknown>>();
  return {
    start: jest.fn((input: LedgerStartInput): Promise<LedgerStart> => {
      const output = outputs.get(input.actionKey);
      if (output !== undefined) {
        return Promise.resolve({ kind: 'replay', output });
      }
      const id = `l-${keyOf.size + 1}`;
      keyOf.set(id, input.actionKey);
      return Promise.resolve({ kind: 'started', id });
    }),
    finish: jest.fn(
      (
        id: string,
        state: string,
        result: { output?: Record<string, unknown> },
      ): Promise<void> => {
        const key = keyOf.get(id);
        if (state === 'succeeded' && key !== undefined) {
          outputs.set(key, result.output ?? {});
        }
        return Promise.resolve();
      },
    ),
  } as unknown as SopToolLedger;
}

/** 실제 실행기. 실행 층 `run` 만 같은 픽스처 응답을 돌려주는 가짜다 */
function executorSide(row: Row): SopToolExecutor {
  const book = bookFor(row);
  const responder = world.createTools({
    now: world.now,
    bookOf: () => book,
    roles: ['customer'],
  });
  overrideClaimState(responder, row);
  const integration = {
    id: 'int-c',
    name: 'Mall',
    serviceType: 'cafe24',
    status: 'connected',
  } as unknown as Integration;
  const realOps = new IntegrationOps();
  const ops = {
    run: jest.fn(
      async (
        target: { operationId: string; params: Record<string, unknown> },
        _ctx: unknown,
        acquire: () => Promise<unknown>,
      ) => {
        const got = await acquire();
        if (isOpFailure(got)) return got;
        const answer = responder.respond(target.operationId, target.params);
        return answer.kind === 'response'
          ? { ...answer, meta: {}, durationMs: 1 }
          : answer;
      },
    ),
    describe: realOps.describe.bind(realOps),
    scopeStatus: realOps.scopeStatus.bind(realOps),
  };
  return new SopToolExecutor(
    { find: jest.fn().mockResolvedValue(book) } as unknown as SopToolContracts,
    ops as unknown as IntegrationOps,
    {
      getForExecution: jest.fn().mockResolvedValue(integration),
    } as unknown as IntegrationsService,
    memoryLedger(),
    { search: jest.fn() } as unknown as SopGuideSearch,
    { search: jest.fn() } as unknown as SopKnowledgeSearch,
    { check: jest.fn() } as unknown as SopToolWorkflows,
  );
}

/** 두 쪽이 같아야 하는 부분만 뽑는다. 시간 · 호출 기록 id 는 제외한다 */
function parityView(result: SopToolResult) {
  return {
    ok: result.ok,
    ...(result.ok
      ? { output: result.output, replayed: result.replayed }
      : { errorClass: result.errorClass, code: result.code }),
    effect: result.effect,
    owner: result.owner,
    calls: result.calls.map((c) => ({
      purpose: c.purpose,
      operation: c.operation,
      outcome: c.outcome,
      status: c.status,
    })),
  };
}

describe('SOP 템플릿 픽스처 도구 — 실행기 패리티', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  /** `repeat` 행은 같은 쪽에 같은 호출을 한 번 더 넣고 두 번째 결과를 돌려준다 */
  async function callTwiceIfRepeat(
    side: SopTemplateTools | SopToolExecutor,
    row: Row,
  ): Promise<SopToolResult> {
    if (row.repeat) {
      expect(await side.call(callOf(row))).toMatchObject({ ok: true });
    }
    return side.call(callOf(row));
  }

  it.each(rows.map((row) => [row.name, row] as const))('%s', async (_, row) => {
    const fixture = parityView(await callTwiceIfRepeat(templateSide(row), row));
    const real = parityView(await callTwiceIfRepeat(executorSide(row), row));
    expect(fixture).toEqual(real);
    if (row.expectFailure !== undefined) {
      expect(real).toMatchObject({ ok: false, code: row.expectFailure });
    } else {
      expect(real.ok).toBe(true);
    }
    if (row.repeat) {
      expect(real).toMatchObject({ replayed: true });
    }
    if (row.claimStateBody !== undefined) {
      // 사전 조회 같은 앞 단계에서 같은 code 로 멈추지 않았는지 본다
      expect(real.calls[real.calls.length - 1]).toMatchObject({
        purpose: 'state_check',
      });
    }
  });
});
