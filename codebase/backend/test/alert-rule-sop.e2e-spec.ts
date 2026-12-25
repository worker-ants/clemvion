import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  contractForDto,
  pickMatchingContract,
} from '../src/shared/testing/response-contract';
import { AlertRuleDto } from '../src/modules/alerts/dto/responses/alert-rule-response.dto';
import { ALERT_RULE_TYPES } from '../src/modules/alerts/entities/alert-rule.entity';

/**
 * e2e: 알림 규칙의 SOP 유형을 실제 HTTP 와 Postgres 로 확인한다(NERV Task `CLE-T-4ZCVS4`).
 * 근거: 스펙 CLE-OBS-NOTIFY-RULES 「API」, REQ-NOTIFY-058 ~ 061.
 *
 * 관측값 계산과 재발사 억제는 `alerts-evaluator.service.spec.ts` 가, 지표 자체는 `sop-metrics-report.e2e-spec.ts` 가
 * 본다. 여기서는 대상 절차집의 소속, 절차집 삭제의 연쇄, 유형 CHECK 제약만 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('알림 규칙의 SOP 유형 (e2e)', () => {
  let db: Client;
  let token: string;
  let userId: string;
  let workspaceId: string;
  let otherWorkspaceId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('alert-sop'),
      db,
    );
    token = owner.accessToken;
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(BASE_URL, token, uniqueName('ALS'));
    otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('ALS-other'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  const headers = () => ({
    Authorization: `Bearer ${token}`,
    'X-Workspace-Id': workspaceId,
  });

  const createRule = (body: Record<string, unknown>) =>
    request(BASE_URL).post('/api/alerts').set(headers()).send(body);

  const listRules = async () => {
    const res = await request(BASE_URL).get('/api/alerts').set(headers());
    expect(res.status).toBe(200);
    return res.body.data as AlertRuleDto[];
  };

  async function insertBook(owner: string): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO procedure_book (id, workspace_id, name, draft, created_by, updated_by) VALUES ($1, $2, $3, '{}', $4, $4)`,
      [id, owner, uniqueName('book'), userId],
    );
    return id;
  }

  it('절차집으로 좁힌 규칙을 만들고 절차집을 지우면 그 규칙만 지워진다', async () => {
    const bookId = await insertBook(workspaceId);
    const scoped = await createRule({
      type: 'sop_violation',
      threshold: 0,
      procedureBookId: bookId,
    });
    expect(scoped.status).toBe(201);
    const wide = await createRule({
      type: 'sop_tool_failure_rate',
      threshold: 20,
      window: 'P7D',
    });
    expect(wide.status).toBe(201);

    const scopedId = (scoped.body.data as AlertRuleDto).id;
    const wideId = (wide.body.data as AlertRuleDto).id;
    const contract = await contractForDto(AlertRuleDto);
    const rows = await listRules();
    expect(
      pickMatchingContract(rows, (r) => r.id === scopedId, contract),
    ).toMatchObject({
      type: 'sop_violation',
      procedureBookId: bookId,
      workflowId: null,
      threshold: '0.0000',
    });
    expect(
      pickMatchingContract(rows, (r) => r.id === wideId, contract),
    ).toMatchObject({
      type: 'sop_tool_failure_rate',
      procedureBookId: null,
      window: 'P7D',
    });

    const removed = await request(BASE_URL)
      .delete(`/api/procedure-books/${bookId}`)
      .set(headers());
    expect(removed.status).toBe(204);
    const left = (await listRules()).map((r) => r.id);
    expect(left).not.toContain(scopedId);
    expect(left).toContain(wideId);
  });

  it('다른 워크스페이스의 절차집은 없는 절차집과 같은 400 이다', async () => {
    const foreign = await insertBook(otherWorkspaceId);
    const errors: unknown[] = [];
    for (const procedureBookId of [foreign, randomUUID()]) {
      const res = await createRule({
        type: 'sop_violation',
        threshold: 0,
        procedureBookId,
      });
      expect(res.status).toBe(400);
      const error = res.body.error as { code: string; details: unknown };
      errors.push({ code: error.code, details: error.details });
    }
    expect(errors[0]).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'procedureBookId', code: 'INVALID_FIELD' }],
    });
    expect(errors[0]).toEqual(errors[1]);
  });

  it('SOP 규칙의 평가 기간을 7일보다 길게 고치면 400 이고 저장된 값은 그대로다', async () => {
    const created = await createRule({
      type: 'sop_violation',
      threshold: 0,
      window: 'PT1H',
    });
    expect(created.status).toBe(201);
    const id = (created.body.data as AlertRuleDto).id;
    const res = await request(BASE_URL)
      .patch(`/api/alerts/${id}`)
      .set(headers())
      .send({ window: 'P8D' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'window', code: 'INVALID_FIELD' }],
    });
    expect((await listRules()).find((r) => r.id === id)?.window).toBe('PT1H');
  });

  it('규칙 유형마다 규칙과 알림을 DB 가 받고 모르는 유형은 막는다', async () => {
    await db.query('BEGIN');
    try {
      for (const type of ALERT_RULE_TYPES) {
        await db.query(
          `INSERT INTO alert_rule (workspace_id, type, threshold) VALUES ($1, $2, 1)`,
          [workspaceId, type],
        );
        // 알림 유형은 `alert_` + 규칙 유형이다(`AlertsEvaluatorService.dispatchBreach`)
        await db.query(
          `INSERT INTO notification (workspace_id, user_id, type, title, message) VALUES ($1, $2, $3, 't', 'm')`,
          [workspaceId, userId, `alert_${type}`],
        );
      }
      await db.query('SAVEPOINT unknown_type');
      await expect(
        db.query(
          `INSERT INTO alert_rule (workspace_id, type, threshold) VALUES ($1, 'sop_unknown', 1)`,
          [workspaceId],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'alert_rule_type_check',
      });
      await db.query('ROLLBACK TO SAVEPOINT unknown_type');
      await expect(
        db.query(
          `INSERT INTO notification (workspace_id, user_id, type, title, message) VALUES ($1, $2, 'alert_sop_unknown', 't', 'm')`,
          [workspaceId, userId],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'notification_type_check',
      });
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
