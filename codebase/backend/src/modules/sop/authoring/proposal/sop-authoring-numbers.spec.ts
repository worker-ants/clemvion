import { numbersNotInEvidence } from './sop-authoring-numbers';

const missing = (written: string, evidence: string): string[] =>
  numbersNotInEvidence([written], [evidence]);

describe('numbersNotInEvidence', () => {
  it.each([
    ['3만원 이상', '구매 금액이 30,000원 이상이면'],
    ['3만 원 이상', '구매 금액이 3만원 이상이면'],
    ['35,000원', '배송비는 3만 5천원이다'],
    ['2천5백만 원', '25,000,000원까지 보상한다'],
    ['1억 2,000만원', '한도는 120,000,000 원이다'],
    ['₩3,000', '배송비 3,000원'],
    ['$15', '배송비 15달러'],
    ['7일 이내', '상품을 받은 날부터 7 일 안에'],
    ['７일', '7일'],
    ['7일간', '7일 동안'],
    ['10퍼센트', '수수료 10%'],
    ['2주일', '2주 안에'],
    ['2~3일 걸림', '보통 2일에서 3일이 걸린다'],
    ['3일', '2~3일이 걸린다'],
    ['제3조', '제 3 조에 따라'],
    ['0.5%', '이자율 0.5 %'],
    ['3박스', '3박스를 넘으면'],
    ['30 days', 'within 30-day period'],
    ['7 business days', 'refunded in 7 working days'],
    ['최대 10 까지', '합계가 10을 넘으면'],
    ['Cafe24 주문', 'CAFE24 에서 산 상품'],
    ['1588-1234', '전화(1588-1234)로 문의'],
    ['09:00 부터', '09:00~18:00'],
    ['2026년 1월 3일', '2026년 1월 3일 이후 주문'],
    ['수가 없는 글', '근거'],
  ])('「%s」의 수는 「%s」에 있다', (written, evidence) => {
    expect(missing(written, evidence)).toEqual([]);
  });

  it.each([
    ['7일 이내 신청', '7개월 안에 신청', ['7일']],
    ['17일', '7일', ['17일']],
    ['7일', '17일', ['7일']],
    ['7영업일', '7일', ['7영업일']],
    ['7일', '7영업일', ['7일']],
    ['24시간', '24시', ['24시간']],
    ['3번째', '3번', ['3번째']],
    ['3만원', '3천원', ['3만원']],
    ['3만원', '3조', ['3만원']],
    ['$15', '15원', ['15']],
    ['10%', '10일', ['10%']],
    ['7', '7일', ['7']],
    ['7일', '제7 문단', ['7일']],
    ['30 days', '30 hours', ['30 days']],
    ['7 business days', '7 days', ['7 business days']],
    ['Cafe24', '24시간', ['Cafe24']],
    ['1588-1234', '1588원 1234개', ['1588-1234']],
    ['5~7일', '3~7일', ['5~7일']],
  ])('「%s」의 수는 「%s」에 없다', (written, evidence, numbers) => {
    expect(missing(written, evidence)).toEqual(numbers);
  });

  it.each([
    ['한 번만', '교환은 한번만 할 수 있다'],
    ['일주일 안에', '일주일이 지나면'],
    ['보름', '보름 안에'],
    ['삼만 원', '삼만원을 넘으면'],
    ['칠 일 이내', '칠일 이내에'],
    ['삼 개월', '삼개월이 지나면'],
  ])('한글로 쓴 수 「%s」은 같은 글이 있으면 된다', (written, evidence) => {
    expect(missing(written, evidence)).toEqual([]);
  });

  it.each([
    ['한 번만', '교환은 1회만 할 수 있다', ['한 번']],
    ['두 번', '열두 번까지', ['두 번']],
    ['일주일', '7일', ['일주일']],
    ['7일', '일주일', ['7일']],
    ['삼만 원', '30,000원', ['삼만 원']],
    ['이틀 안에', '사흘 안에', ['이틀']],
  ])(
    '한글로 쓴 수 「%s」은 「%s」으로 확인하지 못한다',
    (written, evidence, numbers) => {
      expect(missing(written, evidence)).toEqual(numbers);
    },
  );

  it.each([
    '만일 고객이 요청하면',
    '이번 주문을 취소하는 경우',
    '한 주문에 든 상품',
    '세 배송지 가운데',
    '이 일을 처리한다',
    '한 회원의 문의',
    '십분 활용한다',
  ])('수가 아닌 말 「%s」은 보지 않는다', (written) => {
    expect(missing(written, '')).toEqual([]);
  });

  it('여러 근거 문장 가운데 하나에만 있어도 된다', () => {
    expect(
      numbersNotInEvidence(
        ['7일 안에 3만원 이상'],
        ['7일 안에 신청한다.', '30,000원 이상이면 무료다.'],
      ),
    ).toEqual([]);
  });

  it('없는 수를 적힌 차례로 겹치지 않게 열 개까지 돌려준다', () => {
    const written = Array.from({ length: 12 }, (_, i) => `${i + 1}일`);

    expect(numbersNotInEvidence([...written, '1일'], [])).toEqual(
      written.slice(0, 10),
    );
  });

  it.each([
    ['한글 수가 이어진 글', '만'.repeat(40_000)],
    ['한글 수를 띄어 쓴 글', '만 '.repeat(20_000)],
    ['숫자가 이어진 글', '1 '.repeat(20_000)],
    ['영문자가 이어진 글', 'a'.repeat(100_000)],
  ])('%s 이 길어도 바로 끝난다', (_label, long) => {
    const started = performance.now();

    numbersNotInEvidence([long], []);

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
