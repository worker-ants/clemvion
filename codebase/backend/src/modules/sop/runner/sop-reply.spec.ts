import {
  cardLines,
  SOP_LIMIT_HANDOFF_TEXT,
  SOP_SESSION_LIMIT_TEXT,
} from './sop-reply';
import type { SopConfirmCard } from './sop-runner.types';

const param = (
  label: string,
  value: unknown,
  flags: { aiGenerated?: boolean; needsReview?: boolean } = {},
): SopConfirmCard['params'][string] => ({
  value,
  source: 'user',
  label,
  aiGenerated: flags.aiGenerated ?? false,
  needsReview: flags.needsReview ?? false,
});

describe('cardLines', () => {
  it('값마다 한 줄을 만들고 문자열이 아닌 값은 JSON 으로 쓴다', () => {
    expect(
      cardLines({ a: param('주문번호', 'A100'), b: param('수량', 3) }),
    ).toEqual(['주문번호: A100', '수량: 3']);
  });

  it('AI 가 만든 값과 확인 필요 값에 표시를 붙인다', () => {
    expect(
      cardLines({
        a: param('사유', '불량', { aiGenerated: true }),
        b: param('주소', '서울', { aiGenerated: true, needsReview: true }),
        c: param('메모', '없음', { needsReview: true }),
      }),
    ).toEqual([
      '사유: 불량 (AI 작성)',
      '주소: 서울 (AI 작성, 확인 필요)',
      '메모: 없음 (확인 필요)',
    ]);
  });

  it('항목이 없으면 빈 목록이다', () => {
    expect(cardLines({})).toEqual([]);
  });
});

describe('고정 안내 문구', () => {
  // 문구의 정본은 `CLE-SOP-TURN-HITL` 「넘김 결과」와 `CLE-SOP-TURN-RESIL` 「세션 LLM 호출 한도에 닿은 턴」이다.
  it('limit 넘김의 고정 안내는 스펙 문구다', () => {
    expect(SOP_LIMIT_HANDOFF_TEXT).toBe(
      '이 상담은 담당자가 이어서 도와드리겠습니다. 잠시만 기다려 주세요.',
    );
  });

  it('세션 LLM 호출 한도의 고정 안내는 스펙 문구다', () => {
    expect(SOP_SESSION_LIMIT_TEXT).toBe(
      '이 대화에서는 더 답변드릴 수 없습니다.',
    );
  });
});
