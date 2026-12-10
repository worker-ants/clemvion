import { cardLines } from './sop-reply';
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
