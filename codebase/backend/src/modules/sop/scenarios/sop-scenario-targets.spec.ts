import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { LlmService } from '../../llm/llm.service';
import type { ModelConfigService } from '../../model-config/model-config.service';
import {
  compileProcedureBook,
  type ProcedureBookDefinitionInput,
} from '../book';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { ProcedureBookChecker } from '../procedure-books/procedure-book-checker';
import type { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import { runnerBookInput } from '../runner/__tests__/sop-runner-book';
import { normalizeTestDefinition } from '../runner/__tests__/sop-test-book';
import * as limitsModule from '../sop-limits.config';
import { findProcedureBookTemplate } from '../templates/procedure-book-templates';
import {
  needsScenarioEmbedding,
  SopScenarioTargets,
} from './sop-scenario-targets';

const scope = { workspaceId: 'ws-1', bookId: 'book-1' };
// 승인 검증 오류가 없는 절차집이 필요해 저장소의 템플릿을 쓴다.
const draft = findProcedureBookTemplate('cafe24-cs-standard')!.definition;
const VERSION = { bookId: 'book-1', versionId: 'v-4', version: 4 };

const books = { findOne: jest.fn() };
const byVersion = jest.fn();
const ports = { forBook: jest.fn(() => ({ byVersion })) };
const configs = { resolveEmbedding: jest.fn() };
const llm = { embed: jest.fn() };
const targets = new SopScenarioTargets(
  books as unknown as Repository<ProcedureBook>,
  new ProcedureBookChecker(),
  ports as unknown as ProcedureBookPortFactory,
  configs as unknown as ModelConfigService,
  llm as unknown as LlmService,
);

async function failureOf(work: Promise<unknown>) {
  const error = await work.then(
    () => {
      throw new Error('에러가 나지 않았다');
    },
    (err: unknown) => err,
  );
  if (!(error instanceof HttpException)) throw error;
  return { status: error.getStatus(), body: error.getResponse() };
}

/** 한 번에 분류할 수 있는 수를 낮춰 임베딩이 필요한 절차집으로 만든다. */
function limitCandidatesTo(limit: number): void {
  const limits = limitsModule.sopServerLimits();
  jest
    .spyOn(limitsModule, 'sopServerLimits')
    .mockReturnValue({ ...limits, candidateClassifyLimit: limit });
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  books.findOne.mockReset().mockResolvedValue({ draft, draftRevision: 3 });
  byVersion.mockReset().mockResolvedValue(VERSION);
  configs.resolveEmbedding.mockReset().mockResolvedValue({
    config: { id: 'embed-1' },
    model: 'embed-model',
  });
  llm.embed
    .mockReset()
    .mockImplementation((_config: unknown, texts: string[]) =>
      Promise.resolve(texts.map(() => [1, 0])),
    );
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('돌릴 수 있는지 보기 (REQ-SOPSCENARIO-003)', () => {
  it('초안은 지금 revision 을, 승인 버전은 번호를 돌려준다', async () => {
    await expect(
      targets.assertRunnable(scope, { kind: 'draft', expectedRevision: 3 }),
    ).resolves.toEqual({ draftRevision: 3, version: null });
    await expect(
      targets.assertRunnable(scope, { kind: 'version', version: 4 }),
    ).resolves.toEqual({ draftRevision: null, version: 4 });
    expect(books.findOne).toHaveBeenCalledWith({
      where: { id: 'book-1', workspaceId: 'ws-1' },
    });
    expect(ports.forBook).toHaveBeenCalledWith('ws-1', 'book-1');
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('절차집이나 버전이 없으면 404 다', async () => {
    byVersion.mockResolvedValue(null);
    await expect(
      failureOf(targets.assertRunnable(scope, { kind: 'version', version: 9 })),
    ).resolves.toMatchObject({ status: 404 });
    books.findOne.mockResolvedValue(null);
    await expect(
      failureOf(targets.assertRunnable(scope, { kind: 'version', version: 4 })),
    ).resolves.toMatchObject({
      status: 404,
      body: { message: 'Procedure book not found' },
    });
  });

  it('화면이 읽은 뒤 초안이 바뀌었으면 409 다', async () => {
    await expect(
      failureOf(
        targets.assertRunnable(scope, { kind: 'draft', expectedRevision: 2 }),
      ),
    ).resolves.toMatchObject({
      status: 409,
      body: { code: 'PROCEDURE_BOOK_REVISION_CONFLICT' },
    });
  });

  it('승인 검증 오류가 있는 초안은 승인과 같은 422 다', async () => {
    // 단위 시험의 절차집은 runner 만 돌리려고 줄인 것이라 승인 검증을 통과하지 못한다.
    const broken = normalizeTestDefinition(runnerBookInput());
    books.findOne.mockResolvedValue({ draft: broken, draftRevision: 3 });
    await expect(
      failureOf(
        targets.assertRunnable(scope, { kind: 'draft', expectedRevision: 3 }),
      ),
    ).resolves.toMatchObject({
      status: 422,
      body: { code: 'PROCEDURE_BOOK_CHECK_FAILED' },
    });
  });

  it('임베딩이 필요한 초안인데 임베딩 설정이 없으면 돌리지 않는다', async () => {
    const missing = new NotFoundException({ code: 'MODEL_CONFIG_NOT_FOUND' });
    configs.resolveEmbedding.mockRejectedValue(missing);
    const request = { kind: 'draft', expectedRevision: 3 } as const;
    await expect(targets.assertRunnable(scope, request)).resolves.toBeDefined();
    expect(configs.resolveEmbedding).not.toHaveBeenCalled();
    limitCandidatesTo(1);
    await expect(targets.assertRunnable(scope, request)).rejects.toBe(missing);
  });
});

describe('대상 읽기', () => {
  it('승인 버전은 저장된 임베딩째 읽는다', async () => {
    await expect(
      targets.load(scope, { draftRevision: null, version: 4 }),
    ).resolves.toEqual({ ok: true, version: VERSION });
    expect(books.findOne).not.toHaveBeenCalled();
  });

  it('요청 뒤 초안이 바뀌었거나 대상이 지워졌으면 draft_changed 다', async () => {
    const changed = { ok: false, reason: 'draft_changed' };
    const row = { draftRevision: 3, version: null };
    books.findOne.mockResolvedValueOnce({ draft, draftRevision: 4 });
    await expect(targets.load(scope, row)).resolves.toEqual(changed);
    books.findOne.mockResolvedValueOnce(null);
    await expect(targets.load(scope, row)).resolves.toEqual(changed);
    byVersion.mockResolvedValue(null);
    await expect(
      targets.load(scope, { draftRevision: null, version: 4 }),
    ).resolves.toEqual(changed);
  });

  it('후보가 적은 초안은 임베딩 없이 컴파일한다', async () => {
    await expect(
      targets.load(scope, { draftRevision: 3, version: null }),
    ).resolves.toEqual({
      ok: true,
      version: {
        bookId: 'book-1',
        versionId: '',
        version: 0,
        book: compileProcedureBook(draft),
        embeddings: null,
      },
    });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('후보가 많은 초안은 개념과 진입 절차만 임베딩하고 고른 설정을 함께 고정한다', async () => {
    limitCandidatesTo(1);
    const loaded = await targets.load(scope, {
      draftRevision: 3,
      version: null,
    });
    if (!loaded.ok) throw new Error(loaded.reason);
    const { embeddings, book } = loaded.version;
    expect(embeddings).toMatchObject({
      configId: 'embed-1',
      model: 'embed-model',
    });
    expect(Object.keys(embeddings!.concepts).length).toBeGreaterThan(0);
    expect(Object.keys(embeddings!.entryProcedures).length).toBeGreaterThan(0);
    // 안내 문서가 있는 절차집이지만 그 글은 보내지 않는다.
    expect(book.guides.length).toBeGreaterThan(0);
    const [[config, texts, model, , inputType]] = llm.embed.mock
      .calls as unknown as [[unknown, string[], string, unknown, string]];
    expect(config).toEqual({ id: 'embed-1' });
    expect([model, inputType]).toEqual(['embed-model', 'document']);
    expect(texts).toHaveLength(
      Object.keys(embeddings!.concepts).length +
        Object.keys(embeddings!.entryProcedures).length,
    );
  });

  it.each([
    ['호출 실패', () => llm.embed.mockRejectedValue(new Error('provider'))],
    ['모자란 벡터', () => llm.embed.mockResolvedValue([[1, 0]])],
    [
      '설정 없음',
      () => configs.resolveEmbedding.mockRejectedValue(new Error('gone')),
    ],
  ])('임베딩하지 못하면 embedding_failed 다: %s', async (_name, arrange) => {
    limitCandidatesTo(1);
    arrange();
    await expect(
      targets.load(scope, { draftRevision: 3, version: null }),
    ).resolves.toEqual({ ok: false, reason: 'embedding_failed' });
  });
});

describe('임베딩을 계산하는 동안의 중단 (REQ-SOPSCENARIO-009)', () => {
  const row = { draftRevision: 3, version: null };
  let warnings: jest.SpyInstance;

  beforeEach(() => {
    warnings = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    limitCandidatesTo(1);
  });

  it('남은 배치와 재시도를 멈출 신호를 임베딩 호출에 넘긴다', async () => {
    const { signal } = new AbortController();
    await targets.load(scope, row, signal);
    const [[, , , options]] = llm.embed.mock.calls as [
      [unknown, unknown, unknown, { retrySignal?: AbortSignal }],
    ];
    expect(options.retrySignal).toBe(signal);
  });

  it('신호가 끊겨 멈춘 호출은 실패로 기록하지 않는다', async () => {
    const controller = new AbortController();
    llm.embed.mockImplementation(() => {
      controller.abort();
      return Promise.reject(controller.signal.reason as Error);
    });
    await expect(
      targets.load(scope, row, controller.signal),
    ).resolves.toMatchObject({ ok: false });
    expect(warnings).not.toHaveBeenCalled();
  });

  it('신호가 끊기지 않은 실패는 경고로 남긴다', async () => {
    llm.embed.mockRejectedValue(new Error('provider'));
    await targets.load(scope, row, new AbortController().signal);
    expect(warnings).toHaveBeenCalled();
  });
});

describe('임베딩이 필요한 절차집', () => {
  const book = compileProcedureBook(
    normalizeTestDefinition(
      runnerBookInput() as Omit<ProcedureBookDefinitionInput, 'formatVersion'>,
    ),
  );
  const concepts = book.concepts.filter((concept) => !concept.system).length;
  const entries = book.procedures.filter((item) => item.entry).length;

  it('개념이나 진입 절차가 한 번에 분류할 수 있는 수를 넘을 때만 그렇다', () => {
    const most = Math.max(concepts, entries);
    expect(needsScenarioEmbedding(book, most)).toBe(false);
    expect(needsScenarioEmbedding(book, most - 1)).toBe(true);
  });

  it('시스템 개념과 진입하지 않는 절차는 세지 않는다', () => {
    const [concept] = book.concepts;
    const [procedure] = book.procedures;
    const many = <T>(item: T) => Array.from({ length: 5 }, () => item);
    expect(
      needsScenarioEmbedding(
        {
          concepts: many({ ...concept, system: true }),
          procedures: many({ ...procedure, entry: false }),
        },
        1,
      ),
    ).toBe(false);
    expect(
      needsScenarioEmbedding(
        { concepts: [], procedures: many({ ...procedure, entry: true }) },
        1,
      ),
    ).toBe(true);
  });
});
