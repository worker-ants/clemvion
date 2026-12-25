/**
 * 같은 실행에서 SOP 에이전트 노드에 다시 들어가는 경우. 실제 runner 를 가짜 LLM 과 가짜 도구로 돌린다.
 * 근거: NERV `CLE-NODE-SOP-CARRY` 「다시 들어온 노드」, `CLE-SOP-TURN-RESIL` 「실행 키」.
 *
 * 쓰기 호출의 실행 키는 실행 · 노드 · 요청 건 · 보류 action 넷이다. 요청 건 번호가 방문마다 1 부터 시작하면 두 번째
 * 방문의 쓰기가 첫 방문의 키와 같아져 보내지지 않고 앞 결과가 되돌아온다.
 */
import { toolFail } from '../../../modules/sop/runner/__tests__/sop-fakes';
import { turnErrorOutputOf } from '../../core/turn-error-output';
import {
  cancelVisit,
  caseIds,
  confirmCard,
  enter,
  metaOf,
  say,
  stored,
  world,
  type Output,
  type World,
} from './__tests__/sop-visit';

const sentOrders = (env: World): unknown[] =>
  env.sent.map((item) => item.orderNo);

describe('SopAgentHandler 다시 들어온 노드의 쓰기', () => {
  it('두 번째 방문의 취소도 실제로 보낸다', async () => {
    const env = world();
    const first = await cancelVisit(env, 'A100');
    expect(first.port).toBe('completed');

    const second = await cancelVisit(env, 'A200', stored(first));

    expect(second.port).toBe('completed');
    expect(sentOrders(env)).toEqual(['A100', 'A200']);
    expect(new Set(env.sent.map((item) => item.key)).size).toBe(2);
  });

  it('요청 건 번호를 앞 방문에 이어서 매기고 끝난 출력에 마지막 번호를 남긴다', async () => {
    const env = world();
    const first = await cancelVisit(env, 'A100');
    expect(caseIds(first)).toEqual(['c1']);
    expect(metaOf(first).openedCaseCount).toBe(1);

    const second = await cancelVisit(env, 'A200', stored(first));

    // 대화는 새로 시작하므로 앞 방문의 요청 건은 목록에 없다.
    expect(caseIds(second)).toEqual(['c2']);
    expect(metaOf(second).openedCaseCount).toBe(2);
  });

  it('같은 방문을 다시 돌면 번호와 실행 키가 같아 쓰기를 두 번 보내지 않는다', async () => {
    const env = world();
    const first = stored(await cancelVisit(env, 'A100'));

    // 두 번째 방문이 끝나기 전에 서버가 멈춰 노드를 처음부터 다시 돈다. 저장된 앞 출력은 첫 방문의 것이다.
    const crashed = await cancelVisit(env, 'A200', first);
    const rerun = await cancelVisit(env, 'A200', first);

    expect(caseIds(crashed)).toEqual(['c2']);
    expect(caseIds(rerun)).toEqual(['c2']);
    expect(sentOrders(env)).toEqual(['A100', 'A200']);
  });

  it('요청 건을 열지 않고 끝난 방문도 읽은 번호를 넘긴다', async () => {
    const env = world();
    const first = stored(await cancelVisit(env, 'A100'));
    const waiting = await enter(env, first);
    const ended = stored(
      env.handler.endMultiTurnConversation(
        waiting._resumeState as Record<string, unknown>,
        'user_ended',
      ),
    );
    expect(ended.port).toBe('user_ended');
    expect(caseIds(ended)).toEqual([]);
    expect(metaOf(ended).openedCaseCount).toBe(1);

    await cancelVisit(env, 'A200', ended);

    expect(sentOrders(env)).toEqual(['A100', 'A200']);
  });

  it('첫 진입 확인에 실패해 error 포트로 끝난 방문도 읽은 번호를 넘긴다', async () => {
    const env = world();
    const first = stored(await cancelVisit(env, 'A100'));
    jest.mocked(env.runtime.check).mockResolvedValueOnce({
      ok: false,
      failure: { code: 'SOP_BOOK_NOT_APPROVED' },
    });
    const failed = stored(await enter(env, first));
    expect(failed.port).toBe('error');
    expect(metaOf(failed).openedCaseCount).toBe(1);

    await cancelVisit(env, 'A200', failed);

    expect(sentOrders(env)).toEqual(['A100', 'A200']);
  });

  it('턴 에러로 끝난 출력에도 마지막 번호를 남긴다', async () => {
    const env = world();
    const first = stored(await cancelVisit(env, 'A100'));
    const waiting = await enter(env, first);
    jest.mocked(env.runtime.runTurn).mockRejectedValueOnce(new Error('boom'));

    const error = await say(env, waiting, 'A200 주문 취소해 주세요').then(
      () => null,
      (err: unknown) => err,
    );

    const failed = turnErrorOutputOf(error)?.output;
    expect(failed).toBeDefined();
    expect((failed as Output).port).toBe('error');
    expect(metaOf(failed).openedCaseCount).toBe(1);
  });

  it('처리를 넘긴 방문 뒤에도 번호를 이어 간다', async () => {
    const env = world();
    const cancel = env.ports.tools.handlers['orders.cancel'];
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('unavailable', 'DOWN');
    const first = await cancelVisit(env, 'A100');
    expect(first.port).toBe('handoff');
    expect(metaOf(first).openedCaseCount).toBe(1);

    env.ports.tools.handlers['orders.cancel'] = cancel;
    const second = await cancelVisit(env, 'A200', stored(first));

    expect(caseIds(second)).toEqual(['c2']);
    expect(sentOrders(env)).toEqual(['A200']);
  });

  it('체크포인트를 읽지 못하고 끝난 방문도 번호는 넘긴다', async () => {
    const env = world();
    const card = await say(env, await enter(env), 'A100 주문 취소해 주세요');
    const state = card._resumeState as Record<string, unknown>;

    const ended = env.handler.endMultiTurnConversation(
      { ...state, sopStateVersion: 999 },
      'user_ended',
    );
    expect(caseIds(ended)).toEqual([]);
    expect(metaOf(ended).openedCaseCount).toBe(1);

    const broken = env.handler.endMultiTurnConversation(
      { ...state, state: 'broken' },
      'user_ended',
    );
    expect(metaOf(broken).openedCaseCount).toBe(0);
  });

  it('입력을 기다리는 출력에는 번호를 싣지 않는다. 체크포인트에 이미 있다', async () => {
    const env = world();
    const waiting = await enter(env);
    expect(metaOf(waiting)).not.toHaveProperty('openedCaseCount');
    const card = await say(env, waiting, 'A100 주문 취소해 주세요');
    expect(metaOf(card)).not.toHaveProperty('openedCaseCount');
    expect(card).toHaveProperty(
      ['_resumeState', 'state', 'counters', 'caseSeq'],
      1,
    );
  });
});

describe('SopAgentHandler 번호가 없는 옛 출력 뒤의 방문', () => {
  /** 번호를 남기기 전 버전이 저장한 출력 */
  function legacy(output: Output, cases?: unknown): Output {
    const copy = stored(output) as {
      meta: Record<string, unknown>;
      output: { result: Record<string, unknown> };
    };
    delete copy.meta.openedCaseCount;
    if (cases !== undefined) copy.output.result.cases = cases;
    return copy as unknown as Output;
  }

  it('요청 건 목록에서 가장 큰 번호의 다음부터 매긴다', async () => {
    const env = world();
    const first = legacy(await cancelVisit(env, 'A100'), [
      { caseId: 'c1' },
      { caseId: 'c12' },
      { caseId: 'c3' },
      { caseId: 'other' },
    ]);

    const second = await cancelVisit(env, 'A200', first);

    expect(caseIds(second)).toEqual(['c13']);
    expect(sentOrders(env)).toEqual(['A100', 'A200']);
  });

  it.each([
    ['목록이 비었으면', []],
    ['목록을 읽을 수 없으면', 'broken'],
  ])('%s 1 부터 매긴다', async (_label, cases) => {
    const env = world();
    const first = legacy(await cancelVisit(env, 'A100'), cases);
    const waiting = await enter(env, first);
    expect(waiting).toHaveProperty(
      ['_resumeState', 'state', 'counters', 'caseSeq'],
      0,
    );
  });

  it('번호가 0 이상의 정수가 아니면 목록에서 정한다', async () => {
    const env = world();
    const first = stored(await cancelVisit(env, 'A100'));
    metaOf(first).openedCaseCount = -4;

    const second = await cancelVisit(env, 'A200', first);

    expect(caseIds(second)).toEqual(['c2']);
  });

  it('배포 전부터 입력을 기다리던 방문은 체크포인트의 번호를 이어 쓰고 끝날 때 남긴다', async () => {
    const env = world();
    const card = await say(env, await enter(env), 'A100 주문 취소해 주세요');
    // 체크포인트는 JSON 으로 저장했다가 읽는다. 옛 버전이 저장한 상태에도 `caseSeq` 는 있다.
    const resumed = {
      _resumeState: JSON.parse(JSON.stringify(card._resumeState)) as unknown,
    } as Output;

    const ended = await confirmCard(env, resumed);

    expect(caseIds(ended)).toEqual(['c1']);
    expect(metaOf(ended).openedCaseCount).toBe(1);
  });
});
