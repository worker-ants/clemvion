import { resolve } from 'path';
import type { EvalReport } from '../modules/knowledge-base/eval/retrieval-metrics';
import {
  checkGate,
  evaluateGoldenSet,
  isOutsideDir,
  loadWorkspaceIds,
  searchEntries,
} from './eval-retrieval';

const KB_1 = '6f1d1c1e-0000-4000-8000-00000000000a';
const KB_2 = '6f1d1c1e-0000-4000-8000-00000000000b';

describe('eval-retrieval', () => {
  beforeEach(() => {
    for (const method of ['log', 'warn', 'error'] as const) {
      jest.spyOn(console, method).mockImplementation(() => undefined);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('loadWorkspaceIds', () => {
    it('저장소가 여럿이어도 겹치지 않게 모아 한 번만 조회한다', async () => {
      const query = jest
        .fn()
        .mockResolvedValue([{ id: KB_1, workspace_id: 'ws-1' }]);

      const found = await loadWorkspaceIds({ query }, [
        KB_1,
        KB_2,
        KB_1.toUpperCase(),
      ]);

      expect(query).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledWith(expect.any(String), [[KB_1, KB_2]]);
      expect(found.get(KB_1)).toBe('ws-1');
      expect(found.has(KB_2)).toBe(false);
    });

    it('조회에 실패하면 에러 유형만 찍고 빈 표를 돌려준다', async () => {
      const query = jest.fn().mockRejectedValue(new TypeError('secret-host'));
      await expect(loadWorkspaceIds({ query }, [KB_1])).resolves.toEqual(
        new Map(),
      );
      expect(console.warn).toHaveBeenCalledWith(
        '워크스페이스 조회 실패: [TypeError]',
      );
    });
  });

  describe('isOutsideDir', () => {
    it.each([
      ['report.json', false],
      ['sub/r.json', false],
      ['..foo.json', false],
      ['..', true],
      ['../x.json', true],
      ['sub/../../x.json', true],
      ['../work-other/x.json', true],
      ['/etc/x.json', true],
    ])('%s → %s', (path, outside) => {
      expect(isOutsideDir('/srv/work', resolve('/srv/work', path))).toBe(
        outside,
      );
    });
  });

  const entry = (id: string, knowledgeBaseId: string) => ({
    id,
    query: `q-${id}`,
    language: 'ko' as const,
    knowledgeBaseId,
    goldChunkIds: ['c1'],
    shouldRetrieve: true,
    source: 'manual' as const,
    reviewed: true,
    difficulty: 'single' as const,
  });

  describe('evaluateGoldenSet', () => {
    const evaluate = (rows: { id: string; workspace_id: string }[]) =>
      evaluateGoldenSet(
        { query: jest.fn().mockResolvedValue(rows) },
        {
          searchWithMeta: jest
            .fn()
            .mockResolvedValue({ results: [{ chunkId: 'c1', score: 0.9 }] }),
        },
        {
          meta: { version: 1 },
          entries: [entry('found', KB_1), entry('unknown', KB_2)],
        },
        { ks: [1], topK: 1, threshold: 0 },
      );

    it('워크스페이스를 모르는 항목을 지표의 분모에서 뺀다', async () => {
      const { report, skipped } = await evaluate([
        { id: KB_1, workspace_id: 'ws-1' },
      ]);

      expect(skipped).toBe(1);
      expect(report.overall.count).toBe(1);
      expect(report.overall.recall[1]).toBe(1);
    });

    it('모든 항목의 워크스페이스를 모르면 평가한 항목이 0개다', async () => {
      const { report, skipped } = await evaluate([]);

      expect(skipped).toBe(2);
      expect(report.overall.count).toBe(0);
    });
  });

  describe('searchEntries', () => {
    it('워크스페이스를 모르는 항목은 검색하지 않고 평가에서 뺀다. 검색에 실패한 항목은 빈 결과로 남긴다', async () => {
      const searchWithMeta = jest.fn((query: string) =>
        query === 'q-fails'
          ? Promise.reject(new Error('down'))
          : Promise.resolve({
              results: [{ chunkId: 'c1', score: 0.9, content: 'x' }],
            }),
      );
      const found = entry('found', KB_1.toUpperCase());
      const fails = entry('fails', KB_1);

      const result = await searchEntries(
        { searchWithMeta } as never,
        new Map([[KB_1, 'ws-1']]),
        [found, entry('unknown', KB_2), fails],
        { topK: 5, threshold: 0.2 },
      );

      expect(result.evaluated).toEqual([found, fails]);
      expect(result.retrievedByEntryId).toEqual({
        found: [{ chunkId: 'c1', score: 0.9 }],
        fails: [],
      });
      expect(searchWithMeta).toHaveBeenCalledTimes(2);
      expect(searchWithMeta).toHaveBeenCalledWith(
        'q-found',
        [found.knowledgeBaseId],
        'ws-1',
        { topK: 5, threshold: 0.2 },
      );
    });
  });

  describe('checkGate', () => {
    const report = {
      maxK: 5,
      overall: {
        count: 2,
        recall: { 1: 0.2, 5: 0.6 },
        precision: { 5: NaN },
        hitRate: {},
        ndcg: {},
        mrr: 0.5,
      },
    } as unknown as EvalReport;
    const argv = process.argv;

    afterEach(() => {
      process.argv = argv;
    });

    it.each([
      ['게이트를 쓰지 않으면 0', [], 0],
      ['기준값이 없으면 0', ['--fail-metric', 'recall'], 0],
      [
        '가장 큰 k 의 지표가 기준과 같으면 0',
        ['--fail-metric=recall', '--fail-under=0.6'],
        0,
      ],
      [
        '고른 k 의 지표가 기준에 못 미치면 4',
        ['--fail-metric=recall', '--fail-k=1', '--fail-under=0.6'],
        4,
      ],
      [
        'mrr 은 k 를 무시한다',
        ['--fail-metric=mrr', '--fail-k=1', '--fail-under=0.5'],
        0,
      ],
      ['지표 값이 없으면 3', ['--fail-metric=hitRate', '--fail-under=0.1'], 3],
      ['지표가 NaN 이면 3', ['--fail-metric=precision', '--fail-under=0.1'], 3],
      ['모르는 지표면 3', ['--fail-metric=f1', '--fail-under=0.1'], 3],
      [
        '기준값이 숫자가 아니면 3',
        ['--fail-metric=recall', '--fail-under=high'],
        3,
      ],
      ['기준값이 비었으면 3', ['--fail-metric=recall', '--fail-under='], 3],
    ])('%s', (_name, flags, exitCode) => {
      process.argv = ['node', 'eval-retrieval.ts', ...flags];
      expect(checkGate(report)).toBe(exitCode);
    });

    it('평가한 항목이 없으면 3', () => {
      process.argv = [
        'node',
        'eval-retrieval.ts',
        '--fail-metric=mrr',
        '--fail-under=0',
      ];
      const empty = { ...report, overall: { ...report.overall, count: 0 } };
      expect(checkGate(empty)).toBe(3);
    });
  });
});
