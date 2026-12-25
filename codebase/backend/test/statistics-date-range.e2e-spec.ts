import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 통계의 기간 해석(NERV Task CLE-T-73JK04, 스펙 CLE-OBS-STATS 「기간 해석」, REQ-STATS-030 ~ 032).
 *
 * 단위 스펙은 구간을 시각으로 바꾸는 계산과 조건 문자열을 본다. 그래서 다음은 여기서만 본다.
 *
 * - 하루의 첫 시각과 마지막 순간에 시작한 실행이 실제 SQL 에서 그날에 드는지. 25시간인 날과 0시가 없는 날로 본다.
 * - 날짜로 묶는 식이 데이터베이스 세션 시간대와 상관없이 워크스페이스 시간대를 쓰는지. 오프셋으로 적은 시간대는
 *   PostgreSQL 이 부호를 반대로 읽으므로 따로 본다.
 * - 통계 API 모두가 달력에 없는 날짜를 400 으로 막는지.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('통계의 기간 해석 (e2e)', () => {
  let db: Client;
  let token: string;

  const get = (
    workspaceId: string,
    path: string,
    query: Record<string, string>,
  ) =>
    request(BASE_URL)
      .get(`/api/statistics/${path}`)
      .query(query)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);

  /** 시간대를 정한 워크스페이스에 주어진 시각마다 실패한 실행 하나와 토큰 사용 기록 하나를 심는다. */
  async function seedWorkspace(
    timezone: string | null,
    instants: string[],
  ): Promise<{ workspaceId: string; workflowId: string }> {
    const workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('SDR'),
    );
    if (timezone) {
      const patched = await request(BASE_URL)
        .patch(`/api/workspaces/${workspaceId}/settings`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId)
        .send({ timezone });
      expect(patched.status).toBe(200);
    }
    const created = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sdr') });
    expect(created.status).toBe(201);
    const workflowId = (created.body.data as { id: string }).id;
    for (const instant of instants) {
      await db.query(
        `INSERT INTO execution (workflow_id, status, started_at, finished_at, duration_ms)
         VALUES ($1, 'failed', $2, $2, 1200)`,
        [workflowId, new Date(instant)],
      );
      await db.query(
        `INSERT INTO llm_usage_log
           (workspace_id, workflow_id, provider, model, prompt_tokens, completion_tokens, total_tokens, created_at)
         VALUES ($1, $2, 'openai', 'sdr', 10, 0, 10, $3)`,
        [workspaceId, workflowId, new Date(instant)],
      );
    }
    return { workspaceId, workflowId };
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    token = (await registerAndLogin(BASE_URL, uniqueEmail('sdr'), db))
      .accessToken;
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  describe('25시간인 날(America/New_York 2026-11-01)', () => {
    let workspaceId: string;
    let workflowId: string;
    const DAY = {
      period: 'custom',
      startDate: '2026-11-01',
      endDate: '2026-11-01',
    };

    beforeAll(async () => {
      ({ workspaceId, workflowId } = await seedWorkspace('America/New_York', [
        '2026-11-01T03:59:59.999Z', // 10월 31일의 마지막 순간
        '2026-11-01T04:00:00.000Z', // 11월 1일 0시
        '2026-11-02T04:59:59.999Z', // 11월 1일의 마지막 순간
        '2026-11-02T05:00:00.000Z', // 11월 2일 0시
      ]));
    }, 60_000);

    it('같은 날을 고르면 합계와 그래프, 내보내기가 모두 그 하루의 두 건이다', async () => {
      const summary = await get(workspaceId, 'summary', DAY);
      expect(summary.status).toBe(200);
      expect(summary.body.data).toMatchObject({ totalExecutions: 2 });

      const executions = await get(workspaceId, 'executions', DAY);
      expect(executions.body.data).toEqual([
        {
          date: '2026-11-01',
          total: 2,
          completed: 0,
          failed: 2,
          cancelled: 0,
        },
      ]);

      const errors = await get(workspaceId, 'errors', DAY);
      expect(errors.body.data).toMatchObject([{ workflowId, errorCount: 2 }]);

      const top = await get(workspaceId, 'top-workflows', DAY);
      expect(top.body.data).toMatchObject([{ workflowId, executionCount: 2 }]);

      const usage = await get(workspaceId, 'llm-usage/summary', DAY);
      expect(usage.body.data).toMatchObject({ totalTokens: 20 });

      const series = await get(workspaceId, 'llm-usage/timeseries', DAY);
      expect(series.body.data).toMatchObject([
        { date: '2026-11-01', totalTokens: 20 },
      ]);

      const csv = await get(workspaceId, 'export', { ...DAY, format: 'csv' });
      expect(csv.text.trim().split('\n').slice(1)).toEqual([
        '2026-11-01,2,0,2,0',
      ]);
    });

    it('여러 날을 고르면 종료일 당일까지 날짜마다 나뉜다', async () => {
      const res = await get(workspaceId, 'executions', {
        period: 'custom',
        startDate: '2026-10-31',
        endDate: '2026-11-02',
      });
      expect(
        (res.body.data as Array<{ date: string; total: number }>).map((r) => [
          r.date,
          r.total,
        ]),
      ).toEqual([
        ['2026-10-31', 1],
        ['2026-11-01', 2],
        ['2026-11-02', 1],
      ]);
    });

    it('시각까지 보내면 실행 통계는 끝 시각에 시작한 실행도 센다', async () => {
      const res = await get(workspaceId, 'summary', {
        period: 'custom',
        startDate: '2026-11-01T04:00:00.000Z',
        endDate: '2026-11-02T05:00:00.000Z',
      });
      expect(res.body.data).toMatchObject({ totalExecutions: 3 });
    });

    it('SOP 탭도 같은 하루를 쓴다', async () => {
      const res = await get(workspaceId, 'sop', DAY);
      expect(res.status).toBe(200);
      expect((res.body.data as { scope: unknown }).scope).toMatchObject({
        from: '2026-11-01T04:00:00.000Z',
        to: '2026-11-02T05:00:00.000Z',
      });
    });

    it('SOP 탭의 90일은 두 날을 넣어 센다', async () => {
      const range = (startDate: string) => ({
        period: 'custom',
        startDate,
        endDate: '2026-12-31',
      });
      expect((await get(workspaceId, 'sop', range('2026-10-03'))).status).toBe(
        200,
      );
      const over = await get(workspaceId, 'sop', range('2026-10-02'));
      expect(over.status).toBe(400);
      expect(over.body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'startDate' }],
      });
    });
  });

  it('0시가 없고 23시간인 날도 구간과 묶는 날짜가 맞는다', async () => {
    // America/Havana 의 2026-03-08 은 1시(05:00Z)에 시작한다.
    const { workspaceId } = await seedWorkspace('America/Havana', [
      '2026-03-08T04:59:59.999Z', // 3월 7일의 마지막 순간
      '2026-03-08T05:00:00.000Z', // 3월 8일의 첫 시각
      '2026-03-09T03:59:59.999Z', // 3월 8일의 마지막 순간
      '2026-03-09T04:00:00.000Z', // 3월 9일 0시
    ]);
    const daily = async (startDate: string, endDate: string) =>
      (
        (
          await get(workspaceId, 'executions', {
            period: 'custom',
            startDate,
            endDate,
          })
        ).body.data as Array<{ date: string; total: number }>
      ).map((r) => [r.date, r.total]);

    expect(await daily('2026-03-08', '2026-03-08')).toEqual([
      ['2026-03-08', 2],
    ]);
    expect(await daily('2026-03-07', '2026-03-09')).toEqual([
      ['2026-03-07', 1],
      ['2026-03-08', 2],
      ['2026-03-09', 1],
    ]);
  });

  it.each([
    ['시간대를 정하지 않으면 제품 기본 시간대다', null],
    ['오프셋으로 적은 시간대도 부호대로 읽는다', '+09:00'],
  ])('%s', async (_, timezone) => {
    const { workspaceId } = await seedWorkspace(timezone, [
      '2026-12-24T14:59:59.999Z',
      '2026-12-24T15:00:00.000Z',
    ]);
    const res = await get(workspaceId, 'executions', {
      period: 'custom',
      startDate: '2026-12-24',
      endDate: '2026-12-25',
    });
    expect(res.status).toBe(200);
    expect(
      (res.body.data as Array<{ date: string; total: number }>).map((r) => [
        r.date,
        r.total,
      ]),
    ).toEqual([
      ['2026-12-24', 1],
      ['2026-12-25', 1],
    ]);
  });

  it.each([
    'summary',
    'executions',
    'errors',
    'top-workflows',
    'node-stats',
    'export',
    'llm-usage/summary',
    'llm-usage/timeseries',
    'sop',
  ])(
    '%s 는 달력에 없는 날짜와 읽지 못하는 형식을 400 으로 막는다',
    async (path) => {
      const { workspaceId } = await seedWorkspace(null, []);
      for (const startDate of ['2026-02-30', '2026-W12']) {
        const res = await get(workspaceId, path, {
          period: 'custom',
          startDate,
        });
        expect([startDate, res.status]).toEqual([startDate, 400]);
        expect(res.body.error).toMatchObject({
          code: 'VALIDATION_ERROR',
          details: [{ field: 'startDate', code: 'INVALID_FIELD' }],
        });
      }
    },
  );
});
