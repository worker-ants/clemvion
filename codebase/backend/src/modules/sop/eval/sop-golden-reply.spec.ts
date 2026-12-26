import { sopBookEnumCodes, sopReplyIssues } from './sop-golden-reply';
import { loadSopGoldenBook } from './sop-golden-world';

const rules = (text: string, options?: Parameters<typeof sopReplyIssues>[1]) =>
  sopReplyIssues(text, options).map((issue) => issue.rule);

describe('SOP 골든셋 응답 검사', () => {
  it('보통의 답은 걸리지 않는다. 주문번호 · 쿠폰 코드 · 약어는 영문이어도 괜찮다', () => {
    expect(
      sopReplyIssues(
        'A1002 주문의 A/S 접수를 도와드릴게요. 사용 가능한 쿠폰은 WELCOME10, VIP20입니다.',
      ),
    ).toEqual([]);
    expect(
      sopReplyIssues('확인 버튼을 누르시면 반품을 접수하겠습니다.'),
    ).toEqual([]);
  });

  it('영어로 쓴 응답을 잡는다', () => {
    expect(rules('I will help you with the return of order A1002.')).toEqual([
      'language',
    ]);
    expect(rules('반품 요청을 received 했고 곧 process 하겠습니다')).toEqual([
      'language',
    ]);
    expect(
      rules(
        'USB 포트가 안 되면 HDMI 로 연결해 보시고, 그래도 안 되면 A/S 접수를 도와드릴게요',
      ),
    ).toEqual([]);
  });

  it('낫표와 문장을 잇는 줄표를 잡는다', () => {
    expect(rules('「반품 접수」를 진행할게요')).toEqual(['corner-bracket']);
    expect(rules('반품을 접수했습니다 — 수거는 내일입니다')).toEqual(['dash']);
    expect(rules('수거일: —')).toEqual([]);
  });

  it('clemvion 코드 값 · 요약의 키 · 시스템 식별자를 잡는다', () => {
    expect(rules('지금은 awaiting_confirm 상태입니다')).toContain('code');
    expect(rules('지금은 awaiting_approval 상태입니다')).toContain('code');
    expect(rules('출처는 llm-composed 입니다')).toContain('code');
    expect(rules('사유는 approval_required 입니다')).toContain('code');
    expect(
      rules('환불수단은 CARD로 하겠습니다', { codes: ['CARD', 'POINT'] }),
    ).toEqual(['code']);
    expect(rules('이어받은_값: A1002 로 진행합니다')).toContain('summary-key');
    expect(rules('awaitingConfirmation 이 있습니다. 확인해 주세요')).toContain(
      'summary-key',
    );
    expect(rules('cus_kim 고객님의 주문입니다')).toContain('internal-id');
    expect(rules('model.as.create 절차로 진행합니다')).toContain('internal-id');
    expect(rules('sym.power 문의로 보입니다')).toContain('internal-id');
  });

  it('픽스처 절차집의 영문 대문자 열거 값을 코드 값으로 모은다', () => {
    const codes = sopBookEnumCodes(loadSopGoldenBook());
    expect(codes).toEqual(expect.arrayContaining(['BANK', 'CARD', 'POINT']));
    for (const code of codes) expect(code).toMatch(/^[A-Z_]+$/);
  });
});
