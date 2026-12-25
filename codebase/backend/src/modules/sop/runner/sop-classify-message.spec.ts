import {
  fakePorts,
  type FakePorts,
  TEST_MEMBER_ID,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';
import {
  classifySopMessage,
  type SopMessageClassification,
  type SopMessageClassifyInput,
} from './sop-classify-message';
import type {
  SopBookVersion,
  SopClassifyRequest,
  SopClassifyResult,
  SopLlmResponse,
  SopLlmScope,
} from './sop-runner.ports';
import { SopTurnAbortedError } from './sop-turn-runtime';

const pick =
  (primary: string | null, others: string[] = []) =>
  (): SopClassifyResult => ({
    primary,
    others: others.map((id) => ({ id, dependsOn: null })),
  });

async function classify(
  ports: FakePorts,
  overrides: Partial<SopMessageClassifyInput> = {},
): Promise<SopMessageClassification> {
  const version = overrides.version ?? (await ports.book.latest())!;
  return classifySopMessage(
    {
      version,
      workspaceId: 'ws-1',
      principal: { userId: TEST_MEMBER_ID, source: null },
      history: [],
      text: '교환할까 반품할까',
      baseConceptId: null,
      ...overrides,
    },
    ports,
  );
}

/** 개념 · 절차 분류가 형식에 두 번 어긋난 어댑터의 답. 분류 결과는 「해당 없음」이고 메타에 위반 표시가 있다. */
function violateOn(ports: FakePorts, purpose: string): void {
  const original = ports.llm.classify.bind(ports.llm);
  ports.llm.classify = async (
    request: SopClassifyRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopClassifyResult>> => {
    const response = await original(request, scope);
    if (request.purpose !== purpose) return response;
    return {
      result: { primary: null, others: [] },
      meta: { ...response.meta, schemaViolation: true },
    };
  };
}

const vectors = (ids: string[]): Record<string, number[]> =>
  Object.fromEntries(ids.map((id, index) => [id, [1, index / 10]]));

describe('classifySopMessage', () => {
  let ports: FakePorts;

  beforeEach(() => {
    ports = fakePorts(runnerBook());
  });

  describe('판정', () => {
    it('개념에 절차가 하나면 절차 분류 없이 그 절차를 찾은 것으로 본다', async () => {
      ports.llm.classifyBy.concept = pick('inq.cancel');

      await expect(classify(ports)).resolves.toEqual({
        outcome: 'procedure_found',
        reason: null,
        conceptId: 'inq.cancel',
        procedureId: 'cancel',
      });
      expect(ports.llm.callsOf('classify', 'procedure')).toHaveLength(0);
    });

    it('후보가 여럿이면 절차 분류가 고른 절차를 돌려준다', async () => {
      ports.llm.classifyBy.concept = pick('inq.change');
      ports.llm.classifyBy.procedure = pick('return');

      await expect(classify(ports)).resolves.toEqual({
        outcome: 'procedure_found',
        reason: null,
        conceptId: 'inq.change',
        procedureId: 'return',
      });
    });

    it('방법을 정하지 않았다는 답이면 undecided 이고 조건을 풀려고 도구를 부르지 않는다', async () => {
      ports.llm.classifyBy.concept = pick('inq.change');
      ports.llm.classifyBy.procedure = pick('ASK');

      await expect(classify(ports)).resolves.toEqual({
        outcome: 'undecided',
        reason: null,
        conceptId: 'inq.change',
        procedureId: null,
      });
      expect(ports.tools.calls).toHaveLength(0);
      expect(ports.llm.callsOf('extract')).toHaveLength(0);
    });

    it('맞는 절차가 없다는 답이면 concept_only 다', async () => {
      ports.llm.classifyBy.concept = pick('inq.change');
      ports.llm.classifyBy.procedure = pick(null);

      await expect(classify(ports)).resolves.toEqual({
        outcome: 'concept_only',
        reason: null,
        conceptId: 'inq.change',
        procedureId: null,
      });
    });

    it('개념에 이어진 절차가 없으면 절차 분류 없이 concept_only 다', async () => {
      ports = fakePorts(
        runnerBook((input) => {
          input.ontology!.instances!.push({
            id: 'inq.gift',
            classId: 'Inquiry',
            label: '선물 포장',
          });
        }),
      );
      ports.llm.classifyBy.concept = pick('inq.gift');

      const result = await classify(ports);

      expect(result).toMatchObject({
        outcome: 'concept_only',
        conceptId: 'inq.gift',
      });
      expect(ports.llm.callsOf('classify', 'procedure')).toHaveLength(0);
    });

    it('개념이 없으면 none 이다', async () => {
      ports.llm.classifyBy.concept = pick(null);

      await expect(classify(ports)).resolves.toEqual({
        outcome: 'none',
        reason: null,
        conceptId: null,
        procedureId: null,
      });
    });

    it.each([
      ['HUMAN', 'human'],
      ['END', 'end'],
    ])('보조 선택지 %s 를 고르면 %s 다', async (option, outcome) => {
      ports.llm.classifyBy.concept = pick(option);

      await expect(classify(ports)).resolves.toEqual({
        outcome,
        reason: null,
        conceptId: null,
        procedureId: null,
      });
    });

    it('고객 조건이 맞지 않아 거절될 절차를 골라도 procedure_found 다', async () => {
      ports = fakePorts(
        runnerBook((input) =>
          editProcedure(input, 'return', { condition: '$principal != null' }),
        ),
      );
      ports.llm.classifyBy.concept = pick('inq.change');
      ports.llm.classifyBy.procedure = pick('return');

      await expect(classify(ports, { principal: null })).resolves.toEqual({
        outcome: 'procedure_found',
        reason: null,
        conceptId: 'inq.change',
        procedureId: 'return',
      });
    });
  });

  describe('대상 개념', () => {
    it('기준 개념이 분류 결과에 있으면 주 요청보다 먼저 쓴다', async () => {
      ports.llm.classifyBy.concept = pick('inq.status', ['inq.cancel']);

      const result = await classify(ports, { baseConceptId: 'inq.cancel' });

      expect(result).toMatchObject({
        conceptId: 'inq.cancel',
        procedureId: 'cancel',
      });
    });

    it('기준 개념이 분류 결과에 없으면 주 요청의 개념을 쓴다', async () => {
      ports.llm.classifyBy.concept = pick('inq.status', ['inq.cancel']);

      const result = await classify(ports, { baseConceptId: 'inq.address' });

      expect(result).toMatchObject({
        conceptId: 'inq.status',
        procedureId: 'status',
      });
    });

    it('활성 요청 건 한도에 걸려 대기열에 들어간 개념도 기준 개념이면 쓴다', async () => {
      ports.llm.classifyBy.concept = pick('inq.status', ['inq.cancel']);

      const result = await classify(ports, {
        baseConceptId: 'inq.cancel',
        limits: { maxActiveCases: 1 },
      });

      expect(result).toMatchObject({ conceptId: 'inq.cancel' });
    });
  });

  describe('실패', () => {
    it.each(['concept', 'procedure'])(
      '%s 분류의 답이 형식에 맞지 않으면 해당 없음으로 보지 않고 invalid_answer 로 끝낸다',
      async (purpose) => {
        ports.llm.classifyBy.concept = pick('inq.change');
        ports.llm.classifyBy.procedure = pick('return');
        violateOn(ports, purpose);

        await expect(classify(ports)).resolves.toEqual({
          outcome: 'failed',
          reason: 'invalid_answer',
          conceptId: null,
          procedureId: null,
        });
      },
    );

    it('모델 호출이 실패하면 provider_error 다', async () => {
      ports.llm.failOn = { op: 'classify', kind: 'unavailable' };

      await expect(classify(ports)).resolves.toMatchObject({
        outcome: 'failed',
        reason: 'provider_error',
      });
    });

    it('개념 후보를 추리지 못하면 모델을 부르지 않고 narrow_failed 다', async () => {
      await expect(
        classify(ports, { limits: { candidateClassifyLimit: 2 } }),
      ).resolves.toMatchObject({ outcome: 'failed', reason: 'narrow_failed' });
      expect(ports.llm.calls).toHaveLength(0);
    });

    it('진입 절차 후보를 추리지 못해도 narrow_failed 다', async () => {
      const base = (await ports.book.latest())!;
      const version: SopBookVersion = {
        ...base,
        embeddings: {
          configId: 'cfg',
          model: 'm',
          concepts: vectors([
            'inq.change',
            'inq.status',
            'inq.cancel',
            'inq.address',
          ]),
          // 절차 벡터의 길이가 메시지 벡터와 다르다
          entryProcedures: { exchange: [1], return: [1] },
        },
      };
      ports.embedding.result = { ok: true, vector: [1, 0] };
      ports.llm.classifyBy.concept = pick('inq.change');

      await expect(
        classify(ports, { version, limits: { candidateClassifyLimit: 1 } }),
      ).resolves.toMatchObject({ outcome: 'failed', reason: 'narrow_failed' });
      expect(ports.llm.callsOf('classify', 'procedure')).toHaveLength(0);
    });

    it('취소 신호가 끊기면 SopTurnAbortedError 를 던진다', async () => {
      await expect(
        classify(ports, { signal: AbortSignal.abort() }),
      ).rejects.toBeInstanceOf(SopTurnAbortedError);
      expect(ports.llm.calls).toHaveLength(0);
    });
  });

  describe('부수 효과', () => {
    it('추적 이벤트를 내보내지 않고 사용량을 실행에 귀속하지 않는다', async () => {
      ports.llm.classifyBy.concept = pick('inq.change');
      ports.llm.classifyBy.procedure = pick('return');

      await classify(ports);

      expect(ports.trace.events).toHaveLength(0);
      expect(ports.llm.calls).toHaveLength(2);
      for (const call of ports.llm.calls) {
        expect(call.scope).toMatchObject({
          workspaceId: 'ws-1',
          workflowId: null,
          executionId: null,
          nodeId: null,
          nodeExecutionId: null,
        });
      }
    });

    it('고른 절차에 자동 실행 action 이 있어도 도구를 부르지 않는다', async () => {
      ports.tools.handlers['orders.get'] = () => toolOk({ status: 'x' });
      ports.llm.classifyBy.concept = pick('inq.status');

      await expect(classify(ports)).resolves.toMatchObject({
        outcome: 'procedure_found',
        procedureId: 'status',
      });
      expect(ports.tools.calls).toHaveLength(0);
    });

    it('턴당 · 세션 LLM 호출 한도가 작아도 분류 둘을 모두 부른다', async () => {
      ports.llm.classifyBy.concept = pick('inq.change');
      ports.llm.classifyBy.procedure = pick('return');

      await expect(
        classify(ports, {
          limits: { maxLlmCallsPerTurn: 1, maxLlmCallsPerSession: 1 },
        }),
      ).resolves.toMatchObject({ outcome: 'procedure_found' });
    });

    it('앞 대화를 최근 N 개까지 분류에 넘긴다', async () => {
      ports.llm.classifyBy.concept = pick('inq.cancel');

      await classify(ports, {
        history: [
          { role: 'customer', text: '하나' },
          { role: 'agent', text: '둘' },
          { role: 'customer', text: '셋' },
        ],
        limits: { historyMessages: 2 },
      });

      const request = ports.llm.calls[0].request as SopClassifyRequest;
      expect(request.history.map((entry) => entry.text)).toEqual(['둘', '셋']);
    });
  });
});
