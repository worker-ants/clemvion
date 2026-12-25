import {
  buildInboxHistory,
  type SopInboxHistoryEvent,
} from './sop-inbox-history';

const start = (
  turnIndex: number,
  input: unknown,
  extra: Record<string, unknown> = {},
): SopInboxHistoryEvent => ({
  turnIndex,
  type: 'turn_start',
  data: { input, ...extra },
});
const message = (turnIndex: number, text: string) =>
  start(turnIndex, { kind: 'message', text });
const reply = (turnIndex: number, text: string): SopInboxHistoryEvent => ({
  turnIndex,
  type: 'reply',
  data: { text },
});
const end = (turnIndex: number, reason = 'answered'): SopInboxHistoryEvent => ({
  turnIndex,
  type: 'turn_end',
  data: { reason },
});

const labels = (id: string) => (id === 'refund.request' ? '환불 접수' : null);
const build = (events: SopInboxHistoryEvent[], limit = 20) =>
  buildInboxHistory(events, labels, limit);

describe('buildInboxHistory', () => {
  it('턴마다 고객 글과 응답을 runner 와 같은 모양으로 잇는다', () => {
    expect(
      build([
        message(1, '환불하려고요'),
        reply(1, '주문번호를 알려 주세요'),
        end(1),
        message(2, '1234'),
        reply(2, '확인했습니다'),
        end(2),
      ]),
    ).toEqual([
      { role: 'customer', text: '환불하려고요' },
      { role: 'agent', text: '주문번호를 알려 주세요' },
      { role: 'customer', text: '1234' },
      { role: 'agent', text: '확인했습니다' },
    ]);
  });

  it('확인 카드와 선택은 한 줄로 적는다. 최신 버전에 없는 절차는 ID 로 적는다', () => {
    const confirmation = (turn: number, decision: string) =>
      start(turn, { kind: 'confirmation', decision });
    const choice = (turn: number, procedureId: string) =>
      start(turn, { kind: 'choice', procedureId });
    expect(
      build([
        confirmation(1, 'confirm'),
        end(1),
        confirmation(2, 'cancel'),
        end(2),
        confirmation(3, 'modify'),
        end(3),
        choice(4, 'refund.request'),
        end(4),
        choice(5, 'gone.procedure'),
        end(5),
      ]),
    ).toEqual([
      { role: 'customer', text: '확인 카드: 확정', input: 'confirmation' },
      { role: 'customer', text: '확인 카드: 취소', input: 'confirmation' },
      { role: 'customer', text: '확인 카드: 수정', input: 'confirmation' },
      { role: 'customer', text: '선택: 환불 접수', input: 'choice' },
      { role: 'customer', text: '선택: gone.procedure', input: 'choice' },
    ]);
  });

  it('에러로 끝난 시도는 고객 글과 응답을 모두 뺀다', () => {
    expect(
      build([
        message(1, '첫 시도'),
        reply(1, '문제가 생겼습니다'),
        end(1, 'error'),
        message(1, '다시 실행한 글'),
        reply(1, '안내드립니다'),
        end(1),
      ]),
    ).toEqual([
      { role: 'customer', text: '다시 실행한 글' },
      { role: 'agent', text: '안내드립니다' },
    ]);
  });

  it('turn_end 의 끝난 이유가 지워졌거나 turn_end 가 없어도 에러로 보지 않는다', () => {
    expect(
      build([
        message(1, '가'),
        { turnIndex: 1, type: 'turn_end', data: {} },
        message(2, '나'),
        reply(2, '다'),
      ]).map((entry) => entry.text),
    ).toEqual(['가', '나', '다']);
  });

  it('크기 상한으로 지워진 입력은 빼고 응답은 남긴다', () => {
    expect(
      build([
        { turnIndex: 1, type: 'turn_start', data: { truncated: ['input'] } },
        reply(1, '안내드립니다'),
        end(1),
      ]),
    ).toEqual([{ role: 'agent', text: '안내드립니다' }]);
  });

  it('최근 항목만 상한까지 남긴다', () => {
    const events = [1, 2, 3].flatMap((turn) => [
      message(turn, `글 ${turn}`),
      reply(turn, `답 ${turn}`),
      end(turn),
    ]);
    expect(build(events, 3).map((entry) => entry.text)).toEqual([
      '답 2',
      '글 3',
      '답 3',
    ]);
    expect(build(events, 0)).toEqual([]);
  });
});
