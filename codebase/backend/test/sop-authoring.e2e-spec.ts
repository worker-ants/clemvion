import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import Redis from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';

import { buildPdf } from '../src/modules/knowledge-base/parsers/__test-utils__/build-pdf';
import {
  SopAuthoringRunDto,
  SopAuthoringRunListDto,
} from '../src/modules/sop/authoring/dto/responses/sop-authoring-run-response.dto';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import {
  createTeamWorkspace,
  inviteAndAccept,
  registerAndLogin,
} from './helpers/auth';
import { raceUnderHeldLock } from './helpers/concurrency';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { createBook, createStubLlm } from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: 문서에서 초안 제안 만들기(NERV Task CLE-T-061X9H, 스펙 CLE-SOP-AUTHOR).
 *
 * 실제 큐 · 워커 · Redis · Postgres 로 문서를 넣어 제안을 받고, 고른 항목을 초안에 저장해 승인 검증까지 가는 흐름과 권한,
 * 원문이 남지 않는 것을 본다. 상태 전이 · 보관 · 시한의 SQL 은 `sop-authoring-store.e2e-spec.ts` 가 본다.
 *
 * e2e 의 LLM 스텁은 받은 글의 앞 200자를 되돌려준다. 작성 실행은 문서를 사용자 메시지 맨 앞에 놓으므로 문서 첫머리에
 * 답 모양의 JSON 을 적으면 그대로 모델의 답이 된다. 후보 뽑기와 칸 채우기가 같은 JSON 을 받는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const RUN_TIMEOUT_MS = 30_000;
/** 스텁이 되돌려주는 200자에서 문서 앞에 붙는 `<document>` 줄을 뺀 길이 */
const ANSWER_CHARS = 200 - '<document>\n'.length;

const SENTENCE = '환불은 7일 안에 접수한다.';
/** 어떤 항목도 인용하지 않는 문장. 원문이 어디에도 남지 않는지 이 문장으로 본다. */
const UNCITED = `인용하지 않은 내부 규정 문장 ${uniqueName('uncited')} 입니다.`;

/** `answer` 를 모델의 답으로 되돌려 받는 문서. 답에 적은 인용문이 본문에서만 찾아지게 공백 하나를 이스케이프로 적는다. */
function documentOf(answer: object): string {
  const json = JSON.stringify(answer).replaceAll(
    SENTENCE,
    SENTENCE.replace(' 접수', '\\u0020접수'),
  );
  if (json.length > ANSWER_CHARS) {
    throw new Error(`답이 ${json.length}자라 스텁이 자른다`);
  }
  return `${json}\n\n${SENTENCE} ${UNCITED}`;
}

/** 쓰기 도구를 연결한 절차 하나. 답에 자동화 수준을 적어도 읽지 않는다. */
const REFUND = {
  candidates: [{ kind: 'procedure', name: '환불 접수', quotes: [SENTENCE] }],
  idName: 'refund',
  semanticCondition: '환불 요청',
  toolId: 'refund.create',
  automation: 'auto',
};

const BOOK = {
  formatVersion: 1,
  ontology: { classes: [], instances: [], relations: [], edges: [] },
  procedures: [],
  tools: [
    {
      id: 'refund.create',
      type: 'create',
      access: 'public',
      description: '환불을 접수한다',
      input: {},
      output: { receiptNo: { kind: 'string' } },
      binding: {
        service: 'http',
        method: 'POST',
        path: '/refunds',
        params: { body: { channel: 'sop' } },
        output: { receiptNo: 'id' },
        responseExample: { id: 'R-1' },
      },
    },
  ],
  guides: [],
};

interface Item {
  key: string;
  kind: string;
  definition: Record<string, unknown>;
  evidence: { text: string; section: string | null; page: number | null }[];
  problems: { code: string; params: Record<string, unknown> }[];
}
interface Run {
  id: string;
  status: string;
  failureReason: string | null;
  cancelRequested: boolean;
  draftRevision: number | null;
  inputTokens: number;
  itemCount: number | null;
  finishedAt: string | null;
  proposal: { items: Item[]; unreadParts: unknown[] } | null;
  [key: string]: unknown;
}

describe('작성 실행 API (e2e)', () => {
  let db: Client;
  let redis: Redis;
  let editor: WorkspaceApi;
  let viewer: WorkspaceApi;
  let outsider: WorkspaceApi;
  /** 다른 워크스페이스 사용자가 이 워크스페이스를 헤더에 적어 부른다 */
  let trespasser: WorkspaceApi;
  let editorId: string;
  let workspaceId: string;
  let modelConfigId: string;
  let otherModelConfigId: string;

  const urlOf = (book: string, rest = '') =>
    `/api/procedure-books/${book}/authoring-runs${rest}`;
  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();
  const dataOf = <T>(res: request.Response, status: number): T => {
    expect(answerOf(res)).toBe(String(status));
    return res.body.data as T;
  };

  const newBook = () => createBook(editor, 'authoring-book');
  async function saveDraft(book: string, definition: object): Promise<number> {
    const read = dataOf<{ draft: { revision: number } }>(
      await editor.get(`/api/procedure-books/${book}`),
      200,
    );
    const saved = await editor.patch(`/api/procedure-books/${book}`, {
      definition,
      expectedRevision: read.draft.revision,
    });
    return dataOf<{ draft: { revision: number } }>(saved, 200).draft.revision;
  }

  const sendText = (
    book: string,
    text: string,
    api = editor,
    model = modelConfigId,
  ) => api.form(urlOf(book)).field({ text, modelConfigId: model });
  const sendFile = (book: string, data: Buffer, filename: string) =>
    editor
      .form(urlOf(book))
      .field('modelConfigId', modelConfigId)
      .attach('file', data, { filename });

  async function waitForEnd(book: string, runId: string): Promise<Run> {
    const until = Date.now() + RUN_TIMEOUT_MS;
    for (;;) {
      const run = dataOf<Run>(await editor.get(urlOf(book, `/${runId}`)), 200);
      if (run.finishedAt !== null) return run;
      if (Date.now() > until) {
        throw new Error(`run ${runId} did not finish: ${JSON.stringify(run)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  /** 문서를 넣고 끝날 때까지 기다린다. */
  async function propose(book: string, text: string): Promise<Run> {
    const started = dataOf<Run>(await sendText(book, text), 202);
    return waitForEnd(book, started.id);
  }

  /** 워커 없이 상태만 둔 작성 실행. `ageSeconds` 만큼 전에 만들었고 그때 마지막 진행 신호를 남겼다. */
  async function insertRun(
    book: string,
    status: 'queued' | 'running',
    ageSeconds = 0,
  ): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO sop_authoring_run
         (workspace_id, procedure_book_id, source_kind, source_chars, status, model_config_id, model,
          requested_by, created_at, started_at, heartbeat_at)
       SELECT $1, $2, 'text', 10, $3::text, $4, 'stub-model', $5, at,
              CASE WHEN $3::text = 'running' THEN at END, CASE WHEN $3::text = 'running' THEN at END
         FROM (SELECT now() - make_interval(secs => $6) AS at) t
       RETURNING id`,
      [workspaceId, book, status, modelConfigId, editorId, ageSeconds],
    );
    return rows[0].id;
  }
  const countRuns = async (book: string) =>
    (
      await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM sop_authoring_run WHERE procedure_book_id = $1',
        [book],
      )
    ).rows[0].n;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    redis = new Redis({
      host: process.env.REDIS_HOST ?? 'redis',
      port: Number(process.env.REDIS_PORT ?? '6379'),
      ...(process.env.REDIS_PASSWORD
        ? { password: process.env.REDIS_PASSWORD }
        : {}),
    });
    const o = await registerAndLogin(BASE_URL, uniqueEmail('auth-owner'), db);
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('AUTHORING'),
    );
    const owner = createWorkspaceApi(BASE_URL, o.accessToken, workspaceId);
    const member = async (role: 'editor' | 'viewer') =>
      inviteAndAccept(
        BASE_URL,
        o.accessToken,
        workspaceId,
        uniqueEmail(`auth-${role}`),
        role,
        db,
      );
    const e = await member('editor');
    editorId = e.userId;
    editor = createWorkspaceApi(BASE_URL, e.accessToken, workspaceId);
    const v = await member('viewer');
    viewer = createWorkspaceApi(BASE_URL, v.accessToken, workspaceId);
    const x = await registerAndLogin(BASE_URL, uniqueEmail('auth-other'), db);
    const otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      x.accessToken,
      uniqueName('AUTHORINGOTHER'),
    );
    outsider = createWorkspaceApi(BASE_URL, x.accessToken, otherWorkspaceId);
    trespasser = createWorkspaceApi(BASE_URL, x.accessToken, workspaceId);

    modelConfigId = await createStubLlm(owner, 'authoring-llm');
    otherModelConfigId = await createStubLlm(outsider, 'authoring-other-llm');
  }, 120_000);

  afterAll(async () => {
    redis?.disconnect();
    if (db) await db.end();
  });

  it('문서로 받은 제안을 초안에 더해 저장하면 승인 검증을 통과한다. 원문은 어디에도 남지 않는다', async () => {
    const book = await newBook();
    const revision = await saveDraft(book, BOOK);
    const text = documentOf(REFUND);

    const started = dataOf<Run>(await sendText(book, text), 202);
    const contract = await contractForDto(SopAuthoringRunDto);
    assertMatchesContract(started, contract);
    expect(started).toMatchObject({
      sourceKind: 'text',
      sourceName: null,
      sourceChars: text.length,
      modelConfigId,
      model: 'stub-model',
    });

    const finished = await waitForEnd(book, started.id);
    assertMatchesContract(finished, contract);
    expect(finished).toMatchObject({
      status: 'completed',
      failureReason: null,
      draftRevision: revision,
      phase: 'assembling',
      itemCount: 1,
    });
    // 후보 뽑기 한 번과 칸 채우기 한 번. 스텁은 부를 때마다 입력 토큰 1을 쓴다
    expect(finished.inputTokens).toBe(2);
    const [item] = finished.proposal!.items;
    expect(item).toMatchObject({
      kind: 'procedure',
      definition: {
        id: 'refund',
        label: '환불 접수',
        // 문서가 auto 라고 적어도 쓰기 도구를 연결한 절차는 가장 엄격한 수준이다
        automation: 'approve',
        action: { toolId: 'refund.create', type: 'create' },
      },
      evidence: [{ text: SENTENCE, section: null, page: null }],
      problems: [],
    });

    const list = dataOf<{ items: Run[] }>(await editor.get(urlOf(book)), 200);
    assertMatchesContract(list, await contractForDto(SopAuthoringRunListDto));
    expect(list.items).toEqual([
      expect.objectContaining({ id: started.id, itemCount: 1 }),
    ]);

    // 화면이 하는 것처럼 고른 항목을 편집 중인 정의에 더해 저장한다. 작성 실행은 초안을 바꾸지 않았다
    const merged = { ...BOOK, procedures: [item.definition] };
    expect(await saveDraft(book, merged)).toBe(revision + 1);
    const check = await editor.post(`/api/procedure-books/${book}/check`);
    expect(dataOf(check, 200)).toMatchObject({ ok: true, errorCount: 0 });

    const stored = await db.query<{ found: number }>(
      `SELECT (SELECT count(*) FROM sop_authoring_run r WHERE r::text LIKE $1)
            + (SELECT count(*) FROM llm_usage_log l WHERE l::text LIKE $1)
            + (SELECT count(*) FROM audit_log a WHERE a::text LIKE $1) AS found`,
      [`%${UNCITED}%`],
    );
    expect(Number(stored.rows[0].found)).toBe(0);
    expect(await redis.exists(`sop:authoring-source:${started.id}`)).toBe(0);
    const usage = await db.query<Record<string, unknown>>(
      `SELECT DISTINCT workflow_id, execution_id, node_execution_id FROM llm_usage_log WHERE workspace_id = $1`,
      [workspaceId],
    );
    expect(usage.rows).toEqual([
      { workflow_id: null, execution_id: null, node_execution_id: null },
    ]);
  }, 60_000);

  it('문서에 없는 수와 원문에 없는 근거는 고를 수 없는 이유로 남는다', async () => {
    const book = await newBook();
    const numbers = await propose(
      book,
      documentOf({
        candidates: [
          { kind: 'procedure', name: '14일 환불', quotes: [SENTENCE] },
        ],
        idName: 'refund',
        semanticCondition: '환불 요청',
      }),
    );
    expect(numbers.proposal!.items.map(({ problems }) => problems)).toEqual([
      [
        {
          code: 'SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE',
          params: { numbers: ['14일'] },
        },
      ],
    ]);

    const evidence = await propose(
      book,
      documentOf({
        candidates: [
          {
            kind: 'procedure',
            name: '교환 접수',
            // 답을 적은 줄에서는 줄바꿈이 이스케이프라 이 문장은 원문 어디에도 없다
            quotes: ['교환은\n언제나 된다.'],
          },
        ],
      }),
    );
    expect(evidence.proposal!.items).toEqual([
      expect.objectContaining({
        evidence: [],
        problems: [{ code: 'SOP_AUTHORING_EVIDENCE_NOT_FOUND', params: {} }],
      }),
    ]);
  }, 60_000);

  it('PDF 를 읽어 쪽 번호를 근거에 싣고 파일 이름을 남긴다', async () => {
    const book = await newBook();
    const [answer, body] = documentOf({
      candidates: [{ kind: 'guide', name: '환불 기한', quotes: [SENTENCE] }],
    }).split('\n\n');
    // 쪽의 너비를 넘은 글은 뽑히지 않는다. 답이 한 줄에 들어가게 글자를 줄인다
    const pdf = buildPdf([
      [
        { text: answer, size: 4 },
        { text: body, y: 600 },
      ],
    ]);
    const started = dataOf<Run>(
      await sendFile(book, pdf, '환불 규정.pdf'),
      202,
    );
    expect(started).toMatchObject({
      sourceKind: 'pdf',
      sourceName: '환불 규정.pdf',
    });
    const finished = await waitForEnd(book, started.id);
    expect(finished).toMatchObject({ status: 'completed', itemCount: 1 });
    expect(finished.proposal!.items[0]).toMatchObject({
      kind: 'guide',
      problems: [],
    });
    expect(finished.proposal!.items[0].evidence[0].page).toBe(1);
  }, 60_000);

  it('모델이 형식에 맞는 답을 하지 않으면 model_error 로 끝난다', async () => {
    const book = await newBook();
    expect(await propose(book, SENTENCE)).toMatchObject({
      status: 'failed',
      failureReason: 'model_error',
      itemCount: null,
      proposal: null,
    });
  }, 60_000);

  it('동시에 온 요청 둘 가운데 하나만 받고 나머지는 409 다', async () => {
    const book = await newBook();
    const locker = createDbClient();
    await locker.connect();
    try {
      const results = await raceUnderHeldLock(
        locker,
        {
          sql: 'SELECT id FROM procedure_book WHERE id = $1 FOR UPDATE',
          params: [book],
        },
        [
          async () => sendText(book, documentOf(REFUND)),
          async () => sendText(book, documentOf(REFUND)),
        ],
      );
      expect(results.map(answerOf).sort()).toEqual([
        '202',
        '409 SOP_AUTHORING_RUN_IN_PROGRESS',
      ]);
      const accepted = results.find((res) => res.status === 202)!;
      const refused = results.find((res) => res.status === 409)!;
      expect(refused.body.error.details).toEqual({
        runId: accepted.body.data.id,
      });
      expect(await countRuns(book)).toBe(1);
      await waitForEnd(book, accepted.body.data.id as string);
    } finally {
      await locker.end();
    }
  }, 60_000);

  it('시작 전이면 바로 취소하고 도는 중이면 취소를 요청한다. 끝난 것은 그대로다', async () => {
    const book = await newBook();
    const cancel = async (runId: string) =>
      dataOf<Run>(await editor.post(urlOf(book, `/${runId}/cancel`)), 200);
    const waiting = await insertRun(book, 'queued');
    expect(await cancel(waiting)).toMatchObject({
      status: 'cancelled',
      cancelRequested: true,
    });
    const running = await insertRun(book, 'running');
    expect(await cancel(running)).toMatchObject({
      status: 'running',
      cancelRequested: true,
      finishedAt: null,
    });
    await db.query('DELETE FROM sop_authoring_run WHERE id = $1', [running]);
    const finished = await propose(book, documentOf(REFUND));
    expect(await cancel(finished.id)).toEqual(finished);
  }, 60_000);

  it('진행 신호가 끊긴 작성 실행은 조회할 때 닫히고 새 요청을 막지 않는다', async () => {
    const book = await newBook();
    const interrupted = { status: 'failed', failureReason: 'interrupted' };
    const lost = await insertRun(book, 'running', 7_200);
    expect(
      dataOf(await editor.get(urlOf(book, `/${lost}`)), 200),
    ).toMatchObject(interrupted);

    const stuck = await insertRun(book, 'queued', 3_600);
    const list = dataOf<{ items: Run[] }>(await editor.get(urlOf(book)), 200);
    expect(list.items[0]).toMatchObject({ id: stuck, ...interrupted });

    await insertRun(book, 'running', 120);
    expect(await propose(book, documentOf(REFUND))).toMatchObject({
      status: 'completed',
    });
  }, 60_000);

  it('편집자 미만은 403, 다른 워크스페이스의 절차집 · 작성 실행 · 모델 설정은 404 다', async () => {
    const book = await newBook();
    const other = await newBook();
    const run = await insertRun(book, 'queued');
    const callsOf = (api: WorkspaceApi, target = book) => [
      sendText(target, SENTENCE, api),
      api.get(urlOf(target)),
      api.get(urlOf(target, `/${run}`)),
      api.post(urlOf(target, `/${run}/cancel`)),
    ];
    const answers = async (calls: PromiseLike<request.Response>[]) =>
      (await Promise.all(calls)).map(answerOf);
    const all = (answer: string) => Array<string>(4).fill(answer);

    expect(await answers(callsOf(viewer))).toEqual(all('403 EDITOR_REQUIRED'));
    expect(await answers(callsOf(trespasser))).toEqual(all('403 NOT_A_MEMBER'));
    expect(await answers(callsOf(outsider))).toEqual(
      all('404 RESOURCE_NOT_FOUND'),
    );
    // 같은 워크스페이스라도 다른 절차집으로는 읽거나 취소하지 못한다
    expect((await answers(callsOf(editor, other))).slice(2)).toEqual([
      '404 RESOURCE_NOT_FOUND',
      '404 RESOURCE_NOT_FOUND',
    ]);
    expect(
      answerOf(await sendText(other, SENTENCE, editor, otherModelConfigId)),
    ).toBe('404 MODEL_CONFIG_NOT_FOUND');
    const { rows } = await db.query(
      'SELECT status, cancel_requested_at FROM sop_authoring_run WHERE id = $1',
      [run],
    );
    expect(rows).toEqual([{ status: 'queued', cancel_requested_at: null }]);
  }, 60_000);

  it('받을 수 없는 입력은 이유와 상한을 알리고 아무것도 만들지 않는다', async () => {
    const book = await newBook();
    const pdf = Buffer.from('%PDF-1.4\n깨진 파일');
    const refused = [
      [
        await editor.form(urlOf(book)).field({ modelConfigId }),
        '400 VALIDATION_ERROR',
      ],
      [
        await sendFile(book, Buffer.from(SENTENCE), 'a.txt').field(
          'text',
          SENTENCE,
        ),
        '400 VALIDATION_ERROR',
      ],
      [
        await sendFile(book, Buffer.from(SENTENCE), 'a.docx'),
        '400 INVALID_FILE_TYPE',
      ],
      [
        await sendFile(book, Buffer.alloc(5 * 1024 * 1024 + 1, 'a'), 'a.txt'),
        '413 PAYLOAD_TOO_LARGE',
      ],
      [await sendText(book, ' \n '), '422 SOP_AUTHORING_SOURCE_EMPTY'],
      [
        await sendText(book, '가'.repeat(30_001)),
        '422 SOP_AUTHORING_SOURCE_TOO_LONG',
        { unit: 'chars', limit: 30_000 },
      ],
      [
        await sendFile(book, pdf, 'a.pdf'),
        '422 SOP_AUTHORING_FILE_UNREADABLE',
        { reason: 'corrupt' },
      ],
    ] as const;
    for (const [res, answer, details] of refused) {
      expect(answerOf(res)).toBe(answer);
      if (details) expect(res.body.error.details).toMatchObject(details);
      expect(JSON.stringify(res.body)).not.toContain(SENTENCE);
    }

    // 모르는 필드는 검증 파이프도 400 으로 거절한다. 본문을 받다가 멈췄는지는 글로 구별한다.
    const crowded = await sendFile(book, Buffer.from(SENTENCE), 'a.txt').field({
      extra1: 'x',
      extra2: 'x',
      extra3: 'x',
    });
    expect(answerOf(crowded)).toBe('400 VALIDATION_ERROR');
    expect(crowded.body.error.message).toBe('Too many fields');
    expect(await countRuns(book)).toBe(0);
  }, 60_000);
});
