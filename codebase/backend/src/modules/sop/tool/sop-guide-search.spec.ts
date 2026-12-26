import type { ProcedureBookGuide } from '../book';
import { args } from './__test-utils__/tool-fixtures';
import type {
  SopGuideEmbeddings,
  SopGuideEmbeddingSet,
} from './sop-guide-embeddings';
import {
  canSeeGuide,
  guideCandidates,
  rankGuides,
  readGuideSearchInput,
  SOP_GUIDE_QUERY_MAX_CHARS,
  SopGuideSearch,
  truncateQuery,
  usableGuideVectors,
  type SopGuideSearchResult,
} from './sop-guide-search';
import type { SopQueryEmbedder } from './sop-query-embedder';
import type { SopToolCall } from './sop-tool.types';

function guide(
  id: string,
  roles: string[] = [],
  title = `title-${id}`,
): ProcedureBookGuide {
  return { id, title, body: `body-${id}`, acl: { roles } };
}

describe('readGuideSearchInput', () => {
  it('defaults topK to 3', () => {
    expect(readGuideSearchInput(args({ query: '반품' }))).toEqual({
      query: '반품',
      topK: 3,
    });
    expect(readGuideSearchInput(args({ query: 'q', topK: null }))).toEqual({
      query: 'q',
      topK: 3,
    });
  });

  it.each([1, 10])('accepts topK %p', (topK) => {
    expect(readGuideSearchInput(args({ query: 'q', topK }))?.topK).toBe(topK);
  });

  it.each([
    ['an empty query', { query: '' }],
    ['a missing query', {}],
    ['a non-string query', { query: 3 }],
    ['topK 0', { query: 'q', topK: 0 }],
    ['topK 11', { query: 'q', topK: 11 }],
    ['a fractional topK', { query: 'q', topK: 2.5 }],
    ['a string topK', { query: 'q', topK: '3' }],
  ])('refuses %s', (_label, values) => {
    expect(readGuideSearchInput(args(values))).toBeNull();
  });
});

describe('truncateQuery', () => {
  it('keeps a query of 1,000 characters as it is', () => {
    const query = 'a'.repeat(SOP_GUIDE_QUERY_MAX_CHARS);
    expect(truncateQuery(query)).toBe(query);
  });

  it('keeps the first 1,000 characters of a longer query', () => {
    expect(truncateQuery('a'.repeat(1_500))).toBe('a'.repeat(1_000));
  });

  it('counts code points and does not split a surrogate pair', () => {
    const emoji = '😀';
    const result = truncateQuery(emoji.repeat(1_001));
    expect(Array.from(result)).toHaveLength(1_000);
    expect(result).toBe(emoji.repeat(1_000));
  });
});

describe('canSeeGuide', () => {
  it('lets anyone see a guide without roles', () => {
    expect(canSeeGuide(guide('a'), [])).toBe(true);
  });

  it('needs one shared role when the guide lists roles', () => {
    expect(canSeeGuide(guide('a', ['customer', 'vip']), ['customer'])).toBe(
      true,
    );
    expect(canSeeGuide(guide('a', ['staff']), ['customer'])).toBe(false);
    expect(canSeeGuide(guide('a', ['customer']), [])).toBe(false);
  });
});

describe('usableGuideVectors', () => {
  it('keeps only non-empty vectors of finite numbers', () => {
    const vectors = {
      a: [1, 0],
      empty: [],
      nan: [Number.NaN, 1],
      text: ['1', 0],
      object: { 0: 1 },
    } as unknown as Record<string, number[]>;
    expect([...usableGuideVectors(vectors)]).toEqual([['a', [1, 0]]]);
  });

  it('checks the same vectors object once and returns the same map', () => {
    const vectors = { a: [1, 0] };
    const first = usableGuideVectors(vectors);
    expect(usableGuideVectors(vectors)).toBe(first);
  });

  it('checks another object with the same values on its own', () => {
    const first = usableGuideVectors({ a: [1, 0] });
    const second = usableGuideVectors({ a: [1, 0] });
    expect(second).not.toBe(first);
    expect([...second]).toEqual([...first]);
  });

  it.each([
    ['null', null],
    ['a string', 'vectors'],
  ])('returns an empty map for %s', (_label, vectors) => {
    expect(
      usableGuideVectors(vectors as unknown as Record<string, number[]>).size,
    ).toBe(0);
  });
});

describe('guideCandidates', () => {
  const guides = [guide('a'), guide('b')];

  it('pairs each guide with its stored vector in definition order', () => {
    expect(guideCandidates(guides, { b: [0, 1], a: [1, 0] })).toEqual([
      { guide: guides[0], order: 0, vector: [1, 0] },
      { guide: guides[1], order: 1, vector: [0, 1] },
    ]);
  });

  it.each([
    ['a missing vector', { a: [1, 0] }],
    ['an empty vector', { a: [1, 0], b: [] }],
    ['a non-finite value', { a: [1, 0], b: [Number.NaN, 1] }],
    ['a non-number value', { a: [1, 0], b: ['1', 0] }],
    ['mixed dimensions', { a: [1, 0], b: [1, 0, 0] }],
  ])('returns null for %s', (_label, vectors) => {
    expect(
      guideCandidates(guides, vectors as unknown as Record<string, number[]>),
    ).toBeNull();
  });

  it('does not read a vector from the prototype chain', () => {
    expect(guideCandidates([guide('toString')], {})).toBeNull();
  });

  it('returns no candidates for a version without guides', () => {
    expect(guideCandidates([], {})).toEqual([]);
  });
});

describe('rankGuides', () => {
  const candidates = [
    { guide: guide('far'), order: 0, vector: [0, 1] },
    { guide: guide('tie-late'), order: 2, vector: [1, 1] },
    { guide: guide('near'), order: 1, vector: [1, 0] },
    { guide: guide('tie-early'), order: 1.5, vector: [1, 1] },
  ];

  it('orders by cosine similarity and breaks ties by definition order', () => {
    const rows = rankGuides(candidates, [1, 0.0001], 10);
    expect(rows.map((row) => row.docId)).toEqual([
      'near',
      'tie-early',
      'tie-late',
      'far',
    ]);
    expect(rows[0]).toEqual({
      docId: 'near',
      title: 'title-near',
      body: 'body-near',
      score: expect.closeTo(1, 6) as number,
    });
    expect(rows[1].score).toBe(rows[2].score);
  });

  it('keeps at most topK rows and has no score floor', () => {
    const rows = rankGuides(candidates, [-1, 0], 2);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.score <= 0)).toBe(true);
  });
});

describe('SopGuideSearch', () => {
  const guides = [
    guide('return-policy'),
    guide('vip-only', ['vip']),
    guide('customer-faq', ['customer']),
    guide('shipping'),
  ];
  const stored: SopGuideEmbeddingSet = {
    configId: 'cfg-1',
    model: 'embed-small',
    vectors: {
      'return-policy': [1, 0, 0],
      'vip-only': [1, 0, 0],
      'customer-faq': [0.9, 0.1, 0],
      shipping: [0, 1, 0],
    },
  };

  function setup() {
    const embeddings = { find: jest.fn().mockResolvedValue(stored) };
    const embedder = {
      embed: jest.fn().mockResolvedValue({ ok: true, vector: [1, 0, 0] }),
    };
    const search = new SopGuideSearch(
      embeddings as unknown as SopGuideEmbeddings,
      embedder as unknown as SopQueryEmbedder,
    );
    return { search, embeddings, embedder };
  }

  function call(overrides: Partial<SopToolCall> = {}): SopToolCall {
    return {
      workspaceId: 'ws-1',
      bookVersionId: 'v-1',
      contractId: 'guide_search',
      args: args({ query: '반품하고 싶어요' }),
      principal: { userId: 'member-1', source: null },
      connections: {},
      workflows: {},
      knowledgeBase: null,
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: 'ne-1',
      executionId: 'e-1',
      recursionDepth: 0,
      workflowId: 'wf-1',
      nodeId: 'n-1',
      ...overrides,
    };
  }

  function codeOf(result: SopGuideSearchResult) {
    if (result.ok) throw new Error('expected a failure');
    return { errorClass: result.failure.errorClass, code: result.failure.code };
  }

  function idsOf(result: SopGuideSearchResult) {
    if (!result.ok) throw new Error(`expected rows: ${result.failure.code}`);
    return result.rows.map((row) => row.docId);
  }

  it('embeds the query with the configuration recorded on the version', async () => {
    const { search, embeddings, embedder } = setup();
    const signal = new AbortController().signal;
    await search.search(call({ signal }), guides);
    expect(embeddings.find).toHaveBeenCalledWith('v-1');
    expect(embedder.embed).toHaveBeenCalledWith({
      text: '반품하고 싶어요',
      workspaceId: 'ws-1',
      configId: 'cfg-1',
      model: 'embed-small',
      signal,
    });
  });

  it('returns the guides a customer may see, best first, up to topK', async () => {
    const { search } = setup();
    const result = await search.search(
      call({ args: args({ query: 'q', topK: 2 }) }),
      guides,
    );
    expect(idsOf(result)).toEqual(['return-policy', 'customer-faq']);
  });

  it('hides guides with roles when there is no principal', async () => {
    const { search } = setup();
    for (const principal of [null, { userId: '', source: null }]) {
      const result = await search.search(
        call({ principal, args: args({ query: 'q', topK: 10 }) }),
        guides,
      );
      expect(idsOf(result)).toEqual(['return-policy', 'shipping']);
    }
  });

  it('embeds only the first 1,000 characters of a long query', async () => {
    const { search, embedder } = setup();
    const result = await search.search(
      call({ args: args({ query: 'x'.repeat(5_000) }) }),
      guides,
    );
    expect(result.ok).toBe(true);
    expect(embedder.embed).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'x'.repeat(1_000) }),
    );
  });

  it('refuses invalid input before reading anything', async () => {
    const { search, embeddings, embedder } = setup();
    const result = await search.search(
      call({ args: args({ query: 'q', topK: 11 }) }),
      guides,
    );
    expect(codeOf(result)).toEqual({
      errorClass: 'invalid_input',
      code: 'SOP_TOOL_INVALID_INPUT',
    });
    expect(embeddings.find).not.toHaveBeenCalled();
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  it('answers UNAVAILABLE when the stored embeddings cannot be read', async () => {
    const { search, embeddings, embedder } = setup();
    embeddings.find.mockRejectedValue(new Error('db down'));
    expect(codeOf(await search.search(call(), guides))).toEqual({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_UNAVAILABLE',
    });
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  it.each([
    ['the version row is gone', null],
    [
      'a guide has no stored vector',
      { ...stored, vectors: { 'return-policy': [1, 0, 0] } },
    ],
    ['nothing was stored for the guides', { ...stored, vectors: {} }],
  ])(
    'answers SEARCH_NOT_CONFIGURED without embedding when %s',
    async (_label, found) => {
      const { search, embeddings, embedder } = setup();
      embeddings.find.mockResolvedValue(found);
      expect(codeOf(await search.search(call(), guides))).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
      });
      expect(embedder.embed).not.toHaveBeenCalled();
    },
  );

  it('answers SEARCH_NOT_CONFIGURED when the recorded configuration no longer fits', async () => {
    const { search, embedder } = setup();
    embedder.embed.mockResolvedValue({ ok: false, reason: 'mismatch' });
    expect(codeOf(await search.search(call(), guides)).code).toBe(
      'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    );
  });

  it('answers SEARCH_NOT_CONFIGURED when the query vector has another dimension', async () => {
    const { search, embedder } = setup();
    embedder.embed.mockResolvedValue({ ok: true, vector: [1, 0] });
    expect(codeOf(await search.search(call(), guides)).code).toBe(
      'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    );
  });

  it('answers SEARCH_UNAVAILABLE when the query cannot be embedded', async () => {
    const { search, embedder } = setup();
    embedder.embed.mockResolvedValue({ ok: false, reason: 'failed' });
    expect(codeOf(await search.search(call(), guides))).toEqual({
      errorClass: 'unavailable',
      code: 'SOP_TOOL_SEARCH_UNAVAILABLE',
    });
  });

  it('answers TIMEOUT when the deadline cut the embedding short', async () => {
    const { search, embedder } = setup();
    const controller = new AbortController();
    embedder.embed.mockImplementation(() => {
      controller.abort(new DOMException('deadline', 'TimeoutError'));
      return Promise.resolve({ ok: false, reason: 'failed' });
    });
    expect(
      codeOf(await search.search(call({ signal: controller.signal }), guides)),
    ).toEqual({ errorClass: 'unavailable', code: 'SOP_TOOL_TIMEOUT' });
  });

  it('throws the abort reason when the signal stops for another reason', async () => {
    const { search, embedder } = setup();
    const controller = new AbortController();
    const reason = new Error('node cancelled');
    embedder.embed.mockImplementation(() => {
      controller.abort(reason);
      return Promise.resolve({ ok: false, reason: 'failed' });
    });
    await expect(
      search.search(call({ signal: controller.signal }), guides),
    ).rejects.toBe(reason);
  });

  it('still embeds and returns no rows when no guide is visible', async () => {
    const { search, embedder } = setup();
    const result = await search.search(call({ principal: null }), [
      guide('vip-only', ['vip']),
    ]);
    expect(result).toEqual({ ok: true, rows: [] });
    expect(embedder.embed).toHaveBeenCalledTimes(1);
  });

  it('reports a missing configuration even when no guide is visible', async () => {
    const { search, embedder } = setup();
    embedder.embed.mockResolvedValue({ ok: false, reason: 'mismatch' });
    const result = await search.search(call({ principal: null }), [
      guide('vip-only', ['vip']),
    ]);
    expect(codeOf(result).code).toBe('SOP_TOOL_SEARCH_NOT_CONFIGURED');
  });

  it('returns no rows for a version without guides', async () => {
    const { search, embeddings } = setup();
    embeddings.find.mockResolvedValue({ ...stored, vectors: {} });
    expect(await search.search(call(), [])).toEqual({ ok: true, rows: [] });
  });
});
