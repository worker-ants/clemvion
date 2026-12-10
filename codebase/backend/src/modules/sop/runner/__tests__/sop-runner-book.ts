/**
 * 턴 시나리오 테스트의 절차집. 주문 조회(읽기 · 자동), 주문 취소(수정 · 확인), 주소 변경(수정 · 확인),
 * 교환 · 반품(선택지)을 둔다. 시나리오마다 `edit` 로 한 곳을 바꾼다.
 */
import type {
  CompiledProcedureBook,
  ProcedureBookDefinitionInput,
} from '../../book';
import { compileTestBook } from './sop-test-book';

type BookInput = Omit<ProcedureBookDefinitionInput, 'formatVersion'>;

export function runnerBookInput(): BookInput {
  return {
    ontology: {
      classes: [
        {
          id: 'Order',
          identifier: '주문번호',
          owner: '회원',
          properties: ['주문번호', '회원', '상태'],
          verifyTool: 'orders.get',
        },
        { id: 'Inquiry', anchorable: true },
      ],
      instances: [
        { id: 'inq.status', classId: 'Inquiry', label: '주문 조회' },
        {
          id: 'inq.cancel',
          classId: 'Inquiry',
          label: '취소 문의',
          guides: ['g.cancel'],
        },
        { id: 'inq.address', classId: 'Inquiry', label: '주소 변경' },
        { id: 'inq.change', classId: 'Inquiry', label: '교환 · 반품' },
      ],
      relations: [{ name: 'handled-by', traversable: true }],
      edges: [
        { from: 'inq.status', name: 'handled-by', to: 'status' },
        { from: 'inq.cancel', name: 'handled-by', to: 'cancel' },
        { from: 'inq.address', name: 'handled-by', to: 'address' },
        { from: 'inq.change', name: 'handled-by', to: 'exchange' },
        { from: 'inq.change', name: 'handled-by', to: 'return' },
      ],
    },
    procedures: [
      {
        id: 'status',
        label: '주문 조회',
        entry: true,
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            description: '주문번호',
            acquire: ['extract', 'ask'],
          },
        },
        automation: 'auto',
        action: {
          toolId: 'orders.get',
          type: 'read',
          params: { orderNo: '주문번호' },
        },
        outputs: { 주문상태: 'status', 메모: 'memo' },
        guides: { search: { toolId: 'kb.search' } },
      },
      {
        id: 'cancel',
        label: '주문 취소',
        entry: true,
        condition: { '==': [{ var: '상태' }, '결제완료'] },
        unavailable: '배송이 시작돼 취소할 수 없습니다',
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            acquire: ['extract', 'ask'],
          },
          상태: {
            type: { kind: 'string' },
            acquire: [
              {
                api: 'orders.get',
                params: { orderNo: '주문번호' },
                path: 'status',
              },
            ],
          },
        },
        automation: 'confirm',
        action: {
          toolId: 'orders.cancel',
          type: 'update',
          params: { orderNo: '주문번호' },
          idempotencyKey: ['주문번호'],
          outcomeCheck: {
            toolId: 'orders.get',
            params: { orderNo: '주문번호' },
            succeeded: { '==': [{ var: 'output.status' }, '취소'] },
            outputs: { 취소상태: 'status' },
          },
        },
        outputs: { 취소결과: 'result' },
        next: ['followup'],
        guides: { inject: ['g.cancel'] },
      },
      { id: 'followup', label: '후속 안내' },
      {
        id: 'address',
        label: '주소 변경',
        entry: true,
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            acquire: ['extract', 'ask'],
          },
          주소: {
            type: { kind: 'string' },
            acquire: ['extract', 'ask'],
          },
        },
        automation: 'confirm',
        action: {
          toolId: 'orders.address',
          type: 'update',
          params: { orderNo: '주문번호', address: '주소' },
          idempotencyKey: ['주문번호'],
        },
        outputs: { 변경결과: 'result' },
      },
      { id: 'exchange', label: '교환', entry: true },
      { id: 'return', label: '반품', entry: true },
    ],
    tools: [
      {
        id: 'orders.get',
        type: 'read',
        access: 'owner',
        owner: { class: 'Order', via: '회원' },
        requiredRoles: ['customer'],
        input: { orderNo: { kind: 'string' } },
        output: {
          status: { kind: 'string' },
          memo: { kind: 'string', internal: true },
        },
      },
      {
        id: 'orders.cancel',
        type: 'update',
        access: 'owner',
        owner: { class: 'Order', via: '회원' },
        input: { orderNo: { kind: 'string' } },
        output: { result: { kind: 'string' } },
      },
      {
        id: 'orders.address',
        type: 'update',
        access: 'owner',
        owner: { class: 'Order', via: '회원' },
        input: { orderNo: { kind: 'string' }, address: { kind: 'string' } },
        output: { result: { kind: 'string' } },
      },
      { id: 'kb.search', type: 'read', returns: 'guides' },
    ],
    guides: [
      {
        id: 'g.cancel',
        title: '취소 안내',
        body: '결제완료 상태에서만 취소할 수 있습니다',
      },
    ],
  };
}

export function runnerBook(
  edit?: (input: BookInput) => void,
): CompiledProcedureBook {
  const input = runnerBookInput();
  edit?.(input);
  return compileTestBook(input);
}

/** 정의 입력의 절차 하나를 고친다. */
export function editProcedure(
  input: BookInput,
  id: string,
  patch: Record<string, unknown>,
): void {
  const procedures = input.procedures as Record<string, unknown>[];
  const index = procedures.findIndex((item) => item.id === id);
  if (index === -1) throw new Error(`no procedure ${id}`);
  procedures[index] = { ...procedures[index], ...patch };
}
