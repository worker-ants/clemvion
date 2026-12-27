import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import type request from 'supertest';
import type { DataSource } from 'typeorm';

import { normalizeProcedureBookDefinition } from '../src/modules/sop/book';
import {
  republishSharedTemplate,
  type SharedTemplatePublication,
} from '../src/modules/sop/shared-templates/shared-procedure-book-template.store';
import { createTeamWorkspace, registerAndLogin } from './helpers/auth';
import { raceUnderHeldLock, waitForLockWaiters } from './helpers/concurrency';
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
  SHARED_TEMPLATES_URL,
} from './helpers/sop-shared-template';
import { openSopToolDataSource } from './helpers/sop-tool-executor';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * 공유 템플릿의 겹친 요청을 실제 Postgres 로 확인한다(NERV Task CLE-T-KTPH58, 스펙 CLE-SOP-TEMPLATE 「게시」 · 「API」).
 *
 * 테스트가 행을 잠근 채 요청 둘을 보내 잠금 앞에서 기다리는 것을 본 뒤에 푼다. 겹치지 않는 흐름과 권한은
 * `sop-shared-template.e2e-spec.ts` 가 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const VERSION_CONFLICT = '409 PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT';
const NOT_FOUND = '404 RESOURCE_NOT_FOUND';
const TARGET_LIMIT = 50;

const LOCK_BOOK = 'SELECT id FROM procedure_book WHERE id = $1 FOR UPDATE';
const LOCK_TEMPLATE =
  'SELECT id FROM procedure_book_shared_template WHERE id = $1 FOR UPDATE';

type Send = () => request.Test;

describe('공유 템플릿의 겹친 요청 (e2e)', () => {
  let db: Client;
  /** 요청이 도는 동안 행을 잠그는 연결 */
  let locker: Client;
  let lockerPid: number;
  let ds: DataSource;
  let userId: string;
  let hqId: string;
  let branchId: string;
  let hq: WorkspaceApi;
  let branch: WorkspaceApi;

  const templateUrl = (id: string, rest = '') =>
    `${SHARED_TEMPLATES_URL}/${id}${rest}`;

  /**
   * `lock` 을 쥔 채 `first` 를 보내 기다리는 것을 보고 `second` 도 기다리는 것을 본 뒤에 푼다. 같은 행을 기다리는 요청은 온
   * 순서대로 풀리므로 `first` 가 먼저 끝난다. 응답은 보낸 순서다.
   */
  async function inOrder(
    lock: { sql: string; id: string },
    first: Send,
    second: Send,
  ): Promise<[request.Response, request.Response]> {
    const sent: Array<Promise<request.Response>> = [];
    // supertest 는 then 을 부를 때 요청을 보낸다. 바로 보내고 잠금을 푸는 동안의 실패가 처리되지 않은 거부로 남지 않게 한다.
    const send = (make: Send) => {
      const pending = Promise.resolve(make().then((res) => res));
      pending.catch(() => undefined);
      sent.push(pending);
    };
    await locker.query('BEGIN');
    try {
      await locker.query(lock.sql, [lock.id]);
      send(first);
      await waitForLockWaiters(db, lockerPid, 1, 'first request');
      send(second);
      await waitForLockWaiters(db, lockerPid, 2, 'second request');
    } finally {
      await locker.query('ROLLBACK');
    }
    const [a, b] = await Promise.all(sent);
    return [a, b];
  }

  /** 두 요청을 함께 보내고 상태와 코드를 정렬해 돌려준다. */
  const race = async (lock: { sql: string; id: string }, send: Send) =>
    (
      await raceUnderHeldLock<request.Response>(
        locker,
        { sql: lock.sql, params: [lock.id] },
        [async () => await send(), async () => await send()],
      )
    ).sort((a, b) => a.status - b.status);

  const templatesOf = async (bookId: string) =>
    (
      await db.query<{
        id: string;
        publish_version: number;
        approved_version: number;
        name: string;
      }>(
        `SELECT id, publish_version, approved_version, name
           FROM procedure_book_shared_template WHERE procedure_book_id = $1`,
        [bookId],
      )
    ).rows;

  /** 그 이름으로 지점에 만든 절차집의 공유 템플릿 열 */
  const madeBooks = async (name: string) =>
    (
      await db.query<{
        shared_template_id: string | null;
        shared_template_name: string | null;
        shared_template_publish_version: number | null;
      }>(
        `SELECT shared_template_id, shared_template_name, shared_template_publish_version
           FROM procedure_book WHERE workspace_id = $1 AND name = $2`,
        [branchId, name],
      )
    ).rows;

  const newName = () => uniqueName('spt-race').slice(0, 100);

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    locker = createDbClient();
    await locker.connect();
    lockerPid = (
      await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    ).rows[0].pid;
    ds = await openSopToolDataSource();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('spt-r'), db);
    userId = owner.userId;
    hqId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SPTR-HQ'),
    );
    branchId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SPTR-BRANCH'),
    );
    hq = createWorkspaceApi(BASE_URL, owner.accessToken, hqId);
    branch = createWorkspaceApi(BASE_URL, owner.accessToken, branchId);
    await createDefaultEmbedding(hq);
  }, 60_000);

  afterAll(async () => {
    await ds?.destroy();
    await locker.end();
    await db.end();
  });

  describe('게시', () => {
    it('동시에 두 번 처음 게시하면 하나만 성공하고 템플릿은 하나다', async () => {
      const { bookId } = await createApprovedSource(hq);
      const results = await race({ sql: LOCK_BOOK, id: bookId }, () =>
        publish(hq, bookId),
      );
      expect(results.map(answerOf)).toEqual(['201', VERSION_CONFLICT]);
      expect(results[1].body.error.details).toEqual({
        approvedVersion: 1,
        publishVersion: 1,
      });
      expect(await templatesOf(bookId)).toEqual([
        expect.objectContaining({ publish_version: 1 }),
      ]);
    }, 30_000);

    it('동시에 두 번 다시 게시하면 하나만 성공하고 게시 버전은 한 번만 오른다', async () => {
      const { bookId } = await createApprovedSource(hq);
      await publishNew(hq, bookId);
      const results = await race({ sql: LOCK_BOOK, id: bookId }, () =>
        publish(hq, bookId, { expectedPublishVersion: 1 }),
      );
      expect(results.map(answerOf)).toEqual(['200', VERSION_CONFLICT]);
      expect(results[1].body.error.details).toEqual({
        approvedVersion: 1,
        publishVersion: 2,
      });
      expect(await templatesOf(bookId)).toEqual([
        expect.objectContaining({ publish_version: 2 }),
      ]);
    }, 30_000);

    it('절차집 행을 잠그지 않아도 같은 게시 버전을 조건으로 한 두 UPDATE 가운데 하나만 바꾼다', async () => {
      const { bookId } = await createApprovedSource(hq);
      await publishNew(hq, bookId);
      const normalized = normalizeProcedureBookDefinition(
        SHARED_TEMPLATE_DEFINITION,
      );
      if (!normalized.ok) throw new Error('fixture');
      const publication = (name: string): SharedTemplatePublication => ({
        procedureBookId: bookId,
        workspaceId: hqId,
        userId,
        name,
        description: null,
        approvedVersion: 1,
        definition: normalized.definition,
      });

      const [first, second] = [ds.createQueryRunner(), ds.createQueryRunner()];
      try {
        await first.startTransaction();
        const [{ pid }] = await first.query('SELECT pg_backend_pid() AS pid');
        expect(
          await republishSharedTemplate(first.manager, publication('먼저'), 1),
        ).toMatchObject({ publishVersion: 2 });
        const waiting = republishSharedTemplate(
          second.manager,
          publication('나중'),
          1,
        );
        waiting.catch(() => undefined);
        await waitForLockWaiters(db, pid as number, 1, 'second update');
        await first.commitTransaction();
        expect(await waiting).toBeNull();
      } finally {
        if (first.isTransactionActive) await first.rollbackTransaction();
        await first.release();
        await second.release();
      }
      expect(await templatesOf(bookId)).toEqual([
        expect.objectContaining({ publish_version: 2, name: '먼저' }),
      ]);
    }, 30_000);

    it('승인이 먼저 끝나면 확인하지 않은 버전이라 게시하지 않는다', async () => {
      const { bookId, revision } = await createApprovedSource(hq);
      const next = await saveGuide(hq, bookId, revision, '14일');
      const [approved, published] = await inOrder(
        { sql: LOCK_BOOK, id: bookId },
        () => approve(hq, bookId, next),
        () => publish(hq, bookId),
      );
      expect(answerOf(approved)).toBe('201');
      expect(answerOf(published)).toBe(VERSION_CONFLICT);
      expect(published.body.error.details).toEqual({
        approvedVersion: 2,
        publishVersion: null,
      });
      expect(await templatesOf(bookId)).toEqual([]);
    }, 30_000);

    it('게시가 먼저 끝나면 확인한 버전이 나가고 승인도 된다', async () => {
      const { bookId, revision } = await createApprovedSource(hq);
      const next = await saveGuide(hq, bookId, revision, '14일');
      const [published, approved] = await inOrder(
        { sql: LOCK_BOOK, id: bookId },
        () => publish(hq, bookId),
        () => approve(hq, bookId, next),
      );
      expect([answerOf(published), answerOf(approved)]).toEqual(['201', '201']);
      expect(await templatesOf(bookId)).toEqual([
        expect.objectContaining({ approved_version: 1 }),
      ]);
    }, 30_000);
  });

  describe('절차집 만들기', () => {
    let templateId: string;
    let lock: { sql: string; id: string };

    const share = async () => {
      const { bookId } = await createApprovedSource(hq);
      templateId = await publishNew(hq, bookId, [branchId]);
      lock = { sql: LOCK_TEMPLATE, id: templateId };
    };
    const create = (name: string) => () =>
      createFromShared(branch, templateId, name);
    const withdraw = () => hq.delete(templateUrl(templateId));
    const leave = () => branch.post(templateUrl(templateId, '/leave'));
    const unshare = () =>
      hq.patch(templateUrl(templateId), { removeWorkspaceIds: [branchId] });

    it.each<[string, () => request.Test, string]>([
      ['게시 거두기', withdraw, '204'],
      ['공유 끊기', leave, '200'],
      ['공유 대상에서 빼기', unshare, '200'],
    ])(
      '%s 가 먼저면 404 이고 절차집이 생기지 않는다',
      async (_label, end, ended) => {
        await share();
        const name = newName();
        const [first, second] = await inOrder(lock, end, create(name));
        expect([answerOf(first), answerOf(second)]).toEqual([ended, NOT_FOUND]);
        expect(await madeBooks(name)).toEqual([]);
      },
      30_000,
    );

    it('만들기가 먼저면 절차집이 남고 게시를 거두면서 템플릿 ID 만 빈다', async () => {
      await share();
      const name = newName();
      const [made, withdrawn] = await inOrder(lock, create(name), withdraw);
      expect([answerOf(made), answerOf(withdrawn)]).toEqual(['201', '204']);
      expect(await madeBooks(name)).toEqual([
        {
          shared_template_id: null,
          shared_template_name: '본점 CS',
          shared_template_publish_version: 1,
        },
      ]);
    }, 30_000);

    it('만들기가 먼저면 공유를 끊어도 절차집과 템플릿 ID 가 남는다', async () => {
      await share();
      const name = newName();
      const [made, left] = await inOrder(lock, create(name), leave);
      expect([answerOf(made), answerOf(left)]).toEqual(['201', '200']);
      expect(await madeBooks(name)).toEqual([
        {
          shared_template_id: templateId,
          shared_template_name: '본점 CS',
          shared_template_publish_version: 1,
        },
      ]);
    }, 30_000);
  });

  it('49곳에 공유한 템플릿에 두 요청이 한 곳씩 더하면 하나만 성공하고 50곳을 넘지 않는다', async () => {
    const { bookId } = await createApprovedSource(hq);
    const targets = (
      await db.query<{ id: string }>(
        `WITH made AS (
           INSERT INTO workspace (name, slug, type, owner_id)
           SELECT 'SPTR-TARGET ' || n, $1::text || '-' || n, 'team', $2::uuid
             FROM generate_series(1, $3::int) AS n
           RETURNING id),
         joined AS (
           INSERT INTO workspace_member (workspace_id, user_id, role, joined_at)
           SELECT id, $2::uuid, 'editor', now() FROM made)
         SELECT id FROM made`,
        [uniqueName('sptr-target').toLowerCase(), userId, TARGET_LIMIT + 1],
      )
    ).rows.map(({ id }) => id);
    const rest = targets.slice(TARGET_LIMIT - 1);
    const templateId = await publishNew(
      hq,
      bookId,
      targets.slice(0, TARGET_LIMIT - 1),
    );
    const results = await race({ sql: LOCK_TEMPLATE, id: templateId }, () =>
      hq.patch(templateUrl(templateId), { addWorkspaceIds: [rest.pop()] }),
    );
    expect(results.map(answerOf)).toEqual([
      '200',
      '422 PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED',
    ]);
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM procedure_book_shared_template_target WHERE template_id = $1`,
      [templateId],
    );
    expect(rows[0].n).toBe(TARGET_LIMIT);
  }, 30_000);
});
