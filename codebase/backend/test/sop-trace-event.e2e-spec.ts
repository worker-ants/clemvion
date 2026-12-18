import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import { SopTraceEventEntry } from '../src/modules/sop/trace/sop-trace-event.entity';
import type { SopTraceEvent } from '../src/modules/sop/runner/sop-runner.ports';
import {
  SOP_TRACE_ARRAY_LIMIT,
  SOP_TRACE_DATA_BYTE_LIMIT,
  SOP_TRACE_STRING_LIMIT,
  SopTraceCollector,
  insertSopTraceEvents,
  type SopTraceSaveContext,
} from '../src/modules/sop/trace';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 추적 이벤트 저장을 실제 Postgres 로 확인한다(NERV Task CLE-T-684HF0, 스펙 CLE-SOP-EVAL-TRACE 「저장 시점」
 * 「저장 테이블」).
 *
 * 단위 스펙은 `EntityManager` 를 mock 으로 바꾼다. 그래서 다음은 여기서만 본다.
 *
 * - 호출자 트랜잭션 안에서 넣은 한 턴이 커밋 뒤 버퍼 순서대로 `id` 오름차순으로 남는지.
 * - 그 트랜잭션이 롤백되면 이벤트도 남지 않는지. 트랜잭션 밖에서는 넣지 않는지.
 * - 실행을 지우면 FK CASCADE 로 함께 지워지는지.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('sop_trace_event 저장 (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let workspaceId: string;
  let workflowId: string;

  async function newExecution(): Promise<string> {
    const executionId = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'running', NOW())`,
      [executionId, workflowId],
    );
    return executionId;
  }

  function saveContext(): SopTraceSaveContext {
    return { workspaceId, workflowId, sessionId: randomUUID() };
  }

  /** runner 가 한 턴에 내는 모양의 이벤트 */
  function runnerEvent(
    executionId: string,
    type: SopTraceEvent['type'],
    data: Record<string, unknown>,
    at: string,
  ): SopTraceEvent {
    return {
      type,
      executionId,
      nodeId: NODE_ID,
      nodeExecutionId: NODE_EXECUTION_ID,
      turnIndex: 3,
      caseId: type === 'turn_start' || type === 'turn_end' ? null : 'c1',
      bookId: BOOK_ID,
      bookVersion: 4,
      at,
      data,
    };
  }

  const NODE_ID = randomUUID();
  const NODE_EXECUTION_ID = randomUUID();
  const BOOK_ID = randomUUID();

  async function storedOf(executionId: string) {
    const result = await db.query<{
      id: string;
      type: string;
      case_id: string | null;
      session_id: string;
      book_id: string;
      book_version: number;
      turn_index: number;
      data: Record<string, unknown>;
      at: Date;
    }>(
      // 출력 열 `id`(text)가 아니라 bigint 열로 정렬한다. 이름만 쓰면 PostgreSQL 이 출력 열을 먼저 잡아
      // 문자열 순서가 되고, 시퀀스 값이 자릿수를 넘는 턴(9999 → 10000)에서 순서가 뒤집힌다.
      `SELECT id::text, type, case_id, session_id, book_id, book_version, turn_index, data, at
         FROM sop_trace_event WHERE execution_id = $1 ORDER BY sop_trace_event.id`,
      [executionId],
    );
    return result.rows;
  }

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
      uniqueEmail('sop-trace'),
      db,
    );
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPTRACE'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-trace-wf') });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
  }, 60_000);

  afterAll(async () => {
    await ds.destroy();
    await db.end();
  });

  it('호출자 트랜잭션에서 넣은 한 턴은 커밋 뒤 버퍼 순서대로 id 오름차순으로 남는다', async () => {
    const executionId = await newExecution();
    const ctx = saveContext();
    const collector = new SopTraceCollector();
    collector.emit(
      runnerEvent(
        executionId,
        'turn_start',
        {
          input: {
            kind: 'message',
            text: `Bearer sk-live-abc123.DEF-456 ${'가'.repeat(SOP_TRACE_STRING_LIMIT)}`,
          },
          identity: null,
          principal: null,
        },
        '2026-12-10T09:00:00.100Z',
      ),
    );
    collector.emit(
      runnerEvent(
        executionId,
        'case',
        { status: 'active', prev: null, concept: 'inq.status' },
        '2026-12-10T09:00:00.200Z',
      ),
    );
    collector.emit(
      runnerEvent(
        executionId,
        'reply',
        { text: '조회했습니다' },
        '2026-12-10T09:00:00.300Z',
      ),
    );
    collector.nodeEnd({
      executionId,
      nodeId: NODE_ID,
      nodeExecutionId: NODE_EXECUTION_ID,
      turnIndex: 3,
      bookId: BOOK_ID,
      bookVersion: 4,
      at: new Date('2026-12-10T09:00:00.400Z'),
      data: {
        port: 'completed',
        cases: [{ caseId: 'c1', status: 'done' }],
        turns: 3,
      },
    });

    const ids = await ds.transaction((manager) =>
      insertSopTraceEvents(manager, collector.takeRows(ctx)),
    );

    const rows = await storedOf(executionId);
    expect(rows.map((row) => row.type)).toEqual([
      'turn_start',
      'case',
      'reply',
      'node_end',
    ]);
    expect(rows.map((row) => row.id)).toEqual(ids);
    const numeric = ids.map((id) => BigInt(id));
    expect([...numeric].sort((a, b) => (a < b ? -1 : 1))).toEqual(numeric);
    expect(new Set(rows.map((row) => row.session_id))).toEqual(
      new Set([ctx.sessionId]),
    );
    expect(rows[1]).toMatchObject({
      case_id: 'c1',
      book_id: BOOK_ID,
      book_version: 4,
      turn_index: 3,
    });
    expect(rows[3].case_id).toBeNull();
    expect(rows[2].at.toISOString()).toBe('2026-12-10T09:00:00.300Z');

    const start = rows[0].data as {
      input: { text: string };
      truncated: string[];
    };
    expect(start.input.text).not.toContain('sk-live-abc123.DEF-456');
    expect(Array.from(start.input.text)).toHaveLength(SOP_TRACE_STRING_LIMIT);
    expect(start.truncated).toEqual(['input.text']);
  });

  it('엔티티 repository 로 읽으면 저장한 행의 모든 컬럼이 엔티티 필드로 채워진다', async () => {
    const executionId = await newExecution();
    const ctx = saveContext();
    const collector = new SopTraceCollector();
    collector.emit(
      runnerEvent(
        executionId,
        'case',
        { status: 'active', prev: null },
        '2026-12-10T09:00:00.250Z',
      ),
    );
    const [id] = await ds.transaction((manager) =>
      insertSopTraceEvents(manager, collector.takeRows(ctx)),
    );

    const entity = await ds
      .getRepository(SopTraceEventEntry)
      .findOneByOrFail({ id });

    expect(entity).toEqual({
      id,
      workspaceId,
      workflowId,
      executionId,
      nodeExecutionId: NODE_EXECUTION_ID,
      nodeId: NODE_ID,
      sessionId: ctx.sessionId,
      turnIndex: 3,
      caseId: 'c1',
      bookId: BOOK_ID,
      bookVersion: 4,
      type: 'case',
      data: { status: 'active', prev: null },
      at: new Date('2026-12-10T09:00:00.250Z'),
    });
  });

  it('행 크기 상한을 건 data 가 남는다: 배열은 앞 50개, 16 KiB 를 넘기는 최상위 필드는 지우고 truncated 에 적는다', async () => {
    const executionId = await newExecution();
    const offered = Array.from(
      { length: SOP_TRACE_ARRAY_LIMIT + 10 },
      (_, i) => `A${i}`,
    );
    const notes = Array.from({ length: 10 }, (_, i) => 'x'.repeat(1_900 + i));
    const collector = new SopTraceCollector();
    collector.emit(
      runnerEvent(
        executionId,
        'candidates',
        { offered, notes, field: 'orderNo' },
        '2026-12-10T09:00:00.500Z',
      ),
    );
    await ds.transaction((manager) =>
      insertSopTraceEvents(manager, collector.takeRows(saveContext())),
    );

    const [row] = await storedOf(executionId);
    expect(row.data).toEqual({
      offered: offered.slice(0, SOP_TRACE_ARRAY_LIMIT),
      field: 'orderNo',
      truncated: ['offered', 'notes'],
    });
    expect(
      Buffer.byteLength(JSON.stringify(row.data), 'utf8'),
    ).toBeLessThanOrEqual(SOP_TRACE_DATA_BYTE_LIMIT);
  });

  it('트랜잭션이 롤백되면 그 턴의 이벤트도 남지 않는다', async () => {
    const executionId = await newExecution();
    const collector = new SopTraceCollector();
    collector.emit(
      runnerEvent(executionId, 'turn_start', {}, '2026-12-10T09:00:00.000Z'),
    );
    const rows = collector.takeRows(saveContext());

    await expect(
      ds.transaction(async (manager) => {
        await insertSopTraceEvents(manager, rows);
        throw new Error('checkpoint failed');
      }),
    ).rejects.toThrow('checkpoint failed');

    expect(await storedOf(executionId)).toEqual([]);
  });

  it('트랜잭션 밖의 EntityManager 로는 넣지 않는다', async () => {
    const executionId = await newExecution();
    const collector = new SopTraceCollector();
    collector.emit(
      runnerEvent(executionId, 'turn_start', {}, '2026-12-10T09:00:00.000Z'),
    );

    await expect(
      insertSopTraceEvents(ds.manager, collector.takeRows(saveContext())),
    ).rejects.toThrow(/트랜잭션 안에서만/);
    expect(await storedOf(executionId)).toEqual([]);
  });

  it('실행을 지우면 추적 이벤트도 함께 지워진다', async () => {
    const executionId = await newExecution();
    const kept = await newExecution();
    for (const id of [executionId, kept]) {
      const collector = new SopTraceCollector();
      collector.emit(
        runnerEvent(id, 'turn_start', {}, '2026-12-10T09:00:00.000Z'),
      );
      const rows = collector.takeRows(saveContext());
      await ds.transaction((manager) => insertSopTraceEvents(manager, rows));
    }
    expect(await storedOf(executionId)).toHaveLength(1);

    await db.query('DELETE FROM execution WHERE id = $1', [executionId]);

    expect(await storedOf(executionId)).toEqual([]);
    expect(await storedOf(kept)).toHaveLength(1);
  });
});
