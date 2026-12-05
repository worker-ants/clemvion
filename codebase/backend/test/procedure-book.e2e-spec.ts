import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  createTeamWorkspace,
  inviteAndAccept,
  registerAndLogin,
} from './helpers/auth';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import {
  ProcedureBookDetailDto,
  ProcedureBookSaveResultDto,
  ProcedureBookSummaryDto,
} from '../src/modules/sop/procedure-books/dto/responses/procedure-book-response.dto';

/**
 * e2e: 절차집 저장 API(`/api/procedure-books`) — 만들기 · 목록 · 상세 · 초안 저장 · 삭제.
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-001 ~ 007 · 027 · 028 · 035, `CLE-SOP-BOOK-UI` 「API」.
 *
 * 단위 테스트(`procedure-books.service.spec.ts`)가 조건부 UPDATE 와 사용처 계산을 mock 으로 본다. 여기서는 실제 DB 와
 * 가드 · 파서 · 예외 필터를 지나 나오는 상태 코드와 응답 모양을 본다. 사용처와 REQ-SOPBOOK-027 은 실제 워크플로우 저장 ·
 * 복원 경로로 만든다. 노드 행을 손으로 넣으면 저장 경로가 절차집을 건드리는지 볼 수 없다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const PREFIX = '/api/procedure-books';

type Actor = { token: string; workspaceId: string };

interface BookRow {
  draft: unknown;
  draft_revision: number;
  updated_at: Date;
  versions: string;
}

describe('Procedure books (e2e)', () => {
  let db: Client;
  let owner: Actor;
  let editor: Actor;
  let viewer: Actor;
  let outsider: Actor;
  let ownerUserId: string;

  const as = (actor: Actor) => ({
    get: (path: string) =>
      request(BASE_URL)
        .get(path)
        .set('Authorization', `Bearer ${actor.token}`)
        .set('X-Workspace-Id', actor.workspaceId),
    post: (path: string) =>
      request(BASE_URL)
        .post(path)
        .set('Authorization', `Bearer ${actor.token}`)
        .set('X-Workspace-Id', actor.workspaceId),
    patch: (path: string) =>
      request(BASE_URL)
        .patch(path)
        .set('Authorization', `Bearer ${actor.token}`)
        .set('X-Workspace-Id', actor.workspaceId),
    delete: (path: string) =>
      request(BASE_URL)
        .delete(path)
        .set('Authorization', `Bearer ${actor.token}`)
        .set('X-Workspace-Id', actor.workspaceId),
  });

  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();

  async function createBook(actor: Actor = editor): Promise<string> {
    const res = await as(actor)
      .post(PREFIX)
      .send({ name: uniqueName('book').slice(0, 100) });
    if (res.status !== 201) {
      throw new Error(`create ${res.status}: ${JSON.stringify(res.body)}`);
    }
    return (res.body.data as { id: string }).id;
  }

  async function readBookRow(id: string): Promise<BookRow> {
    const rows = await db.query<BookRow>(
      `SELECT pb.draft, pb.draft_revision, pb.updated_at,
              (SELECT count(*)::text FROM procedure_book_version v WHERE v.procedure_book_id = pb.id) AS versions
         FROM procedure_book pb WHERE pb.id = $1`,
      [id],
    );
    if (rows.rows.length === 0) throw new Error(`book ${id} missing`);
    return rows.rows[0];
  }

  /** 승인 흐름이 쓸 버전 행을 직접 넣는다. 이 Task 는 읽기만 하므로 승인 API 가 아직 없다. */
  async function insertVersion(
    bookId: string,
    version: number,
    sourceRevision: number,
  ): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO procedure_book_version
         (id, procedure_book_id, version, definition, compiled, services, warnings,
          embedding_config_id, embedding_model, concept_embeddings, procedure_embeddings, guide_embeddings,
          source_revision, approved_by)
       VALUES ($1, $2, $3, '{"formatVersion":1}', '{}', '{cafe24}', '[{"code":"w1"},{"code":"w2"}]',
               $4, 'text-embedding-3-small', '{}', '{}', '{}', $5, $6)`,
      [id, bookId, version, randomUUID(), sourceRevision, ownerUserId],
    );
    return id;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    const o = await registerAndLogin(BASE_URL, uniqueEmail('pb-owner'), db);
    ownerUserId = o.userId;
    const workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('PB'),
    );
    owner = { token: o.accessToken, workspaceId };
    const e = await inviteAndAccept(
      BASE_URL,
      o.accessToken,
      workspaceId,
      uniqueEmail('pb-editor'),
      'editor',
      db,
    );
    editor = { token: e.accessToken, workspaceId };
    const v = await inviteAndAccept(
      BASE_URL,
      o.accessToken,
      workspaceId,
      uniqueEmail('pb-viewer'),
      'viewer',
      db,
    );
    viewer = { token: v.accessToken, workspaceId };

    const x = await registerAndLogin(BASE_URL, uniqueEmail('pb-outsider'), db);
    const otherWs = await createTeamWorkspace(
      BASE_URL,
      x.accessToken,
      uniqueName('PB-OTHER'),
    );
    outsider = { token: x.accessToken, workspaceId: otherWs };
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  it('A. 만들기 — 빈 정의 · revision 1 · 승인 버전 없음 (REQ-SOPBOOK-001)', async () => {
    const res = await as(editor)
      .post(PREFIX)
      .send({ name: 'CS 절차', description: '주문 문의' });
    expect(res.status).toBe(201);
    const body = res.body.data as {
      id: string;
      description: string | null;
      templateKey: string | null;
      latestVersion: unknown;
      hasUnapprovedChanges: boolean;
      draft: { definition: Record<string, unknown>; revision: number };
      embeddingConfigured: boolean;
    };
    expect(body.draft.revision).toBe(1);
    expect(body.draft.definition).toMatchObject({
      formatVersion: 1,
      procedures: [],
      guides: [],
    });
    expect(body.description).toBe('주문 문의');
    expect(body.templateKey).toBeNull();
    expect(body.latestVersion).toBeNull();
    expect(body.hasUnapprovedChanges).toBe(false);
    assertMatchesContract(
      res.body.data,
      await contractForDto(ProcedureBookDetailDto),
    );

    const row = await readBookRow(body.id);
    expect(row.draft_revision).toBe(1);
    expect(row.versions).toBe('0');
  });

  it('B. 템플릿 키는 아직 없어 404 RESOURCE_NOT_FOUND (REQ-SOPBOOK-004)', async () => {
    const res = await as(editor)
      .post(PREFIX)
      .send({ name: 'x', templateKey: 'cafe24-cs-standard' });
    expect(answerOf(res)).toBe('404 RESOURCE_NOT_FOUND');
  });

  it('C. 뷰어의 쓰기는 403 EDITOR_REQUIRED, 읽기는 된다 (REQ-SOPBOOK-002 · 003)', async () => {
    const id = await createBook();

    expect(answerOf(await as(viewer).post(PREFIX).send({ name: 'v' }))).toBe(
      '403 EDITOR_REQUIRED',
    );
    expect(
      answerOf(await as(viewer).patch(`${PREFIX}/${id}`).send({ name: 'v' })),
    ).toBe('403 EDITOR_REQUIRED');
    expect(answerOf(await as(viewer).delete(`${PREFIX}/${id}`))).toBe(
      '403 EDITOR_REQUIRED',
    );

    const list = await as(viewer).get(PREFIX);
    expect(list.status).toBe(200);
    const ids = (list.body.data as Array<{ id: string }>).map((b) => b.id);
    expect(ids).toContain(id);
    expect((await as(viewer).get(`${PREFIX}/${id}`)).status).toBe(200);
  });

  it('D. 다른 워크스페이스의 절차집은 404 이고 목록에 없다 (워크스페이스 격리)', async () => {
    const id = await createBook();

    expect(answerOf(await as(outsider).get(`${PREFIX}/${id}`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
    expect(
      answerOf(
        await as(outsider)
          .patch(`${PREFIX}/${id}`)
          .send({ definition: { formatVersion: 1 }, expectedRevision: 1 }),
      ),
    ).toBe('404 RESOURCE_NOT_FOUND');
    expect(answerOf(await as(outsider).delete(`${PREFIX}/${id}`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
    const list = await as(outsider).get(PREFIX);
    expect(list.status).toBe(200);
    expect(
      (list.body.data as Array<{ id: string }>).map((b) => b.id),
    ).not.toContain(id);
    // 바뀐 것이 없다
    const row = await readBookRow(id);
    expect(row.draft_revision).toBe(1);

    // 멤버가 아닌 워크스페이스를 헤더로 고르면 가드가 막는다
    const foreign = await request(BASE_URL)
      .get(PREFIX)
      .set('Authorization', `Bearer ${outsider.token}`)
      .set('X-Workspace-Id', owner.workspaceId);
    expect(answerOf(foreign)).toBe('403 NOT_A_MEMBER');
  });

  it('E. 초안 저장 — revision 이 오르고 검증 결과를 싣는다. 이름만 바꾸면 그대로다 (REQ-SOPBOOK-006)', async () => {
    const id = await createBook();

    // 구조는 맞지만 안내 문서 ID 가 겹친다. 저장은 되고 check 가 오류를 싣는다.
    const saved = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({
        definition: {
          formatVersion: 1,
          guides: [
            { id: 'g.a', title: 'A', body: 'a' },
            { id: 'g.a', title: 'B', body: 'b' },
          ],
        },
        expectedRevision: 1,
      });
    expect(saved.status).toBe(200);
    const data = saved.body.data as {
      draft: { revision: number; definition: { guides: unknown[] } };
      check: { ok: boolean; errorCount: number };
    };
    expect(data.draft.revision).toBe(2);
    expect(data.draft.definition.guides).toHaveLength(2);
    expect(data.check.ok).toBe(false);
    expect(data.check.errorCount).toBeGreaterThan(0);
    assertMatchesContract(
      saved.body.data,
      await contractForDto(ProcedureBookSaveResultDto),
    );

    const renamed = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({ name: '새 이름', description: null });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({
      name: '새 이름',
      description: null,
      draft: { revision: 2 },
    });
  });

  it('F. expectedRevision 이 다르면 409 와 지금 revision, 바뀐 것이 없다 (REQ-SOPBOOK-005)', async () => {
    const id = await createBook();
    const first = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({ definition: { formatVersion: 1 }, expectedRevision: 1 });
    expect(first.status).toBe(200);
    const before = await readBookRow(id);

    const stale = await as(owner)
      .patch(`${PREFIX}/${id}`)
      .send({
        definition: {
          formatVersion: 1,
          guides: [{ id: 'g.x', title: 'X', body: 'x' }],
        },
        expectedRevision: 1,
      });
    expect(answerOf(stale)).toBe('409 PROCEDURE_BOOK_REVISION_CONFLICT');
    expect(stale.body.error.details).toEqual({ currentRevision: 2 });

    const after = await readBookRow(id);
    expect(after.draft_revision).toBe(2);
    expect(after.draft).toEqual(before.draft);
  });

  it('G. definition 에 expectedRevision 이 없으면 400, 구조가 틀리면 400 PROCEDURE_BOOK_DEFINITION_INVALID (REQ-SOPBOOK-007)', async () => {
    const id = await createBook();

    const missing = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({ definition: { formatVersion: 1 } });
    expect(answerOf(missing)).toBe('400 VALIDATION_ERROR');

    const invalid = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({
        definition: { formatVersion: 1, procedures: 'not-a-list' },
        expectedRevision: 1,
      });
    expect(answerOf(invalid)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');
    const errors = (
      invalid.body.error.details as { errors: Array<{ path: string }> }
    ).errors;
    expect(errors.map((e) => e.path)).toContain('procedures');

    const row = await readBookRow(id);
    expect(row.draft_revision).toBe(1);
  });

  it('H. 본문 한도 — 전역 한도(100KB)를 넘어도 1MB 안이면 받고, 1MB 를 넘으면 413 (REQ-SOPBOOK-035)', async () => {
    const id = await createBook();

    const big = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({
        definition: {
          formatVersion: 1,
          guides: [{ id: 'g.big', title: 'big', body: 'x'.repeat(300 * 1024) }],
        },
        expectedRevision: 1,
      });
    expect(big.status).toBe(200);
    expect(big.body.data.draft.revision).toBe(2);

    const tooBig = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({
        definition: {
          formatVersion: 1,
          guides: [
            { id: 'g.big', title: 'big', body: 'x'.repeat(1024 * 1024 + 1) },
          ],
        },
        expectedRevision: 2,
      });
    expect(answerOf(tooBig)).toBe('413 PAYLOAD_TOO_LARGE');

    const createTooBig = await as(editor)
      .post(PREFIX)
      .send({ name: 'big', description: 'x'.repeat(1024 * 1024 + 1) });
    expect(answerOf(createTooBig)).toBe('413 PAYLOAD_TOO_LARGE');

    const row = await readBookRow(id);
    expect(row.draft_revision).toBe(2);
  });

  it('I. 최신 승인 버전 요약과 승인 뒤 초안 변경 표시', async () => {
    const id = await createBook();
    await insertVersion(id, 1, 1);
    const latestId = await insertVersion(id, 2, 1);

    const detail = await as(viewer).get(`${PREFIX}/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.latestVersion).toMatchObject({
      version: 2,
      versionId: latestId,
      approvedBy: { id: ownerUserId },
      services: ['cafe24'],
      warningCount: 2,
      embeddingModel: 'text-embedding-3-small',
      needsReapproval: false,
    });
    expect(detail.body.data.hasUnapprovedChanges).toBe(false);
    assertMatchesContract(
      detail.body.data,
      await contractForDto(ProcedureBookDetailDto),
    );

    const saved = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({ definition: { formatVersion: 1 }, expectedRevision: 1 });
    expect(saved.status).toBe(200);
    expect(saved.body.data.hasUnapprovedChanges).toBe(true);

    const list = await as(viewer).get(
      `${PREFIX}?search=${encodeURIComponent('book')}&limit=100`,
    );
    expect(list.status).toBe(200);
    const item = (list.body.data as Array<{ id: string }>).find(
      (b) => b.id === id,
    );
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty('draft');
    assertMatchesContract(item, await contractForDto(ProcedureBookSummaryDto));
  });

  it('J. 워크플로우 저장 · 복원은 절차집을 바꾸지 않고, 참조하는 동안 삭제는 409 다 (REQ-SOPBOOK-027 · 028)', async () => {
    const bookId = await createBook();
    await insertVersion(bookId, 1, 1);
    const before = await readBookRow(bookId);

    const workflowName = uniqueName('wf-sop');
    const created = await as(editor)
      .post('/api/workflows')
      .send({ name: workflowName });
    expect(created.status).toBe(201);
    const workflowId = (created.body.data as { id: string }).id;

    const trigger = {
      id: randomUUID(),
      type: 'manual_trigger',
      category: 'trigger',
      label: 'Manual Trigger',
      positionX: 0,
      positionY: 0,
    };
    const sopNodeId = randomUUID();
    const withSop = {
      nodes: [
        trigger,
        {
          id: sopNodeId,
          type: 'sop_agent',
          category: 'ai',
          label: 'SOP',
          positionX: 200,
          positionY: 0,
          config: { procedureBookId: bookId },
        },
      ],
      edges: [],
    };
    const save1 = await as(editor)
      .post(`/api/workflows/${workflowId}/save`)
      .send(withSop);
    if (save1.status >= 400) {
      throw new Error(
        `saveCanvas ${save1.status}: ${JSON.stringify(save1.body)}`,
      );
    }
    expect(await readBookRow(bookId)).toEqual(before);

    const blocked = await as(editor).delete(`${PREFIX}/${bookId}`);
    expect(answerOf(blocked)).toBe('409 PROCEDURE_BOOK_IN_USE');
    expect(blocked.body.error.details).toEqual({
      usages: [
        {
          workflowId,
          workflowName,
          nodes: [{ nodeId: sopNodeId, nodeName: 'SOP' }],
        },
      ],
    });

    // 참조를 뺀 저장
    const save2 = await as(editor)
      .post(`/api/workflows/${workflowId}/save`)
      .send({ nodes: [trigger], edges: [] });
    expect(save2.status).toBe(200);
    expect(await readBookRow(bookId)).toEqual(before);

    // 참조가 있던 버전으로 복원해도 절차집은 그대로고, 참조가 돌아와 다시 삭제가 막힌다
    const versions = await as(editor).get(
      `/api/workflows/${workflowId}/versions`,
    );
    expect(versions.status).toBe(200);
    const list = versions.body.data as Array<{ id: string; version: number }>;
    const oldest = [...list].sort((a, b) => a.version - b.version)[0];
    const restored = await as(editor).post(
      `/api/workflows/${workflowId}/versions/${oldest.id}/restore`,
    );
    expect(restored.status).toBe(200);
    expect(await readBookRow(bookId)).toEqual(before);
    expect(answerOf(await as(editor).delete(`${PREFIX}/${bookId}`))).toBe(
      '409 PROCEDURE_BOOK_IN_USE',
    );

    // 참조를 다시 빼면 지워지고 승인 버전도 함께 지워진다
    const save3 = await as(editor)
      .post(`/api/workflows/${workflowId}/save`)
      .send({ nodes: [trigger], edges: [] });
    expect(save3.status).toBe(200);
    const removed = await as(editor).delete(`${PREFIX}/${bookId}`);
    expect(removed.status).toBe(204);
    const left = await db.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM procedure_book WHERE id = $1)
            + (SELECT count(*) FROM procedure_book_version WHERE procedure_book_id = $1) AS n`,
      [bookId],
    );
    expect(left.rows[0].n).toBe('0');
    expect(answerOf(await as(editor).get(`${PREFIX}/${bookId}`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
  });

  it('K. 다른 워크스페이스 워크플로우의 참조는 삭제를 막지 않는다', async () => {
    const bookId = await createBook();
    // 다른 워크스페이스의 워크플로우가 같은 id 를 config 에 적어도(직접 넣은 행) 사용처가 아니다
    const created = await as(outsider)
      .post('/api/workflows')
      .send({ name: uniqueName('wf-foreign') });
    expect(created.status).toBe(201);
    const foreignWorkflowId = (created.body.data as { id: string }).id;
    await db.query(
      `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
       VALUES ($1, $2, 'sop_agent', 'ai', 'SOP', $3, 0, 0, NOW(), NOW())`,
      [
        randomUUID(),
        foreignWorkflowId,
        JSON.stringify({ procedureBookId: bookId }),
      ],
    );

    const removed = await as(editor).delete(`${PREFIX}/${bookId}`);
    expect(removed.status).toBe(204);
  });

  it('L. 목록 — 정렬 순서와 페이지 경계, 허용 밖 sort 는 기본 정렬로 받는다', async () => {
    const tag = uniqueName('sortbook');
    const names = [`${tag}-b`, `${tag}-a`, `${tag}-c`];
    for (const name of names) {
      const res = await as(editor).post(PREFIX).send({ name });
      expect(res.status).toBe(201);
    }
    const list = async (qs: string) => {
      const res = await as(viewer).get(
        `${PREFIX}?search=${encodeURIComponent(tag)}&${qs}`,
      );
      expect(res.status).toBe(200);
      return res.body as {
        data: Array<{ name: string }>;
        pagination: { page: number; totalItems: number; totalPages: number };
      };
    };

    const asc = await list('sort=name&order=asc&limit=2&page=1');
    expect(asc.data.map((b) => b.name)).toEqual([`${tag}-a`, `${tag}-b`]);
    expect(asc.pagination).toMatchObject({
      page: 1,
      totalItems: 3,
      totalPages: 2,
    });
    const second = await list('sort=name&order=asc&limit=2&page=2');
    expect(second.data.map((b) => b.name)).toEqual([`${tag}-c`]);
    const desc = await list('sort=name&order=desc&limit=100');
    expect(desc.data.map((b) => b.name)).toEqual([
      `${tag}-c`,
      `${tag}-b`,
      `${tag}-a`,
    ]);
    // 허용 목록 밖 sort 는 updated_at 으로 돌린다. 만든 순서의 역순이다.
    const fallback = await list('sort=constructor&limit=100');
    expect(fallback.data.map((b) => b.name)).toEqual([
      `${tag}-c`,
      `${tag}-a`,
      `${tag}-b`,
    ]);
    const beyond = await list('sort=name&limit=2&page=3');
    expect(beyond.data).toEqual([]);
    expect(beyond.pagination.totalItems).toBe(3);
  });

  it('M. 같은 revision 으로 동시에 두 번 저장하면 하나만 이기고 revision 은 1 만 오른다 (REQ-SOPBOOK-005)', async () => {
    const id = await createBook();
    const save = (title: string) =>
      as(editor)
        .patch(`${PREFIX}/${id}`)
        .send({
          definition: {
            formatVersion: 1,
            guides: [{ id: 'g.x', title, body: 'x' }],
          },
          expectedRevision: 1,
        });

    const [a, b] = await Promise.all([save('A'), save('B')]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(answerOf(loser)).toBe('409 PROCEDURE_BOOK_REVISION_CONFLICT');
    expect(loser.body.error.details).toEqual({ currentRevision: 2 });
    const row = await readBookRow(id);
    expect(row.draft_revision).toBe(2);
    const winner = a.status === 200 ? 'A' : 'B';
    expect(
      (row.draft as { guides: Array<{ title: string }> }).guides[0].title,
    ).toBe(winner);
  });
});
