import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type request from 'supertest';

import { ProcedureBookPublishReviewDto } from '../src/modules/sop/procedure-books/dto/responses/procedure-book-publish-review.dto';
import { ProcedureBookDetailDto } from '../src/modules/sop/procedure-books/dto/responses/procedure-book-response.dto';
import {
  SharedProcedureBookTemplateDetailDto,
  SharedProcedureBookTemplateListDto,
} from '../src/modules/sop/shared-templates/dto/responses/shared-procedure-book-template-response.dto';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import {
  createTeamWorkspace,
  inviteAndAccept,
  registerAndLogin,
} from './helpers/auth';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  answerOf,
  approve,
  createApprovedSource,
  createDefaultEmbedding,
  createFromShared,
  publish,
  publishNew,
  saveGuide,
  SHARED_TEMPLATE_DEFINITION,
  SHARED_TEMPLATE_USES,
  SHARED_TEMPLATES_URL,
} from './helpers/sop-shared-template';
import {
  createStubLlm,
  manualTriggerNode,
  saveChain,
} from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: SOP 절차집 템플릿 공유(NERV Task CLE-T-KTPH58, 스펙 CLE-SOP-TEMPLATE).
 *
 * 한 사람이 본점 · 지점 · 공유하지 않은 매장의 소유자다. 게시한 템플릿으로 지점에서 절차집을 만들어 승인하기까지와 거절되는
 * 요청, 원본과 게시본이 서로 영향을 주지 않는 것을 본다. 요청이 겹치는 경우는 `sop-shared-template-store.e2e-spec.ts` 가 본다.
 *
 * e2e 백엔드는 임베딩 호출에 스텁을 써서 승인을 끝까지 할 수 있다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const BOOKS_URL = '/api/procedure-books';
const PREFIX = 'PROCEDURE_BOOK_SHARED_TEMPLATE_';
const NOT_FOUND = '404 RESOURCE_NOT_FOUND';
const FORBIDDEN = 403;
const TARGET_LIMIT = 50;

interface Item {
  id: string;
  [key: string]: unknown;
}

describe('SOP 절차집 템플릿 공유 (e2e)', () => {
  let db: Client;
  let ownerId: string;
  /** 본점 · 지점 · 공유하지 않은 매장 */
  let hqId: string;
  let branchId: string;
  let unsharedId: string;
  /** 다른 사람의 워크스페이스. 앞은 본점 소유자가 뷰어로 속하고 뒤는 속하지 않는다 */
  let viewerOnlyId: string;
  let strangerId: string;
  let hq: WorkspaceApi;
  let hqEditor: WorkspaceApi;
  let hqViewer: WorkspaceApi;
  let branch: WorkspaceApi;
  let branchEditor: WorkspaceApi;
  let branchViewer: WorkspaceApi;
  let unshared: WorkspaceApi;
  /** 본점 소유자가 소유한 워크스페이스를 하나 더 만든다. 지우는 테스트가 쓴다. */
  let ownWorkspace: (name: string) => Promise<string>;
  let asOwner: (workspaceId: string) => WorkspaceApi;

  const templateUrl = (id: string, rest = '') =>
    `${SHARED_TEMPLATES_URL}/${id}${rest}`;

  async function listItem(
    api: WorkspaceApi,
    templateId: string,
  ): Promise<Item | undefined> {
    const res = await api.get(SHARED_TEMPLATES_URL);
    expect(answerOf(res)).toBe('200');
    assertMatchesContract(
      res.body.data,
      await contractForDto(SharedProcedureBookTemplateListDto),
    );
    return (res.body.data.items as Item[]).find(({ id }) => id === templateId);
  }

  /** 지점에서 만든 절차집의 `sharedTemplate` */
  async function originOf(api: WorkspaceApi, bookId: string): Promise<unknown> {
    const res = await api.get(`${BOOKS_URL}/${bookId}`);
    expect(answerOf(res)).toBe('200');
    return res.body.data.sharedTemplate;
  }

  const auditOf = async (templateId: string) =>
    (
      await db.query<{
        workspace_id: string;
        user_id: string;
        resource_type: string;
        action: string;
        details: Record<string, unknown>;
      }>(
        `SELECT workspace_id, user_id, resource_type, action, details
           FROM audit_log WHERE resource_id = $1 ORDER BY created_at, id`,
        [templateId],
      )
    ).rows;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('spt'), db);
    ownerId = owner.userId;
    ownWorkspace = (name) =>
      createTeamWorkspace(BASE_URL, owner.accessToken, uniqueName(name));
    hqId = await ownWorkspace('SPT-HQ');
    branchId = await ownWorkspace('SPT-BRANCH');
    unsharedId = await ownWorkspace('SPT-UNSHARED');
    asOwner = (workspaceId) =>
      createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    hq = asOwner(hqId);
    branch = asOwner(branchId);
    unshared = asOwner(unsharedId);

    const member = async (workspaceId: string, role: 'editor' | 'viewer') => {
      const user = await inviteAndAccept(
        BASE_URL,
        owner.accessToken,
        workspaceId,
        uniqueEmail(`spt-${role}`),
        role,
        db,
      );
      return createWorkspaceApi(BASE_URL, user.accessToken, workspaceId);
    };
    hqEditor = await member(hqId, 'editor');
    hqViewer = await member(hqId, 'viewer');
    branchEditor = await member(branchId, 'editor');
    branchViewer = await member(branchId, 'viewer');

    const stranger = await registerAndLogin(
      BASE_URL,
      uniqueEmail('spt-stranger'),
      db,
    );
    strangerId = await createTeamWorkspace(
      BASE_URL,
      stranger.accessToken,
      uniqueName('SPT-STRANGER'),
    );
    viewerOnlyId = await createTeamWorkspace(
      BASE_URL,
      stranger.accessToken,
      uniqueName('SPT-VIEWER'),
    );
    await db.query(
      `INSERT INTO workspace_member (workspace_id, user_id, role, joined_at) VALUES ($1, $2, 'viewer', now())`,
      [viewerOnlyId, ownerId],
    );

    await createDefaultEmbedding(hq);
    await createDefaultEmbedding(branch);
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  it('게시한 템플릿으로 공유받은 워크스페이스에서 절차집을 만들고 승인한다. 연결과 자격 증명의 ID 는 나가지 않는다', async () => {
    const { bookId } = await createApprovedSource(hqEditor);

    // 본점의 SOP Agent 노드에 연결 · 워크플로우 · 지식 저장소를 이어 둔다. 게시본에 실리면 안 되는 값이다.
    const llmConfigId = await createStubLlm(hq, 'spt-llm');
    const credential = `spt-secret-${randomUUID()}`;
    const integrationId = (
      await db.query<{ id: string }>(
        `INSERT INTO integration
           (workspace_id, service_type, auth_type, name, scope, status, mall_id, credentials, created_by)
         VALUES ($1, 'cafe24', 'oauth2', $2, 'organization', 'connected', $3, $4::jsonb, $5)
         RETURNING id`,
        [
          hqId,
          uniqueName('spt-c24'),
          `mall${randomUUID().slice(0, 8)}`,
          JSON.stringify({
            access_token: credential,
            scopes: ['mall.read_product'],
          }),
          ownerId,
        ],
      )
    ).rows[0].id;
    const knowledgeBaseId = (
      await db.query<{ id: string }>(
        `INSERT INTO knowledge_base (workspace_id, name) VALUES ($1, $2) RETURNING id`,
        [hqId, uniqueName('spt-kb')],
      )
    ).rows[0].id;
    const exchangeWorkflowId = await saveChain(hqEditor, 'spt-exchange', [
      manualTriggerNode(),
    ]);
    const agentWorkflowId = await saveChain(hqEditor, 'spt-agent', [
      manualTriggerNode(),
      {
        id: randomUUID(),
        type: 'sop_agent',
        category: 'ai',
        label: 'Support',
        config: {
          procedureBookId: bookId,
          llmConfigId,
          connections: { cafe24: integrationId },
          workflows: {
            [SHARED_TEMPLATE_USES.workflowLabels[0]]: exchangeWorkflowId,
          },
          knowledgeBaseId,
        },
      },
    ]);

    const responses: request.Response[] = [];
    const seen = (res: request.Response, answer: string) => {
      expect(answerOf(res)).toBe(answer);
      responses.push(res);
      return res.body.data;
    };

    const review = seen(
      await hq.get(`${BOOKS_URL}/${bookId}/publish-review-items`),
      '200',
    );
    assertMatchesContract(
      review,
      await contractForDto(ProcedureBookPublishReviewDto),
    );
    expect(review.approvedVersion).toBe(1);
    expect(review.items).toContainEqual({
      kind: 'workflow',
      element: { type: 'tool', id: 'exchange.start' },
      path: 'binding.operation',
      value: SHARED_TEMPLATE_USES.workflowLabels[0],
    });

    const published = seen(
      await publish(hq, bookId, {
        description: '교환 문의 응대',
        addWorkspaceIds: [branchId],
      }),
      '201',
    );
    const detailContract = await contractForDto(
      SharedProcedureBookTemplateDetailDto,
    );
    assertMatchesContract(published, detailContract);
    const templateId = published.id as string;
    expect(published).toMatchObject({
      name: '본점 CS',
      description: '교환 문의 응대',
      publishVersion: 1,
      ...SHARED_TEMPLATE_USES,
      owned: true,
      procedureBookId: bookId,
      shareCount: 1,
      shares: [{ workspaceId: branchId, workspaceName: expect.any(String) }],
    });
    const found = seen(await hq.get(templateUrl(templateId)), '200');
    assertMatchesContract(found, detailContract);
    expect(found).toEqual(published);

    // 목록: 게시한 쪽과 공유받은 쪽에만 있고 원본과 공유 대상 수는 게시한 쪽에만 보인다
    const { shares: _shares, ...item } = published;
    expect(await listItem(hqViewer, templateId)).toEqual(item);
    const received = await listItem(branchViewer, templateId);
    expect(received).toEqual({
      ...item,
      owned: false,
      procedureBookId: null,
      shareCount: null,
    });
    expect(await listItem(unshared, templateId)).toBeUndefined();
    responses.push(
      await hqViewer.get(SHARED_TEMPLATES_URL),
      await branchViewer.get(SHARED_TEMPLATES_URL),
    );

    const made = seen(await createFromShared(branchEditor, templateId), '201');
    assertMatchesContract(made, await contractForDto(ProcedureBookDetailDto));
    expect(made).toMatchObject({
      templateKey: null,
      sharedTemplate: {
        name: '본점 CS',
        publishVersion: 1,
        currentPublishVersion: 1,
      },
      latestVersion: null,
      draft: { revision: 1 },
    });
    const source = await hq.get(`${BOOKS_URL}/${bookId}`);
    expect(source.body.data.sharedTemplate).toBeNull();
    expect(made.draft.definition).toEqual(source.body.data.draft.definition);
    expect(made.draft.definition.guides[0].body).toBe(
      SHARED_TEMPLATE_DEFINITION.guides[0].body,
    );
    const books = seen(await branchViewer.get(BOOKS_URL), '200');
    expect(books).toContainEqual(
      expect.objectContaining({
        id: made.id,
        sharedTemplate: made.sharedTemplate,
      }),
    );

    seen(await approve(branchEditor, made.id, 1), '201');

    // 게시한 워크스페이스는 공유 대상이 아니어도 자기 템플릿으로 만든다
    const ownCopy = seen(await createFromShared(hqEditor, templateId), '201');
    expect(ownCopy.id).not.toBe(bookId);
    expect(ownCopy).toMatchObject({
      sharedTemplate: {
        name: '본점 CS',
        publishVersion: 1,
        currentPublishVersion: 1,
      },
      draft: { definition: source.body.data.draft.definition },
    });

    // 응답 전체와 저장한 게시본에 본점의 연결 · 자격 증명 · 지식 저장소 · 워크플로우를 가리키는 값이 없다
    const stored = await db.query<{ row: string }>(
      `SELECT row_to_json(t)::text AS row FROM procedure_book_shared_template t WHERE id = $1`,
      [templateId],
    );
    const everything = [
      ...responses.map((res) => JSON.stringify(res.body)),
      stored.rows[0].row,
    ].join('\n');
    for (const secret of [
      integrationId,
      credential,
      knowledgeBaseId,
      exchangeWorkflowId,
      agentWorkflowId,
      llmConfigId,
    ]) {
      expect(everything).not.toContain(secret);
    }
    // 공유받은 쪽의 응답에는 원본 절차집의 ID 도 없다
    expect(JSON.stringify([received, made, books])).not.toContain(bookId);
  }, 60_000);

  it('게시와 공유 대상 바꾸기를 거절하면 아무것도 바뀌지 않는다', async () => {
    const { bookId } = await createApprovedSource(hqEditor);
    const draftOnly = await hqEditor.post(BOOKS_URL, {
      name: uniqueName('spt-draft').slice(0, 100),
    });
    const rejected = async (
      res: request.Test,
      answer: string,
      details?: unknown,
    ) => {
      const response = await res;
      expect(answerOf(response)).toBe(answer);
      expect(response.body.error.details).toEqual(details);
    };

    // 게시할 수 있는 사람은 관리자 이상이다
    expect((await publish(hqEditor, bookId)).status).toBe(FORBIDDEN);
    expect((await publish(hqViewer, bookId)).status).toBe(FORBIDDEN);
    expect(
      (await hqEditor.get(`${BOOKS_URL}/${bookId}/publish-review-items`))
        .status,
    ).toBe(FORBIDDEN);

    await rejected(
      publish(hq, bookId, { reviewed: undefined }),
      `422 ${PREFIX}REVIEW_REQUIRED`,
    );
    await rejected(
      publish(hq, bookId, { reviewed: false }),
      `422 ${PREFIX}REVIEW_REQUIRED`,
    );
    await rejected(publish(unshared, bookId), NOT_FOUND);
    const draftOnlyId = draftOnly.body.data.id as string;
    await rejected(
      publish(hq, draftOnlyId),
      `409 ${PREFIX}SOURCE_NOT_APPROVED`,
    );
    await rejected(
      hq.get(`${BOOKS_URL}/${draftOnlyId}/publish-review-items`),
      `409 ${PREFIX}SOURCE_NOT_APPROVED`,
    );
    await rejected(
      publish(hq, bookId, { approvedVersion: 2 }),
      `409 ${PREFIX}VERSION_CONFLICT`,
      { approvedVersion: 1, publishVersion: null },
    );
    // 뷰어로만 속한 곳 · 속하지 않은 곳 · 없는 곳을 가르지 않고 모두 알린다. 고를 수 있는 곳이 섞여 있어도 전체를 거절한다
    const missingId = randomUUID();
    const notAllowed = await publish(hq, bookId, {
      addWorkspaceIds: [branchId, viewerOnlyId, strangerId, missingId],
    });
    expect(answerOf(notAllowed)).toBe(`422 ${PREFIX}TARGET_NOT_ALLOWED`);
    expect([...notAllowed.body.error.details.workspaceIds].sort()).toEqual(
      [viewerOnlyId, strangerId, missingId].sort(),
    );
    expect(
      answerOf(
        await publish(hq, bookId, {
          addWorkspaceIds: [branchId],
          removeWorkspaceIds: [branchId],
        }),
      ),
    ).toBe('400 VALIDATION_ERROR');

    const rows = await db.query(
      `SELECT 1 FROM procedure_book_shared_template WHERE procedure_book_id = ANY($1::uuid[])`,
      [[bookId, draftOnlyId]],
    );
    expect(rows.rowCount).toBe(0);

    // 게시한 뒤에는 게시한 워크스페이스의 관리자만 보고 바꾼다
    const templateId = await publishNew(hq, bookId, [branchId]);
    const add = { addWorkspaceIds: [unsharedId] };
    expect((await hqEditor.get(templateUrl(templateId))).status).toBe(
      FORBIDDEN,
    );
    expect((await hqEditor.patch(templateUrl(templateId), add)).status).toBe(
      FORBIDDEN,
    );
    expect((await hqEditor.delete(templateUrl(templateId))).status).toBe(
      FORBIDDEN,
    );
    expect(
      (await branchEditor.post(templateUrl(templateId, '/leave'))).status,
    ).toBe(FORBIDDEN);
    await rejected(branch.get(templateUrl(templateId)), NOT_FOUND);
    await rejected(branch.patch(templateUrl(templateId), add), NOT_FOUND);
    await rejected(branch.delete(templateUrl(templateId)), NOT_FOUND);
    await rejected(hq.post(templateUrl(templateId, '/leave')), NOT_FOUND);
    await rejected(
      hq.patch(templateUrl(templateId), {
        addWorkspaceIds: [unsharedId, strangerId],
      }),
      `422 ${PREFIX}TARGET_NOT_ALLOWED`,
      { workspaceIds: [strangerId] },
    );
    expect(await listItem(unshared, templateId)).toBeUndefined();

    // 만들기: 공유되지 않은 워크스페이스 · 뷰어 · 함께 줄 수 없는 값
    await rejected(createFromShared(unshared, templateId), NOT_FOUND);
    expect((await createFromShared(branchViewer, templateId)).status).toBe(
      FORBIDDEN,
    );
    expect(
      answerOf(
        await branchEditor.post(BOOKS_URL, {
          name: 'x',
          sharedTemplateId: templateId,
          templateKey: 'cafe24-cs-standard',
        }),
      ),
    ).toBe('400 VALIDATION_ERROR');
  }, 60_000);

  it('원본을 고치거나 지워도 게시본은 그대로고 다시 게시하면 새 버전을 알린다', async () => {
    const { bookId, revision } = await createApprovedSource(hqEditor);
    const templateId = await publishNew(hq, bookId, [branchId]);
    const made = (await createFromShared(branchEditor, templateId)).body.data;

    const nextRevision = await saveGuide(
      hqEditor,
      bookId,
      revision,
      '14일 이내에 받는다',
    );
    expect(answerOf(await approve(hqEditor, bookId, nextRevision))).toBe('201');
    const guideOf = async () => {
      const res = await createFromShared(branchEditor, templateId);
      expect(answerOf(res)).toBe('201');
      return res.body.data.draft.definition.guides[0].body as string;
    };
    expect(await guideOf()).toBe(SHARED_TEMPLATE_DEFINITION.guides[0].body);

    // 확인한 승인 버전이나 게시 버전이 지금 값과 다르면 게시하지 않는다
    const stale = await publish(hq, bookId, { expectedPublishVersion: 1 });
    expect(answerOf(stale)).toBe(`409 ${PREFIX}VERSION_CONFLICT`);
    expect(stale.body.error.details).toEqual({
      approvedVersion: 2,
      publishVersion: 1,
    });
    expect(answerOf(await publish(hq, bookId, { approvedVersion: 2 }))).toBe(
      `409 ${PREFIX}VERSION_CONFLICT`,
    );

    const again = await publish(hq, bookId, {
      approvedVersion: 2,
      expectedPublishVersion: 1,
      name: '본점 CS 2',
    });
    expect(answerOf(again)).toBe('200');
    expect(again.body.data).toMatchObject({
      id: templateId,
      name: '본점 CS 2',
      publishVersion: 2,
      // 적지 않은 공유 대상은 그대로다
      shareCount: 1,
    });
    expect(await guideOf()).toBe('14일 이내에 받는다');
    // 이미 만든 절차집은 바뀌지 않고 새 버전이 있다는 것만 안다
    expect(await originOf(branchViewer, made.id)).toEqual({
      name: '본점 CS',
      publishVersion: 1,
      currentPublishVersion: 2,
    });

    expect((await hqEditor.delete(`${BOOKS_URL}/${bookId}`)).status).toBe(204);
    expect(await listItem(hqViewer, templateId)).toMatchObject({
      owned: true,
      procedureBookId: null,
      publishVersion: 2,
    });
    expect(await guideOf()).toBe('14일 이내에 받는다');
  }, 60_000);

  it('게시를 거두거나 공유를 끊으면 만들 수 없고 이미 만든 절차집은 남는다', async () => {
    const { bookId } = await createApprovedSource(hqEditor);
    const templateId = await publishNew(hq, bookId, [branchId, unsharedId]);
    const madeInBranch = (await createFromShared(branchEditor, templateId)).body
      .data;
    const madeInUnshared = (await createFromShared(unshared, templateId)).body
      .data;
    const origin = {
      name: '본점 CS',
      publishVersion: 1,
      currentPublishVersion: null,
    };

    const left = await branch.post(templateUrl(templateId, '/leave'));
    expect(answerOf(left)).toBe('200');
    expect(left.body.data).toEqual({ ok: true });
    expect(await listItem(branchViewer, templateId)).toBeUndefined();
    expect(answerOf(await createFromShared(branchEditor, templateId))).toBe(
      NOT_FOUND,
    );
    expect(answerOf(await branch.post(templateUrl(templateId, '/leave')))).toBe(
      NOT_FOUND,
    );
    expect(await originOf(branchViewer, madeInBranch.id)).toEqual(origin);
    // 남은 공유 대상은 그대로 쓴다
    expect(await originOf(unshared, madeInUnshared.id)).toEqual({
      ...origin,
      currentPublishVersion: 1,
    });

    expect((await hq.delete(templateUrl(templateId))).status).toBe(204);
    expect(await listItem(hqViewer, templateId)).toBeUndefined();
    expect(answerOf(await createFromShared(unshared, templateId))).toBe(
      NOT_FOUND,
    );
    expect(answerOf(await hq.delete(templateUrl(templateId)))).toBe(NOT_FOUND);
    expect(await originOf(unshared, madeInUnshared.id)).toEqual(origin);

    // 거둔 뒤 다시 게시하면 새 템플릿이고 게시 버전은 1 부터다
    const republished = await publish(hq, bookId);
    expect(answerOf(republished)).toBe('201');
    expect(republished.body.data).toMatchObject({
      publishVersion: 1,
      shareCount: 0,
    });
    expect(republished.body.data.id).not.toBe(templateId);
  }, 60_000);

  it('워크스페이스를 지우면 게시한 템플릿과 공유 대상도 지워지고 다른 워크스페이스의 절차집은 남는다', async () => {
    const deleteWorkspace = async (api: WorkspaceApi, workspaceId: string) =>
      expect(answerOf(await api.delete(`/api/workspaces/${workspaceId}`))).toBe(
        '200',
      );
    const publisherId = await ownWorkspace('SPT-CLOSING-HQ');
    const publisher = asOwner(publisherId);
    await createDefaultEmbedding(publisher);
    const receiverId = await ownWorkspace('SPT-CLOSING-BRANCH');
    const receiver = asOwner(receiverId);

    const { bookId } = await createApprovedSource(publisher);
    const templateId = await publishNew(publisher, bookId, [
      branchId,
      receiverId,
    ]);
    const made = (await createFromShared(branchEditor, templateId)).body.data;
    expect(answerOf(await createFromShared(receiver, templateId))).toBe('201');

    // 공유받은 쪽을 지우면 그 공유 대상만 빠진다
    await deleteWorkspace(receiver, receiverId);
    const detail = await publisher.get(templateUrl(templateId));
    expect(answerOf(detail)).toBe('200');
    expect(detail.body.data).toMatchObject({
      publishVersion: 1,
      shareCount: 1,
    });
    expect(
      (detail.body.data.shares as Array<{ workspaceId: string }>).map(
        ({ workspaceId }) => workspaceId,
      ),
    ).toEqual([branchId]);

    // 게시한 쪽을 지우면 게시를 거둔 것과 같다
    await deleteWorkspace(publisher, publisherId);
    expect(await listItem(branchViewer, templateId)).toBeUndefined();
    expect(answerOf(await createFromShared(branchEditor, templateId))).toBe(
      NOT_FOUND,
    );
    expect(await originOf(branchViewer, made.id)).toEqual({
      name: '본점 CS',
      publishVersion: 1,
      currentPublishVersion: null,
    });
    const left = await db.query(
      `SELECT (SELECT count(*)::int FROM procedure_book_shared_template WHERE id = $1) AS templates,
              (SELECT count(*)::int FROM procedure_book_shared_template_target WHERE template_id = $1) AS targets`,
      [templateId],
    );
    expect(left.rows).toEqual([{ templates: 0, targets: 0 }]);
  }, 60_000);

  it('공유 대상은 더하고 뺀 뒤의 수로 50곳까지고 바꾼 것만 감사 로그에 남는다', async () => {
    const { bookId } = await createApprovedSource(hqEditor);
    const templateId = await publishNew(hq, bookId);
    const targets = (
      await db.query<{ id: string }>(
        `WITH made AS (
           INSERT INTO workspace (name, slug, type, owner_id)
           SELECT 'SPT-TARGET ' || n, $1::text || '-' || n, 'team', $2::uuid
             FROM generate_series(1, $3::int) AS n
           RETURNING id),
         joined AS (
           INSERT INTO workspace_member (workspace_id, user_id, role, joined_at)
           SELECT id, $2::uuid, 'editor', now() FROM made)
         SELECT id FROM made ORDER BY id`,
        [uniqueName('spt-target').toLowerCase(), ownerId, TARGET_LIMIT + 1],
      )
    ).rows.map(({ id }) => id);
    const last = targets[TARGET_LIMIT];
    const full = targets.slice(0, TARGET_LIMIT);
    const change = (body: object) => hq.patch(templateUrl(templateId), body);

    const over = await change({ addWorkspaceIds: targets });
    expect(answerOf(over)).toBe(`422 ${PREFIX}TARGET_LIMIT_EXCEEDED`);
    expect(over.body.error.details).toEqual({ limit: TARGET_LIMIT });

    const filled = await change({ addWorkspaceIds: full });
    expect(answerOf(filled)).toBe('200');
    expect(filled.body.data.shareCount).toBe(TARGET_LIMIT);
    expect(answerOf(await change({ addWorkspaceIds: [last] }))).toBe(
      `422 ${PREFIX}TARGET_LIMIT_EXCEEDED`,
    );
    const swapped = await change({
      addWorkspaceIds: [last],
      removeWorkspaceIds: [full[0]],
    });
    expect(answerOf(swapped)).toBe('200');
    expect(swapped.body.data.shareCount).toBe(TARGET_LIMIT);

    // 이미 있는 대상 · 지금 워크스페이스 · 없는 대상을 빼는 요청은 바꾸는 것이 없다
    expect(
      answerOf(
        await change({
          addWorkspaceIds: [last, hqId],
          removeWorkspaceIds: [full[0]],
        }),
      ),
    ).toBe('200');
    expect((await hq.delete(templateUrl(templateId))).status).toBe(204);

    const rows = await auditOf(templateId);
    expect(rows.map(({ action }) => action)).toEqual([
      'procedure_book_shared_template.published',
      'procedure_book_shared_template.targets_updated',
      'procedure_book_shared_template.targets_updated',
      'procedure_book_shared_template.withdrawn',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        workspace_id: hqId,
        user_id: ownerId,
        resource_type: 'procedure_book_shared_template',
      });
    }
    expect(rows[0].details).toEqual({
      procedureBookId: bookId,
      approvedVersion: 1,
      publishVersion: 1,
      shareWorkspaceIds: [],
    });
    expect(rows[2].details).toEqual({
      addedWorkspaceIds: [last],
      removedWorkspaceIds: [full[0]],
    });
    expect(rows[3].details).toEqual({
      procedureBookId: bookId,
      publishVersion: 1,
    });
  }, 60_000);

  it('공유를 끊은 기록은 공유받은 워크스페이스에 남는다', async () => {
    const { bookId } = await createApprovedSource(hqEditor);
    const templateId = await publishNew(hq, bookId, [branchId]);
    expect(answerOf(await branch.post(templateUrl(templateId, '/leave')))).toBe(
      '200',
    );
    expect((await auditOf(templateId)).at(-1)).toEqual({
      workspace_id: branchId,
      user_id: ownerId,
      resource_type: 'procedure_book_shared_template',
      action: 'procedure_book_shared_template.left',
      details: { publishVersion: 1 },
    });
  }, 30_000);
});
