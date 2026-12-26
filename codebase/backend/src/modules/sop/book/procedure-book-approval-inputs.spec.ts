import {
  assembleEmbeddingMaps,
  collectEmbeddingTargets,
  conceptEmbeddingText,
  entryProcedureEmbeddingText,
  guideEmbeddingText,
  isUsableEmbeddingBatch,
  procedureBookServices,
  procedureBookWorkflowLabels,
  type ProcedureBookEmbeddingTarget,
} from './procedure-book-approval-inputs';
import {
  compileProcedureBook,
  NONE_CONCEPT_ID,
} from './procedure-book-compile';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';
import type {
  ProcedureBookDefinition,
  ProcedureBookDefinitionInput,
} from './procedure-book-definition.schema';

/** 정규형으로 만든다. 테스트 입력이 구조에 맞지 않으면 바로 실패한다. */
function normalize(
  input: ProcedureBookDefinitionInput,
): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition(input);
  if (!result.ok) {
    throw new Error(`invalid fixture: ${JSON.stringify(result.errors)}`);
  }
  return result.definition;
}

const DEFINITION = normalize({
  formatVersion: 1,
  ontology: {
    classes: [{ id: 'Topic', label: '주제', anchorable: true }],
    instances: [
      {
        id: 'refund',
        classId: 'Topic',
        label: '환불',
        description: '주문한 상품의 환불 요청',
      },
      { id: 'delivery', classId: 'Topic', label: '배송' },
    ],
  },
  procedures: [
    {
      id: 'refund_start',
      label: '환불 접수',
      entry: true,
      semanticCondition: '고객이 환불을 원한다',
      terminal: true,
    },
    {
      id: 'refund_followup',
      label: '환불 후속',
      terminal: true,
    },
    {
      id: 'delivery_start',
      label: '  배송 문의 ',
      entry: true,
      terminal: true,
    },
  ],
  guides: [{ id: 'refund_policy', title: '환불 정책', body: '7일 이내' }],
});

describe('procedure book approval inputs', () => {
  describe('임베딩할 글 (CLE-SOP-BOOK 「임베딩 저장」)', () => {
    it('개념은 label 과 description 을 줄바꿈으로 잇는다', () => {
      expect(
        conceptEmbeddingText({ label: '환불', description: '환불 요청' }),
      ).toBe('환불\n환불 요청');
    });

    it('description 이 없거나 비었으면 label 만 쓴다', () => {
      expect(conceptEmbeddingText({ label: '배송' })).toBe('배송');
      expect(conceptEmbeddingText({ label: '배송', description: '' })).toBe(
        '배송',
      );
    });

    it('진입 절차는 label, 공백 하나, semanticCondition 을 이어 앞뒤 공백을 뗀다', () => {
      expect(
        entryProcedureEmbeddingText({
          label: '환불 접수',
          semanticCondition: '고객이 환불을 원한다',
        }),
      ).toBe('환불 접수 고객이 환불을 원한다');
      expect(entryProcedureEmbeddingText({ label: '  배송 문의 ' })).toBe(
        '배송 문의',
      );
    });

    it('안내 문서는 title, 빈 줄, body 를 잇는다', () => {
      expect(guideEmbeddingText({ title: '환불 정책', body: '7일 이내' })).toBe(
        '환불 정책\n\n7일 이내',
      );
    });
  });

  describe('collectEmbeddingTargets', () => {
    it('인스턴스 개념 · 진입 절차 · 모든 안내 문서를 정의 순서로 모으고 시스템 개념은 뺀다', () => {
      const compiled = compileProcedureBook(DEFINITION);
      expect(compiled.concepts.map((c) => c.id)).toContain(NONE_CONCEPT_ID);

      expect(collectEmbeddingTargets(compiled)).toEqual([
        {
          kind: 'concept',
          id: 'refund',
          text: '환불\n주문한 상품의 환불 요청',
        },
        { kind: 'concept', id: 'delivery', text: '배송' },
        {
          kind: 'procedure',
          id: 'refund_start',
          text: '환불 접수 고객이 환불을 원한다',
        },
        { kind: 'procedure', id: 'delivery_start', text: '배송 문의' },
        { kind: 'guide', id: 'refund_policy', text: '환불 정책\n\n7일 이내' },
      ]);
    });

    it('역할이 걸린 안내 문서도 계산 대상에 넣는다', () => {
      const compiled = compileProcedureBook(
        normalize({
          formatVersion: 1,
          guides: [
            {
              id: 'staff_only',
              title: '내부',
              body: '본문',
              acl: { roles: ['staff'] },
            },
          ],
        }),
      );
      expect(collectEmbeddingTargets(compiled)).toEqual([
        { kind: 'guide', id: 'staff_only', text: '내부\n\n본문' },
      ]);
    });
  });

  describe('procedureBookServices', () => {
    it('워크플로우 바인딩은 연결을 쓰지 않아 넣지 않는다', () => {
      const binding = { service: 'workflow', operation: '교환 접수' } as const;
      const tools = [{ binding }, { binding: { service: 'mcp' } }];
      expect(
        procedureBookServices({
          tools,
        } as unknown as ProcedureBookDefinition),
      ).toEqual(['mcp']);
    });

    it('바인딩이 쓰는 서비스 유형을 중복 없이 정렬해 돌려준다', () => {
      const tools = [
        { binding: { service: 'http' } },
        { binding: { service: 'cafe24' } },
        {},
        { binding: { service: 'cafe24' } },
      ] as unknown as ProcedureBookDefinition['tools'];
      expect(procedureBookServices({ tools })).toEqual(['cafe24', 'http']);
    });

    it('바인딩이 없으면 빈 배열이다', () => {
      expect(procedureBookServices({ tools: [] })).toEqual([]);
    });
  });

  describe('procedureBookWorkflowLabels', () => {
    const labelsOf = (bindings: unknown[]) =>
      procedureBookWorkflowLabels(
        bindings as Parameters<typeof procedureBookWorkflowLabels>[0],
      );

    it('워크플로우 바인딩의 이름표를 나오는 순서대로 한 번씩만 돌려준다', () => {
      expect(
        labelsOf([
          { service: 'workflow', operation: '교환 접수' },
          undefined,
          { service: 'http', operation: 'GET /orders' },
          { service: 'workflow', operation: '배송지 변경 가능 확인' },
          { service: 'workflow', operation: '교환 접수' },
        ]),
      ).toEqual(['교환 접수', '배송지 변경 가능 확인']);
    });

    it('워크플로우 바인딩이 없으면 빈 배열이다', () => {
      expect(labelsOf([undefined, { service: 'mcp', operation: 'x' }])).toEqual(
        [],
      );
    });
  });

  describe('isUsableEmbeddingBatch', () => {
    it('대상 수만큼 같은 차원의 유한한 벡터가 오면 쓸 수 있다', () => {
      expect(
        isUsableEmbeddingBatch(
          [
            [0.1, 0.2],
            [0.3, 0.4],
          ],
          2,
        ),
      ).toBe(true);
      expect(isUsableEmbeddingBatch([], 0)).toBe(true);
    });

    it.each([
      ['개수가 모자람', [[0.1, 0.2]], 2],
      ['개수가 넘침', [[0.1], [0.2], [0.3]], 2],
      ['빈 벡터', [[], []], 2],
      ['차원이 다름', [[0.1, 0.2], [0.3]], 2],
      ['NaN', [[0.1, Number.NaN]], 1],
      ['Infinity', [[Number.POSITIVE_INFINITY]], 1],
      ['숫자가 아님', [['0.1']], 1],
      ['배열이 아님', [null], 1],
    ])('%s 이면 쓸 수 없다', (_name, vectors, count) => {
      expect(isUsableEmbeddingBatch(vectors as unknown[], count)).toBe(false);
    });
  });

  describe('assembleEmbeddingMaps', () => {
    it('대상 종류별로 ID → 벡터 표를 만든다', () => {
      const targets: ProcedureBookEmbeddingTarget[] = [
        { kind: 'concept', id: 'refund', text: 'a' },
        { kind: 'procedure', id: 'refund_start', text: 'b' },
        { kind: 'guide', id: 'refund_policy', text: 'c' },
        { kind: 'concept', id: 'delivery', text: 'd' },
      ];
      expect(assembleEmbeddingMaps(targets, [[1], [2], [3], [4]])).toEqual({
        concepts: { refund: [1], delivery: [4] },
        procedures: { refund_start: [2] },
        guides: { refund_policy: [3] },
      });
    });

    it('`__proto__` 같은 ID 도 자기 속성으로 남긴다', () => {
      const maps = assembleEmbeddingMaps(
        [{ kind: 'concept', id: '__proto__', text: 'x' }],
        [[1]],
      );
      expect(
        Object.prototype.hasOwnProperty.call(maps.concepts, '__proto__'),
      ).toBe(true);
      expect(maps.concepts['__proto__']).toEqual([1]);
    });
  });
});
