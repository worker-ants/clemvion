import { isEmailRecipient } from './email-recipient';

/** 받는 주소 형식. 근거: NERV `CLE-SOP-BOOK-CHECK` 「이메일과 웹훅」. 승인 검증과 도구 실행기가 함께 쓴다. */
describe('isEmailRecipient', () => {
  it.each(['cs-team@shop.example', 'kim+order@mail.shop.example'])(
    '주소 하나를 받는다: %s',
    (value) => {
      expect(isEmailRecipient(value)).toBe(true);
    },
  );

  it.each([
    ['표시 이름', 'CS <cs@shop.example>'],
    ['쉼표로 이은 주소', 'a@shop.example,b@shop.example'],
    ['쌍반점으로 이은 주소', 'a@shop.example;b@shop.example'],
    ['큰따옴표로 묶은 이름', '"a b"@shop.example'],
    ['줄바꿈 뒤의 헤더', 'a@shop.example\r\nBcc: b@shop.example'],
    ['끝의 줄바꿈', 'a@shop.example\n'],
    ['앞의 빈칸', ' a@shop.example'],
    ['도메인 없음', '홍길동'],
    ['빈 문자열', ''],
    ['숫자', 1],
    ['주소 목록', ['a@shop.example']],
    ['값 없음', undefined],
  ])('받지 않는다: %s', (_name, value) => {
    expect(isEmailRecipient(value)).toBe(false);
  });
});
