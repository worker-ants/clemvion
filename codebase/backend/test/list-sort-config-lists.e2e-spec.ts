import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import crypto from 'node:crypto';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 설정 목록 다섯 곳이 `sort` · `order` 를 CONV-URL §4.1 규칙 2 대로 반영한다 (CLE-T-1G6VGJ).
 *
 * 허용 목록 안의 `sort` 는 그 컬럼으로 정렬하고, 밖의 값은 `created_at` 으로 폴백한다. `order` 는 어느 쪽이든
 * 반영한다. 서비스별 허용 목록과 모델 설정의 기본 설정 우선 정렬은 각 서비스의 단위 테스트가 본다.
 *
 * ## 고정 데이터
 *
 * 새 팀 워크스페이스에 목록마다 행 둘을 만든다. 먼저 만든 행(이전)의 이름이 뒤 글자(`b-`)라서 이름순과
 * 생성순이 서로 반대다. 그래서 `sort=name` 이 실제로 반영됐는지, 폴백이 `created_at` 을 따르는지를 순서로
 * 가를 수 있다.
 *
 * | 목록 | 이전(created_at 01-01) | 이후(created_at 01-02) |
 * |---|---|---|
 * | 다섯 곳 모두 | `b-…` | `a-…` |
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

type Row = { id: string };

interface Pair {
  oldId: string;
  newId: string;
}

interface ListCase {
  name: string;
  path: () => string;
  pair: () => Pair;
  /** 서비스의 허용 맵과 같은 허용 sort 컬럼 전부. */
  columns: string[];
}

describe('설정 목록의 sort · order 반영 (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;
  const pairs: Record<string, Pair> = {};

  function authed(req: request.Test): request.Test {
    return req
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
  }

  const LISTS: ListCase[] = [
    {
      name: 'GET /api/auth-configs',
      path: () => '/api/auth-configs',
      columns: ['name', 'type', 'created_at', 'updated_at', 'last_used_at'],
      pair: () => pairs.authConfig,
    },
    {
      name: 'GET /api/integrations',
      path: () => '/api/integrations',
      columns: [
        'name',
        'service_type',
        'status',
        'created_at',
        'updated_at',
        'last_used_at',
        'token_expires_at',
      ],
      pair: () => pairs.integration,
    },
    {
      name: 'GET /api/model-configs',
      path: () => '/api/model-configs?kind=chat',
      columns: ['name', 'provider', 'created_at', 'updated_at'],
      pair: () => pairs.modelConfig,
    },
    {
      name: 'GET /api/knowledge-bases',
      path: () => '/api/knowledge-bases',
      columns: ['name', 'document_count', 'created_at', 'updated_at'],
      pair: () => pairs.knowledgeBase,
    },
    {
      name: 'GET /api/knowledge-bases/:id/documents',
      path: () => `/api/knowledge-bases/${pairs.knowledgeBase.oldId}/documents`,
      pair: () => pairs.document,
      columns: [
        'name',
        'file_type',
        'file_size',
        'embedding_status',
        'created_at',
        'updated_at',
      ],
    },
  ];

  /** 고정 데이터 id 만 남겨 응답 순서대로 돌려준다. 상태가 200 이 아니면 본문과 함께 실패한다. */
  async function listIds(list: ListCase, query: string): Promise<string[]> {
    const sep = list.path().includes('?') ? '&' : '?';
    const res = await authed(
      request(BASE_URL).get(`${list.path()}${sep}${query}`),
    );
    expect({
      status: res.status,
      body: res.status === 200 ? null : res.body,
    }).toEqual({ status: 200, body: null });
    const { oldId, newId } = list.pair();
    return (res.body.data as Row[])
      .map((r) => r.id)
      .filter((id) => id === oldId || id === newId);
  }

  async function setRow(
    table: string,
    id: string,
    name: string,
    createdAt: string,
  ): Promise<void> {
    await db.query(
      `UPDATE ${table} SET name = $2, created_at = $3 WHERE id = $1`,
      [id, name, createdAt],
    );
  }

  /** 이전 행은 `b-` · 01-01, 이후 행은 `a-` · 01-02 로 맞춘다. */
  async function arrange(table: string, pair: Pair): Promise<void> {
    await setRow(
      table,
      pair.oldId,
      uniqueName('b-sort'),
      '2026-01-01T00:00:00Z',
    );
    await setRow(
      table,
      pair.newId,
      uniqueName('a-sort'),
      '2026-01-02T00:00:00Z',
    );
  }

  async function created(path: string, body: object): Promise<string> {
    const res = await authed(request(BASE_URL).post(path)).send(body);
    expect({
      status: res.status,
      body: res.status === 201 ? null : res.body,
    }).toEqual({
      status: 201,
      body: null,
    });
    return (res.body.data as Row).id;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('csort'), db);
    token = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('CSORT'),
    );

    const authConfig = async (): Promise<string> =>
      created('/api/auth-configs', {
        name: uniqueName('csort-ac'),
        type: 'api_key',
      });
    pairs.authConfig = { oldId: await authConfig(), newId: await authConfig() };
    await arrange('auth_config', pairs.authConfig);

    const integration = async (): Promise<string> =>
      created('/api/integrations', {
        serviceType: 'http',
        name: uniqueName('csort-int'),
        authType: 'api_key',
        credentials: {
          base_url: 'https://api.example.com',
          location: 'header',
          key_name: 'X-Api-Key',
          value: 'sk-csort',
        },
        scope: 'organization',
      });
    pairs.integration = {
      oldId: await integration(),
      newId: await integration(),
    };
    await arrange('integration', pairs.integration);

    // 생성 API 는 연결 확인을 거칠 수 있어서 행을 직접 넣는다. 둘 다 기본 설정이 아니다.
    const modelConfig = async (): Promise<string> => {
      const id = crypto.randomUUID();
      await db.query(
        `INSERT INTO model_config (id, workspace_id, kind, provider, name, default_model)
         VALUES ($1, $2, 'chat', 'openai', $3, 'gpt')`,
        [id, workspaceId, uniqueName('csort-mc')],
      );
      return id;
    };
    pairs.modelConfig = {
      oldId: await modelConfig(),
      newId: await modelConfig(),
    };
    await arrange('model_config', pairs.modelConfig);

    const knowledgeBase = async (): Promise<string> =>
      created('/api/knowledge-bases', {
        name: uniqueName('csort-kb'),
        ragMode: 'vector',
      });
    pairs.knowledgeBase = {
      oldId: await knowledgeBase(),
      newId: await knowledgeBase(),
    };
    await arrange('knowledge_base', pairs.knowledgeBase);

    // 업로드는 S3 · 임베딩 큐를 거치므로 문서 행을 직접 넣는다. 목록은 행만 읽는다.
    const document = async (): Promise<string> => {
      const id = crypto.randomUUID();
      await db.query(
        `INSERT INTO document (id, knowledge_base_id, name, file_type, file_url)
         VALUES ($1, $2, $3, 'txt', $4)`,
        [
          id,
          pairs.knowledgeBase.oldId,
          uniqueName('csort-doc'),
          `e2e/${id}.txt`,
        ],
      );
      return id;
    };
    pairs.document = { oldId: await document(), newId: await document() };
    await arrange('document', pairs.document);
  }, 60_000);

  afterAll(async () => {
    // 워크스페이스를 지우면 인증 설정 · 통합 · 모델 설정 · 지식 베이스 · 문서가 함께 지워진다.
    await db
      .query('DELETE FROM workspace WHERE id = $1', [workspaceId])
      .catch(() => undefined);
    await db.end();
  });

  describe.each(LISTS)('$name', (list) => {
    it('sort 가 없으면 created_at DESC 다', async () => {
      const { oldId, newId } = list.pair();
      expect(await listIds(list, 'limit=100')).toEqual([newId, oldId]);
    });

    it('sort=name 은 이름순으로 정렬하고 order 를 반영한다', async () => {
      const { oldId, newId } = list.pair();
      expect(await listIds(list, 'sort=name&order=asc&limit=100')).toEqual([
        newId,
        oldId,
      ]);
      expect(await listIds(list, 'sort=name&order=desc&limit=100')).toEqual([
        oldId,
        newId,
      ]);
    });

    it('허용 sort 컬럼 전부가 200 으로 정렬된다', async () => {
      for (const col of list.columns) {
        for (const order of ['asc', 'desc']) {
          // 컬럼명이 틀리면 SQL 오류(500)가 나므로 listIds 의 200 단언이 잡는다.
          await listIds(list, `sort=${col}&order=${order}&limit=100`);
        }
      }
    });

    it('허용 밖 sort 는 created_at 으로 폴백하고 order 는 반영한다', async () => {
      const { oldId, newId } = list.pair();
      expect(
        await listIds(list, 'sort=unknown_col&order=asc&limit=100'),
      ).toEqual([oldId, newId]);
      expect(
        await listIds(list, 'sort=constructor&order=asc&limit=100'),
      ).toEqual([oldId, newId]);
    });
  });
});
