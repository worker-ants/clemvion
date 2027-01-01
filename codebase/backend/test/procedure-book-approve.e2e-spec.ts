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
import { ProcedureBookCheckResultDto } from '../src/modules/sop/procedure-books/dto/responses/procedure-book-response.dto';
import { MAX_DEFINITION_ERRORS } from '../src/modules/sop/book/procedure-book-error-limits';
import { ProcedureBookVersionDetailDto } from '../src/modules/sop/procedure-books/dto/responses/procedure-book-version-response.dto';

/**
 * e2e: 절차집 승인 검증 · 승인(`POST /api/procedure-books/:id/check` · `/approve`).
 * 근거: NERV `CLE-SOP-BOOK` 「승인」 · 「임베딩 저장」, REQ-SOPBOOK-012 ~ 016 · 037, `CLE-SOP-BOOK-UI` 「API」 · 「에러」.
 *
 * e2e 백엔드는 `LLM_STUB_MODE=true` 라 임베딩 호출이 늘 같은 0 벡터(3차원)를 돌려준다. 그래서 승인이 실제 DB 에 버전 행을
 * 쓰는 흐름을 끝까지 볼 수 있다. 임베딩 호출이 실패하는 502 는 스텁이 실패하지 않아 여기서 만들 수 없다. 단위 테스트
 * (`procedure-book-approval.service.spec.ts`)가 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const PREFIX = '/api/procedure-books';

type Actor = { token: string; workspaceId: string };

/** 승인 검증 오류가 없는 정의. 개념 둘 · 진입 절차 하나 · 안내 문서 하나를 임베딩한다. */
const VALID_DEFINITION = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: 'Topic', label: '주제', anchorable: true }],
    instances: [
      {
        id: 'refund',
        classId: 'Topic',
        label: '환불',
        description: '환불 요청',
      },
      { id: 'delivery', classId: 'Topic', label: '배송' },
    ],
  },
  procedures: [
    {
      id: 'refund_start',
      label: '환불 접수',
      entry: true,
      semanticCondition: '고객이 환불을 원한다',
      terminal: true,
    },
  ],
  guides: [{ id: 'refund_policy', title: '환불 정책', body: '7일 이내' }],
};

/** 구조는 맞지만 안내 문서 ID 가 겹쳐 승인 검증 오류(duplicate-id)가 나는 정의 */
const INVALID_DEFINITION = {
  formatVersion: 1,
  guides: [
    { id: 'g.a', title: 'A', body: 'a' },
    { id: 'g.a', title: 'B', body: 'b' },
  ],
};

/** 한 응답에 싣는 문제의 한도보다 많은 항목 수 */
const OVER_LIMIT = MAX_DEFINITION_ERRORS + 30;

/** `OVER_LIMIT` 개의 절차. 들어오는 연결이 없어 경고가 하나씩 나고, `next` 를 주면 그것이 가리키는 절차가 없어 오류도 난다. */
const manyProcedures = (next?: string) => ({
  ...VALID_DEFINITION,
  procedures: [
    ...VALID_DEFINITION.procedures,
    ...Array.from({ length: OVER_LIMIT }, (_, i) => ({
      id: `p${i}`,
      label: `절차 ${i}`,
      ...(next === undefined ? {} : { next: [next] }),
    })),
  ],
});

type CheckBody = {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  issues: Array<{ severity: string; code: string }>;
};

interface VersionRow {
  id: string;
  version: number;
  source_revision: number;
  embedding_config_id: string;
  embedding_model: string;
  concept_embeddings: Record<string, number[]>;
  procedure_embeddings: Record<string, number[]>;
  guide_embeddings: Record<string, number[]>;
  services: string[];
  note: string | null;
  approved_by: string;
  /** 행 전체를 JSON 으로 만든 값. 행이 바뀌었는지 견준다. */
  snapshot: string;
}

describe('Procedure book check · approve (e2e)', () => {
  let db: Client;
  let owner: Actor;
  let editor: Actor;
  let viewer: Actor;
  let outsider: Actor;
  /** 기본 임베딩 설정이 없는 워크스페이스의 편집자(그 워크스페이스의 소유자) */
  let noEmbedding: Actor;
  let editorUserId: string;
  let embeddingConfigId: string;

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
  });

  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();

  /** 절차집을 만들고 초안을 정의로 저장한다. 저장한 뒤의 revision 을 돌려준다. */
  async function createBook(
    actor: Actor,
    definition: Record<string, unknown>,
  ): Promise<{ id: string; revision: number }> {
    const created = await as(actor)
      .post(PREFIX)
      .send({ name: uniqueName('book').slice(0, 100) });
    if (created.status !== 201) {
      throw new Error(
        `create ${created.status}: ${JSON.stringify(created.body)}`,
      );
    }
    const id = (created.body.data as { id: string }).id;
    const saved = await as(actor)
      .patch(`${PREFIX}/${id}`)
      .send({ definition, expectedRevision: 1 });
    if (saved.status !== 200) {
      throw new Error(`save ${saved.status}: ${JSON.stringify(saved.body)}`);
    }
    return { id, revision: 2 };
  }

  async function readVersions(bookId: string): Promise<VersionRow[]> {
    const rows = await db.query<VersionRow>(
      `SELECT v.id, v.version, v.source_revision, v.embedding_config_id, v.embedding_model,
              v.concept_embeddings, v.procedure_embeddings, v.guide_embeddings, v.services,
              v.note, v.approved_by, row_to_json(v)::text AS snapshot
         FROM procedure_book_version v
        WHERE v.procedure_book_id = $1
        ORDER BY v.version`,
      [bookId],
    );
    return rows.rows;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    const o = await registerAndLogin(BASE_URL, uniqueEmail('pba-owner'), db);
    const workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('PBA'),
    );
    owner = { token: o.accessToken, workspaceId };
    const e = await inviteAndAccept(
      BASE_URL,
      o.accessToken,
      workspaceId,
      uniqueEmail('pba-editor'),
      'editor',
      db,
    );
    editor = { token: e.accessToken, workspaceId };
    editorUserId = e.userId;
    const v = await inviteAndAccept(
      BASE_URL,
      o.accessToken,
      workspaceId,
      uniqueEmail('pba-viewer'),
      'viewer',
      db,
    );
    viewer = { token: v.accessToken, workspaceId };

    // 워크스페이스 기본 임베딩 설정. 스텁 모드라 키는 쓰이지 않는다.
    const config = await as(owner)
      .post('/api/model-configs')
      .send({
        kind: 'embedding',
        provider: 'openai',
        name: uniqueName('pba-embed'),
        apiKey: 'sk-pba-embed-key',
        defaultModel: 'text-embedding-3-small',
        dimension: 3,
        isDefault: true,
      });
    if (config.status !== 201) {
      throw new Error(
        `model config ${config.status}: ${JSON.stringify(config.body)}`,
      );
    }
    embeddingConfigId = (config.body.data as { id: string }).id;

    const x = await registerAndLogin(BASE_URL, uniqueEmail('pba-outsider'), db);
    const otherWs = await createTeamWorkspace(
      BASE_URL,
      x.accessToken,
      uniqueName('PBA-OTHER'),
    );
    outsider = { token: x.accessToken, workspaceId: otherWs };
    // 다른 워크스페이스에는 기본 임베딩 설정을 두지 않는다
    noEmbedding = outsider;
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  describe('check', () => {
    it('A. 정의를 주지 않으면 초안을, 주면 그 정의를 검증하고 아무것도 바꾸지 않는다 (REQ-SOPBOOK-012)', async () => {
      const book = await createBook(editor, INVALID_DEFINITION);

      const draft = await as(editor)
        .post(`${PREFIX}/${book.id}/check`)
        .send({});
      expect(draft.status).toBe(200);
      assertMatchesContract(
        draft.body.data,
        await contractForDto(ProcedureBookCheckResultDto),
      );
      expect(draft.body.data).toMatchObject({ ok: false });
      expect(draft.body.data.issues).toContainEqual(
        expect.objectContaining({ code: 'duplicate-id', severity: 'error' }),
      );

      const given = await as(editor)
        .post(`${PREFIX}/${book.id}/check`)
        .send({ definition: VALID_DEFINITION });
      expect(given.status).toBe(200);
      expect(given.body.data).toMatchObject({ ok: true, errorCount: 0 });

      const detail = await as(editor).get(`${PREFIX}/${book.id}`);
      expect(detail.body.data.draft.revision).toBe(book.revision);
      expect(await readVersions(book.id)).toHaveLength(0);
    });

    it('B. 준 정의의 구조가 틀리면 400, 뷰어는 403, 다른 워크스페이스는 404', async () => {
      const book = await createBook(editor, VALID_DEFINITION);

      const invalid = await as(editor)
        .post(`${PREFIX}/${book.id}/check`)
        .send({ definition: { formatVersion: 99 } });
      expect(answerOf(invalid)).toBe('400 PROCEDURE_BOOK_DEFINITION_INVALID');
      expect(invalid.body.error.details).toEqual({
        errors: [
          {
            path: 'formatVersion',
            code: 'fixed-value',
            message: 'The value must be 1.',
            params: { value: '1' },
          },
        ],
        totalErrors: 1,
        totalErrorsExact: true,
      });

      const nullDefinition = await as(editor)
        .post(`${PREFIX}/${book.id}/check`)
        .send({ definition: null });
      expect(answerOf(nullDefinition)).toBe('400 VALIDATION_ERROR');

      const byViewer = await as(viewer)
        .post(`${PREFIX}/${book.id}/check`)
        .send({});
      expect(byViewer.status).toBe(403);

      const byOutsider = await as(outsider)
        .post(`${PREFIX}/${book.id}/check`)
        .send({});
      expect(answerOf(byOutsider)).toBe('404 RESOURCE_NOT_FOUND');
    });

    it('C. 저장 응답의 검증 결과에 바인딩 검사도 들어간다 (CLE-SOP-BOOK-CHECK 「언제 도는가」)', async () => {
      const created = await as(editor)
        .post(PREFIX)
        .send({ name: uniqueName('book').slice(0, 100) });
      const id = (created.body.data as { id: string }).id;
      const saved = await as(editor)
        .patch(`${PREFIX}/${id}`)
        .send({
          expectedRevision: 1,
          definition: {
            formatVersion: 1,
            tools: [
              {
                id: 'products.get',
                type: 'read',
                input: { 상품번호: { kind: 'string' } },
                output: { 상품명: { kind: 'string' } },
                binding: {
                  service: 'cafe24',
                  operation: 'no_such_operation',
                  params: { product_no: '$input.상품번호' },
                  output: { 상품명: 'product.product_name' },
                },
              },
            ],
          },
        });
      expect(saved.status).toBe(200);
      expect(saved.body.data.check.issues).toContainEqual(
        expect.objectContaining({
          code: 'binding-unknown-operation',
          target: 'products.get',
        }),
      );
    });
  });

  describe('approve', () => {
    it('D. 승인하면 다음 번호의 버전을 201 로 만들고 임베딩과 설정을 저장한다 (REQ-SOPBOOK-014 · 015)', async () => {
      // 안내 문서 본문을 길게 둬 끼울 값(params)이 있는 경고(guide-long)를 만든다. 경고는 승인을 막지 않는다.
      // 2001 과 2000 은 `GUIDE_BODY_WARN_CHARS`(2000자)를 한 글자 넘긴 본문 길이와 그 상한이다.
      const book = await createBook(editor, {
        ...VALID_DEFINITION,
        guides: [
          { id: 'refund_policy', title: '환불 정책', body: '가'.repeat(2001) },
        ],
      });

      const res = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision, note: '첫 승인' });
      expect(res.status).toBe(201);
      assertMatchesContract(
        res.body.data,
        await contractForDto(ProcedureBookVersionDetailDto),
      );
      expect(res.body.data).toMatchObject({
        version: 1,
        note: '첫 승인',
        embeddingModel: 'text-embedding-3-small',
      });

      const [row] = await readVersions(book.id);
      expect(row).toMatchObject({
        version: 1,
        source_revision: book.revision,
        embedding_config_id: embeddingConfigId,
        embedding_model: 'text-embedding-3-small',
        note: '첫 승인',
        approved_by: editorUserId,
        services: [],
      });
      expect(Object.keys(row.concept_embeddings).sort()).toEqual([
        'delivery',
        'refund',
      ]);
      expect(Object.keys(row.procedure_embeddings)).toEqual(['refund_start']);
      expect(Object.keys(row.guide_embeddings)).toEqual(['refund_policy']);
      expect(row.guide_embeddings.refund_policy).toHaveLength(3);
      // 화면이 문장을 고르고 값을 끼울 params 가 저장한 버전 경고에도 남는다
      expect(JSON.parse(row.snapshot).warnings).toContainEqual(
        expect.objectContaining({
          code: 'guide-long',
          params: { max: 2000, length: 2001 },
        }),
      );

      const detail = await as(editor).get(`${PREFIX}/${book.id}`);
      expect(detail.body.data.latestVersion).toMatchObject({
        version: 1,
        needsReapproval: false,
        usesKnowledgeBase: false,
        workflowLabels: [],
      });
      expect(detail.body.data.hasUnapprovedChanges).toBe(false);
    });

    it('D-2. 최신 승인 버전에 지식 저장소에서 찾는 계약이 있는지를 상세와 목록에 싣는다 (REQ-SOPBOOK-053)', async () => {
      const search = (source?: string) => ({
        ...VALID_DEFINITION,
        tools: [
          {
            id: 'docs.search',
            type: 'read',
            returns: 'guides',
            ...(source === undefined ? {} : { source }),
          },
        ],
      });
      const book = await createBook(editor, search('knowledge_base'));
      const approve = async (expectedRevision: number) => {
        const res = await as(editor)
          .post(`${PREFIX}/${book.id}/approve`)
          .send({ expectedRevision });
        expect(answerOf(res)).toBe('201');
      };
      const usesKnowledgeBase = async () => {
        const detail = await as(editor).get(`${PREFIX}/${book.id}`);
        const list = await as(editor).get(`${PREFIX}?limit=100`);
        const item = (
          list.body.data as Array<{
            id: string;
            latestVersion: { usesKnowledgeBase: boolean };
          }>
        ).find((b) => b.id === book.id);
        return [
          detail.body.data.latestVersion.usesKnowledgeBase,
          item?.latestVersion.usesKnowledgeBase,
        ];
      };
      await approve(book.revision);
      expect(await usesKnowledgeBase()).toEqual([true, true]);

      // 절차집 안을 찾는 계약으로 바꿔도 승인하기 전까지는 앞 버전의 값이다.
      const changed = await as(editor)
        .patch(`${PREFIX}/${book.id}`)
        .send({ expectedRevision: book.revision, definition: search() });
      expect(changed.status).toBe(200);
      expect(await usesKnowledgeBase()).toEqual([true, true]);
      await approve(book.revision + 1);
      expect(await usesKnowledgeBase()).toEqual([false, false]);
    });

    it('D-3. 최신 승인 버전의 워크플로우 바인딩에 나오는 이름표를 상세와 목록에 싣는다 (REQ-SOPBOOK-055)', async () => {
      const call = (id: string, operation: string) => ({
        id,
        type: 'create',
        input: { orderId: { kind: 'string' } },
        output: { ticket: { kind: 'string' } },
        binding: {
          service: 'workflow',
          operation,
          params: { orderId: '$input.orderId' },
          responseExample: { ticket: 'T-1' },
          output: { ticket: 'ticket' },
        },
      });
      const calling = (...tools: Array<ReturnType<typeof call>>) => ({
        ...VALID_DEFINITION,
        tools,
      });
      const book = await createBook(
        editor,
        calling(
          call('exchange.request', '교환 접수'),
          call('address.change', '배송지 변경'),
          call('exchange.again', '교환 접수'),
        ),
      );
      const approve = async (expectedRevision: number) => {
        const res = await as(editor)
          .post(`${PREFIX}/${book.id}/approve`)
          .send({ expectedRevision });
        expect(answerOf(res)).toBe('201');
      };
      const labels = async () => {
        const detail = await as(editor).get(`${PREFIX}/${book.id}`);
        const list = await as(editor).get(`${PREFIX}?limit=100`);
        const item = (
          list.body.data as Array<{
            id: string;
            latestVersion: { workflowLabels: string[]; services: string[] };
          }>
        ).find((b) => b.id === book.id);
        expect(item?.latestVersion.services).toEqual([]);
        return [
          detail.body.data.latestVersion.workflowLabels,
          item?.latestVersion.workflowLabels,
        ];
      };
      await approve(book.revision);
      const first = ['교환 접수', '배송지 변경'];
      expect(await labels()).toEqual([first, first]);

      const changed = await as(editor)
        .patch(`${PREFIX}/${book.id}`)
        .send({
          expectedRevision: book.revision,
          definition: calling(call('address.change', '배송지 변경')),
        });
      expect(changed.status).toBe(200);
      expect(await labels()).toEqual([first, first]);
      await approve(book.revision + 1);
      expect(await labels()).toEqual([['배송지 변경'], ['배송지 변경']]);
    });

    it('D-4. 경고가 한도보다 많아도 승인하고, 저장과 응답에는 한도까지만 싣되 전체 경고 수를 남긴다', async () => {
      const book = await createBook(editor, manyProcedures());
      const checked = await as(editor).post(`${PREFIX}/${book.id}/check`);
      expect(checked.status).toBe(200);
      const check = checked.body.data as CheckBody;
      assertMatchesContract(
        check,
        await contractForDto(ProcedureBookCheckResultDto),
      );
      expect(check.ok).toBe(true);
      expect(check.warningCount).toBeGreaterThanOrEqual(OVER_LIMIT);
      expect(check.issues).toHaveLength(MAX_DEFINITION_ERRORS);

      const res = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(answerOf(res)).toBe('201');
      assertMatchesContract(
        res.body.data,
        await contractForDto(ProcedureBookVersionDetailDto),
      );
      expect(res.body.data.warningCount).toBe(check.warningCount);
      expect(res.body.data.warnings).toEqual(check.issues);

      const [row] = await readVersions(book.id);
      const saved = JSON.parse(row.snapshot) as {
        warning_count: number;
        warnings: unknown[];
      };
      expect(saved.warning_count).toBe(check.warningCount);
      expect(saved.warnings).toHaveLength(MAX_DEFINITION_ERRORS);

      const detail = await as(editor).get(`${PREFIX}/${book.id}`);
      expect(detail.body.data.latestVersion.warningCount).toBe(
        check.warningCount,
      );
    });

    it('E. 같은 revision 을 같은 설정으로 다시 승인하면 200 과 그 버전이고 행은 그대로다 (REQ-SOPBOOK-016)', async () => {
      const book = await createBook(editor, VALID_DEFINITION);
      const first = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(first.status).toBe(201);
      const before = await readVersions(book.id);

      const again = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision, note: '다른 메모' });
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ version: 1, note: null });
      expect(await readVersions(book.id)).toEqual(before);
    });

    it('F. 초안을 바꾸고 다시 승인하면 새 버전이고 옛 버전 행은 그대로다', async () => {
      const book = await createBook(editor, VALID_DEFINITION);
      await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      const [v1] = await readVersions(book.id);

      const changed = await as(editor)
        .patch(`${PREFIX}/${book.id}`)
        .send({
          expectedRevision: book.revision,
          definition: {
            ...VALID_DEFINITION,
            guides: [
              { id: 'refund_policy', title: '환불 정책', body: '14일 이내' },
            ],
          },
        });
      expect(changed.status).toBe(200);

      const res = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision + 1 });
      expect(res.status).toBe(201);
      expect(res.body.data.version).toBe(2);
      const rows = await readVersions(book.id);
      expect(rows.map((r) => r.version)).toEqual([1, 2]);
      expect(rows[0]).toEqual(v1);
      expect(rows[1].source_revision).toBe(book.revision + 1);
    });

    it('G. 기본 임베딩 설정의 모델이 바뀌면 같은 revision 도 새 버전으로 다시 승인한다', async () => {
      const book = await createBook(editor, VALID_DEFINITION);
      await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });

      const changed = await as(owner)
        .patch(`/api/model-configs/${embeddingConfigId}`)
        .send({ defaultModel: 'text-embedding-3-large' });
      expect(changed.status).toBe(200);
      try {
        const detail = await as(editor).get(`${PREFIX}/${book.id}`);
        expect(detail.body.data.latestVersion.needsReapproval).toBe(true);

        const res = await as(editor)
          .post(`${PREFIX}/${book.id}/approve`)
          .send({ expectedRevision: book.revision });
        expect(res.status).toBe(201);
        expect(res.body.data).toMatchObject({
          version: 2,
          embeddingModel: 'text-embedding-3-large',
        });
        const after = await as(editor).get(`${PREFIX}/${book.id}`);
        expect(after.body.data.latestVersion.needsReapproval).toBe(false);
      } finally {
        await as(owner)
          .patch(`/api/model-configs/${embeddingConfigId}`)
          .send({ defaultModel: 'text-embedding-3-small' });
      }
    });

    it('H. expectedRevision 이 다르면 409 와 지금 revision 이고 버전을 만들지 않는다 (REQ-SOPBOOK-005)', async () => {
      const book = await createBook(editor, VALID_DEFINITION);

      const res = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision - 1 });
      expect(answerOf(res)).toBe('409 PROCEDURE_BOOK_REVISION_CONFLICT');
      expect(res.body.error.details).toMatchObject({
        currentRevision: book.revision,
      });
      expect(await readVersions(book.id)).toHaveLength(0);
    });

    it('I. 승인 검증에 오류가 있으면 422 PROCEDURE_BOOK_CHECK_FAILED 와 검증 결과이고 버전을 만들지 않는다 (REQ-SOPBOOK-013)', async () => {
      const book = await createBook(editor, INVALID_DEFINITION);

      const res = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(answerOf(res)).toBe('422 PROCEDURE_BOOK_CHECK_FAILED');
      expect(res.body.error.details.check).toMatchObject({ ok: false });
      expect(res.body.error.details.check.issues).toContainEqual(
        expect.objectContaining({
          code: 'duplicate-id',
          params: { id: 'g.a', firstKind: 'guide' },
        }),
      );
      expect(await readVersions(book.id)).toHaveLength(0);
    });

    it('I-2. 오류가 한도보다 많으면 오류부터 한도까지 싣고 전체 수를 함께 준다', async () => {
      const book = await createBook(editor, manyProcedures('no_such'));

      const res = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(answerOf(res)).toBe('422 PROCEDURE_BOOK_CHECK_FAILED');
      const check = res.body.error.details.check as CheckBody;
      assertMatchesContract(
        check,
        await contractForDto(ProcedureBookCheckResultDto),
      );
      expect(check.ok).toBe(false);
      expect(check.errorCount).toBeGreaterThanOrEqual(OVER_LIMIT);
      expect(check.warningCount).toBeGreaterThanOrEqual(OVER_LIMIT);
      expect(check.issues).toHaveLength(MAX_DEFINITION_ERRORS);
      expect(new Set(check.issues.map((issue) => issue.severity))).toEqual(
        new Set(['error']),
      );
      expect(await readVersions(book.id)).toHaveLength(0);
    });

    it('J. 기본 임베딩 설정이 없으면 404 MODEL_CONFIG_NOT_FOUND 이고 버전을 만들지 않는다. 검증 오류가 먼저다', async () => {
      const book = await createBook(noEmbedding, VALID_DEFINITION);

      const res = await as(noEmbedding)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(answerOf(res)).toBe('404 MODEL_CONFIG_NOT_FOUND');
      expect(await readVersions(book.id)).toHaveLength(0);

      const invalid = await createBook(noEmbedding, INVALID_DEFINITION);
      const checkFirst = await as(noEmbedding)
        .post(`${PREFIX}/${invalid.id}/approve`)
        .send({ expectedRevision: invalid.revision });
      expect(answerOf(checkFirst)).toBe('422 PROCEDURE_BOOK_CHECK_FAILED');
    });

    it('K. 뷰어는 403, 다른 워크스페이스는 404, 메모가 500자를 넘으면 400', async () => {
      const book = await createBook(editor, VALID_DEFINITION);

      const byViewer = await as(viewer)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(byViewer.status).toBe(403);

      const byOutsider = await as(outsider)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision });
      expect(answerOf(byOutsider)).toBe('404 RESOURCE_NOT_FOUND');

      const longNote = await as(editor)
        .post(`${PREFIX}/${book.id}/approve`)
        .send({ expectedRevision: book.revision, note: 'x'.repeat(501) });
      expect(answerOf(longNote)).toBe('400 VALIDATION_ERROR');

      expect(await readVersions(book.id)).toHaveLength(0);
    });

    it('L. 같은 revision 을 동시에 두 번 승인하면 버전은 하나만 생긴다', async () => {
      const book = await createBook(editor, VALID_DEFINITION);

      const results = await Promise.all([
        as(editor)
          .post(`${PREFIX}/${book.id}/approve`)
          .send({ expectedRevision: book.revision }),
        as(editor)
          .post(`${PREFIX}/${book.id}/approve`)
          .send({ expectedRevision: book.revision }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
      expect(results.map((r) => r.body.data.version)).toEqual([1, 1]);
      expect(await readVersions(book.id)).toHaveLength(1);
    });
  });
});
