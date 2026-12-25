import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  jest,
} from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import { AlertsEvaluatorService } from '../src/modules/alerts/alerts-evaluator.service';
import { AlertsService } from '../src/modules/alerts/alerts.service';
import { AlertRule } from '../src/modules/alerts/entities/alert-rule.entity';
import { Execution } from '../src/modules/executions/entities/execution.entity';
import { LlmUsageLog } from '../src/modules/llm/entities/llm-usage-log.entity';
import { ProcedureBook } from '../src/modules/sop/procedure-books/entities/procedure-book.entity';
import { Workflow } from '../src/modules/workflows/entities/workflow.entity';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 알림 규칙의 발사와 수정이 겹칠 때를 실제 Postgres 로 확인한다(NERV Task `CLE-T-H5GAS8`).
 * 근거: 스펙 CLE-OBS-NOTIFY-RULES 「알림 규칙 평가」의 발사 순서 · 「API」의 PATCH, REQ-NOTIFY-048.
 *
 * 겹치는 순간은 HTTP 로 만들 수 없어 서비스를 DB 에 직접 붙이고 알림 저장과 수신자 조회만 가짜로 둔다. 메일은 나가지
 * 않는다. 평가 시각과 비용 기록은 과거에 둔다. e2e 백엔드가 5분마다 도는 평가에서는 그 기록이 기간 밖이라 같은 규칙이
 * 울리지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const NOW = new Date('2020-01-02T00:00:00.000Z');

type CreateMany = (entries: { resourceId: string }[]) => Promise<void>;

describe('알림 규칙의 발사와 수정이 겹칠 때 (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let userId: string;
  let workspaceId: string;
  let ruleId: string;
  let createMany: jest.Mock<CreateMany>;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST ?? 'postgres',
      port: Number(process.env.DB_PORT ?? '5432'),
      username: process.env.DB_USERNAME ?? 'clemvion',
      password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
      database: process.env.DB_DATABASE ?? 'clemvion_e2e',
      entities: [...ROOT_ENTITIES],
      synchronize: false,
    });
    await ds.initialize();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('alert-dispatch'),
      db,
    );
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('ALD'),
    );
    await db.query(
      `INSERT INTO llm_usage_log (workspace_id, provider, model, cost_usd, created_at)
       VALUES ($1, 'openai', 'e2e-model', 1, '2020-01-01T23:30:00Z')`,
      [workspaceId],
    );
    const health = await request(BASE_URL).get('/api/health');
    expect(health.status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await ds?.destroy().catch(() => undefined);
    await db?.end().catch(() => undefined);
  });

  beforeEach(async () => {
    await db.query('DELETE FROM alert_rule WHERE workspace_id = $1', [
      workspaceId,
    ]);
    ruleId = randomUUID();
    await db.query(
      `INSERT INTO alert_rule (id, workspace_id, type, threshold, window_iso) VALUES ($1, $2, 'llm_cost', 0, 'PT1H')`,
      [ruleId, workspaceId],
    );
    createMany = jest.fn<CreateMany>().mockResolvedValue(undefined);
  });

  const stored = async () => {
    const { rows } = await db.query<{
      last_triggered_at: Date | null;
      threshold: string;
    }>('SELECT last_triggered_at, threshold FROM alert_rule WHERE id = $1', [
      ruleId,
    ]);
    return rows;
  };

  /** 이 워크스페이스의 규칙만 읽는 평가기. 다른 e2e 가 만든 규칙을 건드리지 않는다. */
  function evaluator(findAdminUserIds: () => Promise<string[]>) {
    const rules = ds.getRepository(AlertRule);
    const scoped = rules.extend({
      find: () => rules.find({ where: { enabled: true, workspaceId } }),
    });
    return new AlertsEvaluatorService(
      scoped as Repository<AlertRule>,
      ds.getRepository(Execution),
      ds.getRepository(LlmUsageLog),
      ds.getRepository(Workflow),
      { createMany } as never,
      { findAdminUserIds } as never,
      {} as never,
      ds,
      ds.getRepository(ProcedureBook),
    );
  }

  /** 두 평가가 모두 여기까지 온 뒤에야 풀린다. 둘 다 억제 검사를 지난 상태를 만든다. */
  function meetingPoint(size: number) {
    let arrived = 0;
    let open: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return async () => {
      arrived += 1;
      if (arrived === size) open();
      await opened;
      return [userId];
    };
  }

  it('겹친 두 평가 가운데 하나만 알림을 보낸다', async () => {
    const recipients = meetingPoint(2);
    const sent = await Promise.all([
      evaluator(recipients).run(NOW),
      evaluator(recipients).run(new Date(NOW.getTime() + 1000)),
    ]);
    expect(sent.sort()).toEqual([0, 1]);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0]).toMatchObject([{ resourceId: ruleId }]);
  });

  it('평가 기간이 지나면 다시 보내고 그 전에는 보내지 않는다', async () => {
    const run = (at: Date) => evaluator(async () => [userId]).run(at);
    const hour = 60 * 60 * 1000;
    await db.query(
      `UPDATE alert_rule SET window_iso = 'P1D', last_triggered_at = $2 WHERE id = $1`,
      [ruleId, new Date(NOW.getTime() - 24 * hour + 1)],
    );
    expect(await run(NOW)).toBe(0);
    await db.query(
      `UPDATE alert_rule SET last_triggered_at = $2 WHERE id = $1`,
      [ruleId, new Date(NOW.getTime() - 24 * hour)],
    );
    expect(await run(NOW)).toBe(1);
    expect((await stored())[0].last_triggered_at).toEqual(NOW);
  });

  it('알림 저장이 실패하면 발사 시각을 되돌려 다음 평가가 다시 보낸다', async () => {
    createMany.mockRejectedValueOnce(new Error('insert failed'));
    const run = () => evaluator(async () => [userId]).run(NOW);
    expect(await run()).toBe(0);
    expect((await stored())[0].last_triggered_at).toBeNull();
    expect(await run()).toBe(1);
    expect((await stored())[0].last_triggered_at).toEqual(NOW);
  });

  it.each([
    ['끄면', 'UPDATE alert_rule SET enabled = false WHERE id = $1'],
    ['지우면', 'DELETE FROM alert_rule WHERE id = $1'],
  ])('평가하는 동안 규칙을 %s 보내지 않는다', async (_label, sql) => {
    const sent = await evaluator(async () => {
      await db.query(sql, [ruleId]);
      return [userId];
    }).run(NOW);
    expect(sent).toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });

  /** 규칙을 읽은 직후에 `sql` 이 먼저 커밋된다. */
  function serviceWithCommitAfterRead(sql: string, params: unknown[]) {
    const rules = ds.getRepository(AlertRule);
    let fired = false;
    const raced = rules.extend({
      findOne: async (options: Parameters<typeof rules.findOne>[0]) => {
        const found = await rules.findOne(options);
        if (!fired) {
          fired = true;
          await db.query(sql, params);
        }
        return found;
      },
    });
    return new AlertsService(
      raced as Repository<AlertRule>,
      ds.getRepository(Workflow),
      ds.getRepository(ProcedureBook),
    );
  }

  it('규칙을 고치는 동안 평가가 쓴 발사 시각을 되돌리지 않는다', async () => {
    const service = serviceWithCommitAfterRead(
      'UPDATE alert_rule SET last_triggered_at = $2 WHERE id = $1',
      [ruleId, NOW],
    );
    const updated = await service.update(ruleId, workspaceId, {
      threshold: 0.5,
    });
    expect(updated.lastTriggeredAt).toEqual(NOW);
    expect(await stored()).toEqual([
      { last_triggered_at: NOW, threshold: '0.5000' },
    ]);
  });

  it('규칙을 고치는 동안 지워진 규칙은 404 이고 다시 생기지 않는다', async () => {
    const service = serviceWithCommitAfterRead(
      'DELETE FROM alert_rule WHERE id = $1',
      [ruleId],
    );
    await expect(
      service.update(ruleId, workspaceId, { threshold: 0.5 }),
    ).rejects.toMatchObject({ response: { code: 'ALERT_RULE_NOT_FOUND' } });
    expect(await stored()).toEqual([]);
  });
});
