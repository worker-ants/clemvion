import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';

import { readInboxHistoryEvents } from '../src/modules/sop/inbox/sop-inbox-history';
import {
  findInboxEntries,
  findInboxItemRefs,
  listInboxEntries,
  type SopInboxEntry,
} from '../src/modules/sop/inbox/sop-inbox-item.query';
import {
  changeInboxStatus,
  leaseInboxItems,
  releaseInboxLeases,
  saveInboxEmbeddings,
  saveInboxResult,
  type SopInboxClassification,
} from '../src/modules/sop/inbox/sop-inbox-record.store';
import {
  readInboxNodeModels,
  SOP_INBOX_DEFAULT_MODEL,
} from '../src/modules/sop/inbox/sop-inbox-model.query';
import { findSimilarInboxPairs } from '../src/modules/sop/inbox/sop-inbox-similarity.query';
import { sanitizeSopTraceData } from '../src/modules/sop/trace';
import { uniqueEmail, uniqueName } from './helpers/db';

/**
 * 보강함의 SQL 을 실제 Postgres 로 확인한다(NERV Task CLE-T-QD1FF9, 스펙 CLE-SOP-INBOX).
 *
 * HTTP 와 권한은 `sop-inbox.e2e-spec.ts` 가 본다. 여기서는 SQL 로 이벤트를 넣고 보강함의 조회 · 저장 함수를 바로 부른다.
 *
 * - 항목을 고르는 조건(워크스페이스 · 절차집 · 종류 · dry-run · 기간 · 상태)과 원문 · 기준 개념을 읽는 행.
 * - 길이가 다른 벡터와 0 벡터가 섞여도 에러 없이 견주는지.
 * - 상태 변경 · 점유 · 결과 저장이 동시에 와도 서로 덮어쓰지 않는지.
 * - 실패한 다시 분류가 앞서 판정한 결과를 지우지 않는지.
 */

const FROM = new Date('2026-01-01T00:00:00.000Z');
const TO = new Date('2026-02-01T00:00:00.000Z');
const at = (day: number, minute = 0) =>
  new Date(Date.UTC(2026, 0, day, 10, minute));

const SETTING = { configId: randomUUID(), model: 'embed-a' };

describe('보강함 SQL (e2e)', () => {
  let ds: DataSource;
  let userId: string;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let workflowId: string;
  let otherWorkflowId: string;
  const nodeId = randomUUID();

  async function insertWorkspace(): Promise<string> {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO workspace (id, name, slug, type, owner_id) VALUES ($1, $2, $3, 'team', $4)`,
      [id, uniqueName('INBOX'), uniqueName('inbox').toLowerCase(), userId],
    );
    return id;
  }

  async function insertWorkflow(workspace: string): Promise<string> {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO workflow (id, workspace_id, name, created_by) VALUES ($1, $2, $3, $4)`,
      [id, workspace, uniqueName('inbox-wf'), userId],
    );
    return id;
  }

  async function insertBook(workspace = workspaceId): Promise<string> {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO procedure_book (id, workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, $3, '{}'::jsonb, $4, $4)`,
      [id, workspace, uniqueName('inbox-book'), userId],
    );
    return id;
  }

  async function insertVersion(bookId: string, version: number) {
    await ds.query(
      `INSERT INTO procedure_book_version
         (procedure_book_id, version, definition, compiled, embedding_config_id, embedding_model,
          concept_embeddings, procedure_embeddings, guide_embeddings, source_revision, approved_by)
       VALUES ($1, $2, '{}'::jsonb, '{}'::jsonb, $3, $4, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 1, $5)`,
      [bookId, version, SETTING.configId, SETTING.model, userId],
    );
  }

  /** 실행 하나와 그 대화에 이벤트를 넣는 도구 */
  async function conversation(
    bookId: string,
    opts: { dryRun?: boolean; workspace?: string; workflow?: string } = {},
  ) {
    const executionId = randomUUID();
    const sessionId = randomUUID();
    const nodeExecutionId = randomUUID();
    await ds.query(
      `INSERT INTO execution (id, workflow_id, status, started_at, dry_run) VALUES ($1, $2, 'completed', now(), $3)`,
      [executionId, opts.workflow ?? workflowId, opts.dryRun ?? false],
    );
    const event = async (
      type: string,
      data: Record<string, unknown>,
      when: Date,
      extra: { turn?: number; caseId?: string; workspace?: string } = {},
    ): Promise<number> => {
      const rows = await ds.query<{ id: string }[]>(
        `INSERT INTO sop_trace_event
           (workspace_id, workflow_id, execution_id, node_execution_id, node_id, session_id, turn_index, case_id,
            book_id, book_version, type, data, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 3, $10, $11::jsonb, $12)
         RETURNING id::text`,
        [
          extra.workspace ?? opts.workspace ?? workspaceId,
          opts.workflow ?? workflowId,
          executionId,
          nodeExecutionId,
          nodeId,
          sessionId,
          extra.turn ?? 1,
          extra.caseId ?? null,
          bookId,
          type,
          JSON.stringify(data),
          when,
        ],
      );
      return Number(rows[0].id);
    };
    const turnStart = (text: string, when: Date, turn = 1) =>
      event(
        'turn_start',
        { input: { kind: 'message', text }, identity: null, principal: null },
        when,
        { turn },
      );
    /** 글 하나와 개념 공백 하나 */
    const conceptGap = async (text: string, when = at(10), turn = 1) => {
      await turnStart(text, when, turn);
      return event('unmatched', { kind: 'concept' }, when, { turn });
    };
    return { executionId, sessionId, event, turnStart, conceptGap };
  }

  const list = (
    bookId: string,
    over: Partial<Parameters<typeof listInboxEntries>[3]> = {},
    workspace = workspaceId,
  ) =>
    listInboxEntries(ds.manager, { workspaceId: workspace, bookId }, SETTING, {
      from: FROM,
      to: TO,
      statuses: ['new', 'reviewing'],
      limit: 301,
      ...over,
    });
  const find = (bookId: string, ids: number[], workspace = workspaceId) =>
    findInboxEntries(
      ds.manager,
      { workspaceId: workspace, bookId },
      SETTING,
      ids,
    );
  const one = async (bookId: string, id: number): Promise<SopInboxEntry> => {
    const [entry] = await find(bookId, [id]);
    expect(entry).toBeDefined();
    return entry;
  };
  const idsOf = (entries: { id: number }[]) => entries.map((entry) => entry.id);
  const scopeOf = (bookId: string) => ({ workspaceId, bookId });

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST ?? 'postgres',
      port: Number(process.env.DB_PORT ?? '5432'),
      username: process.env.DB_USERNAME ?? 'clemvion',
      password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
      database: process.env.DB_DATABASE ?? 'clemvion_e2e',
      synchronize: false,
    });
    await ds.initialize();
    userId = randomUUID();
    await ds.query(
      `INSERT INTO "user" (id, email, name, password_hash) VALUES ($1, $2, '보강함 편집자', 'x')`,
      [userId, uniqueEmail('inbox-store')],
    );
    workspaceId = await insertWorkspace();
    otherWorkspaceId = await insertWorkspace();
    workflowId = await insertWorkflow(workspaceId);
    otherWorkflowId = await insertWorkflow(otherWorkspaceId);
  }, 60_000);

  afterAll(async () => {
    await ds.destroy();
  });

  describe('항목 조회', () => {
    it('이 절차집의 dry-run 이 아닌 unmatched 만 최신순으로 읽는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const older = await talk.conceptGap('영업시간이 언제예요', at(10), 1);
      const newer = await talk.conceptGap('매장 어디예요', at(11), 2);
      await talk.event('reply', { text: '안내' }, at(11), { turn: 2 });
      await (await conversation(bookId, { dryRun: true })).conceptGap('시험');
      await (await conversation(await insertBook())).conceptGap('다른 절차집');

      const entries = await list(bookId);
      expect(idsOf(entries)).toEqual([newer, older]);
      expect(entries[1]).toEqual({
        id: older,
        kind: 'concept',
        conceptId: null,
        text: '영업시간이 언제예요',
        textState: 'full',
        principalUserId: null,
        principalDropped: false,
        at: at(10),
        bookVersion: 3,
        workflowId,
        executionId: talk.executionId,
        nodeId,
        sessionId: talk.sessionId,
        turnIndex: 1,
        status: 'new',
        dismissReason: null,
        changedBy: null,
        changedAt: null,
        embedded: false,
        result: null,
        lastFailureReason: null,
      });
    });

    it('실행만 찾는 조회도 같은 항목을 고른다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const start = await talk.turnStart('글', at(10));
      const mine = await talk.conceptGap('영업시간이 언제예요');
      const dryRun = await (
        await conversation(bookId, { dryRun: true })
      ).conceptGap('시험');
      const otherBook = await (
        await conversation(await insertBook())
      ).conceptGap('다른 절차집');
      const ids = [start, mine, dryRun, otherBook];

      const refs = await findInboxItemRefs(ds.manager, scopeOf(bookId), ids);
      expect(refs).toEqual([{ id: mine, executionId: talk.executionId }]);
      expect(idsOf(await find(bookId, ids))).toEqual([mine]);
      expect(
        await findInboxItemRefs(
          ds.manager,
          { workspaceId: otherWorkspaceId, bookId },
          ids,
        ),
      ).toEqual([]);
    });

    it('기간은 시작을 넣고 끝을 뺀다. 상한만큼 최신 항목을 읽는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const first = await talk.conceptGap('시작', FROM, 1);
      const middle = await talk.conceptGap('가운데', at(15), 2);
      await talk.conceptGap('끝', TO, 3);
      expect(idsOf(await list(bookId))).toEqual([middle, first]);
      expect(idsOf(await list(bookId, { limit: 1 }))).toEqual([middle]);
    });

    it('다른 워크스페이스의 항목은 목록과 ID 조회 모두에 없다', async () => {
      const bookId = await insertBook(otherWorkspaceId);
      const talk = await conversation(bookId, {
        workspace: otherWorkspaceId,
        workflow: otherWorkflowId,
      });
      const id = await talk.conceptGap('남의 글');
      expect(await list(bookId)).toEqual([]);
      expect(await find(bookId, [id])).toEqual([]);
      expect(idsOf(await list(bookId, {}, otherWorkspaceId))).toEqual([id]);
    });

    it('unmatched 가 아닌 이벤트의 ID 는 찾지 못한다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const start = await talk.turnStart('글', at(10));
      expect(await find(bookId, [start, 9_007_199_254_740_991])).toEqual([]);
    });

    it('원문은 같은 턴의 첫 turn_start 에서 읽는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      await talk.turnStart('앞 턴', at(10), 1);
      await talk.turnStart('처음 시도한 글', at(10, 1), 2);
      await talk.turnStart('다시 실행한 글', at(10, 2), 2);
      const id = await talk.event('unmatched', { kind: 'concept' }, at(10, 3), {
        turn: 2,
      });
      expect((await one(bookId, id)).text).toBe('처음 시도한 글');
    });

    it('기준 개념은 같은 요청 건의 앞선 마지막 case 에서 읽는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      await talk.turnStart('환불이요', at(10));
      const inCase = (caseId: string) => ({ caseId });
      await talk.event('case', { concept: 'refund' }, at(10), inCase('c1'));
      await talk.event('case', { concept: 'exchange' }, at(10), inCase('c2'));
      await talk.event('case', { concept: 'cancel' }, at(10), inCase('c1'));
      const id = await talk.event(
        'unmatched',
        { kind: 'procedure' },
        at(10),
        inCase('c1'),
      );
      await talk.event('case', { concept: 'later' }, at(10), inCase('c1'));
      expect(await one(bookId, id)).toMatchObject({
        kind: 'procedure',
        conceptId: 'cancel',
      });
    });

    it('case 가 없는 절차 공백은 기준 개념이 없고 개념 공백은 case 가 있어도 없다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      await talk.turnStart('글', at(10));
      const orphan = await talk.event(
        'unmatched',
        { kind: 'procedure' },
        at(10),
        { caseId: 'gone' },
      );
      await talk.event('case', { concept: 'refund' }, at(10), { caseId: 'c1' });
      const concept = await talk.event(
        'unmatched',
        { kind: 'concept' },
        at(10),
        { caseId: 'c1' },
      );
      expect((await one(bookId, orphan)).conceptId).toBeNull();
      expect((await one(bookId, concept)).conceptId).toBeNull();
    });

    it('원문 · 기준 개념을 읽을 때도 워크스페이스가 다른 행은 쓰지 않는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const foreign = { workspace: otherWorkspaceId, caseId: 'c1' };
      await talk.event(
        'turn_start',
        { input: { kind: 'message', text: '남의 글' } },
        at(10),
        foreign,
      );
      await talk.event('case', { concept: 'refund' }, at(10), foreign);
      const id = await talk.event('unmatched', { kind: 'procedure' }, at(10), {
        caseId: 'c1',
      });
      expect(await one(bookId, id)).toMatchObject({
        text: null,
        textState: 'missing',
        conceptId: null,
      });
    });

    it('저장할 때 잘리거나 지워진 원문과 고객을 구분한다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const start = async (turn: number, data: Record<string, unknown>) => {
        await talk.event('turn_start', sanitizeSopTraceData(data), at(10), {
          turn,
        });
        return talk.event('unmatched', { kind: 'concept' }, at(10), { turn });
      };
      const pad = (count: number) =>
        Object.fromEntries(
          Array.from({ length: count }, (_, i) => [
            `pad${i}`,
            '가'.repeat(1900),
          ]),
        );
      const cut = await start(1, {
        input: { kind: 'message', text: '가'.repeat(2001) },
        identity: null,
        principal: 'member-1',
      });
      const inputDropped = await start(2, {
        input: { kind: 'message', text: '글', ...pad(12) },
        identity: null,
        principal: 'member-1',
      });
      const principalDropped = await start(3, {
        input: { kind: 'message', text: '글' },
        identity: null,
        principal: pad(12),
      });
      const noStart = await talk.event(
        'unmatched',
        { kind: 'concept' },
        at(10),
        { turn: 4 },
      );

      const entry = await one(bookId, cut);
      expect(entry.textState).toBe('cut');
      expect(entry.text).toMatch(/^가{2000}/);
      expect(entry.principalUserId).toBe('member-1');
      expect(await one(bookId, inputDropped)).toMatchObject({
        text: null,
        textState: 'missing',
        principalUserId: 'member-1',
        principalDropped: false,
      });
      expect(await one(bookId, principalDropped)).toMatchObject({
        text: '글',
        textState: 'full',
        principalUserId: null,
        principalDropped: true,
      });
      expect(await one(bookId, noStart)).toMatchObject({
        text: null,
        textState: 'missing',
        principalDropped: false,
      });
    });
  });

  describe('앞 대화', () => {
    it('항목마다 자기 대화의 앞선 턴만 저장한 순서로 읽는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const turn = async (index: number, text: string) => {
        await talk.turnStart(text, at(10, index), index);
        await talk.event('classify', { text: '쓰지 않음' }, at(10, index), {
          turn: index,
        });
        await talk.event('reply', { text: `${text} 답` }, at(10, index), {
          turn: index,
        });
        await talk.event(
          'turn_end',
          { reason: 'answered', handoff: null },
          at(10, index),
          { turn: index },
        );
      };
      await turn(1, '하나');
      await turn(2, '둘');
      await turn(3, '셋');
      const last = await talk.conceptGap('넷', at(10, 4), 4);
      await talk.event('reply', { text: '넷 답' }, at(10, 4), { turn: 4 });
      // 같은 대화에 다른 워크스페이스의 행이 섞여도 읽지 않는다
      await talk.event('reply', { text: '남의 답' }, at(10, 3), {
        turn: 3,
        workspace: otherWorkspaceId,
      });
      const other = await conversation(bookId);
      await other.turnStart('다른 대화', at(10), 1);
      const second = await other.conceptGap('다른 대화 둘', at(11), 2);
      const first = await (await conversation(bookId)).conceptGap('첫 턴');

      const entries = await find(bookId, [last, second, first]);
      const read = await readInboxHistoryEvents(
        ds.manager,
        workspaceId,
        entries,
        2,
      );
      expect([...read.keys()].sort((a, b) => a - b)).toEqual([last, second]);
      const input = (text: string) => ({ input: { kind: 'message', text } });
      expect(read.get(last)).toEqual([
        { turnIndex: 2, type: 'turn_start', data: input('둘') },
        { turnIndex: 2, type: 'reply', data: { text: '둘 답' } },
        { turnIndex: 2, type: 'turn_end', data: { reason: 'answered' } },
        { turnIndex: 3, type: 'turn_start', data: input('셋') },
        { turnIndex: 3, type: 'reply', data: { text: '셋 답' } },
        { turnIndex: 3, type: 'turn_end', data: { reason: 'answered' } },
      ]);
      expect(read.get(second)).toEqual([
        { turnIndex: 1, type: 'turn_start', data: input('다른 대화') },
      ]);
    });
  });

  describe('노드의 모델 설정', () => {
    it('이 워크스페이스의 SOP 노드만 지금 저장된 설정으로 읽는다', async () => {
      const insertNode = async (
        workflow: string,
        type: string,
        config: Record<string, unknown>,
      ) => {
        const id = randomUUID();
        await ds.query(
          `INSERT INTO node (id, workflow_id, type, category, label, config)
           VALUES ($1, $2, $3, 'ai', $4, $5::jsonb)`,
          [
            id,
            workflow,
            type,
            uniqueName('inbox-node'),
            JSON.stringify(config),
          ],
        );
        return id;
      };
      const llmConfigId = randomUUID();
      const config = { llmConfigId, model: 'chat-a' };
      const sop = await insertNode(workflowId, 'sop_agent', config);
      const plain = await insertNode(workflowId, 'sop_agent', {});
      const otherType = await insertNode(workflowId, 'ai_agent', config);
      const otherWorkspace = await insertNode(
        otherWorkflowId,
        'sop_agent',
        config,
      );

      const models = await readInboxNodeModels(ds.manager, workspaceId, [
        sop,
        plain,
        otherType,
        otherWorkspace,
        randomUUID(),
      ]);
      expect(models).toEqual(
        new Map([
          [sop, { llmConfigId, model: 'chat-a' }],
          [plain, SOP_INBOX_DEFAULT_MODEL],
        ]),
      );
    });
  });

  describe('상태 변경', () => {
    it('처리 기록이 없는 항목은 new 로 보고 바꾼다. 바꾼 사람과 시각이 남는다', async () => {
      const bookId = await insertBook();
      const id = await (await conversation(bookId)).conceptGap('글');
      const entry = await one(bookId, id);
      const changed = await changeInboxStatus(ds, scopeOf(bookId), {
        items: [{ id, executionId: entry.executionId, from: 'new' }],
        status: 'dismissed',
        dismissReason: '광고 문의',
        userId,
      });
      expect(changed).toEqual([id]);
      const after = await one(bookId, id);
      expect(after).toMatchObject({
        status: 'dismissed',
        dismissReason: '광고 문의',
        changedBy: { id: userId, name: '보강함 편집자' },
      });
      expect(after.changedAt).toBeInstanceOf(Date);
      expect(await list(bookId)).toEqual([]);
      expect(idsOf(await list(bookId, { statuses: ['dismissed'] }))).toEqual([
        id,
      ]);
    });

    it('저장된 상태가 from 과 다르면 바꾸지 않는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const a = await talk.conceptGap('가', at(10), 1);
      const b = await talk.conceptGap('나', at(10), 2);
      const executionId = talk.executionId;
      await changeInboxStatus(ds, scopeOf(bookId), {
        items: [{ id: a, executionId, from: 'new' }],
        status: 'dismissed',
        dismissReason: '먼저 적은 사유',
        userId,
      });
      const changed = await changeInboxStatus(ds, scopeOf(bookId), {
        items: [
          { id: a, executionId, from: 'new' },
          { id: b, executionId, from: 'reviewing' },
        ],
        status: 'dismissed',
        dismissReason: '나중 사유',
        userId,
      });
      expect(changed).toEqual([]);
      expect((await one(bookId, a)).dismissReason).toBe('먼저 적은 사유');
      expect((await one(bookId, b)).status).toBe('new');
    });

    it('dismissed 에서 벗어나면 사유를 지운다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const id = await talk.conceptGap('글');
      const item = { id, executionId: talk.executionId };
      await changeInboxStatus(ds, scopeOf(bookId), {
        items: [{ ...item, from: 'new' }],
        status: 'dismissed',
        dismissReason: '사유',
        userId,
      });
      await changeInboxStatus(ds, scopeOf(bookId), {
        items: [{ ...item, from: 'dismissed' }],
        status: 'reviewing',
        dismissReason: null,
        userId,
      });
      expect(await one(bookId, id)).toMatchObject({
        status: 'reviewing',
        dismissReason: null,
      });
    });

    it('동시에 같은 항목을 바꾸면 하나만 바뀐다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const ids: number[] = [];
      for (let turn = 1; turn <= 20; turn += 1) {
        ids.push(await talk.conceptGap(`글 ${turn}`, at(10), turn));
      }
      const attempt = (reason: string, order: number[]) =>
        changeInboxStatus(ds, scopeOf(bookId), {
          items: order.map((id) => ({
            id,
            executionId: talk.executionId,
            from: 'new' as const,
          })),
          status: 'dismissed',
          dismissReason: reason,
          userId,
        });
      const results = await Promise.all([
        attempt('가', ids),
        attempt('나', [...ids].reverse()),
        attempt('다', ids),
      ]);
      expect(results.flat().sort((a, b) => a - b)).toEqual(ids);
    });

    it('그 사이 실행이 지워졌으면 그 항목만 빠진다', async () => {
      const bookId = await insertBook();
      const gone = await conversation(bookId);
      const goneId = await gone.conceptGap('지워질 글');
      const kept = await conversation(bookId);
      const keptId = await kept.conceptGap('남을 글');
      await ds.query('DELETE FROM execution WHERE id = $1', [gone.executionId]);
      const changed = await changeInboxStatus(ds, scopeOf(bookId), {
        items: [
          { id: goneId, executionId: gone.executionId, from: 'new' },
          { id: keptId, executionId: kept.executionId, from: 'new' },
        ],
        status: 'reviewing',
        dismissReason: null,
        userId,
      });
      expect(changed).toEqual([keptId]);
    });
  });

  describe('임베딩', () => {
    it('설정과 모델이 같을 때만 임베딩이 있는 항목으로 본다. 다시 저장하면 덮어쓴다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const id = await talk.conceptGap('글');
      const item = { id, executionId: talk.executionId };
      const stale = { ...SETTING, model: 'embed-old' };
      expect(
        await saveInboxEmbeddings(ds, scopeOf(bookId), stale, [
          { ...item, vector: [1, 0] },
        ]),
      ).toBe(1);
      expect((await one(bookId, id)).embedded).toBe(false);
      await saveInboxEmbeddings(ds, scopeOf(bookId), SETTING, [
        { ...item, vector: [0.5, 0.25, 1] },
      ]);
      expect(await one(bookId, id)).toMatchObject({
        embedded: true,
        status: 'new',
      });
    });

    it('길이가 다른 벡터와 0 벡터가 섞여도 같은 길이끼리만 견준다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const vectors = [
        [1, 0, 0],
        [0.9, 0.1, 0],
        [0, 1, 0],
        [1, 0],
        [1, 0.1],
        [0, 0, 0],
        [0, 0],
        [1, 0, 0],
      ];
      const ids: number[] = [];
      for (const [index] of vectors.entries()) {
        ids.push(await talk.conceptGap(`글 ${index}`, at(10), index + 1));
      }
      await saveInboxEmbeddings(
        ds,
        scopeOf(bookId),
        SETTING,
        vectors.map((vector, index) => ({
          id: ids[index],
          executionId: talk.executionId,
          vector,
        })),
      );
      // 마지막 항목은 다른 묶음 후보라 첫 항목과 같은 벡터여도 견주지 않는다
      const pairs = await findSimilarInboxPairs(
        ds.manager,
        SETTING,
        { ids, buckets: vectors.map((_, i) => (i === 7 ? 1 : 0)) },
        0.75,
      );
      const found = pairs
        .map((pair) => [ids.indexOf(pair.a), ids.indexOf(pair.b)])
        .sort((x, y) => x[0] - y[0]);
      expect(found).toEqual([
        [0, 1],
        [3, 4],
      ]);
      for (const pair of pairs) {
        expect(pair.similarity).toBeGreaterThan(0.99);
        expect(pair.similarity).toBeLessThan(1);
      }
    });

    it('다른 설정이나 모델로 만든 벡터는 견주지 않는다', async () => {
      const bookId = await insertBook();
      const talk = await conversation(bookId);
      const a = await talk.conceptGap('가', at(10), 1);
      const b = await talk.conceptGap('나', at(10), 2);
      const executionId = talk.executionId;
      await saveInboxEmbeddings(ds, scopeOf(bookId), SETTING, [
        { id: a, executionId, vector: [1, 0] },
      ]);
      await saveInboxEmbeddings(
        ds,
        scopeOf(bookId),
        { ...SETTING, configId: randomUUID() },
        [{ id: b, executionId, vector: [1, 0] }],
      );
      expect(
        await findSimilarInboxPairs(
          ds.manager,
          SETTING,
          { ids: [a, b], buckets: [0, 0] },
          0.75,
        ),
      ).toEqual([]);
    });
  });

  describe('다시 분류의 점유와 저장', () => {
    async function openItem(status: 'new' | 'reviewing' | 'dismissed' = 'new') {
      const bookId = await insertBook();
      await insertVersion(bookId, 4);
      const talk = await conversation(bookId);
      const id = await talk.conceptGap('글');
      const item = { id, executionId: talk.executionId };
      if (status !== 'new') {
        await changeInboxStatus(ds, scopeOf(bookId), {
          items: [{ ...item, from: 'new' }],
          status,
          dismissReason: status === 'dismissed' ? '사유' : null,
          userId,
        });
      }
      return { bookId, id, item, talk };
    }
    const found = {
      outcome: 'procedure_found' as const,
      reason: null,
      conceptId: 'refund',
      procedureId: 'refund.request',
    };
    const conceptOnly = {
      outcome: 'concept_only' as const,
      reason: null,
      conceptId: 'exchange',
      procedureId: null,
    };
    const timedOut = {
      outcome: 'failed' as const,
      reason: 'time_limit' as const,
      conceptId: null,
      procedureId: null,
    };
    /** 점유하고 결과를 저장한다. 앞 저장이 점유를 풀지 않았으면 점유에서 실패한다. */
    async function leaseAndSave(
      bookId: string,
      item: { id: number; executionId: string },
      classification: SopInboxClassification,
      version = 4,
    ) {
      const token = randomUUID();
      const [lease] = await leaseInboxItems(ds, scopeOf(bookId), [item], token);
      expect(lease.state).toBe('leased');
      return saveInboxResult(ds.manager, scopeOf(bookId), {
        id: item.id,
        leaseToken: token,
        version,
        userId,
        classification,
      });
    }

    it('점유한 요청만 저장하고 저장하면 점유가 풀린다', async () => {
      const { bookId, id, item } = await openItem();
      const token = randomUUID();
      expect(await leaseInboxItems(ds, scopeOf(bookId), [item], token)).toEqual(
        [{ id, state: 'leased', status: 'new' }],
      );
      // 다른 요청은 점유하지 못하고 저장하지도 못한다
      const other = randomUUID();
      expect(await leaseInboxItems(ds, scopeOf(bookId), [item], other)).toEqual(
        [{ id, state: 'in_progress', status: 'new' }],
      );
      const save = (leaseToken: string) =>
        saveInboxResult(ds.manager, scopeOf(bookId), {
          id,
          leaseToken,
          version: 4,
          userId,
          classification: found,
        });
      expect(await save(other)).toBeNull();
      expect((await one(bookId, id)).result).toBeNull();
      expect(await save(token)).toBe('resolved');
      expect(await one(bookId, id)).toMatchObject({
        status: 'resolved',
        changedBy: { id: userId, name: '보강함 편집자' },
        result: {
          outcome: 'procedure_found',
          version: 4,
          conceptId: 'refund',
          procedureId: 'refund.request',
        },
        lastFailureReason: null,
      });
      expect(await save(token)).toBeNull();
    });

    it('동시에 점유하면 항목마다 한 요청만 얻는다', async () => {
      const { bookId, id, item } = await openItem();
      const states = await Promise.all(
        Array.from({ length: 6 }, () =>
          leaseInboxItems(ds, scopeOf(bookId), [item], randomUUID()),
        ),
      );
      expect(states.flat().filter((entry) => entry.state === 'leased')).toEqual(
        [{ id, state: 'leased', status: 'new' }],
      );
    });

    it('만료된 점유는 다른 요청이 가져가고 앞 요청의 결과는 저장되지 않는다', async () => {
      const { bookId, id, item } = await openItem();
      const first = randomUUID();
      const second = randomUUID();
      await leaseInboxItems(ds, scopeOf(bookId), [item], first);
      await ds.query(
        `UPDATE sop_inbox_item SET lease_until = now() - interval '1 second' WHERE trace_event_id = $1`,
        [id],
      );
      expect(
        await leaseInboxItems(ds, scopeOf(bookId), [item], second),
      ).toEqual([{ id, state: 'leased', status: 'new' }]);
      expect(
        await saveInboxResult(ds.manager, scopeOf(bookId), {
          id,
          leaseToken: first,
          version: 4,
          userId,
          classification: found,
        }),
      ).toBeNull();
    });

    it('열린 항목이 아니면 점유하지 않는다', async () => {
      const { bookId, id, item } = await openItem('dismissed');
      expect(
        await leaseInboxItems(ds, scopeOf(bookId), [item], randomUUID()),
      ).toEqual([{ id, state: 'not_open', status: 'dismissed' }]);
    });

    it('그 사이 실행이 지워진 항목은 점유하지 않는다', async () => {
      const { bookId, id, item } = await openItem();
      await ds.query(`DELETE FROM execution WHERE id = $1`, [item.executionId]);
      expect(
        await leaseInboxItems(ds, scopeOf(bookId), [item], randomUUID()),
      ).toEqual([{ id, state: 'gone', status: null }]);
    });

    it('판정하는 동안 제외했으면 결과만 저장한다', async () => {
      const { bookId, id, item } = await openItem('reviewing');
      const token = randomUUID();
      await leaseInboxItems(ds, scopeOf(bookId), [item], token);
      await changeInboxStatus(ds, scopeOf(bookId), {
        items: [{ ...item, from: 'reviewing' }],
        status: 'dismissed',
        dismissReason: '그 사이 제외',
        userId,
      });
      const before = await one(bookId, id);
      expect(
        await saveInboxResult(ds.manager, scopeOf(bookId), {
          id,
          leaseToken: token,
          version: 4,
          userId,
          classification: found,
        }),
      ).toBe('dismissed');
      expect(await one(bookId, id)).toMatchObject({
        status: 'dismissed',
        dismissReason: '그 사이 제외',
        changedAt: before.changedAt,
        result: { outcome: 'procedure_found' },
      });
    });

    it('저장이 진행 중인 제외를 기다렸다면 제외된 상태를 보고 결과만 저장한다', async () => {
      const { bookId, id, item } = await openItem('reviewing');
      const token = randomUUID();
      await leaseInboxItems(ds, scopeOf(bookId), [item], token);
      const runner = ds.createQueryRunner();
      await runner.startTransaction();
      let saved: Promise<string | null>;
      try {
        await runner.query(
          `UPDATE sop_inbox_item SET status = 'dismissed', dismiss_reason = '진행 중인 제외' WHERE trace_event_id = $1`,
          [id],
        );
        saved = saveInboxResult(ds.manager, scopeOf(bookId), {
          id,
          leaseToken: token,
          version: 4,
          userId,
          classification: found,
        });
        // 저장이 행 잠금을 기다리기 시작할 때까지 기다린다
        for (let tries = 0; ; tries += 1) {
          const rows = await ds.query<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%sop_inbox_item%'`,
          );
          if (rows[0].n > 0) break;
          if (tries > 100) throw new Error('저장이 잠금을 기다리지 않는다');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await runner.commitTransaction();
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
      expect(await saved).toBe('dismissed');
      expect(await one(bookId, id)).toMatchObject({
        status: 'dismissed',
        dismissReason: '진행 중인 제외',
        result: { outcome: 'procedure_found' },
      });
    });

    it('판정하는 동안 새 버전이 승인됐으면 결과만 저장한다', async () => {
      const { bookId, id, item } = await openItem();
      const token = randomUUID();
      await leaseInboxItems(ds, scopeOf(bookId), [item], token);
      await insertVersion(bookId, 5);
      expect(
        await saveInboxResult(ds.manager, scopeOf(bookId), {
          id,
          leaseToken: token,
          version: 4,
          userId,
          classification: found,
        }),
      ).toBe('new');
      expect(await one(bookId, id)).toMatchObject({
        status: 'new',
        changedBy: null,
        result: { outcome: 'procedure_found', version: 4 },
      });
    });

    it('concept_only 는 상태를 두고 찾은 개념의 절차 공백으로 읽힌다', async () => {
      const { bookId, id, item } = await openItem('reviewing');
      expect(await leaseAndSave(bookId, item, conceptOnly)).toBe('reviewing');
      expect(await one(bookId, id)).toMatchObject({
        kind: 'procedure',
        conceptId: 'exchange',
        status: 'reviewing',
      });
    });

    it('판정한 뒤 다시 분류가 실패하면 판정과 상태를 두고 이유만 남긴다. 다시 판정하면 이유를 비운다 (REQ-SOPINBOX-010)', async () => {
      const { bookId, id, item } = await openItem('reviewing');
      await leaseAndSave(bookId, item, conceptOnly);
      const judged = await one(bookId, id);
      expect(judged.lastFailureReason).toBeNull();

      await insertVersion(bookId, 5);
      expect(await leaseAndSave(bookId, item, timedOut, 5)).toBe('reviewing');
      // 결과의 버전 · 시각과 묶음을 정하는 종류 · 기준 개념까지 그대로다
      expect(await one(bookId, id)).toEqual({
        ...judged,
        lastFailureReason: 'time_limit',
      });

      await leaseAndSave(
        bookId,
        item,
        { ...conceptOnly, outcome: 'none', conceptId: null },
        5,
      );
      expect(await one(bookId, id)).toMatchObject({
        kind: 'concept',
        conceptId: null,
        result: { outcome: 'none', version: 5, conceptId: null },
        lastFailureReason: null,
      });
    });

    it('해결을 되돌린 항목의 다시 분류가 실패해도 앞서 찾은 절차가 남는다', async () => {
      const { bookId, id, item } = await openItem();
      expect(await leaseAndSave(bookId, item, found)).toBe('resolved');
      await changeInboxStatus(ds, scopeOf(bookId), {
        items: [{ ...item, from: 'resolved' }],
        status: 'reviewing',
        dismissReason: null,
        userId,
      });
      const reopened = await one(bookId, id);
      expect(await leaseAndSave(bookId, item, timedOut)).toBe('reviewing');
      expect(await one(bookId, id)).toEqual({
        ...reopened,
        lastFailureReason: 'time_limit',
      });
    });

    it('판정한 적 없는 항목이 실패하면 결과 없이 이유만 읽는다', async () => {
      const { bookId, id, item } = await openItem();
      expect(await leaseAndSave(bookId, item, timedOut)).toBe('new');
      expect(await one(bookId, id)).toMatchObject({
        kind: 'concept',
        status: 'new',
        result: null,
        lastFailureReason: 'time_limit',
      });
    });

    it('점유를 잃은 요청은 실패한 이유도 저장하지 못한다', async () => {
      const { bookId, id, item } = await openItem();
      await leaseInboxItems(ds, scopeOf(bookId), [item], randomUUID());
      expect(
        await saveInboxResult(ds.manager, scopeOf(bookId), {
          id,
          leaseToken: randomUUID(),
          version: 4,
          userId,
          classification: timedOut,
        }),
      ).toBeNull();
      expect((await one(bookId, id)).lastFailureReason).toBeNull();
    });

    it('결과에 failed 가 적힌 옛 행은 결과 없이 이유만 읽는다. 다시 판정하면 결과가 생긴다', async () => {
      const { bookId, id, item } = await openItem('reviewing');
      await ds.query(
        `UPDATE sop_inbox_item
         SET result = 'failed', result_reason = 'provider_error', result_version = 4, result_at = now()
         WHERE trace_event_id = $1`,
        [id],
      );
      expect(await one(bookId, id)).toMatchObject({
        kind: 'concept',
        conceptId: null,
        result: null,
        lastFailureReason: 'provider_error',
      });
      await leaseAndSave(bookId, item, conceptOnly);
      expect(await one(bookId, id)).toMatchObject({
        kind: 'procedure',
        result: { outcome: 'concept_only', version: 4 },
        lastFailureReason: null,
      });
    });

    it('남은 점유를 한 번에 푼다. 다른 요청의 점유는 그대로 둔다', async () => {
      const { bookId, id, item, talk } = await openItem();
      const scope = scopeOf(bookId);
      const itemOf = (itemId: number) => ({
        id: itemId,
        executionId: talk.executionId,
      });
      const second = await talk.conceptGap('둘째 글');
      const other = await talk.conceptGap('다른 요청의 글');
      const token = randomUUID();
      await leaseInboxItems(ds, scope, [item, itemOf(second)], token);
      await leaseInboxItems(ds, scope, [itemOf(other)], randomUUID());
      // 다른 요청이 가져간 항목의 ID 도 함께 넘긴다. 점유 토큰이 다르면 풀지 않는다
      await releaseInboxLeases(ds.manager, scope, [id, second, other], token);
      expect(
        await leaseInboxItems(
          ds,
          scope,
          [item, itemOf(second), itemOf(other)],
          randomUUID(),
        ),
      ).toEqual([
        { id, state: 'leased', status: 'new' },
        { id: second, state: 'leased', status: 'new' },
        { id: other, state: 'in_progress', status: 'new' },
      ]);
    });
  });

  describe('삭제', () => {
    it('실행이나 절차집을 지우면 처리 기록도 지워진다', async () => {
      const count = async (id: number) => {
        const rows = await ds.query<{ n: number }[]>(
          'SELECT count(*)::int AS n FROM sop_inbox_item WHERE trace_event_id = $1',
          [id],
        );
        return rows[0].n;
      };
      const review = async (bookId: string) => {
        const talk = await conversation(bookId);
        const id = await talk.conceptGap('글');
        await changeInboxStatus(ds, scopeOf(bookId), {
          items: [{ id, executionId: talk.executionId, from: 'new' }],
          status: 'reviewing',
          dismissReason: null,
          userId,
        });
        expect(await count(id)).toBe(1);
        return { id, executionId: talk.executionId };
      };
      const bookId = await insertBook();
      const byExecution = await review(bookId);
      const byBook = await review(bookId);
      await ds.query('DELETE FROM execution WHERE id = $1', [
        byExecution.executionId,
      ]);
      expect(await count(byExecution.id)).toBe(0);
      expect(await count(byBook.id)).toBe(1);
      await ds.query('DELETE FROM procedure_book WHERE id = $1', [bookId]);
      expect(await count(byBook.id)).toBe(0);
    });
  });
});
