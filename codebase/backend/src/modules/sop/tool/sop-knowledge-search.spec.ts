import { Logger } from '@nestjs/common';
import type {
  RagSearchService,
  SearchOneResult,
} from '../../knowledge-base/search/rag-search.service';
import { args } from './__test-utils__/tool-fixtures';
import { SOP_GUIDE_QUERY_MAX_CHARS } from './sop-guide-search';
import {
  SopKnowledgeSearch,
  type SopKnowledgeSearchResult,
} from './sop-knowledge-search';
import type { SopToolCall } from './sop-tool.types';

const KB = { id: '6f1d1c1e-0000-4000-8000-000000000001', name: '고객 안내' };

function setup(found: SearchOneResult | Error = hits()) {
  const rag = {
    searchOne: jest.fn(() =>
      found instanceof Error ? Promise.reject(found) : Promise.resolve(found),
    ),
  };
  const search = new SopKnowledgeSearch(rag as unknown as RagSearchService);
  return { search, rag };
}

function hit(id: string, score: number) {
  return {
    chunkId: `chunk-${id}`,
    documentId: `doc-${id}`,
    documentName: `${id}.pdf`,
    content: `body-${id}`,
    score,
    metadata: { page: 1 },
  };
}

function hits(
  results = [hit('a', 0.9)],
  rerankError?: string | null,
): SearchOneResult {
  return {
    ok: true,
    knowledgeBase: KB,
    results,
    ...(rerankError !== undefined && {
      rerank: {
        mode: 'cross_encoder',
        candidateCount: results.length,
        returnedCount: results.length,
        llmGradingApplied: false,
        gradingNoGrounding: false,
        cutoffApplied: false,
        error: rerankError,
      },
    }),
  };
}

function call(overrides: Partial<SopToolCall> = {}): SopToolCall {
  return {
    workspaceId: 'ws-1',
    bookVersionId: 'v-1',
    contractId: 'kb_search',
    args: args({ query: '배송 기간', topK: 2 }),
    principal: null,
    connections: {},
    workflows: {},
    knowledgeBase: { id: KB.id, threshold: 0.6 },
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne-1',
    executionId: 'e-1',
    recursionDepth: 0,
    workflowId: 'wf-1',
    nodeId: 'node-1',
    ...overrides,
  };
}

function failureOf(result: SopKnowledgeSearchResult) {
  if (result.ok) throw new Error('expected a failure');
  return result.failure;
}

describe('SopKnowledgeSearch', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('searches the chosen knowledge base in the workspace of the run', async () => {
    const { search, rag } = setup();
    const { signal } = new AbortController();
    await search.search(call({ signal }));
    expect(rag.searchOne).toHaveBeenCalledWith({
      query: '배송 기간',
      knowledgeBaseId: KB.id,
      workspaceId: 'ws-1',
      topK: 2,
      threshold: 0.6,
      signal,
    });
  });

  it('keeps a threshold of 0', async () => {
    const { search, rag } = setup();
    await search.search(call({ knowledgeBase: { id: KB.id, threshold: 0 } }));
    expect(rag.searchOne).toHaveBeenCalledWith(
      expect.objectContaining({ threshold: 0 }),
    );
  });

  it('returns chunks as rows with the document and chunk IDs', async () => {
    const { search } = setup(hits([hit('a', 0.9), hit('b', 0.7)]));
    expect(await search.search(call())).toEqual({
      ok: true,
      knowledgeBase: KB,
      rows: [
        {
          docId: 'doc-a',
          title: 'a.pdf',
          body: 'body-a',
          score: 0.9,
          chunkId: 'chunk-a',
        },
        {
          docId: 'doc-b',
          title: 'b.pdf',
          body: 'body-b',
          score: 0.7,
          chunkId: 'chunk-b',
        },
      ],
    });
  });

  it('succeeds with no rows when nothing passes the floor', async () => {
    const { search } = setup(hits([]));
    expect(await search.search(call())).toEqual({
      ok: true,
      knowledgeBase: KB,
      rows: [],
    });
  });

  it('searches with the first 1,000 characters of a long query', async () => {
    const { search, rag } = setup();
    await search.search(call({ args: args({ query: 'a'.repeat(1_500) }) }));
    expect(rag.searchOne).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'a'.repeat(SOP_GUIDE_QUERY_MAX_CHARS) }),
    );
  });

  describe('score floor after a failed rerank', () => {
    const results = [hit('a', 0.8), hit('b', 0.6), hit('c', 0.4)];
    const idsOf = (result: SopKnowledgeSearchResult) =>
      result.ok && result.rows.map((row) => row.docId);

    it.each([
      'RERANK_CONFIG_INVALID',
      'RERANK_NO_VALID_RESULTS',
      'RERANK_ENDPOINT_FAILED',
    ])('applies the node floor again after %s', async (error) => {
      const { search } = setup(hits(results, error));
      expect(idsOf(await search.search(call()))).toEqual(['doc-a', 'doc-b']);
    });

    it.each([null, 'RERANK_LLM_GRADING_FAILED'])(
      'keeps rerank scores as they are when the error is %s',
      async (error) => {
        const { search } = setup(hits(results, error));
        expect(idsOf(await search.search(call()))).toEqual([
          'doc-a',
          'doc-b',
          'doc-c',
        ]);
      },
    );

    it('does not cut expanded graph chunks of a knowledge base without reranking', async () => {
      const { search } = setup(hits(results));
      expect(idsOf(await search.search(call()))).toEqual([
        'doc-a',
        'doc-b',
        'doc-c',
      ]);
    });
  });

  it('refuses invalid input before searching', async () => {
    const { search, rag } = setup();
    const result = await search.search(call({ args: args({ query: '' }) }));
    expect(failureOf(result).code).toBe('SOP_TOOL_INVALID_INPUT');
    expect(rag.searchOne).not.toHaveBeenCalled();
  });

  it('answers SEARCH_NOT_CONFIGURED when the node chose no knowledge base', async () => {
    const { search, rag } = setup();
    const result = await search.search(call({ knowledgeBase: null }));
    expect(failureOf(result)).toMatchObject({
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
    expect(rag.searchOne).not.toHaveBeenCalled();
  });

  it.each([
    'not_found',
    'reembedding_in_progress',
    'reembedding_required',
    'dimension_unsupported',
    'dimension_mismatch',
    'embedding_unusable',
  ] as const)('answers SEARCH_NOT_CONFIGURED for %s', async (reason) => {
    const { search } = setup({ ok: false, reason });
    expect(failureOf(await search.search(call()))).toMatchObject({
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
  });

  it('answers SEARCH_UNAVAILABLE when the search itself failed', async () => {
    const { search } = setup({ ok: false, reason: 'failed' });
    expect(failureOf(await search.search(call()))).toMatchObject({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_SEARCH_UNAVAILABLE',
    });
  });

  it('gives the same failure whether or not the knowledge base exists elsewhere', async () => {
    const missing = await setup({
      ok: false,
      reason: 'not_found',
    }).search.search(call());
    const notChosen = await setup().search.search(
      call({ knowledgeBase: null }),
    );
    expect(missing).toEqual(notChosen);
  });

  it('logs the reason without the query', async () => {
    await setup({ ok: false, reason: 'not_found' }).search.search(call());
    await setup().search.search(call({ knowledgeBase: null }));
    const logged = warn.mock.calls.map((args) => String(args[0]));
    expect(logged).toEqual([
      expect.stringContaining('not_found'),
      expect.stringContaining('not_chosen'),
    ]);
    expect(logged[0]).toContain(KB.id);
    expect(logged.join()).not.toContain('배송 기간');
  });

  describe('deadline and cancellation', () => {
    /** 신호를 무시하고 끝나지 않는 검색. 기다리기를 멈추는지 본다. */
    function hanging() {
      const rag = { searchOne: jest.fn(() => new Promise<never>(() => {})) };
      return new SopKnowledgeSearch(rag as unknown as RagSearchService);
    }

    it('answers TIMEOUT when the deadline passed', async () => {
      const controller = new AbortController();
      const pending = hanging().search(call({ signal: controller.signal }));
      controller.abort(new DOMException('deadline', 'TimeoutError'));
      expect(failureOf(await pending)).toMatchObject({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_TIMEOUT',
      });
    });

    it('throws the abort reason when the signal stops for another reason', async () => {
      const controller = new AbortController();
      const reason = new Error('cancelled');
      const pending = hanging().search(call({ signal: controller.signal }));
      controller.abort(reason);
      await expect(pending).rejects.toBe(reason);
    });

    it('answers TIMEOUT when the search stopped itself on the deadline', async () => {
      const controller = new AbortController();
      const reason = new DOMException('deadline', 'TimeoutError');
      const rag = {
        searchOne: jest.fn(() => {
          controller.abort(reason);
          return Promise.reject(reason);
        }),
      };
      const search = new SopKnowledgeSearch(rag as unknown as RagSearchService);
      const result = await search.search(call({ signal: controller.signal }));
      expect(failureOf(result).code).toBe('SOP_TOOL_TIMEOUT');
    });
  });
});
