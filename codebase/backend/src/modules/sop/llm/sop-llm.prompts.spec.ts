/**
 * 작성 지시문이 가리키는 표시와 runner 가 작성 재료에 실제로 싣는 표시를 맞댄다.
 * 근거: NERV `CLE-SOP-TURN-LLM` 「응답 작성」, `CLE-SOP-TURN` REQ-SOPTURN-034, Task `CLE-T-VQP9Z1`.
 */
import { runTurn } from '../runner/sop-run-turn';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import type {
  SopComposePurpose,
  SopComposeRequest,
} from '../runner/sop-runner.ports';
import type { SopValueSource } from '../runner/sop-runner.types';
import { fakePorts, testContext } from '../runner/__tests__/sop-fakes';
import { editProcedure, runnerBook } from '../runner/__tests__/sop-runner-book';
import { sopComposePrompt } from './sop-llm.prompts';

const SOURCE_TAGS: Record<SopValueSource, true> = {
  user: true,
  'user-classified': true,
  api: true,
  'previous-output': true,
  'llm-composed': true,
  default: true,
};

/**
 * 고객이 말한 값(주문번호) · 고객의 말을 분류한 값(사유구분) · 작성 단계가 쓴 값(사유)이 함께 든 확인 카드 턴 하나.
 * 이 턴에서 세 목적의 작성 호출이 모두 나온다.
 */
async function composeRequests(): Promise<
  Record<SopComposePurpose, SopComposeRequest>
> {
  const reason = { kind: 'enum', values: ['변심', '지연'] };
  const ports = fakePorts(
    runnerBook((input) => {
      const tools = input.tools as Record<string, unknown>[];
      tools.find((tool) => tool.id === 'orders.cancel')!.input = {
        orderNo: { kind: 'string' },
        reasonType: reason,
        reason: { kind: 'text' },
      };
      editProcedure(input, 'cancel', {
        condition: undefined,
        unavailable: undefined,
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            acquire: ['extract', 'ask'],
          },
          사유구분: { type: reason, acquire: ['classify', 'ask'] },
          사유: {
            type: { kind: 'text' },
            acquire: ['compose'],
            compose: { from: ['conversation', 'collected.사유구분'] },
          },
        },
        action: {
          toolId: 'orders.cancel',
          type: 'update',
          params: {
            orderNo: '주문번호',
            reasonType: '사유구분',
            reason: '사유',
          },
          idempotencyKey: ['주문번호'],
        },
      });
    }),
  );
  ports.llm.classifyBy.concept = () => ({ primary: 'inq.cancel', others: [] });
  ports.llm.classifyBy.need = () => ({ primary: '변심', others: [] });
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };

  await runTurn(
    createInitialSopRunnerState(),
    { kind: 'message', text: 'A100 주문 변심으로 취소할게요' },
    testContext(),
    ports,
  );

  const only = (purpose: SopComposePurpose): SopComposeRequest => {
    const calls = ports.llm.callsOf('compose', purpose);
    expect(calls).toHaveLength(1);
    return calls[0].request as SopComposeRequest;
  };
  return {
    reply: only('reply'),
    card_summary: only('card_summary'),
    need_text: only('need_text'),
  };
}

const PURPOSES: SopComposePurpose[] = ['reply', 'card_summary', 'need_text'];

describe('작성 지시문과 재료의 표시', () => {
  // 기대하는 표시를 적어 두지 않으면 지시문에서 표시를 하나도 못 찾았을 때도 통과한다.
  const MARKS: Record<SopComposePurpose, string[]> = {
    reply: ['"aiGenerated":true', '"awaitingConfirm":true'],
    card_summary: ['"aiGenerated":true'],
    need_text: [],
  };

  it.each(PURPOSES)(
    '%s 지시문이 적은 표시는 그 이름과 값 그대로 재료에 있다',
    async (purpose) => {
      const request = (await composeRequests())[purpose];
      const materials = JSON.stringify(request.materials);
      const marks = [
        ...sopComposePrompt(request).system.matchAll(/"(\w+)": (true|false)/g),
      ].map(([, name, value]) => `"${name}":${value}`);

      expect([...new Set(marks)].sort()).toEqual(MARKS[purpose]);
      expect(marks.filter((mark) => !materials.includes(mark))).toEqual([]);
    },
  );

  it.each(PURPOSES)(
    '%s 지시문은 재료에 AI 값 표시가 있을 때만 그 표시를 설명한다',
    async (purpose) => {
      const request = (await composeRequests())[purpose];
      const marked = JSON.stringify(request.materials).includes(
        '"aiGenerated":true',
      );

      expect(marked).toBe(purpose !== 'need_text');
      expect(
        sopComposePrompt(request).system.includes('"aiGenerated": true'),
      ).toBe(marked);
    },
  );

  it.each(PURPOSES)(
    '%s 재료에는 값의 출처가 없고 지시문도 출처 태그를 말하지 않는다',
    async (purpose) => {
      const request = (await composeRequests())[purpose];
      const { system } = sopComposePrompt(request);

      expect(JSON.stringify(request.materials)).not.toContain('"source":');
      expect(system).not.toMatch(/\bsource "/);
      expect(
        Object.keys(SOURCE_TAGS).filter((tag) => system.includes(`"${tag}"`)),
      ).toEqual([]);
    },
  );

  it('고객의 말을 분류한 값은 카드 요약 재료에서만 AI 값으로 표시한다', async () => {
    const { reply, card_summary: card } = await composeRequests();

    expect(card.materials['values']).toEqual({
      orderNo: { value: 'A100', aiGenerated: false },
      reasonType: { value: '변심', aiGenerated: true },
      reason: { value: '[need_text]', aiGenerated: true },
    });
    const [item] = reply.materials['cases'] as { values: unknown }[];
    expect(item.values).toEqual({
      주문번호: { value: 'A100' },
      사유구분: { value: '변심' },
      사유: { value: '[need_text]', aiGenerated: true },
    });
    expect(sopComposePrompt(card).system).toMatch(
      /"aiGenerated": true.*chosen by the assistant from what the customer said/,
    );
  });
});
