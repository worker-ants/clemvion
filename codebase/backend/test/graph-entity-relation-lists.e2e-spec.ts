import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import crypto from 'node:crypto';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 그래프 지식 저장소의 엔티티 · 관계 목록이 유형 필터와 `sort` · `order` 를 반영한다
 * (CLE-T-VHZWS9 · CLE-T-M1FA32).
 *
 * ## 고정 데이터
 *
 * 추출은 LLM 과 큐를 거치므로 행을 직접 넣는다. 정렬 컬럼마다 순서가 다르게 나오도록 값을 엇갈려 둔다.
 *
 * | 엔티티 | type | mention_count |
 * |---|---|---|
 * | `alpha` | person | 1 |
 * | `bravo` | concept | 9 |
 * | `charlie` | person | 5 |
 *
 * | 관계 | predicate | weight | created_at |
 * |---|---|---|---|
 * | `r1` | `a_knows` | 2 | 01-03 |
 * | `r2` | `b_uses` | 8 | 01-01 |
 * | `r3` | `c_owns` | 5 | 01-02 |
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('그래프 엔티티 · 관계 목록의 필터와 정렬 (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;
  let kbId: string;

  function get(path: string): request.Test {
    return request(BASE_URL)
      .get(`/api/knowledge-bases/${kbId}/${path}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
  }

  /** 200 을 확인하고 응답 순서대로 `key` 값을 돌려준다. */
  async function list(
    path: string,
    key: 'name' | 'predicate',
  ): Promise<string[]> {
    const res = await get(path);
    expect({
      status: res.status,
      body: res.status === 200 ? null : (res.body as unknown),
    }).toEqual({ status: 200, body: null });
    return (res.body.data as Record<string, string>[]).map((r) => r[key]);
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('glist'), db);
    token = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('GLIST'),
    );

    const kb = await request(BASE_URL)
      .post('/api/knowledge-bases')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('glist-kb'), ragMode: 'graph' });
    expect(kb.status).toBe(201);
    kbId = (kb.body.data as { id: string }).id;

    const ids: Record<string, string> = {};
    for (const [name, type, mentions] of [
      ['alpha', 'person', 1],
      ['bravo', 'concept', 9],
      ['charlie', 'person', 5],
    ] as const) {
      ids[name] = crypto.randomUUID();
      await db.query(
        `INSERT INTO entity (id, knowledge_base_id, name, display_name, type, mention_count)
         VALUES ($1, $2, $3, $3, $4, $5)`,
        [ids[name], kbId, name, type, mentions],
      );
    }
    for (const [head, predicate, tail, weight, createdAt] of [
      ['alpha', 'a_knows', 'charlie', 2, '2026-01-03T00:00:00Z'],
      ['alpha', 'b_uses', 'bravo', 8, '2026-01-01T00:00:00Z'],
      ['charlie', 'c_owns', 'bravo', 5, '2026-01-02T00:00:00Z'],
    ] as const) {
      await db.query(
        `INSERT INTO relation
           (id, knowledge_base_id, head_entity_id, predicate, tail_entity_id, weight, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          crypto.randomUUID(),
          kbId,
          ids[head],
          predicate,
          ids[tail],
          weight,
          createdAt,
        ],
      );
    }
  }, 60_000);

  afterAll(async () => {
    // 워크스페이스를 지우면 지식 저장소와 엔티티 · 관계가 함께 지워진다.
    await db
      .query('DELETE FROM workspace WHERE id = $1', [workspaceId])
      .catch(() => undefined);
    await db.end();
  });

  describe('GET /api/knowledge-bases/:id/entities', () => {
    it('type 을 주면 그 유형만 돌려준다', async () => {
      expect(await list('entities?type=person', 'name')).toEqual([
        'charlie',
        'alpha',
      ]);
      expect(await list('entities?type=concept', 'name')).toEqual(['bravo']);
      expect(await list('entities?type=event', 'name')).toEqual([]);
    });

    it('type 을 검색 · 페이지와 함께 쓸 수 있다', async () => {
      const res = await get('entities?type=person&page=2&limit=1');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        data: [{ name: 'alpha', type: 'person' }],
        pagination: { page: 2, limit: 1, totalItems: 2 },
      });
      expect(await list('entities?type=person&search=char', 'name')).toEqual([
        'charlie',
      ]);
    });

    it('모르는 유형이면 400 VALIDATION_ERROR 다', async () => {
      const res = await get('entities?type=animal');
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: [{ field: 'type' }] },
      });
    });

    it.each([
      ['', ['bravo', 'charlie', 'alpha']],
      ['?sort=mention_count&order=asc', ['alpha', 'charlie', 'bravo']],
      ['?sort=name&order=asc', ['alpha', 'bravo', 'charlie']],
      ['?sort=name&order=desc', ['charlie', 'bravo', 'alpha']],
      // 유형이 같으면 이름 오름차순이다.
      ['?sort=type&order=asc', ['bravo', 'alpha', 'charlie']],
      ['?sort=type&order=desc', ['alpha', 'charlie', 'bravo']],
      // 허용 밖 값은 등장 횟수로 폴백하고 order 는 반영한다.
      ['?sort=created_at', ['bravo', 'charlie', 'alpha']],
      ['?sort=constructor&order=asc', ['alpha', 'charlie', 'bravo']],
    ])('entities%s 의 순서', async (query, expected) => {
      expect(await list(`entities${query}`, 'name')).toEqual(expected);
    });
  });

  describe('GET /api/knowledge-bases/:id/relations', () => {
    it.each([
      ['', ['b_uses', 'c_owns', 'a_knows']],
      ['?sort=weight&order=asc', ['a_knows', 'c_owns', 'b_uses']],
      ['?sort=predicate&order=asc', ['a_knows', 'b_uses', 'c_owns']],
      ['?sort=predicate&order=desc', ['c_owns', 'b_uses', 'a_knows']],
      ['?sort=created_at&order=asc', ['b_uses', 'c_owns', 'a_knows']],
      ['?sort=created_at&order=desc', ['a_knows', 'c_owns', 'b_uses']],
      // 허용 밖 값은 가중치로 폴백하고 order 는 반영한다.
      ['?sort=constructor&order=asc', ['a_knows', 'c_owns', 'b_uses']],
    ])('relations%s 의 순서', async (query, expected) => {
      expect(await list(`relations${query}`, 'predicate')).toEqual(expected);
    });

    it('정렬과 페이지를 함께 쓸 수 있다', async () => {
      expect(
        await list(
          'relations?sort=created_at&order=asc&page=2&limit=1',
          'predicate',
        ),
      ).toEqual(['c_owns']);
    });
  });
});
