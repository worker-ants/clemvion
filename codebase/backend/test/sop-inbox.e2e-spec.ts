import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import {
  SopInboxChangeResultDto,
  SopInboxDto,
  SopInboxEmbedResultDto,
  SopInboxReclassifyResultDto,
} from '../src/modules/sop/inbox/dto/responses/sop-inbox-response.dto';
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
import { sopTraceIdsOf, waitForInput } from './helpers/execution-polling';
import { interactionToken } from './helpers/interaction-token';
import {
  createSopWorkflow,
  createStubLlm,
  startManually,
} from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: 보강함 API(NERV Task CLE-T-QD1FF9, 스펙 CLE-SOP-INBOX).
 *
 * 항목을 고르는 SQL 과 동시 요청은 `sop-inbox-store.e2e-spec.ts` 가 본다. 여기서는 실제 대화에서 항목이 생기고 절차집을
 * 고쳐 승인한 뒤 다시 분류해 해결되는 흐름을 HTTP 로 끝까지 본다. 권한과 워크스페이스 경계도 본다.
 *
 * e2e 의 LLM 스텁은 받은 글의 앞 200자를 되돌려준다. 그래서 개념 분류의 답은 보통 형식 위반이고 턴은 「해당 없음」으로 보고
 * 개념 공백을 남긴다. 판단 응답을 읽는 코드는 앞뒤 글을 걷어내고 JSON 객체를 찾으므로, 개념의 이름을 답 모양의 JSON 으로
 * 지으면 후보 목록이 되돌아와 그 개념을 고른 답이 된다(`ANSWERING_CONCEPT`). 앞 대화가 없는 첫 메시지에서만 200자 안에 든다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

const FIRST_MESSAGE = '환불하고 싶어요';
const SECOND_MESSAGE = '포장을 바꿔 주세요';

const TOPIC_CLASS = { id: 'Topic', label: '주제', anchorable: true };
const ORDER_CONCEPT = { id: 'order', classId: 'Topic', label: '주문 조회' };
/** 스텁이 후보 목록을 되돌려주면 자기 자신을 고른 답이 되는 개념 */
const ANSWERING_CONCEPT = {
  id: 'refund',
  classId: 'Topic',
  label: '{"primary":"refund"}',
};
const RELATION = { name: 'handledBy', traversable: true };

/** 개념마다 진입 절차 하나를 잇는다. 절차는 단계 없이 끝난다. */
const definitionOf = (
  topics: { concept: { id: string }; id: string; label: string }[],
): Record<string, unknown> => ({
  formatVersion: 1,
  ontology: {
    classes: [TOPIC_CLASS],
    instances: topics.map(({ concept }) => concept),
    relations: [RELATION],
    edges: topics.map(({ concept, id }) => ({
      from: concept.id,
      to: id,
      name: RELATION.name,
    })),
  },
  procedures: topics.map(({ id, label }) => ({
    id,
    label,
    entry: true,
    terminal: true,
  })),
});
const ORDER_TOPIC = {
  concept: ORDER_CONCEPT,
  id: 'order_status',
  label: '주문 상태 안내',
};
const REFUND_TOPIC = {
  concept: ANSWERING_CONCEPT,
  id: 'refund_start',
  label: '환불 접수',
};

interface InboxItem {
  id: number;
  status: string;
  text: string | null;
  executionId: string;
  turnIndex: number;
  changedBy: { id: string } | null;
  result: Record<string, unknown> | null;
  lastFailureReason: string | null;
  [key: string]: unknown;
}
interface Inbox {
  latestVersion: number | null;
  limited: boolean;
  similarity: { state: string; missing: number | null };
  groups: { kind: string; concept: unknown; items: InboxItem[] }[];
}

describe('보강함 API (e2e)', () => {
  let db: Client;
  let owner: WorkspaceApi;
  let editor: WorkspaceApi;
  let viewer: WorkspaceApi;
  let outsider: WorkspaceApi;
  /** 다른 워크스페이스 사용자가 이 워크스페이스를 헤더에 적어 부른다 */
  let trespasser: WorkspaceApi;
  let editorId: string;
  let workspaceId: string;
  let bookId: string;
  let workflowId: string;
  let executionId: string;
  /** 첫 메시지와 둘째 메시지에서 생긴 항목 */
  let firstId: number;
  let secondId: number;

  const inboxUrl = (book = bookId) => `/api/procedure-books/${book}/inbox`;
  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();

  async function readInbox(query = '', api = editor): Promise<Inbox> {
    const res = await api.get(`${inboxUrl()}${query}`);
    expect(answerOf(res)).toBe('200');
    assertMatchesContract(res.body.data, await contractForDto(SopInboxDto));
    return res.body.data as Inbox;
  }
  const itemsOf = (inbox: Inbox) => inbox.groups.flatMap((g) => g.items);

  const revisionOf = (res: request.Response) =>
    (res.body.data as { draft: { revision: number } }).draft.revision;
  async function saveDraft(definition: Record<string, unknown>) {
    const book = await editor.get(`/api/procedure-books/${bookId}`);
    expect(book.status).toBe(200);
    const saved = await editor.patch(`/api/procedure-books/${bookId}`, {
      definition,
      expectedRevision: revisionOf(book),
    });
    expect(answerOf(saved)).toBe('200');
    return revisionOf(saved);
  }

  async function approve(definition: Record<string, unknown>) {
    const expectedRevision = await saveDraft(definition);
    const approved = await editor.post(
      `/api/procedure-books/${bookId}/approve`,
      { expectedRevision },
    );
    expect(approved.body.error ?? null).toBeNull();
    expect(approved.status).toBeLessThan(300);
  }

  async function say(nodeId: string, message: string, turn: number) {
    const sent = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({ command: 'submit_message', nodeId, message });
    expect(sent.status).toBe(202);
    // 다시 기다리는 상태는 턴이 돌기 전에도 보이므로 턴이 끝난 추적을 기다린다
    await sopTraceIdsOf(db, executionId, 'turn_end', turn);
    await waitForInput(owner, executionId);
  }

  const traceCount = async () =>
    (
      await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM sop_trace_event WHERE workspace_id = $1',
        [workspaceId],
      )
    ).rows[0].n;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const o = await registerAndLogin(BASE_URL, uniqueEmail('inbox-owner'), db);
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('INBOX'),
    );
    owner = createWorkspaceApi(BASE_URL, o.accessToken, workspaceId);
    const member = async (role: 'editor' | 'viewer') =>
      inviteAndAccept(
        BASE_URL,
        o.accessToken,
        workspaceId,
        uniqueEmail(`inbox-${role}`),
        role,
        db,
      );
    const e = await member('editor');
    editorId = e.userId;
    editor = createWorkspaceApi(BASE_URL, e.accessToken, workspaceId);
    const v = await member('viewer');
    viewer = createWorkspaceApi(BASE_URL, v.accessToken, workspaceId);
    const x = await registerAndLogin(BASE_URL, uniqueEmail('inbox-other'), db);
    const otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      x.accessToken,
      uniqueName('INBOXOTHER'),
    );
    outsider = createWorkspaceApi(BASE_URL, x.accessToken, otherWorkspaceId);
    trespasser = createWorkspaceApi(BASE_URL, x.accessToken, workspaceId);

    const embedding = await owner.post('/api/model-configs', {
      kind: 'embedding',
      provider: 'openai',
      name: uniqueName('inbox-embed'),
      apiKey: 'stub-not-used',
      defaultModel: 'text-embedding-3-small',
      dimension: 3,
      isDefault: true,
    });
    expect(answerOf(embedding)).toBe('201');

    const created = await editor.post('/api/procedure-books', {
      name: uniqueName('inbox-book').slice(0, 100),
    });
    expect(answerOf(created)).toBe('201');
    bookId = (created.body.data as { id: string }).id;
    await approve(definitionOf([ORDER_TOPIC]));

    // 실제 대화를 두 번 돌려 개념 공백 둘을 만든다
    const workflow = await createSopWorkflow(owner, {
      namePrefix: 'inbox-wf',
      procedureBookId: bookId,
      llmConfigId: await createStubLlm(owner, 'inbox-llm'),
    });
    workflowId = workflow.workflowId;
    executionId = await startManually(owner, workflowId);
    await waitForInput(owner, executionId);
    await say(workflow.sopId, FIRST_MESSAGE, 1);
    await say(workflow.sopId, SECOND_MESSAGE, 2);
    [firstId, secondId] = await sopTraceIdsOf(db, executionId, 'unmatched', 2);
  }, 120_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  it('대화에서 생긴 개념 공백을 원문과 함께 읽는다. 뷰어도 같은 값을 본다', async () => {
    const inbox = await readInbox();
    expect(inbox).toMatchObject({
      latestVersion: 1,
      limited: false,
      similarity: { state: 'pending', missing: 2 },
    });
    // 글이 달라 묶이지 않았다. 최신 항목이 있는 묶음이 앞이다
    expect(
      inbox.groups.map((g) => [g.kind, g.concept, g.items.map((i) => i.id)]),
    ).toEqual([
      ['concept', null, [secondId]],
      ['concept', null, [firstId]],
    ]);
    expect(itemsOf(inbox)[1]).toEqual({
      id: firstId,
      status: 'new',
      dismissReason: null,
      text: FIRST_MESSAGE,
      textState: 'full',
      at: expect.any(String),
      bookVersion: 1,
      workflowId,
      executionId,
      sessionId: expect.any(String),
      turnIndex: 1,
      changedBy: null,
      changedAt: null,
      result: null,
      lastFailureReason: null,
    });
    expect(await readInbox('', viewer)).toEqual(inbox);
  });

  it('직접 고른 날짜는 워크스페이스 시간대의 하루로 읽고 종료일 당일을 넣는다', async () => {
    const at = new Date(itemsOf(await readInbox())[0].at as string);
    // 항목이 생긴 때의 날짜가 UTC 와 늘 다른 시간대. 오전(UTC)이면 하루 이르고 오후면 하루 늦다
    const early = at.getUTCHours() < 12;
    const timezone = early ? 'Etc/GMT+12' : 'Pacific/Kiritimati';
    const day = (offsetHours: number) =>
      new Date(at.getTime() + offsetHours * 3_600_000)
        .toISOString()
        .slice(0, 10);
    const localDay = day(early ? -12 : 14);
    const idsOn = async (date: string) =>
      itemsOf(
        await readInbox(`?period=custom&startDate=${date}&endDate=${date}`),
      ).map((i) => i.id);
    const setTimezone = async (value: string) =>
      expect(
        answerOf(
          await owner.patch(`/api/workspaces/${workspaceId}/settings`, {
            timezone: value,
          }),
        ),
      ).toBe('200');

    await setTimezone(timezone);
    try {
      expect(await idsOn(localDay)).toEqual([secondId, firstId]);
      expect(await idsOn(day(0))).toEqual([]);
    } finally {
      await setTimezone('');
    }
  });

  it('임베딩을 계산하면 비슷한 글을 묶을 수 있는 상태가 된다. 다시 불러도 이미 있는 항목은 세지 않는다', async () => {
    const embed = () =>
      editor.post(`${inboxUrl()}/embed`, { ids: [firstId, secondId] });
    const first = await embed();
    expect(answerOf(first)).toBe('200');
    assertMatchesContract(
      first.body.data,
      await contractForDto(SopInboxEmbedResultDto),
    );
    expect(first.body.data).toEqual({ state: 'done', embedded: 2 });
    expect((await readInbox()).similarity).toEqual({
      state: 'ready',
      missing: 0,
    });
    expect((await embed()).body.data).toEqual({ state: 'done', embedded: 0 });
  });

  it('상태를 바꾸면 바꾼 사람이 남고 화면이 본 상태와 다르면 건너뛴다', async () => {
    const res = await editor.patch(inboxUrl(), {
      items: [
        { id: firstId, from: 'new' },
        { id: secondId, from: 'reviewing' },
        { id: 999_999_999_999, from: 'new' },
      ],
      status: 'reviewing',
    });
    expect(answerOf(res)).toBe('200');
    assertMatchesContract(
      res.body.data,
      await contractForDto(SopInboxChangeResultDto),
    );
    expect(res.body.data).toEqual({
      changed: [firstId],
      skipped: [
        { id: secondId, reason: 'status_changed' },
        { id: 999_999_999_999, reason: 'not_found' },
      ],
    });
    const items = itemsOf(await readInbox());
    expect(items.map((i) => [i.id, i.status, i.changedBy?.id ?? null])).toEqual(
      [
        [firstId, 'reviewing', editorId],
        [secondId, 'new', null],
      ].sort((a, b) => Number(b[0]) - Number(a[0])),
    );
  });

  it('승인 전에 다시 분류하면 지금 승인 버전으로 판정해 해결되지 않는다', async () => {
    const res = await editor.post(`${inboxUrl()}/reclassify`, {
      ids: [firstId],
    });
    expect(answerOf(res)).toBe('200');
    expect(res.body.data).toEqual({
      version: 1,
      items: [
        {
          id: firstId,
          outcome: 'failed',
          reason: 'invalid_answer',
          status: 'reviewing',
          concept: null,
          procedure: null,
        },
      ],
    });
    // 판정하지 못했으므로 목록에는 결과 없이 실패한 이유만 남는다
    const items = itemsOf(await readInbox());
    expect(items.find((i) => i.id === firstId)).toMatchObject({
      status: 'reviewing',
      result: null,
      lastFailureReason: 'invalid_answer',
    });
  });

  it('개념과 절차를 더해 승인하고 다시 분류하면 해결된다. 추적과 실행은 늘지 않는다', async () => {
    await approve(definitionOf([ORDER_TOPIC, REFUND_TOPIC]));
    expect((await readInbox()).latestVersion).toBe(2);
    const before = await traceCount();
    const usageBefore = await db.query<{ id: string }>(
      'SELECT id FROM llm_usage_log WHERE workspace_id = $1',
      [workspaceId],
    );

    const unknownId = 999_999_999_999;
    const res = await editor.post(`${inboxUrl()}/reclassify`, {
      ids: [firstId, unknownId, secondId],
    });
    expect(answerOf(res)).toBe('200');
    assertMatchesContract(
      res.body.data,
      await contractForDto(SopInboxReclassifyResultDto),
    );
    const refund = { id: 'refund', label: ANSWERING_CONCEPT.label };
    const procedure = { id: 'refund_start', label: '환불 접수' };
    expect(res.body.data).toEqual({
      version: 2,
      items: [
        {
          id: firstId,
          outcome: 'procedure_found',
          reason: null,
          status: 'resolved',
          concept: refund,
          procedure,
        },
        {
          id: unknownId,
          outcome: 'skipped',
          reason: 'not_found',
          status: null,
          concept: null,
          procedure: null,
        },
        // 앞 대화가 있어 스텁의 답에 후보 목록이 들지 않는다
        {
          id: secondId,
          outcome: 'failed',
          reason: 'invalid_answer',
          status: 'new',
          concept: null,
          procedure: null,
        },
      ],
    });

    const open = itemsOf(await readInbox());
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      id: secondId,
      result: null,
      lastFailureReason: 'invalid_answer',
    });
    const [resolved] = itemsOf(await readInbox('?status=resolved'));
    expect(resolved).toMatchObject({
      id: firstId,
      status: 'resolved',
      changedBy: { id: editorId },
      result: {
        outcome: 'procedure_found',
        version: 2,
        concept: refund,
        procedure,
      },
      lastFailureReason: null,
    });
    expect(itemsOf(await readInbox('?status=all'))).toHaveLength(2);

    // 다시 분류는 턴이 아니다. 추적을 남기지 않고 사용량은 실행 없이 남긴다
    expect(await traceCount()).toBe(before);
    const usage = await db.query<Record<string, unknown>>(
      `SELECT DISTINCT workflow_id, execution_id, node_execution_id FROM llm_usage_log
        WHERE workspace_id = $1 AND id <> ALL($2::uuid[])`,
      [workspaceId, usageBefore.rows.map((row) => row.id)],
    );
    expect(usage.rows).toEqual([
      { workflow_id: null, execution_id: null, node_execution_id: null },
    ]);
  });

  it('해결된 항목은 다시 분류하지 않고 새 항목으로 되돌리면 다시 열린다', async () => {
    const again = await editor.post(`${inboxUrl()}/reclassify`, {
      ids: [firstId],
    });
    expect(again.body.data.items).toEqual([
      {
        id: firstId,
        outcome: 'skipped',
        reason: 'not_open',
        status: 'resolved',
        concept: null,
        procedure: null,
      },
    ]);
    const reopened = await editor.patch(inboxUrl(), {
      items: [{ id: firstId, from: 'resolved' }],
      status: 'new',
    });
    expect(reopened.body.data).toEqual({ changed: [firstId], skipped: [] });
    expect(
      itemsOf(await readInbox())
        .map((i) => i.id)
        .sort(),
    ).toEqual([firstId, secondId].sort());
  });

  it('제외하면 사유가 남고 기본 목록에서 빠진다', async () => {
    const res = await editor.patch(inboxUrl(), {
      items: [{ id: secondId, from: 'new' }],
      status: 'dismissed',
      dismissReason: '  상담 범위가 아님  ',
    });
    expect(res.body.data).toEqual({ changed: [secondId], skipped: [] });
    expect(itemsOf(await readInbox()).map((i) => i.id)).toEqual([firstId]);
    const [dismissed] = itemsOf(await readInbox('?status=dismissed'));
    expect(dismissed).toMatchObject({
      id: secondId,
      status: 'dismissed',
      dismissReason: '상담 범위가 아님',
    });
  });

  it('틀린 요청은 400 VALIDATION_ERROR 다', async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    const items = [{ id: firstId, from: 'new' }];
    const answers = await Promise.all([
      editor.get(`${inboxUrl()}?status=closed`),
      editor.get(
        `${inboxUrl()}?period=custom&startDate=2026-01-01&endDate=2026-06-01`,
      ),
      editor.patch(inboxUrl(), { items, status: 'resolved' }),
      editor.patch(inboxUrl(), { items, status: 'dismissed' }),
      editor.patch(inboxUrl(), {
        items: ids(301).map((id) => ({ id, from: 'new' })),
        status: 'reviewing',
      }),
      editor.post(`${inboxUrl()}/embed`, { ids: ids(101) }),
      editor.post(`${inboxUrl()}/reclassify`, { ids: ids(21) }),
      editor.post(`${inboxUrl()}/reclassify`, { ids: [] }),
    ]);
    expect(answers.map(answerOf)).toEqual(
      answers.map(() => '400 VALIDATION_ERROR'),
    );
  });

  it('뷰어의 쓰기와 다른 워크스페이스의 요청을 막고 아무것도 바꾸지 않는다', async () => {
    const before = await readInbox('?status=all');
    const writes = (api: WorkspaceApi, book = bookId) => [
      api.patch(inboxUrl(book), {
        items: [{ id: firstId, from: 'new' }],
        status: 'reviewing',
      }),
      api.post(`${inboxUrl(book)}/embed`, { ids: [firstId] }),
      api.post(`${inboxUrl(book)}/reclassify`, { ids: [firstId] }),
    ];
    const answers = async (requests: request.Test[]) =>
      (await Promise.all(requests)).map(answerOf);

    expect(await answers(writes(viewer))).toEqual([
      '403 EDITOR_REQUIRED',
      '403 EDITOR_REQUIRED',
      '403 EDITOR_REQUIRED',
    ]);
    expect(
      await answers([trespasser.get(inboxUrl()), ...writes(trespasser)]),
    ).toEqual(Array(4).fill('403 NOT_A_MEMBER'));
    // 자기 워크스페이스에서 남의 절차집을 부르면 없는 절차집과 같다
    expect(
      await answers([outsider.get(inboxUrl()), ...writes(outsider)]),
    ).toEqual(Array(4).fill('404 RESOURCE_NOT_FOUND'));
    expect(
      await answers([
        editor.get(inboxUrl(randomUUID())),
        ...writes(editor, randomUUID()),
      ]),
    ).toEqual(Array(4).fill('404 RESOURCE_NOT_FOUND'));

    // 자기 절차집에 남의 항목 ID 를 넣어도 찾지 못한다
    const own = await outsider.post('/api/procedure-books', {
      name: uniqueName('inbox-own').slice(0, 100),
    });
    expect(answerOf(own)).toBe('201');
    const ownId = (own.body.data as { id: string }).id;
    const [changed, embedded, reclassified] = await Promise.all(
      writes(outsider, ownId),
    );
    expect(changed.body.data).toEqual({
      changed: [],
      skipped: [{ id: firstId, reason: 'not_found' }],
    });
    expect(embedded.body.data.embedded).toBe(0);
    expect(reclassified.body.data).toMatchObject({
      version: null,
      items: [{ id: firstId, outcome: 'skipped', reason: 'not_found' }],
    });

    expect(await readInbox('?status=all')).toEqual(before);
  });
});
