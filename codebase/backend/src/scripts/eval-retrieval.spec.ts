import type { EvalReport } from '../modules/knowledge-base/eval/retrieval-metrics';
import { checkGate, loadWorkspaceIds } from './eval-retrieval';

const KB_1 = '6f1d1c1e-0000-4000-8000-00000000000a';
const KB_2 = '6f1d1c1e-0000-4000-8000-00000000000b';

describe('eval-retrieval', () => {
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

    it('조회에 실패하면 빈 표를 돌려준다', async () => {
      const query = jest.fn().mockRejectedValue(new Error('down'));
      await expect(loadWorkspaceIds({ query }, [KB_1])).resolves.toEqual(
        new Map(),
      );
    });
  });

  describe('checkGate', () => {
    const report = {
      maxK: 5,
      overall: {
        recall: { 1: 0.2, 5: 0.6 },
        precision: { 5: NaN },
        hitRate: {},
        ndcg: {},
        mrr: 0.5,
      },
    } as unknown as EvalReport;
    const argv = process.argv;

    beforeEach(() => {
      for (const method of ['log', 'warn', 'error'] as const) {
        jest.spyOn(console, method).mockImplementation(() => undefined);
      }
    });
    afterEach(() => {
      process.argv = argv;
      jest.restoreAllMocks();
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
    ])('%s', (_name, flags, exitCode) => {
      process.argv = ['node', 'eval-retrieval.ts', ...flags];
      expect(checkGate(report)).toBe(exitCode);
    });
  });
});
