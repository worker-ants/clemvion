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
import { PROCEDURE_BOOK_MAX_BODY_BYTES } from '../src/bootstrap/procedure-book-body-parser';
import {
  ProcedureBookDetailDto,
  ProcedureBookSaveResultDto,
  ProcedureBookSummaryDto,
} from '../src/modules/sop/procedure-books/dto/responses/procedure-book-response.dto';
import { ProcedureBookTemplateListDto } from '../src/modules/sop/procedure-books/dto/responses/procedure-book-template-response.dto';
import { ProcedureBookUsageListDto } from '../src/modules/sop/procedure-books/dto/responses/procedure-book-usage-response.dto';
import {
  ProcedureBookVersionDetailDto,
  ProcedureBookVersionSummaryDto,
} from '../src/modules/sop/procedure-books/dto/responses/procedure-book-version-response.dto';

/**
 * e2e: 절차집 저장 API(`/api/procedure-books`) — 만들기(템플릿 포함) · 목록 · 상세 · 초안 저장 · 삭제 · 가져오기 · 내보내기 ·
 * 승인 버전 조회 · 버전 불러오기 · 사용처, 템플릿 목록(`/api/procedure-book-templates`).
 * 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-001 ~ 007 · 026 · 027 · 028 · 034 · 035 · 047 ~ 049, `CLE-SOP-BOOK-UI` 「API」,
 * `CLE-SOP-BOOK-SCHEMA` 「가져오기와 내보내기」.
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

  /** 승인 때 남은 경고 두 개. 응답의 `warnings` 와 같은 모양으로 넣는다. */
  const VERSION_WARNINGS = [
    {
      severity: 'warning',
      code: 'w1',
      kind: 'guide',
      target: 'g.a',
      message: '경고 1',
    },
    {
      severity: 'warning',
      code: 'w2',
      kind: 'guide',
      target: 'g.b',
      message: '경고 2',
    },
  ];

  /**
   * 버전 행을 직접 넣는다. 경고 · 서비스 유형처럼 승인 API 로는 정해 넣기 어려운 값을 보려는 것이다.
   * 승인 API 자체는 `procedure-book-approve.e2e-spec.ts` 가 본다.
   * `definition` 을 주지 않으면 `{"formatVersion":1}` 이다. 승인 흐름은 정규형을 저장하므로 불러오기를 볼 때는
   * 초안 저장 응답의 정의를 넘긴다. `warningCount` 를 주지 않으면 그 열이 생기기 전에 승인한 행처럼 NULL 이다.
   */
  async function insertVersion(
    bookId: string,
    version: number,
    sourceRevision: number,
    definition: unknown = { formatVersion: 1 },
    warningCount: number | null = null,
  ): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO procedure_book_version
         (id, procedure_book_id, version, definition, compiled, services, warnings, warning_count,
          embedding_config_id, embedding_model, concept_embeddings, procedure_embeddings, guide_embeddings,
          source_revision, approved_by)
       VALUES ($1, $2, $3, $4, '{}', '{cafe24}', $5, $6,
               $7, 'text-embedding-3-small', '{}', '{}', '{}', $8, $9)`,
      [
        id,
        bookId,
        version,
        JSON.stringify(definition),
        JSON.stringify(VERSION_WARNINGS),
        warningCount,
        randomUUID(),
        sourceRevision,
        ownerUserId,
      ],
    );
    return id;
  }

  /** 안내 문서 하나짜리 clemvion 형식 YAML. */
  const guideYaml = (id: string, title: string, body = 'x'): string =>
    `formatVersion: 1\nguides:\n  - id: ${id}\n    title: ${title}\n    body: ${body}\n`;

  /** 내용이 빈 YAML 파일 여러 개. */
  const yamlFiles = (count: number): Array<{ name: string; content: string }> =>
    Array.from({ length: count }, (_, index) => ({
      name: `f${index}.yaml`,
      content: '',
    }));

  /**
   * `slowYaml` 의 키 수. 키를 늘리면 요청 본문 한도에 먼저 걸리므로 테스트 U 가 요청 크기를 한도와 견준다.
   * 2026-12-19 에 개발 장비에서 `importProcedureBookYaml` 을 직접 불러 재니 키 2만 개가 1.8초, 4만 개가 6.6초,
   * 11만 개가 63.2초였다. 처리 시간 상한(10초)의 여섯 배쯤이라 장비가 몇 배 빨라도 상한을 넘긴다.
   */
  const SLOW_KEY_COUNT = 110_000;
  /** 키 하나가 요청 JSON 에서 차지하는 바이트 수(` k0000:` 일곱 글자와 `\n` 두 글자). */
  const SLOW_KEY_JSON_BYTES = 9;

  /**
   * 요청 본문 한도 안에서 처리 시간 상한을 넘기는 YAML. 같은 키가 되풀이된 맵은 파서가 키를 하나씩 비교해서 키 수의
   * 제곱으로 느려진다. 키를 많이 넣으려고 줄을 짧게 쓴다.
   * 크기를 바꿔 쓰는 단위 테스트용 생성기는 `procedure-book-yaml-importer.spec.ts` 의 `duplicateKeyMap` 이다.
   */
  const slowYaml = (): string => {
    const keys = Array.from(
      { length: SLOW_KEY_COUNT },
      (_, index) => ` k${index.toString(36).padStart(4, '0')}:\n`,
    );
    return `formatVersion: 1\nx:\n${keys.join('')} k0000:\n`;
  };

  /** 내보내기 응답 본문을 문자열로 받는다. application/yaml 은 supertest 가 기본으로 문자열로 읽지 않는다. */
  const exportAs = (actor: Actor, path: string) =>
    as(actor)
      .get(path)
      .buffer(true)
      .parse((res, done) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () => done(null, text));
      });

  /** 초안을 정의로 저장하고 저장된 정규형 정의를 돌려준다. */
  async function saveDraft(
    id: string,
    definition: Record<string, unknown>,
    expectedRevision: number,
  ): Promise<Record<string, unknown>> {
    const res = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({ definition, expectedRevision });
    if (res.status !== 200) {
      throw new Error(`save ${res.status}: ${JSON.stringify(res.body)}`);
    }
    return (res.body.data as { draft: { definition: Record<string, unknown> } })
      .draft.definition;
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

  it('B. 템플릿으로 만들기 — 템플릿 정의를 초안으로 복사하고 승인 버전은 만들지 않는다. 없는 키는 404 (REQ-SOPBOOK-034 · 004)', async () => {
    const res = await as(editor)
      .post(PREFIX)
      .send({ name: 'Cafe24 CS', templateKey: 'cafe24-cs-standard' });
    expect(res.status).toBe(201);
    assertMatchesContract(
      res.body.data,
      await contractForDto(ProcedureBookDetailDto),
    );
    const body = res.body.data as {
      id: string;
      templateKey: string | null;
      latestVersion: unknown;
      draft: {
        revision: number;
        definition: {
          procedures: Array<{ id: string }>;
          tools: Array<{ id: string; binding?: { service: string } }>;
        };
      };
    };
    expect(body.templateKey).toBe('cafe24-cs-standard');
    expect(body.latestVersion).toBeNull();
    expect(body.draft.revision).toBe(1);
    expect(body.draft.definition.procedures.map((p) => p.id)).toContain(
      'model.order.cancel',
    );
    expect(
      body.draft.definition.tools.find((t) => t.id === 'orders.cancel')?.binding
        ?.service,
    ).toBe('cafe24');

    const row = await readBookRow(body.id);
    expect(row.versions).toBe('0');
    const templateKey = await db.query<{ template_key: string | null }>(
      'SELECT template_key FROM procedure_book WHERE id = $1',
      [body.id],
    );
    expect(templateKey.rows[0].template_key).toBe('cafe24-cs-standard');

    // 템플릿 정의에는 승인 검증 오류가 없다. 서버의 바인딩 메타데이터로 검사한다(CLE-SOP-BOOK-UI 「템플릿」).
    const check = await as(editor).post(`${PREFIX}/${body.id}/check`).send({});
    expect(check.status).toBe(200);
    expect(check.body.data).toMatchObject({ ok: true, errorCount: 0 });

    const unknown = await as(editor)
      .post(PREFIX)
      .send({ name: 'x', templateKey: 'own-site-cs-standard' });
    expect(answerOf(unknown)).toBe('404 RESOURCE_NOT_FOUND');
    expect(
      answerOf(
        await as(viewer)
          .post(PREFIX)
          .send({ name: 'v', templateKey: 'cafe24-cs-standard' }),
      ),
    ).toBe('403 EDITOR_REQUIRED');
  });

  it('B2. 템플릿 목록 — 멤버는 키 · 이름 · 서비스 유형을 읽고, 비멤버는 403 (CLE-SOP-BOOK-UI 「API」)', async () => {
    const res = await as(viewer).get('/api/procedure-book-templates');
    expect(res.status).toBe(200);
    assertMatchesContract(
      res.body.data,
      await contractForDto(ProcedureBookTemplateListDto),
    );
    expect(res.body.data).toEqual({
      items: [
        {
          key: 'cafe24-cs-standard',
          name: 'Cafe24 쇼핑몰 CS 표준 절차집',
          services: ['cafe24'],
        },
      ],
    });

    const notMember = await request(BASE_URL)
      .get('/api/procedure-book-templates')
      .set('Authorization', `Bearer ${outsider.token}`)
      .set('X-Workspace-Id', owner.workspaceId);
    expect(answerOf(notMember)).toBe('403 NOT_A_MEMBER');
    expect(
      (await request(BASE_URL).get('/api/procedure-book-templates')).status,
    ).toBe(401);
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
    // 설명은 영문이고 문장을 가르는 code 와 끼운 값 params 를 함께 싣는다
    expect(errors).toEqual([
      {
        path: 'procedures',
        code: 'wrong-type',
        message: 'The value must be of type array (received: string).',
        params: { expected: 'array', received: 'string' },
      },
    ]);

    // 에러가 많으면 앞의 200건만 싣고 모두 몇 건인지 알린다
    const many = await as(editor)
      .patch(`${PREFIX}/${id}`)
      .send({
        definition: {
          formatVersion: 1,
          ...Object.fromEntries(
            Array.from({ length: 230 }, (_, index) => [`extra${index}`, 1]),
          ),
        },
        expectedRevision: 1,
      });
    expect(answerOf(many)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');
    const details = many.body.error.details as { errors: unknown[] };
    expect(details.errors).toHaveLength(200);
    expect(details).toMatchObject({ totalErrors: 230, totalErrorsExact: true });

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

  it('I-2. 경고를 일부만 저장한 버전은 목록 · 상세 · 절차집에 전체 경고 수를 싣고 값이 없는 옛 행은 저장된 경고를 센다', async () => {
    const id = await createBook();
    await insertVersion(id, 1, 1);
    const current = { formatVersion: 1 };
    const partial = 230;
    await insertVersion(id, 2, 1, current, partial);

    const versions = await as(viewer).get(`${PREFIX}/${id}/versions`);
    expect(versions.status).toBe(200);
    expect(
      (
        versions.body.data as Array<{ version: number; warningCount: number }>
      ).map((v) => [v.version, v.warningCount]),
    ).toEqual([
      [2, partial],
      [1, VERSION_WARNINGS.length],
    ]);

    const one = await as(viewer).get(`${PREFIX}/${id}/versions/2`);
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({
      warningCount: partial,
      warnings: VERSION_WARNINGS,
    });
    assertMatchesContract(
      one.body.data,
      await contractForDto(ProcedureBookVersionDetailDto),
    );

    const detail = await as(viewer).get(`${PREFIX}/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.latestVersion).toMatchObject({
      version: 2,
      warningCount: partial,
    });
    const list = await as(viewer).get(
      `${PREFIX}?search=${encodeURIComponent(detail.body.data.name as string)}`,
    );
    expect(list.status).toBe(200);
    expect(
      (
        list.body.data as Array<{
          id: string;
          latestVersion: { warningCount: number };
        }>
      ).find((b) => b.id === id)?.latestVersion.warningCount,
    ).toBe(partial);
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

  it('N. 가져오기 — 초안을 바꾸고 revision 을 올리며 검증 결과를 싣는다. 구조가 틀리면 400, 초안은 그대로다 (REQ-SOPBOOK-007)', async () => {
    const id = await createBook();

    // 두 파일의 최상위 키를 합친다. 안내 문서 ID 가 겹치는 다른 파일은 구조가 맞아 저장되고 check 가 오류를 싣는다.
    const imported = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({
        files: [
          { name: 'meta.yaml', content: 'formatVersion: 1\n' },
          {
            name: 'guides.yaml',
            content:
              'guides:\n  - id: g.a\n    title: A\n    body: a\n  - id: g.a\n    title: B\n    body: b\n',
          },
        ],
        expectedRevision: 1,
      });
    expect(imported.status).toBe(200);
    const data = imported.body.data as {
      draft: {
        revision: number;
        definition: { guides: Array<{ title: string }> };
      };
      check: { ok: boolean; errorCount: number };
    };
    expect(data.draft.revision).toBe(2);
    expect(data.draft.definition.guides.map((g) => g.title)).toEqual([
      'A',
      'B',
    ]);
    expect(data.check.ok).toBe(false);
    expect(data.check.errorCount).toBeGreaterThan(0);
    assertMatchesContract(
      imported.body.data,
      await contractForDto(ProcedureBookSaveResultDto),
    );
    const afterImport = await readBookRow(id);
    expect(afterImport.draft_revision).toBe(2);
    expect(afterImport.draft).toEqual(data.draft.definition);

    // YAML 을 읽지 못하면 파일 이름과 줄 · 열을 싣는다
    const broken = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({
        files: [
          { name: 'broken.yaml', content: 'formatVersion: 1\nprocedures: [\n' },
        ],
        expectedRevision: 2,
      });
    expect(answerOf(broken)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');
    const errors = (
      broken.body.error.details as {
        errors: Array<{
          file: string;
          line: number;
          column: number;
          code: string;
          message: string;
          params: { detail: string };
        }>;
      }
    ).errors;
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].file).toBe('broken.yaml');
    expect(errors[0].line).toEqual(expect.any(Number));
    expect(errors[0].column).toEqual(expect.any(Number));
    expect(errors[0].code).toBe('yaml-syntax');
    expect(errors[0].message).toBe(
      `The file can't be read as YAML: ${errors[0].params.detail}`,
    );

    // 에러가 많으면 앞의 200건만 싣는다. YAML 을 보다가 멈추면 끝까지 세지 않는다
    const many = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({
        files: [
          {
            name: 'many.yaml',
            content: `formatVersion: 1\nguides:\n${'  - !custom a\n'.repeat(230)}`,
          },
        ],
        expectedRevision: 2,
      });
    expect(answerOf(many)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');
    const details = many.body.error.details as { errors: unknown[] };
    expect(details.errors).toHaveLength(200);
    expect(details).toMatchObject({
      totalErrors: 201,
      totalErrorsExact: false,
    });

    // 구조가 틀린 값도 400 이다
    const invalid = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({
        files: [
          {
            name: 'book.yaml',
            content: 'formatVersion: 1\nprocedures: not-a-list\n',
          },
        ],
        expectedRevision: 2,
      });
    expect(answerOf(invalid)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');

    // 본문 검증
    expect(
      answerOf(
        await as(editor)
          .post(`${PREFIX}/${id}/import`)
          .send({ files: [{ name: 'a.yaml', content: 'formatVersion: 1\n' }] }),
      ),
    ).toBe('400 VALIDATION_ERROR');
    expect(
      answerOf(
        await as(editor)
          .post(`${PREFIX}/${id}/import`)
          .send({ files: [], expectedRevision: 2 }),
      ),
    ).toBe('400 VALIDATION_ERROR');

    // 파일은 20개까지 받는다(REQ-SOPBOOK-047)
    expect(
      answerOf(
        await as(editor)
          .post(`${PREFIX}/${id}/import`)
          .send({ files: yamlFiles(21), expectedRevision: 2 }),
      ),
    ).toBe('400 VALIDATION_ERROR');

    expect(await readBookRow(id)).toEqual(afterImport);

    const twenty = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({ files: yamlFiles(20), expectedRevision: 2 });
    expect(twenty.status).toBe(200);
  });

  it('O. 가져오기 — expectedRevision 이 다르면 409, 뷰어는 403, 다른 워크스페이스는 404, 1MB 를 넘으면 413 (REQ-SOPBOOK-002 · 005 · 035)', async () => {
    const id = await createBook();
    await saveDraft(id, { formatVersion: 1 }, 1);
    const before = await readBookRow(id);
    const files = [{ name: 'book.yaml', content: guideYaml('g.x', 'X') }];

    const stale = await as(owner)
      .post(`${PREFIX}/${id}/import`)
      .send({ files, expectedRevision: 1 });
    expect(answerOf(stale)).toBe('409 PROCEDURE_BOOK_REVISION_CONFLICT');
    expect(stale.body.error.details).toEqual({ currentRevision: 2 });

    expect(
      answerOf(
        await as(viewer)
          .post(`${PREFIX}/${id}/import`)
          .send({ files, expectedRevision: 2 }),
      ),
    ).toBe('403 EDITOR_REQUIRED');
    expect(
      answerOf(
        await as(outsider)
          .post(`${PREFIX}/${id}/import`)
          .send({ files, expectedRevision: 2 }),
      ),
    ).toBe('404 RESOURCE_NOT_FOUND');

    const tooBig = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({
        files: [
          {
            name: 'big.yaml',
            content: guideYaml('g.big', 'big', 'x'.repeat(1024 * 1024 + 1)),
          },
        ],
        expectedRevision: 2,
      });
    expect(answerOf(tooBig)).toBe('413 PAYLOAD_TOO_LARGE');
    expect(await readBookRow(id)).toEqual(before);

    // 전역 한도(100KB)를 넘어도 1MB 안이면 받는다
    const big = await as(editor)
      .post(`${PREFIX}/${id}/import`)
      .send({
        files: [
          {
            name: 'big.yaml',
            content: guideYaml('g.big', 'big', 'x'.repeat(300 * 1024)),
          },
        ],
        expectedRevision: 2,
      });
    expect(big.status).toBe(200);
    expect(big.body.data.draft.revision).toBe(3);
  });

  it('P. 내보내기 — 초안 · 승인 버전을 YAML 첨부 파일로 내리고, 다시 가져오면 같은 정의다', async () => {
    const tag = randomUUID().slice(0, 8);
    const created = await as(editor)
      .post(PREFIX)
      .send({ name: `CS/절차 ${tag}` });
    expect(created.status).toBe(201);
    const id = (created.body.data as { id: string }).id;
    const draft = await saveDraft(
      id,
      {
        formatVersion: 1,
        guides: [{ id: 'g.ship', title: '배송 안내', body: '배송은 2일' }],
      },
      1,
    );
    await insertVersion(id, 1, 1, draft);

    // 뷰어도 내려받는다. 파일 이름의 / 는 _ 로 바뀐다.
    const exported = await exportAs(
      viewer,
      `${PREFIX}/${id}/export?version=draft`,
    );
    expect(exported.status).toBe(200);
    expect(exported.headers['content-type']).toMatch(/^application\/yaml/);
    const disposition = exported.headers['content-disposition'] as string;
    expect(disposition).toMatch(/^attachment;/);
    expect(disposition).toContain(
      `filename*=UTF-8''${encodeURIComponent(`CS_절차 ${tag}-draft.yaml`)}`,
    );
    const text = exported.body as string;
    expect(text).toContain('formatVersion: 1');
    expect(text).toContain('g.ship');
    // 봉투가 없다
    expect(text).not.toMatch(/^data:/m);

    const versionFile = await exportAs(
      viewer,
      `${PREFIX}/${id}/export?version=1`,
    );
    expect(versionFile.status).toBe(200);
    expect(versionFile.headers['content-disposition']).toContain(
      encodeURIComponent(`CS_절차 ${tag}-v1.yaml`),
    );

    // 다른 절차집으로 다시 가져오면 같은 정의다
    const other = await createBook();
    const reimported = await as(editor)
      .post(`${PREFIX}/${other}/import`)
      .send({
        files: [{ name: 'exported.yaml', content: text }],
        expectedRevision: 1,
      });
    expect(reimported.status).toBe(200);
    expect(reimported.body.data.draft.definition).toEqual(draft);

    // 잘못된 version · 없는 버전 · 다른 워크스페이스
    for (const qs of ['', '?version=latest', '?version=0', '?version=01']) {
      expect(
        answerOf(await as(viewer).get(`${PREFIX}/${id}/export${qs}`)),
      ).toBe('400 VALIDATION_ERROR');
    }
    expect(
      answerOf(await as(viewer).get(`${PREFIX}/${id}/export?version=9`)),
    ).toBe('404 RESOURCE_NOT_FOUND');
    expect(
      answerOf(await as(outsider).get(`${PREFIX}/${id}/export?version=draft`)),
    ).toBe('404 RESOURCE_NOT_FOUND');
  });

  it('Q. 승인 버전 목록 · 하나 — 정의 원본과 경고를 보이고 컴파일 결과 · 임베딩은 싣지 않는다', async () => {
    const id = await createBook();
    const firstId = await insertVersion(id, 1, 1);
    await insertVersion(id, 2, 1);

    const list = await as(viewer).get(`${PREFIX}/${id}/versions`);
    expect(list.status).toBe(200);
    const items = list.body.data as Array<Record<string, unknown>>;
    expect(items.map((v) => v.version)).toEqual([2, 1]);
    expect(list.body.pagination).toMatchObject({
      page: 1,
      totalItems: 2,
      totalPages: 1,
    });
    expect(items[1]).toMatchObject({
      version: 1,
      versionId: firstId,
      approvedBy: { id: ownerUserId },
      services: ['cafe24'],
      warningCount: 2,
      embeddingModel: 'text-embedding-3-small',
    });
    for (const item of items) {
      expect(item).not.toHaveProperty('definition');
      expect(item).not.toHaveProperty('compiled');
      assertMatchesContract(
        item,
        await contractForDto(ProcedureBookVersionSummaryDto),
      );
    }

    const page2 = await as(viewer).get(
      `${PREFIX}/${id}/versions?order=asc&limit=1&page=2`,
    );
    expect(page2.status).toBe(200);
    expect(
      (page2.body.data as Array<{ version: number }>).map((v) => v.version),
    ).toEqual([2]);
    expect(
      answerOf(await as(viewer).get(`${PREFIX}/${id}/versions?search=x`)),
    ).toBe('400 VALIDATION_ERROR');

    const one = await as(viewer).get(`${PREFIX}/${id}/versions/1`);
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({
      version: 1,
      versionId: firstId,
      definition: { formatVersion: 1 },
      warnings: VERSION_WARNINGS,
      warningCount: 2,
    });
    for (const hidden of [
      'compiled',
      'conceptEmbeddings',
      'procedureEmbeddings',
      'guideEmbeddings',
    ]) {
      expect(one.body.data).not.toHaveProperty(hidden);
    }
    assertMatchesContract(
      one.body.data,
      await contractForDto(ProcedureBookVersionDetailDto),
    );

    expect(answerOf(await as(viewer).get(`${PREFIX}/${id}/versions/3`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
    for (const bad of ['0', '01', 'abc', '2147483648']) {
      expect(
        answerOf(await as(viewer).get(`${PREFIX}/${id}/versions/${bad}`)),
      ).toBe('400 VALIDATION_ERROR');
    }
    expect(answerOf(await as(outsider).get(`${PREFIX}/${id}/versions`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
    expect(answerOf(await as(outsider).get(`${PREFIX}/${id}/versions/1`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
  });

  it('R. 버전 불러오기 — 초안을 그 버전의 정의로 바꾸고 revision 을 올린다. 최신 승인 버전은 그대로다 (REQ-SOPBOOK-026)', async () => {
    const id = await createBook();
    const v1 = await saveDraft(
      id,
      {
        formatVersion: 1,
        guides: [{ id: 'g.v1', title: '버전 1', body: 'a' }],
      },
      1,
    );
    await insertVersion(id, 1, 2, v1);
    const latestId = await insertVersion(id, 2, 2, v1);
    await saveDraft(
      id,
      {
        formatVersion: 1,
        guides: [{ id: 'g.new', title: '새 안내', body: 'b' }],
      },
      2,
    );

    // 뷰어 403, 다른 워크스페이스 404, 잘못된 번호 400, 없는 버전 404 — 모두 초안은 그대로다
    const before = await readBookRow(id);
    expect(
      answerOf(
        await as(viewer)
          .post(`${PREFIX}/${id}/versions/1/restore`)
          .send({ expectedRevision: 3 }),
      ),
    ).toBe('403 EDITOR_REQUIRED');
    expect(
      answerOf(
        await as(outsider)
          .post(`${PREFIX}/${id}/versions/1/restore`)
          .send({ expectedRevision: 3 }),
      ),
    ).toBe('404 RESOURCE_NOT_FOUND');
    expect(
      answerOf(
        await as(editor)
          .post(`${PREFIX}/${id}/versions/abc/restore`)
          .send({ expectedRevision: 3 }),
      ),
    ).toBe('400 VALIDATION_ERROR');
    expect(
      answerOf(
        await as(editor).post(`${PREFIX}/${id}/versions/1/restore`).send({}),
      ),
    ).toBe('400 VALIDATION_ERROR');
    expect(
      answerOf(
        await as(editor)
          .post(`${PREFIX}/${id}/versions/9/restore`)
          .send({ expectedRevision: 3 }),
      ),
    ).toBe('404 RESOURCE_NOT_FOUND');
    const stale = await as(editor)
      .post(`${PREFIX}/${id}/versions/1/restore`)
      .send({ expectedRevision: 2 });
    expect(answerOf(stale)).toBe('409 PROCEDURE_BOOK_REVISION_CONFLICT');
    expect(stale.body.error.details).toEqual({ currentRevision: 3 });
    expect(await readBookRow(id)).toEqual(before);

    const restored = await as(editor)
      .post(`${PREFIX}/${id}/versions/1/restore`)
      .send({ expectedRevision: 3 });
    expect(restored.status).toBe(200);
    const data = restored.body.data as {
      draft: { revision: number; definition: unknown };
      latestVersion: { version: number; versionId: string };
      hasUnapprovedChanges: boolean;
      check: { ok: boolean };
    };
    expect(data.draft.revision).toBe(4);
    expect(data.draft.definition).toEqual(v1);
    expect(data.latestVersion).toMatchObject({
      version: 2,
      versionId: latestId,
    });
    expect(data.hasUnapprovedChanges).toBe(true);
    expect(data.check).toBeDefined();
    assertMatchesContract(
      restored.body.data,
      await contractForDto(ProcedureBookSaveResultDto),
    );
    const row = await readBookRow(id);
    expect(row.draft_revision).toBe(4);
    expect(row.draft).toEqual(v1);
    expect(row.versions).toBe('2');
  });

  it('S. 사용처 — 이 절차집을 고른 SOP 에이전트 노드를 워크플로우별로 보인다', async () => {
    const bookId = await createBook();
    const empty = await as(viewer).get(`${PREFIX}/${bookId}/usages`);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ data: { items: [] } });

    const workflowName = uniqueName('wf-usage');
    const created = await as(editor)
      .post('/api/workflows')
      .send({ name: workflowName });
    expect(created.status).toBe(201);
    const workflowId = (created.body.data as { id: string }).id;
    const sopNodeId = randomUUID();
    const saved = await as(editor)
      .post(`/api/workflows/${workflowId}/save`)
      .send({
        nodes: [
          {
            id: randomUUID(),
            type: 'manual_trigger',
            category: 'trigger',
            label: 'Manual Trigger',
            positionX: 0,
            positionY: 0,
          },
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
      });
    if (saved.status >= 400) {
      throw new Error(
        `saveCanvas ${saved.status}: ${JSON.stringify(saved.body)}`,
      );
    }

    const usages = await as(viewer).get(`${PREFIX}/${bookId}/usages`);
    expect(usages.status).toBe(200);
    expect(usages.body.data).toEqual({
      items: [
        {
          workflowId,
          workflowName,
          nodes: [{ nodeId: sopNodeId, nodeName: 'SOP' }],
        },
      ],
    });
    assertMatchesContract(
      usages.body.data,
      await contractForDto(ProcedureBookUsageListDto),
    );
    expect(answerOf(await as(outsider).get(`${PREFIX}/${bookId}/usages`))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
  });

  it('T. YAML 파일로 만들기 — 가져오기와 같은 규칙으로 초안을 채운다. templateKey 와 함께 주면 400 (REQ-SOPBOOK-001)', async () => {
    const created = await as(editor)
      .post(PREFIX)
      .send({
        name: uniqueName('from-yaml'),
        files: [{ name: 'book.yaml', content: guideYaml('g.y', 'Y') }],
      });
    expect(created.status).toBe(201);
    const data = created.body.data as {
      id: string;
      draft: {
        revision: number;
        definition: { guides: Array<{ id: string }> };
      };
      latestVersion: unknown;
    };
    expect(data.draft.revision).toBe(1);
    expect(data.draft.definition.guides.map((g) => g.id)).toEqual(['g.y']);
    expect(data.latestVersion).toBeNull();
    assertMatchesContract(
      created.body.data,
      await contractForDto(ProcedureBookDetailDto),
    );

    const both = await as(editor)
      .post(PREFIX)
      .send({
        name: 'both',
        templateKey: 'cafe24-cs-standard',
        files: [{ name: 'book.yaml', content: guideYaml('g.y', 'Y') }],
      });
    expect(answerOf(both)).toBe('400 VALIDATION_ERROR');

    const broken = await as(editor)
      .post(PREFIX)
      .send({
        name: 'broken',
        files: [{ name: 'broken.yaml', content: 'procedures: [\n' }],
      });
    expect(answerOf(broken)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');
    expect(
      (broken.body.error.details as { errors: Array<{ file: string }> })
        .errors[0].file,
    ).toBe('broken.yaml');

    expect(
      answerOf(await as(editor).post(PREFIX).send({ name: 'x', files: [] })),
    ).toBe('400 VALIDATION_ERROR');
    expect(
      answerOf(
        await as(editor)
          .post(PREFIX)
          .send({ name: 'x', files: yamlFiles(21) }),
      ),
    ).toBe('400 VALIDATION_ERROR');
  });

  it('U. 가져오기 한도 — 처리가 10초를 넘으면 422, 4건이 기다리면 더 받지 않고 503, 기다리던 가져오기는 이어서 끝난다 (REQ-SOPBOOK-048 · 049)', async () => {
    const importBody = (content: string) => ({
      files: [{ name: 'book.yaml', content }],
      expectedRevision: 1,
    });
    const importInto = async (
      id: string,
      content: string,
    ): Promise<request.Response> =>
      as(editor).post(`${PREFIX}/${id}/import`).send(importBody(content));

    // 본문 한도를 넘으면 413 이라 시간 상한까지 가지 못한다.
    const slowContent = slowYaml();
    const spareBytes =
      PROCEDURE_BOOK_MAX_BODY_BYTES -
      Buffer.byteLength(JSON.stringify(importBody(slowContent)));
    expect(spareBytes).toBeGreaterThanOrEqual(0);
    const spareKeys = Math.floor(spareBytes / SLOW_KEY_JSON_BYTES);

    const slowBook = await createBook();
    const before = await readBookRow(slowBook);
    const books: string[] = [];
    for (let i = 0; i < 5; i += 1) books.push(await createBook());

    let slowDone = false;
    const slow = importInto(slowBook, slowContent).then((res) => {
      slowDone = true;
      return res;
    });

    // 느린 가져오기를 워커가 맡은 것은 다른 가져오기가 바로 끝나지 않는 것으로 안다. 그 한 건이 첫 번째로 기다린다.
    // 느린 본문보다 먼저 닿아 바로 끝났으면 같은 절차집에 다시 보낸다(revision 이 올라가 409 여도 워커는 지난다).
    let firstWaiting: Promise<request.Response> | null = null;
    while (firstWaiting === null && !slowDone) {
      const probe = importInto(books[0], guideYaml('g.p', 'P'));
      const answered = await Promise.race([
        probe.then(() => true),
        new Promise<false>((resolve) =>
          setTimeout(() => resolve(false), 2_000),
        ),
      ]);
      if (!answered) firstWaiting = probe;
    }
    if (firstWaiting === null) {
      throw new Error(
        `느린 가져오기가 먼저 끝나 대기열을 확인하지 못했다(응답: ${answerOf(await slow)}). ` +
          `장비가 빨라 10초 안에 끝났으면 SLOW_KEY_COUNT 를 늘린다. 본문 한도까지 ${spareKeys}개를 더 넣을 수 있다.`,
      );
    }

    // 네 건이 더 오면 세 건이 자리를 채우고 남은 한 건은 바로 거절된다.
    const rest = await Promise.all(
      books.slice(1).map(async (id) => {
        const res = await importInto(id, guideYaml('g.w', 'W'));
        return { id, answer: answerOf(res), beforeSlow: !slowDone };
      }),
    );
    expect(rest.map((item) => item.answer).sort()).toEqual([
      '200',
      '200',
      '200',
      '503 SERVICE_UNAVAILABLE',
    ]);
    const refused = rest.find((item) => item.answer.startsWith('503'));
    expect(refused?.beforeSlow).toBe(true);

    // 400 PROCEDURE_BOOK_DEFINITION_INVALID 가 오면 10초 안에 다 읽은 것이다. SLOW_KEY_COUNT 를 본문 한도 안에서 늘린다.
    expect(answerOf(await slow)).toBe('422 PROCEDURE_BOOK_IMPORT_TIMEOUT');
    expect(await readBookRow(slowBook)).toEqual(before);
    expect([200, 409]).toContain((await firstWaiting).status);

    // 거절된 요청은 다시 보내면 된다.
    const retried = await importInto(refused?.id ?? '', guideYaml('g.w', 'W'));
    expect(retried.status).toBe(200);
  });
});
