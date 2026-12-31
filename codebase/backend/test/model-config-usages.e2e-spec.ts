import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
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
import { ModelConfigUsageListDto } from '../src/modules/sop/procedure-books/dto/responses/model-config-usage-response.dto';

/**
 * e2e: 모델 설정을 쓰는 SOP 절차집 조회(`GET /api/model-configs/:id/usages`).
 * 근거: NERV `CLE-AI-MODELS` 「SOP 절차집이 쓰는 설정」 · 「API」, REQ-MODELS-039.
 *
 * 승인 버전은 승인 API 로 만든다. e2e 백엔드는 `LLM_STUB_MODE=true` 라 임베딩 호출이 외부로 나가지 않는다.
 * 승인은 그때의 기본 임베딩 설정을 쓰므로 어떤 설정으로 승인할지는 기본 설정을 바꿔서 정한다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

type Actor = { token: string; workspaceId: string };

/** 승인 검증 오류가 없는 가장 작은 정의 */
const DEFINITION = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: 'Topic', label: '주제', anchorable: true }],
    instances: [{ id: 'refund', classId: 'Topic', label: '환불' }],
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
};

describe('GET /api/model-configs/:id/usages (e2e)', () => {
  let db: Client;
  let owner: Actor;
  let viewer: Actor;
  let outsider: Actor;

  const as = (actor: Actor) => {
    const send = (method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
      request(BASE_URL)
        [method](path)
        .set('Authorization', `Bearer ${actor.token}`)
        .set('X-Workspace-Id', actor.workspaceId);
    return {
      get: (path: string) => send('get', path),
      post: (path: string) => send('post', path),
      patch: (path: string) => send('patch', path),
      delete: (path: string) => send('delete', path),
    };
  };

  const usagesOf = (actor: Actor, configId: string) =>
    as(actor).get(`/api/model-configs/${configId}/usages`);

  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();

  function dataOf<T>(res: request.Response, status: number): T {
    if (res.status !== status) {
      throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
    }
    return res.body.data as T;
  }

  /** 임베딩 설정을 만들어 워크스페이스의 기본으로 둔다. 다음 승인이 이 설정을 쓴다. */
  async function createDefaultEmbedding(actor: Actor): Promise<string> {
    const res = await as(actor)
      .post('/api/model-configs')
      .send({
        kind: 'embedding',
        provider: 'openai',
        name: uniqueName('mcu-embed'),
        apiKey: 'sk-mcu-embed-key',
        defaultModel: 'text-embedding-3-small',
        isDefault: true,
      });
    return dataOf<{ id: string }>(res, 201).id;
  }

  async function createBook(actor: Actor, name: string): Promise<string> {
    const created = await as(actor).post('/api/procedure-books').send({ name });
    const { id } = dataOf<{ id: string }>(created, 201);
    const saved = await as(actor)
      .patch(`/api/procedure-books/${id}`)
      .send({ definition: DEFINITION, expectedRevision: 1 });
    dataOf(saved, 200);
    return id;
  }

  async function approve(
    actor: Actor,
    bookId: string,
    expectedRevision: number,
  ): Promise<number> {
    const res = await as(actor)
      .post(`/api/procedure-books/${bookId}/approve`)
      .send({ expectedRevision });
    if (res.status !== 200 && res.status !== 201) {
      throw new Error(`approve ${res.status}: ${JSON.stringify(res.body)}`);
    }
    return (res.body.data as { version: number }).version;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    const o = await registerAndLogin(BASE_URL, uniqueEmail('mcu-owner'), db);
    const workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('MCU'),
    );
    owner = { token: o.accessToken, workspaceId };
    const v = await inviteAndAccept(
      BASE_URL,
      o.accessToken,
      workspaceId,
      uniqueEmail('mcu-viewer'),
      'viewer',
      db,
    );
    viewer = { token: v.accessToken, workspaceId };

    const x = await registerAndLogin(BASE_URL, uniqueEmail('mcu-outsider'), db);
    outsider = {
      token: x.accessToken,
      workspaceId: await createTeamWorkspace(
        BASE_URL,
        x.accessToken,
        uniqueName('MCU-OTHER'),
      ),
    };
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  it('최신 승인 버전이 이 설정을 가리키는 절차집만 이름 순으로 돌려주고 뷰어도 조회한다', async () => {
    const oldConfig = await createDefaultEmbedding(owner);
    const second = await createBook(owner, `b-${uniqueName('book')}`);
    const first = await createBook(owner, `a-${uniqueName('book')}`);
    const draftOnly = await createBook(owner, `c-${uniqueName('book')}`);
    expect(await approve(owner, second, 2)).toBe(1);
    expect(await approve(owner, first, 2)).toBe(1);

    const before = await usagesOf(viewer, oldConfig);
    expect(before.status).toBe(200);
    assertMatchesContract(
      before.body.data,
      await contractForDto(ModelConfigUsageListDto),
    );
    const items = before.body.data.items as Array<{
      procedureBookId: string;
      procedureBookName: string;
      version: number;
    }>;
    expect(items.map((i) => [i.procedureBookId, i.version])).toEqual([
      [first, 1],
      [second, 1],
    ]);
    expect(items[0].procedureBookName.startsWith('a-')).toBe(true);
    expect(items.map((i) => i.procedureBookId)).not.toContain(draftOnly);

    // 기본 설정을 바꿔 다시 승인한 절차집은 이전 버전만 옛 설정을 가리킨다. 옛 설정의 목록에서 빠져야 한다.
    const newConfig = await createDefaultEmbedding(owner);
    expect(await approve(owner, second, 2)).toBe(2);

    const ofOld = await usagesOf(owner, oldConfig);
    expect(
      ofOld.body.data.items.map((i: { procedureBookId: string }) => [
        i.procedureBookId,
      ]),
    ).toEqual([[first]]);
    const ofNew = await usagesOf(owner, newConfig);
    expect(ofNew.body.data.items).toEqual([
      expect.objectContaining({ procedureBookId: second, version: 2 }),
    ]);
  });

  it('쓰는 절차집이 없으면 빈 목록이다(임베딩이 아닌 설정 포함)', async () => {
    const embedding = await createDefaultEmbedding(owner);
    const chat = await as(owner)
      .post('/api/model-configs')
      .send({
        kind: 'chat',
        provider: 'openai',
        name: uniqueName('mcu-chat'),
        apiKey: 'sk-mcu-chat-key',
        defaultModel: 'gpt-4o-mini',
        isDefault: false,
      });
    const chatId = dataOf<{ id: string }>(chat, 201).id;

    for (const id of [embedding, chatId]) {
      const res = await usagesOf(owner, id);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ items: [] });
    }
  });

  it('다른 워크스페이스의 설정 · 없는 설정은 404, 비멤버는 403, 형식이 틀린 ID 는 400', async () => {
    const configId = await createDefaultEmbedding(owner);
    await approve(owner, await createBook(owner, uniqueName('book')), 2);

    expect(answerOf(await usagesOf(outsider, configId))).toBe(
      '404 MODEL_CONFIG_NOT_FOUND',
    );
    expect(answerOf(await usagesOf(owner, randomUUID()))).toBe(
      '404 MODEL_CONFIG_NOT_FOUND',
    );
    const forged = { token: outsider.token, workspaceId: owner.workspaceId };
    expect(answerOf(await usagesOf(forged, configId))).toBe('403 NOT_A_MEMBER');
    expect((await usagesOf(owner, 'not-a-uuid')).status).toBe(400);
    const anonymous = await request(BASE_URL).get(
      `/api/model-configs/${configId}/usages`,
    );
    expect(anonymous.status).toBe(401);
  });

  it('다른 워크스페이스의 절차집이 같은 설정 ID 를 가리켜도 목록에 싣지 않는다', async () => {
    const configId = await createDefaultEmbedding(owner);
    const mine = await createBook(owner, uniqueName('book'));
    await approve(owner, mine, 2);

    await createDefaultEmbedding(outsider);
    const theirs = await createBook(outsider, uniqueName('book'));
    await approve(outsider, theirs, 2);
    // API 로는 만들 수 없는 상태다. 조회가 절차집의 워크스페이스로 거르는지 보려고 행을 직접 고친다.
    await db.query(
      'UPDATE procedure_book_version SET embedding_config_id = $1 WHERE procedure_book_id = $2',
      [configId, theirs],
    );

    const res = await usagesOf(owner, configId);
    expect(
      res.body.data.items.map(
        (i: { procedureBookId: string }) => i.procedureBookId,
      ),
    ).toEqual([mine]);
  });

  it('쓰는 절차집이 있어도 설정을 고치고 지울 수 있다', async () => {
    const configId = await createDefaultEmbedding(owner);
    await approve(owner, await createBook(owner, uniqueName('book')), 2);

    const patched = await as(owner)
      .patch(`/api/model-configs/${configId}`)
      .send({ defaultModel: 'text-embedding-3-large' });
    expect(patched.status).toBe(200);
    const removed = await as(owner).delete(`/api/model-configs/${configId}`);
    expect(removed.status).toBe(204);
    expect(answerOf(await usagesOf(owner, configId))).toBe(
      '404 MODEL_CONFIG_NOT_FOUND',
    );
  });
});
