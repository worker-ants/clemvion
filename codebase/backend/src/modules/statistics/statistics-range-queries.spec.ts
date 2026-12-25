import type { Repository } from 'typeorm';
import type { Execution } from '../executions/entities/execution.entity';
import type { LlmUsageLog } from '../llm/entities/llm-usage-log.entity';
import type { NodeExecution } from '../node-executions/entities/node-execution.entity';
import type { Workflow } from '../workflows/entities/workflow.entity';
import type { WorkspacesService } from '../workspaces/workspaces.service';
import type { QueryStatisticsDto } from './dto/query-statistics.dto';
import { StatisticsDateRangeResolver } from './statistics-date-range';
import { StatisticsService } from './statistics.service';

/**
 * 실행 탭의 집계 여섯이 모두 같은 구간을 쓰는지 본다. 하나만 옛 해석으로 남아도 합계와 그래프가 어긋난다.
 * SQL 이 실제로 도는지는 `test/statistics-date-range.e2e-spec.ts` 가 본다.
 * 근거: NERV `CLE-OBS-STATS` 「기간 해석」, REQ-STATS-030 · 031.
 */
describe('StatisticsService 의 구간 조건', () => {
  const getWorkspaceTimezone = jest.fn();
  let calls: Array<[method: string, args: unknown[]]>;

  /** 부른 메서드와 인자를 모으는 쿼리 빌더 */
  const builder = () => {
    const qb: Record<string, unknown> = {};
    for (const method of [
      'innerJoin',
      'select',
      'where',
      'andWhere',
      'groupBy',
      'addGroupBy',
      'orderBy',
      'addOrderBy',
      'limit',
      'setParameter',
    ]) {
      qb[method] = (...args: unknown[]) => {
        calls.push([method, args]);
        return qb;
      };
    }
    qb.getRawOne = () => Promise.resolve({});
    qb.getRawMany = () => Promise.resolve([]);
    qb.getCount = () => Promise.resolve(0);
    return qb;
  };
  const repository = <T extends object>() =>
    ({ createQueryBuilder: builder }) as unknown as Repository<T>;

  const service = new StatisticsService(
    repository<Workflow>(),
    repository<Execution>(),
    repository<NodeExecution>(),
    repository<LlmUsageLog>(),
    new StatisticsDateRangeResolver({
      getWorkspaceTimezone,
    } as unknown as WorkspacesService),
  );

  /** `:startDate` · `:endDate` 를 쓴 조건과 그 값 */
  const rangeConditions = () =>
    calls
      .filter(
        ([method, [sql]]) =>
          method === 'andWhere' && /:(startDate|endDate)\b/.test(String(sql)),
      )
      .map(([, [sql, params]]) => [
        sql,
        Object.values(params as Record<string, Date>).map((d) =>
          d.toISOString(),
        ),
      ]);

  beforeEach(() => {
    calls = [];
    getWorkspaceTimezone.mockReset();
    getWorkspaceTimezone.mockResolvedValue('America/New_York');
  });

  const aggregates: Array<
    [string, string, (query: QueryStatisticsDto) => Promise<unknown>]
  > = [
    ['요약', 'e.started_at', (q) => service.getSummary('ws-1', q)],
    [
      '실행 추이',
      'e.started_at',
      (q) => service.getExecutionsByPeriod('ws-1', q),
    ],
    ['오류', 'e.started_at', (q) => service.getErrors('ws-1', q)],
    [
      '상위 워크플로우',
      'e.started_at',
      (q) => service.getTopWorkflows('ws-1', q),
    ],
    ['노드별', 'e.started_at', (q) => service.getNodeStats('ws-1', q)],
    [
      '토큰 사용량',
      'u.created_at',
      (q) => service.getLlmUsageSummary('ws-1', q),
    ],
    [
      '일별 토큰 사용량',
      'u.created_at',
      (q) => service.getLlmUsageTimeseries('ws-1', q),
    ],
  ];

  it.each(aggregates)(
    '%s: 날짜만 오면 종료일 다음 날 0시를 뺀다',
    async (_, column, run) => {
      await run({
        period: 'custom',
        startDate: '2026-12-20',
        endDate: '2026-12-25',
        workflowId: 'wf-1',
      });
      expect(getWorkspaceTimezone).toHaveBeenCalledWith('ws-1');
      expect(rangeConditions()).toEqual([
        [`${column} >= :startDate`, ['2026-12-20T05:00:00.000Z']],
        [`${column} < :endDate`, ['2026-12-26T05:00:00.000Z']],
      ]);
    },
  );

  it.each(aggregates)(
    '%s: 시각까지 오면 끝 시각을 넣는다',
    async (_, column, run) => {
      await run({
        period: 'custom',
        startDate: '2026-12-20T01:00:00Z',
        endDate: '2026-12-25T02:00:00Z',
        workflowId: 'wf-1',
      });
      expect(rangeConditions()).toEqual([
        [`${column} >= :startDate`, ['2026-12-20T01:00:00.000Z']],
        [`${column} <= :endDate`, ['2026-12-25T02:00:00.000Z']],
      ]);
    },
  );

  it.each([
    [
      '실행 추이',
      'e.started_at',
      () => service.getExecutionsByPeriod('ws-1', { period: '7d' }),
    ],
    [
      '일별 토큰 사용량',
      'u.created_at',
      () => service.getLlmUsageTimeseries('ws-1', { period: '7d' }),
    ],
  ])('%s 는 워크스페이스 시간대의 날짜로 묶는다', async (_, column, run) => {
    getWorkspaceTimezone.mockResolvedValue('+09:00');
    await run();
    const expression = `TO_CHAR(${column} AT TIME ZONE CAST(:timezone AS text), 'YYYY-MM-DD')`;
    const args = (method: string) =>
      calls.filter(([m]) => m === method).map(([, a]) => a);
    expect((args('select')[0][0] as string[])[0]).toBe(`${expression} AS date`);
    expect(args('groupBy')).toEqual([[expression]]);
    // 오프셋은 PostgreSQL 의 부호로 바꿔 넘긴다.
    expect(args('setParameter')).toEqual([['timezone', '-09:00']]);
  });

  it('조건에는 컬럼을 그대로 쓴다(시작 시각 인덱스)', async () => {
    for (const [, , run] of aggregates) {
      await run({ period: '7d', workflowId: 'wf-1' });
    }
    const conditions = calls
      .filter(([method]) => method === 'andWhere' || method === 'where')
      .map(([, [sql]]) => String(sql));
    expect(conditions.filter((sql) => /TIME ZONE|TO_CHAR/.test(sql))).toEqual(
      [],
    );
  });
});
