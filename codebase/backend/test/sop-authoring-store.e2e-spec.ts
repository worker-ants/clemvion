import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import type { DataSource } from 'typeorm';

import {
  findActiveAuthoringRunId,
  findAuthoringRunRow,
  listAuthoringRunRows,
} from '../src/modules/sop/authoring/sop-authoring-run.query';
import {
  beatAuthoringRun,
  cancelQueuedAuthoringRun,
  claimAuthoringRun,
  dropQueuedAuthoringRun,
  finishAuthoringRun,
  insertAuthoringRun,
  interruptStaleAuthoringRuns,
  requestAuthoringRunCancel,
  type SopAuthoringRunEnd,
  type SopAuthoringRunState,
} from '../src/modules/sop/authoring/sop-authoring-run.store';
import type { SopAuthoringProposal } from '../src/modules/sop/authoring/sop-authoring.types';
import { uniqueEmail, uniqueName } from './helpers/db';
import { openSopToolDataSource } from './helpers/sop-tool-executor';

/**
 * 작성 실행의 SQL 을 실제 Postgres 로 확인한다(NERV Task CLE-T-061X9H, 스펙 CLE-SOP-AUTHOR).
 *
 * HTTP 와 권한은 `sop-authoring.e2e-spec.ts` 가 본다. 여기서는 서비스와 워커가 쓰는 함수를 바로 불러 상태 전이 · 시한 ·
 * 보관 · 동시 요청을 본다. 절차집에서 끝나지 않은 작성 실행은 하나뿐이라 시험마다 절차집을 새로 만든다.
 */

const TIMEOUT_MS = 900_000;
const FAILED: SopAuthoringRunEnd = { status: 'failed', reason: 'model_error' };
const CANCELLED: SopAuthoringRunEnd = { status: 'cancelled' };

const proposalOf = (count: number): SopAuthoringProposal => ({
  items: Array.from({ length: count }, (_, i) => ({
    key: `concept-${i + 1}`,
    kind: 'concept' as const,
    definition: {
      id: `refund-${i + 1}`,
      classId: '문의유형',
      label: '환불',
    },
    conceptKeys: [],
    guideKeys: [],
    existingConceptIds: [],
    evidence: [{ text: '환불은 7일 안에 한다.', section: null, page: null }],
    droppedQuoteCount: 0,
    truncated: false,
    problems: [],
  })),
  neededTools: [],
  droppedItemCount: 0,
  unreadParts: [],
});
const completedWith = (count: number): SopAuthoringRunEnd => ({
  status: 'completed',
  proposal: proposalOf(count),
});
const stateOf = (
  over: Partial<SopAuthoringRunState> = {},
): SopAuthoringRunState => ({
  draftRevision: 3,
  progress: { phase: 'filling', done: 1, total: 4 },
  usage: { input: 20, output: 5 },
  ...over,
});

describe('작성 실행 SQL (e2e)', () => {
  let ds: DataSource;
  let userId: string;

  /** 절차집 하나와 그 절차집에서 작성 실행을 만들고 끝내는 도구 */
  async function setUp() {
    const workspaceId = randomUUID();
    const bookId = randomUUID();
    await ds.query(
      `INSERT INTO workspace (id, name, slug, type, owner_id) VALUES ($1, $2, $3, 'team', $4)`,
      [
        workspaceId,
        uniqueName('AUTHORING'),
        uniqueName('authoring').toLowerCase(),
        userId,
      ],
    );
    await ds.query(
      `INSERT INTO procedure_book (id, workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, $3, '{}'::jsonb, $4, $4)`,
      [bookId, workspaceId, uniqueName('authoring-book'), userId],
    );
    const scope = { workspaceId, bookId };
    const insert = (target = scope) =>
      ds.transaction((manager) =>
        insertAuthoringRun(manager, {
          scope: target,
          source: { kind: 'pdf', name: '환불 규정.pdf', chars: 1234 },
          modelConfigId: randomUUID(),
          model: 'stub-model',
          requestedBy: userId,
        }),
      );
    const queue = async (): Promise<string> => {
      const runId = await insert();
      if (runId === null) throw new Error('작성 실행을 만들지 못했다');
      return runId;
    };
    const start = async (): Promise<string> => {
      const runId = await queue();
      expect(await claimAuthoringRun(ds.manager, runId)).not.toBeNull();
      return runId;
    };
    const play = async (end: SopAuthoringRunEnd): Promise<string> => {
      const runId = await start();
      expect(await finishAuthoringRun(ds.manager, runId, end, stateOf())).toBe(
        true,
      );
      return runId;
    };
    const read = (runId: string) =>
      findAuthoringRunRow(ds.manager, scope, runId);
    const list = () => listAuthoringRunRows(ds.manager, scope);
    return { scope, insert, queue, start, play, read, list };
  }

  const ageBy = (runId: string, column: string, seconds: number) =>
    ds.query(
      `UPDATE sop_authoring_run SET ${column} = now() - make_interval(secs => $2) WHERE id = $1`,
      [runId, seconds],
    );

  beforeAll(async () => {
    ds = await openSopToolDataSource();
    userId = randomUUID();
    await ds.query(
      `INSERT INTO "user" (id, email, password_hash, name) VALUES ($1, $2, 'x', 'Authoring')`,
      [userId, uniqueEmail('authoring-store')],
    );
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it('요청한 값으로 만들고 시작 · 진행 · 완료를 차례로 남긴다', async () => {
    const { scope, queue, read, list } = await setUp();
    const runId = await queue();
    expect(await read(runId)).toMatchObject({
      id: runId,
      status: 'queued',
      sourceKind: 'pdf',
      sourceName: '환불 규정.pdf',
      sourceChars: 1234,
      model: 'stub-model',
      phase: null,
      phaseDone: 0,
      phaseTotal: 0,
      draftRevision: null,
      inputTokens: 0,
      outputTokens: 0,
      itemCount: null,
      proposal: null,
      startedAt: null,
      finishedAt: null,
    });
    expect(await findActiveAuthoringRunId(ds.manager, scope)).toBe(runId);

    expect(await claimAuthoringRun(ds.manager, runId)).toMatchObject({
      ...scope,
      id: runId,
      sourceChars: 1234,
      model: 'stub-model',
    });
    expect(
      await beatAuthoringRun(ds.manager, runId, stateOf(), TIMEOUT_MS),
    ).toEqual({ cancelRequested: false, timedOut: false });
    expect(await read(runId)).toMatchObject({
      status: 'running',
      phase: 'filling',
      phaseDone: 1,
      phaseTotal: 4,
      draftRevision: 3,
      inputTokens: 20,
      outputTokens: 5,
    });

    const last = stateOf({
      progress: { phase: 'assembling', done: 2, total: 2 },
      usage: { input: 90, output: 30 },
    });
    expect(
      await finishAuthoringRun(ds.manager, runId, completedWith(2), last),
    ).toBe(true);
    const done = await read(runId);
    expect(done).toMatchObject({
      status: 'completed',
      failureReason: null,
      phase: 'assembling',
      inputTokens: 90,
      outputTokens: 30,
      itemCount: 2,
      proposal: proposalOf(2),
    });
    expect(done?.finishedAt).toBeInstanceOf(Date);
    expect(await findActiveAuthoringRunId(ds.manager, scope)).toBeNull();
    const [listed] = await list();
    expect(listed).toMatchObject({ id: runId, itemCount: 2 });
    expect(listed).not.toHaveProperty('proposal');
  });

  it('한 절차집에서 동시에 만든 둘 가운데 하나만 남는다. 다른 절차집은 막지 않는다', async () => {
    const { insert, list } = await setUp();
    const other = await setUp();
    const made = await Promise.allSettled([insert(), insert(), other.insert()]);
    expect(
      made
        .map((m) => m.status)
        .slice(0, 2)
        .sort(),
    ).toEqual(['fulfilled', 'rejected']);
    expect(made[2].status).toBe('fulfilled');
    const failed = made.find((m) => m.status === 'rejected');
    expect(String((failed as PromiseRejectedResult).reason)).toContain(
      'uq_sop_authoring_run_procedure_book_active',
    );
    expect(await list()).toHaveLength(1);
  });

  it('다른 워크스페이스의 절차집에는 만들지 못하고 읽지도 못한다', async () => {
    const { scope, insert, queue } = await setUp();
    const other = await setUp();
    const crossed = { ...scope, workspaceId: other.scope.workspaceId };
    expect(await insert(crossed)).toBeNull();
    const runId = await queue();
    expect(await findAuthoringRunRow(ds.manager, crossed, runId)).toBeNull();
    expect(
      await findAuthoringRunRow(ds.manager, other.scope, runId),
    ).toBeNull();
    expect(await listAuthoringRunRows(ds.manager, crossed)).toEqual([]);
    expect(await findActiveAuthoringRunId(ds.manager, crossed)).toBeNull();
  });

  it('두 번 배달된 작업은 한 번만 시작하고 끝난 작성 실행은 다시 바뀌지 않는다', async () => {
    const { queue, read } = await setUp();
    const runId = await queue();
    const claims = await Promise.all([
      claimAuthoringRun(ds.manager, runId),
      claimAuthoringRun(ds.manager, runId),
    ]);
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    // 워커가 시작한 뒤에는 행을 지우거나 시작 전 취소로 끝내지 못한다
    expect(await dropQueuedAuthoringRun(ds.manager, runId)).toBe(false);
    expect(await cancelQueuedAuthoringRun(ds.manager, runId)).toBe(false);

    expect(
      await finishAuthoringRun(ds.manager, runId, completedWith(1), stateOf()),
    ).toBe(true);
    expect(
      await finishAuthoringRun(ds.manager, runId, CANCELLED, stateOf()),
    ).toBe(false);
    expect(
      await beatAuthoringRun(ds.manager, runId, stateOf(), TIMEOUT_MS),
    ).toBeNull();
    expect(await requestAuthoringRunCancel(ds.manager, runId)).toBe(false);
    expect(await read(runId)).toMatchObject({
      status: 'completed',
      cancelRequested: false,
      itemCount: 1,
    });
  });

  it('시작하기 전에 취소하면 바로 끝나고 도는 중에는 다음 진행 신호로 알린다', async () => {
    const { queue, start, read } = await setUp();
    const waiting = await queue();
    expect(await cancelQueuedAuthoringRun(ds.manager, waiting)).toBe(true);
    expect(await read(waiting)).toMatchObject({
      status: 'cancelled',
      cancelRequested: true,
      startedAt: null,
    });
    expect(await claimAuthoringRun(ds.manager, waiting)).toBeNull();

    const running = await start();
    expect(await requestAuthoringRunCancel(ds.manager, running)).toBe(true);
    const at = async () =>
      (
        await ds.query<{ at: Date }[]>(
          'SELECT cancel_requested_at AS at FROM sop_authoring_run WHERE id = $1',
          [running],
        )
      )[0].at;
    const first = await at();
    // 두 번 눌러도 처음 요청한 시각이 남는다
    expect(await requestAuthoringRunCancel(ds.manager, running)).toBe(true);
    expect(await at()).toEqual(first);
    expect(
      await beatAuthoringRun(ds.manager, running, stateOf(), TIMEOUT_MS),
    ).toEqual({ cancelRequested: true, timedOut: false });
    expect(
      await finishAuthoringRun(ds.manager, running, CANCELLED, stateOf()),
    ).toBe(true);
  });

  it('취소를 요청받은 작성 실행은 제안과 함께 끝내지 못한다', async () => {
    const { start, read } = await setUp();
    const runId = await start();
    expect(await requestAuthoringRunCancel(ds.manager, runId)).toBe(true);
    const finish = (end: SopAuthoringRunEnd) =>
      finishAuthoringRun(ds.manager, runId, end, stateOf());

    expect(await finish(completedWith(1))).toBe(false);
    expect(await read(runId)).toMatchObject({
      status: 'running',
      proposal: null,
    });
    expect(await finish(CANCELLED)).toBe(true);
    expect(await read(runId)).toMatchObject({
      status: 'cancelled',
      proposal: null,
    });
  });

  it('취소를 요청받았어도 실패는 실패로 끝낸다', async () => {
    const { start, read } = await setUp();
    const runId = await start();
    await requestAuthoringRunCancel(ds.manager, runId);

    expect(await finishAuthoringRun(ds.manager, runId, FAILED, stateOf())).toBe(
      true,
    );
    expect(await read(runId)).toMatchObject({ failureReason: 'model_error' });
  });

  it('목록에는 완료한 최근 5개와 마지막 실패 하나만 보인다', async () => {
    const { play, list } = await setUp();
    const runs: string[] = [];
    for (let i = 0; i < 6; i += 1) runs.push(await play(completedWith(1)));
    // 마지막 완료를 만든 뒤에는 지우는 때가 없어 여섯 개가 남아 있다.
    expect((await list()).map(({ id }) => id)).toEqual(runs.slice(1).reverse());

    await play(FAILED);
    const last = await play(FAILED);
    expect((await list()).map(({ id }) => id)).toEqual([
      last,
      ...runs.slice(1).reverse(),
    ]);
  });

  it('실행 시간의 상한은 시작한 시각부터 잰다', async () => {
    const { start } = await setUp();
    const runId = await start();
    await ageBy(runId, 'created_at', 1_000);
    const beat = () =>
      beatAuthoringRun(ds.manager, runId, stateOf(), TIMEOUT_MS);
    expect(await beat()).toMatchObject({ timedOut: false });
    await ageBy(runId, 'started_at', 901);
    expect(await beat()).toMatchObject({ timedOut: true });
  });

  it('큐에 넣지 못한 작성 실행은 행을 지운다', async () => {
    const { queue, read } = await setUp();
    const runId = await queue();
    expect(await dropQueuedAuthoringRun(ds.manager, runId)).toBe(true);
    expect(await read(runId)).toBeNull();
  });

  it('진행 신호가 60초 끊긴 것과 30분 넘게 시작하지 못한 것만 interrupted 로 닫는다', async () => {
    const interrupted = { status: 'failed', failureReason: 'interrupted' };
    const running = await setUp();
    const lost = await running.start();
    const sweep = (target = running) =>
      interruptStaleAuthoringRuns(ds.manager, target.scope);
    await ageBy(lost, 'heartbeat_at', 50);
    expect(await sweep()).toBe(false);
    await ageBy(lost, 'heartbeat_at', 61);
    // 다른 절차집을 정리할 때는 건드리지 않는다
    const waiting = await setUp();
    expect(await sweep(waiting)).toBe(false);
    expect(await sweep()).toBe(true);
    expect(await running.read(lost)).toMatchObject(interrupted);
    // 늦게 돌아온 워커의 결과는 버린다
    expect(
      await finishAuthoringRun(ds.manager, lost, completedWith(1), stateOf()),
    ).toBe(false);
    expect(await sweep()).toBe(false);

    const stuck = await waiting.queue();
    await ageBy(stuck, 'created_at', 1_700);
    expect(await sweep(waiting)).toBe(false);
    await ageBy(stuck, 'created_at', 1_801);
    expect(await sweep(waiting)).toBe(true);
    expect(await waiting.read(stuck)).toMatchObject(interrupted);
  });

  it('실패와 취소가 이어져도 완료한 최근 5개와 마지막 실패 하나가 남는다', async () => {
    const { play, queue, list } = await setUp();
    const completed: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      completed.push(await play(completedWith(1)));
      await play(i % 2 === 0 ? FAILED : CANCELLED);
      await play(FAILED);
    }
    const lastFailed = await play(CANCELLED);
    const next = await queue();
    const kept = await list();
    expect(kept.map(({ id }) => id)).toEqual([
      next,
      lastFailed,
      ...completed.slice(1).reverse(),
    ]);
    expect(kept.map(({ status }) => status)).toEqual([
      'queued',
      'cancelled',
      ...Array<string>(5).fill('completed'),
    ]);
  });

  it('남길 수를 넘은 것을 지울 때 다른 절차집의 것은 두고 만들지 못하면 지우지 않는다', async () => {
    const { insert, play, start, list } = await setUp();
    const other = await setUp();
    const untouched = await other.play(completedWith(1));
    await play(FAILED);
    await start();
    const before = await list();
    expect(before).toHaveLength(2);
    await expect(insert()).rejects.toThrow(
      /uq_sop_authoring_run_procedure_book_active/,
    );
    expect(await list()).toEqual(before);
    expect((await other.list()).map(({ id }) => id)).toEqual([untouched]);
  });
});
