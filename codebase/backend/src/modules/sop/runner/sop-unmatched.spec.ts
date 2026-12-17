import { NONE_CONCEPT_ID } from '../book';
import { recordUnmatched } from './sop-unmatched';
import type { SopTraceEvent } from './sop-runner.ports';
import type { SopMessageRoute, SopTurnRuntime } from './sop-turn-runtime';

interface Turn {
  askedWhat?: boolean;
  heardMessage?: boolean;
}

interface Fixture {
  route: SopMessageRoute | null;
  cases?: { id: string; concept?: string }[];
  turns?: Record<string, Turn>;
  events?: Pick<SopTraceEvent, 'type' | 'caseId' | 'data'>[];
}

/** 판정에 쓰는 것만 갖춘 가짜 런타임. 남긴 `unmatched` 이벤트를 돌려준다. */
function run(fixture: Fixture): { kind: unknown; caseId: string | null }[] {
  const emitted: { kind: unknown; caseId: string | null }[] = [];
  const rt = {
    messageRoute: fixture.route,
    state: {
      cases: (fixture.cases ?? []).map((item) => ({
        id: item.id,
        concept: item.concept ?? 'inq.status',
      })),
    },
    trace: {
      events: fixture.events ?? [],
      emit: (type: string, caseId: string | null, data: { kind: unknown }) => {
        expect(type).toBe('unmatched');
        emitted.push({ kind: data.kind, caseId });
      },
    },
    caseTurn: (id: string) => ({
      askedWhat: false,
      heardMessage: false,
      ...fixture.turns?.[id],
    }),
  } as unknown as SopTurnRuntime;
  recordUnmatched(rt);
  return emitted;
}

const route = (conceptNone: boolean, routed: string[] = []) => ({
  conceptNone,
  routed: new Set(routed),
});
const event = (
  type: string,
  caseId: string,
  data: Record<string, unknown> = {},
) => ({ type, caseId, data }) as SopTraceEvent;

describe('recordUnmatched', () => {
  it('메시지 라우팅 결과가 없으면 남기지 않는다', () => {
    expect(run({ route: null, cases: [{ id: 'c1' }] })).toEqual([]);
  });

  describe('concept', () => {
    it('개념이 해당 없고 받은 요청 건이 없으면 남긴다', () => {
      expect(run({ route: route(true) })).toEqual([
        { kind: 'concept', caseId: null },
      ]);
    });

    it('개념이 해당 없지 않으면 남기지 않는다', () => {
      expect(run({ route: route(false) })).toEqual([]);
    });

    it('개념 라우팅으로 받고 되묻지 않은 요청 건이 있으면 남기지 않는다', () => {
      expect(
        run({ route: route(true, ['c1']), cases: [{ id: 'c1' }] }),
      ).toEqual([]);
    });

    it('개념 라우팅으로 받았어도 되물었으면 받은 것으로 세지 않는다', () => {
      expect(
        run({
          route: route(true, ['c1']),
          cases: [{ id: 'c1' }],
          turns: { c1: { askedWhat: true } },
        }),
      ).toEqual([{ kind: 'concept', caseId: null }]);
    });

    it.each([
      ['전이', event('transition', 'c1')],
      ['거절', event('declined', 'c1')],
      ['선택지 답', event('choice', 'c1', { state: 'chosen' })],
      [
        '조건으로 뺀 후보를 말로 고른 선택지',
        event('choice', 'c1', {
          state: 'unmatched',
          via: 'message',
          procedureId: 'p',
        }),
      ],
      ['고객 값', event('acquire', 'c1', { ok: true, source: 'user' })],
      [
        '분류한 고객 값',
        event('acquire', 'c1', { ok: true, source: 'user-classified' }),
      ],
    ])('메시지를 처리한 요청 건이 %s 를 남기면 받은 것이다', (_name, item) => {
      expect(
        run({
          route: route(true),
          cases: [{ id: 'c1' }],
          turns: { c1: { heardMessage: true } },
          events: [item],
        }),
      ).toEqual([]);
    });

    it.each([
      ['고르지 못한 선택지', event('choice', 'c1', { state: 'unmatched' })],
      [
        '입력으로 답한 선택지',
        event('choice', 'c1', {
          state: 'unmatched',
          via: 'choice',
          procedureId: 'p',
        }),
      ],
      ['실패한 고객 값', event('acquire', 'c1', { ok: false, source: 'user' })],
      [
        '시스템이 채운 값',
        event('acquire', 'c1', { ok: true, source: 'tool' }),
      ],
      ['관계 없는 이벤트', event('case', 'c1')],
    ])('%s 만 있으면 받은 것이 아니다', (_name, item) => {
      expect(
        run({
          route: route(true),
          cases: [{ id: 'c1' }],
          turns: { c1: { heardMessage: true } },
          events: [item],
        }),
      ).toEqual([{ kind: 'concept', caseId: null }]);
    });

    it('메시지를 듣지 않은 요청 건의 이벤트는 받은 것으로 세지 않는다', () => {
      expect(
        run({
          route: route(true),
          cases: [{ id: 'c1' }],
          events: [event('transition', 'c1')],
        }),
      ).toEqual([{ kind: 'concept', caseId: null }]);
    });

    it('다른 요청 건의 이벤트는 받은 것으로 세지 않는다', () => {
      expect(
        run({
          route: route(true),
          cases: [{ id: 'c1' }, { id: 'c2' }],
          turns: { c1: { heardMessage: true }, c2: { heardMessage: true } },
          events: [event('transition', 'c9')],
        }),
      ).toEqual([{ kind: 'concept', caseId: null }]);
    });
  });

  describe('procedure', () => {
    const asking = { c1: { heardMessage: true, askedWhat: true } };

    it('메시지를 듣고 되물은 요청 건이 있고 아무도 받지 않았으면 그 요청 건으로 남긴다', () => {
      expect(
        run({ route: route(false), cases: [{ id: 'c1' }], turns: asking }),
      ).toEqual([{ kind: 'procedure', caseId: 'c1' }]);
    });

    it('메시지를 듣지 않았거나 되묻지 않았으면 남기지 않는다', () => {
      expect(
        run({
          route: route(false),
          cases: [{ id: 'c1' }, { id: 'c2' }],
          turns: {
            c1: { heardMessage: false, askedWhat: true },
            c2: { heardMessage: true, askedWhat: false },
          },
        }),
      ).toEqual([]);
    });

    it('개념이 해당 없는 요청 건은 건너뛴다', () => {
      expect(
        run({
          route: route(false),
          cases: [{ id: 'c1', concept: NONE_CONCEPT_ID }],
          turns: asking,
        }),
      ).toEqual([]);
    });

    it('진입 절차를 추리지 못한 요청 건은 에러로 보아 남기지 않는다', () => {
      expect(
        run({
          route: route(false),
          cases: [{ id: 'c1' }],
          turns: asking,
          events: [
            event('candidates', 'c1', { narrowFailed: 'embedding_failed' }),
          ],
        }),
      ).toEqual([]);
    });

    it('다른 요청 건의 추리기 실패는 이 요청 건에 영향을 주지 않는다', () => {
      expect(
        run({
          route: route(false),
          cases: [{ id: 'c1' }],
          turns: asking,
          events: [
            event('candidates', 'c2', { narrowFailed: 'embedding_failed' }),
          ],
        }),
      ).toEqual([{ kind: 'procedure', caseId: 'c1' }]);
    });

    it('다른 요청 건이 메시지를 받았으면 남기지 않는다', () => {
      expect(
        run({
          route: route(false, ['c2']),
          cases: [{ id: 'c1' }, { id: 'c2' }],
          turns: asking,
        }),
      ).toEqual([]);
    });

    it('되물은 요청 건이 둘이고 아무도 받지 않았으면 둘 다 남긴다', () => {
      expect(
        run({
          route: route(false, ['c1', 'c2']),
          cases: [{ id: 'c1' }, { id: 'c2' }],
          turns: {
            ...asking,
            c2: { heardMessage: true, askedWhat: true },
          },
        }),
      ).toEqual([
        { kind: 'procedure', caseId: 'c1' },
        { kind: 'procedure', caseId: 'c2' },
      ]);
    });

    it('개념 해당 없음과 되물은 요청 건이 함께 있으면 둘 다 남긴다', () => {
      expect(
        run({ route: route(true), cases: [{ id: 'c1' }], turns: asking }),
      ).toEqual([
        { kind: 'concept', caseId: null },
        { kind: 'procedure', caseId: 'c1' },
      ]);
    });
  });
});
