import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import type { DataSource } from 'typeorm';

import {
  appendScenarioTurn,
  beatScenarioRun,
  claimScenarioRun,
  dropQueuedScenarioRun,
  finishScenarioRun,
  finishScenarioResult,
  insertScenarioRun,
  interruptStaleScenarioRuns,
  listScenarioRunWork,
  lockScenariosForRun,
  requestScenarioRunCancel,
  startScenarioResult,
} from '../src/modules/sop/scenarios/sop-scenario-run.store';
import type { SopScenarioResultStatus } from '../src/modules/sop/scenarios/sop-scenario.types';
import { uniqueEmail, uniqueName } from './helpers/db';
import { openSopToolDataSource } from './helpers/sop-tool-executor';

/**
 * 시나리오 실행의 SQL 을 실제 Postgres 로 확인한다(NERV Task CLE-T-SQXE4V, 스펙 CLE-SOP-SCENARIO).
 *
 * HTTP 와 권한은 `sop-scenario.e2e-spec.ts` 가 본다. 여기서는 워커가 쓰는 함수를 바로 불러 시한 · 취소 · 정리 · 동시 요청을 본다.
 * 시험마다 워크스페이스와 절차집을 새로 만든다. 워크스페이스에서 끝나지 않은 실행은 하나뿐이라 서로 막지 않게 한다.
 */

const DEFINITION = { turns: [{ input: { kind: 'message', text: '안녕' } }] };
const turnOf = (input: number) => ({ usage: { input, output: 0 } });
type Finished = Extract<
  SopScenarioResultStatus,
  'passed' | 'failed' | 'unjudged'
>;

describe('시나리오 실행 SQL (e2e)', () => {
  let ds: DataSource;
  let userId: string;

  async function insertBook(): Promise<{
    workspaceId: string;
    bookId: string;
  }> {
    const workspaceId = randomUUID();
    await ds.query(
      `INSERT INTO workspace (id, name, slug, type, owner_id) VALUES ($1, $2, $3, 'team', $4)`,
      [
        workspaceId,
        uniqueName('SCENARIO'),
        uniqueName('scenario').toLowerCase(),
        userId,
      ],
    );
    return { workspaceId, bookId: await addBook(workspaceId) };
  }
  async function addBook(workspaceId: string): Promise<string> {
    const bookId = randomUUID();
    await ds.query(
      `INSERT INTO procedure_book (id, workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, $3, '{}'::jsonb, $4, $4)`,
      [bookId, workspaceId, uniqueName('scenario-book'), userId],
    );
    return bookId;
  }

  /** 절차집 하나와 시나리오 `count` 개, 그 절차집에서 시나리오를 돌리는 도구 */
  async function setUp(count: number) {
    const scope = await insertBook();
    const scenarioIds: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = randomUUID();
      await ds.query(
        `INSERT INTO sop_scenario (id, workspace_id, procedure_book_id, name, definition, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
        [
          id,
          scope.workspaceId,
          scope.bookId,
          `s${i}`,
          JSON.stringify(DEFINITION),
          userId,
        ],
      );
      scenarioIds.push(id);
    }
    const queue = (
      ids: readonly string[] = scenarioIds,
      bookId = scope.bookId,
    ) =>
      ds.transaction((manager) =>
        insertScenarioRun(manager, {
          scope: { ...scope, bookId },
          target: { draftRevision: 1, version: null },
          modelConfigId: randomUUID(),
          model: 'stub-model',
          requestedBy: userId,
          scenarioIds: ids,
        }),
      );
    /** 시나리오를 돌려 끝낸다. `outcomes` 가 모자란 시나리오는 시작하지 못한 채로 남아 `skipped` 가 된다. */
    const play = async (
      ids: readonly string[],
      outcomes: readonly Finished[],
      end: 'completed' | 'cancelled' = 'completed',
    ): Promise<string> => {
      const runId = await queue(ids);
      expect(await claimScenarioRun(ds.manager, runId)).not.toBeNull();
      const works = await listScenarioRunWork(ds.manager, runId);
      for (const [i, status] of outcomes.entries()) {
        const { resultId } = works[i];
        expect(await startScenarioResult(ds.manager, resultId)).toBe(true);
        expect(
          await finishScenarioResult(ds.manager, resultId, {
            status,
            stopReason: null,
          }),
        ).toBe(true);
      }
      expect(
        await finishScenarioRun(ds, runId, 'running', { status: end }),
      ).toBe(true);
      return runId;
    };
    return { ...scope, scenarioIds, queue, play };
  }

  const runOf = async (runId: string) =>
    (
      await ds.query<Record<string, unknown>[]>(
        `SELECT status, failure_reason, input_tokens, output_tokens, finished_at IS NOT NULL AS finished
           FROM sop_scenario_run WHERE id = $1`,
        [runId],
      )
    )[0];
  const statusesOf = async (runId: string) =>
    (
      await ds.query<{ status: string }[]>(
        'SELECT status FROM sop_scenario_result WHERE run_id = $1 ORDER BY position',
        [runId],
      )
    ).map((row) => row.status);
  const ageBy = (runId: string, column: string, seconds: number) =>
    ds.query(
      `UPDATE sop_scenario_run SET ${column} = now() - make_interval(secs => $2) WHERE id = $1`,
      [runId, seconds],
    );

  /** 잠금을 기다리는 연결이 생길 때까지 기다린다(e2e 는 한 워커로 돈다). */
  async function waitForLockWaiter(): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const waiting = await ds.query<unknown[]>(
        `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (waiting.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('잠금을 기다리는 연결이 없다');
  }

  beforeAll(async () => {
    ds = await openSopToolDataSource();
    userId = randomUUID();
    await ds.query(
      `INSERT INTO "user" (id, email, password_hash, name) VALUES ($1, $2, 'x', 'Scenario')`,
      [userId, uniqueEmail('scenario-store')],
    );
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it('적은 순서대로 결과 행을 만들고 요청할 때의 정의와 revision 을 고정한다', async () => {
    const { scenarioIds, queue } = await setUp(3);
    await ds.query('UPDATE sop_scenario SET revision = 4 WHERE id = $1', [
      scenarioIds[1],
    ]);
    const order = [scenarioIds[2], scenarioIds[1], scenarioIds[0]];
    const runId = await queue(order);
    await ds.query(
      `UPDATE sop_scenario SET revision = revision + 1, definition = '{"turns":[]}'::jsonb WHERE id = ANY($1::uuid[])`,
      [scenarioIds],
    );
    expect(
      await ds.query(
        `SELECT scenario_id, scenario_revision, definition FROM sop_scenario_result WHERE run_id = $1 ORDER BY position`,
        [runId],
      ),
    ).toEqual(
      order.map((scenario_id, i) => ({
        scenario_id,
        scenario_revision: i === 1 ? 4 : 1,
        definition: DEFINITION,
      })),
    );
  });

  it('돌릴 시나리오를 잠그는 동안 고치지 못한다. 다른 절차집의 시나리오는 찾지 못한다', async () => {
    const { workspaceId, bookId, scenarioIds } = await setUp(1);
    const other = await setUp(1);
    await ds.transaction(async (manager) => {
      const locked = await lockScenariosForRun(
        manager,
        { workspaceId, bookId },
        [...scenarioIds, ...other.scenarioIds],
      );
      expect([...(locked?.keys() ?? [])]).toEqual(scenarioIds);
      await expect(
        ds.transaction(async (rival) => {
          await rival.query(`SET LOCAL lock_timeout = '200ms'`);
          await rival.query(
            'UPDATE sop_scenario SET revision = 2 WHERE id = $1',
            [scenarioIds[0]],
          );
        }),
      ).rejects.toThrow(/lock timeout/);
    });
    expect(
      await lockScenariosForRun(
        ds.manager,
        { workspaceId: other.workspaceId, bookId },
        scenarioIds,
      ),
    ).toBeNull();
  });

  it('워크스페이스에서 동시에 만든 둘 가운데 하나만 남는다', async () => {
    const { workspaceId, queue } = await setUp(1);
    const secondBook = await addBook(workspaceId);
    const made = await Promise.allSettled([queue(), queue([], secondBook)]);
    expect(made.map((m) => m.status).sort()).toEqual(['fulfilled', 'rejected']);
    const failed = made.find((m) => m.status === 'rejected');
    expect(String((failed as PromiseRejectedResult).reason)).toContain(
      'uq_sop_scenario_run_workspace_active',
    );
  });

  it('두 번 배달된 작업과 취소된 실행은 시작하지 못한다', async () => {
    const { queue } = await setUp(1);
    const first = await queue();
    const claims = await Promise.all([
      claimScenarioRun(ds.manager, first),
      claimScenarioRun(ds.manager, first),
    ]);
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    expect(await dropQueuedScenarioRun(ds.manager, first)).toBe(false);
    // 상태를 읽은 뒤 바뀐 실행은 끝내지 못한다. 먼저 끝낸 쪽의 상태가 남는다
    const finish = (
      from: 'queued' | 'running',
      status: 'completed' | 'cancelled',
    ) => finishScenarioRun(ds, first, from, { status });
    expect(await finish('queued', 'cancelled')).toBe(false);
    expect(await finish('running', 'completed')).toBe(true);
    expect(await finish('running', 'cancelled')).toBe(false);
    expect(await runOf(first)).toMatchObject({ status: 'completed' });

    const second = await queue();
    await finishScenarioRun(ds, second, 'queued', { status: 'cancelled' });
    expect(await claimScenarioRun(ds.manager, second)).toBeNull();
    expect(await statusesOf(second)).toEqual(['skipped']);
  });

  it('큐에 넣지 못한 실행은 결과까지 지워지고 바로 새로 만들 수 있다', async () => {
    const { queue } = await setUp(2);
    const runId = await queue();
    expect(await statusesOf(runId)).toEqual(['pending', 'pending']);
    // 끝나지 않은 실행이 있는 동안에는 만들지 못한다
    await expect(queue()).rejects.toThrow(
      /uq_sop_scenario_run_workspace_active/,
    );

    expect(await dropQueuedScenarioRun(ds.manager, runId)).toBe(true);
    expect(await runOf(runId)).toBeUndefined();
    expect(await statusesOf(runId)).toEqual([]);
    expect(await dropQueuedScenarioRun(ds.manager, runId)).toBe(false);

    const next = await queue();
    expect(await runOf(next)).toMatchObject({ status: 'queued' });
    // 시한이 지난 뒤에 들어간 작업이 배달돼도 시작할 행이 없다
    expect(await claimScenarioRun(ds.manager, runId)).toBeNull();
    expect(await claimScenarioRun(ds.manager, next)).not.toBeNull();
  });

  it('진행 신호가 토큰을 남기고 취소 요청과 15분 시한을 알린다', async () => {
    const { queue } = await setUp(1);
    const runId = await queue();
    const beat = (input: number) =>
      beatScenarioRun(ds.manager, runId, { input, output: 2 });
    expect(await beat(1)).toBeNull();
    await claimScenarioRun(ds.manager, runId);
    expect(await beat(10)).toEqual({ cancelRequested: false, timedOut: false });
    expect(await runOf(runId)).toMatchObject({
      input_tokens: 10,
      output_tokens: 2,
    });

    await ageBy(runId, 'started_at', 14 * 60 + 50);
    expect(await beat(10)).toMatchObject({ timedOut: false });
    await ageBy(runId, 'started_at', 15 * 60);
    expect(await beat(10)).toMatchObject({ timedOut: true });
    await requestScenarioRunCancel(ds.manager, runId);
    expect(await beat(10)).toMatchObject({ cancelRequested: true });

    const [{ resultId }] = await listScenarioRunWork(ds.manager, runId);
    await startScenarioResult(ds.manager, resultId);
    expect(await appendScenarioTurn(ds.manager, resultId, turnOf(1))).toBe(
      true,
    );
    expect(await appendScenarioTurn(ds.manager, resultId, turnOf(2))).toBe(
      true,
    );
    await finishScenarioRun(ds, runId, 'running', {
      status: 'failed',
      reason: 'timeout',
    });
    // 끝난 턴은 남고 끝난 뒤에 온 값은 쓰지 않는다. 토큰은 마지막 신호의 값이다
    expect(await appendScenarioTurn(ds.manager, resultId, turnOf(3))).toBe(
      false,
    );
    expect(await beat(99)).toBeNull();
    expect(
      await ds.query(
        'SELECT status, turns FROM sop_scenario_result WHERE id = $1',
        [resultId],
      ),
    ).toEqual([{ status: 'skipped', turns: [turnOf(1), turnOf(2)] }]);
    expect(await runOf(runId)).toEqual({
      status: 'failed',
      failure_reason: 'timeout',
      input_tokens: 10,
      output_tokens: 2,
      finished: true,
    });
  });

  it('취소를 요청받은 실행은 completed 로 끝내지 못한다. cancelled 로 끝내도 끝난 결과와 토큰은 남는다', async () => {
    const { queue } = await setUp(1);
    const runId = await queue();
    await claimScenarioRun(ds.manager, runId);
    const [{ resultId }] = await listScenarioRunWork(ds.manager, runId);
    await startScenarioResult(ds.manager, resultId);
    await finishScenarioResult(ds.manager, resultId, {
      status: 'passed',
      stopReason: null,
    });
    // 마지막 진행 신호 뒤에 온 취소라 워커는 모르고 completed 로 끝내려 한다
    await requestScenarioRunCancel(ds.manager, runId);
    const finish = (status: 'completed' | 'cancelled') =>
      finishScenarioRun(
        ds,
        runId,
        'running',
        { status },
        { input: 7, output: 3 },
      );
    expect(await finish('completed')).toBe(false);
    expect(await runOf(runId)).toMatchObject({
      status: 'running',
      finished: false,
    });
    expect(await finish('cancelled')).toBe(true);
    expect(await runOf(runId)).toEqual({
      status: 'cancelled',
      failure_reason: null,
      input_tokens: 7,
      output_tokens: 3,
      finished: true,
    });
    expect(await statusesOf(runId)).toEqual(['passed']);
  });

  it('취소를 요청받은 실행도 그 사이 실패하면 failed 로 끝난다', async () => {
    const { queue } = await setUp(1);
    const runId = await queue();
    await claimScenarioRun(ds.manager, runId);
    await requestScenarioRunCancel(ds.manager, runId);
    expect(
      await finishScenarioRun(ds, runId, 'running', {
        status: 'failed',
        reason: 'draft_changed',
      }),
    ).toBe(true);
    expect(await runOf(runId)).toMatchObject({
      status: 'failed',
      failure_reason: 'draft_changed',
      finished: true,
    });
    expect(await statusesOf(runId)).toEqual(['skipped']);
  });

  it.each([
    ['running', 'heartbeat_at', 55, 61],
    ['queued', 'created_at', 30 * 60 - 5, 30 * 60 + 1],
  ])(
    '%s 는 %s 가 시한을 넘겼을 때만 interrupted 가 된다',
    async (status, column, before, after) => {
      const { workspaceId, queue } = await setUp(2);
      const runId = await queue();
      if (status === 'running') await claimScenarioRun(ds.manager, runId);
      await ageBy(runId, column, before);
      await interruptStaleScenarioRuns(ds, workspaceId);
      expect(await runOf(runId)).toMatchObject({ status, finished: false });

      await ageBy(runId, column, after);
      // 다른 워크스페이스의 요청은 건드리지 않는다
      await interruptStaleScenarioRuns(ds, randomUUID());
      expect(await runOf(runId)).toMatchObject({ status });
      // 함께 읽은 두 요청이 동시에 바꿔도 한 번만 바뀐다
      await Promise.all([
        interruptStaleScenarioRuns(ds, workspaceId),
        interruptStaleScenarioRuns(ds, workspaceId),
      ]);
      expect(await runOf(runId)).toMatchObject({
        status: 'failed',
        failure_reason: 'interrupted',
        finished: true,
      });
      expect(await statusesOf(runId)).toEqual(['skipped', 'skipped']);
    },
  );

  it('낡은 실행으로 읽은 뒤 진행 신호가 오면 그대로 둔다', async () => {
    const { workspaceId, queue } = await setUp(1);
    const runId = await queue();
    await claimScenarioRun(ds.manager, runId);
    await ageBy(runId, 'heartbeat_at', 61);
    let interrupting: Promise<unknown> = Promise.resolve();
    await ds.transaction(async (worker) => {
      await beatScenarioRun(worker, runId, { input: 1, output: 1 });
      // 아직 커밋하지 않은 신호는 보이지 않아 낡은 실행으로 읽고, 고칠 때 이 행의 잠금을 기다린다
      interrupting = interruptStaleScenarioRuns(ds, workspaceId);
      await waitForLockWaiter();
    });
    await interrupting;
    expect(await runOf(runId)).toMatchObject({ status: 'running' });
  });

  it('시나리오마다 최근 결과 다섯 개만 남기고 skipped 는 세지 않는다', async () => {
    const { scenarioIds, play } = await setUp(2);
    const [often, rarely] = scenarioIds;
    const rare = await play([rarely], ['failed']);
    const runs: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      runs.push(await play([often], ['passed']));
    }
    // 마치지 못한 결과가 끼어도 앞선 네 개가 그대로 남는다
    const skipped = await play([often], [], 'cancelled');
    for (const runId of runs)
      expect(await statusesOf(runId)).toEqual(['passed']);
    expect(await statusesOf(skipped)).toEqual(['skipped']);

    runs.push(await play([often], ['unjudged']));
    // 다시 돌리면 앞선 skipped 를 지운다. 결과가 남지 않은 실행도 지운다
    expect(await runOf(skipped)).toBeUndefined();
    for (const runId of runs) expect(await runOf(runId)).toBeDefined();

    runs.push(await play([often], ['failed']));
    expect(await runOf(runs[0])).toBeUndefined();
    for (const runId of runs.slice(1)) {
      expect(await statusesOf(runId)).toHaveLength(1);
    }
    // 다른 시나리오의 결과는 그대로다
    expect(await statusesOf(rare)).toEqual(['failed']);

    // 다섯 개가 찬 뒤에 온 skipped 도 앞선 결과를 밀어내지 않는다
    await play([often], [], 'cancelled');
    for (const runId of runs.slice(1)) {
      expect(await statusesOf(runId)).toHaveLength(1);
    }
  });

  it('여러 시나리오를 함께 돌려도 남길 수를 시나리오마다 센다', async () => {
    const { scenarioIds, play } = await setUp(2);
    const runs: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      runs.push(await play(scenarioIds, ['passed', 'failed']));
    }
    for (const runId of runs) {
      expect(await statusesOf(runId)).toEqual(['passed', 'failed']);
    }
  });

  it('여러 시나리오를 함께 돌린 실행은 남은 결과가 있으면 지우지 않는다', async () => {
    const { scenarioIds, play } = await setUp(2);
    const both = await play(scenarioIds, ['passed'], 'cancelled');
    expect(await statusesOf(both)).toEqual(['passed', 'skipped']);
    await play([scenarioIds[1]], ['passed']);
    expect(await statusesOf(both)).toEqual(['passed']);
    expect(await runOf(both)).toMatchObject({ status: 'cancelled' });
  });

  it('돌리는 도중 시나리오가 지워지면 그 결과를 쓰지 않고 빈 실행은 끝낼 때 지운다', async () => {
    const { scenarioIds, queue } = await setUp(1);
    const runId = await queue();
    await claimScenarioRun(ds.manager, runId);
    const [{ resultId }] = await listScenarioRunWork(ds.manager, runId);
    await startScenarioResult(ds.manager, resultId);
    await ds.query('DELETE FROM sop_scenario WHERE id = $1', [scenarioIds[0]]);
    expect(await appendScenarioTurn(ds.manager, resultId, {})).toBe(false);
    expect(
      await finishScenarioRun(ds, runId, 'running', { status: 'completed' }),
    ).toBe(true);
    expect(await runOf(runId)).toBeUndefined();
  });
});
