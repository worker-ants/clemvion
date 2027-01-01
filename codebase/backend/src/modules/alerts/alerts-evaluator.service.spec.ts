import { AlertsEvaluatorService } from './alerts-evaluator.service';
import type { AlertRule } from './entities/alert-rule.entity';
import { buildSopMetricsReport } from '../sop/metrics/sop-metrics-report';

// 지표 계산은 `sop-metrics-report.spec.ts` 와 e2e 가 본다. 여기서는 평가기가 리포트를 어떻게 읽는지만 본다.
jest.mock('../sop/metrics/sop-metrics-report', () => ({
  buildSopMetricsReport: jest.fn(),
}));

type Mock = jest.Mock;

function makeRule(partial: Partial<AlertRule>): AlertRule {
  return {
    id: 'rule-1',
    workspaceId: 'ws-1',
    workflowId: null,
    procedureBookId: null,
    type: 'failure_rate',
    threshold: '50',
    window: 'PT1H',
    channel: 'in_app',
    enabled: true,
    lastTriggeredAt: null,
    createdBy: 'user-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...partial,
  };
}

interface QbStub {
  innerJoin: Mock;
  select: Mock;
  where: Mock;
  andWhere: Mock;
  clone: Mock;
  getCount: Mock;
  getRawOne: Mock;
}

function createQbStub(opts: {
  totalCount?: number;
  failedCount?: number;
  rawAvg?: string | null;
  rawSum?: string | null;
}): QbStub {
  const stub: QbStub = {
    innerJoin: jest.fn(() => stub),
    select: jest.fn(() => stub),
    where: jest.fn(() => stub),
    andWhere: jest.fn(() => stub),
    clone: jest.fn(),
    getCount: jest.fn(),
    getRawOne: jest.fn(),
  };
  // Distinguish "total" call from "failed" call: getCount is called twice for
  // failure_rate (once before clone, once on the cloned qb). The cloned stub
  // returns `failedCount`.
  let totalCallCount = 0;
  stub.getCount.mockImplementation(() => {
    totalCallCount += 1;
    return Promise.resolve(opts.totalCount ?? 0);
  });
  stub.clone.mockImplementation(() => {
    const failedStub = { ...stub };
    failedStub.andWhere = jest.fn(() => failedStub);
    failedStub.getCount = jest.fn().mockResolvedValue(opts.failedCount ?? 0);
    return failedStub;
  });
  stub.getRawOne.mockResolvedValue(
    opts.rawAvg !== undefined
      ? { avg: opts.rawAvg }
      : opts.rawSum !== undefined
        ? { sum: opts.rawSum }
        : null,
  );
  // touch totalCallCount to keep it referenced
  void totalCallCount;
  return stub;
}

const buildReport = buildSopMetricsReport as unknown as Mock;

/** 평가기가 읽는 필드만 채운 SOP 지표 리포트 */
function sopReport(opts: {
  violations?: [number, number, number];
  undecided?: [number, number, number];
  tools?: { calls: number; failed: number }[];
}) {
  const counts = ([a, b, c]: [number, number, number]) => ({
    unconfirmed_state_change: a,
    unchecked_owner_call: b,
    unverified_principal: c,
  });
  return {
    violations: { counts: counts(opts.violations ?? [0, 0, 0]) },
    undecidedViolations: { counts: counts(opts.undecided ?? [0, 0, 0]) },
    metrics: { toolCallFailure: opts.tools ?? [] },
  };
}

describe('AlertsEvaluatorService.run', () => {
  let evaluator: AlertsEvaluatorService;
  let ruleRepo: Record<string, Mock>;
  let executionRepo: Record<string, Mock>;
  let llmUsageRepo: Record<string, Mock>;
  let workflowRepo: Record<string, Mock>;
  let notificationsService: { createMany: Mock; hasRecentByResource: Mock };
  let workspacesService: { findAdminUserIds: Mock };
  let queue: Record<string, Mock>;
  let bookRepo: Record<string, Mock>;
  /** 발사를 차지하는 조건부 UPDATE. 조건이 실제로 거르는지는 `alert-rule-dispatch.e2e-spec.ts` 가 본다. */
  let claim: Record<'update' | 'set' | 'where' | 'andWhere' | 'execute', Mock>;
  const dataSource = { query: jest.fn() };

  beforeEach(() => {
    buildReport.mockReset();
    claim = {
      update: jest.fn(() => claim),
      set: jest.fn(() => claim),
      where: jest.fn(() => claim),
      andWhere: jest.fn(() => claim),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    ruleRepo = {
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn(() => claim),
    };
    executionRepo = { createQueryBuilder: jest.fn() };
    llmUsageRepo = { createQueryBuilder: jest.fn() };
    workflowRepo = { findOne: jest.fn().mockResolvedValue(null) };
    bookRepo = { findOne: jest.fn().mockResolvedValue(null) };
    notificationsService = {
      createMany: jest.fn().mockResolvedValue(undefined),
      // W-75 — 후속 신규 메서드. 본 spec 은 직접 호출하지 않아도 NotificationsService
      // 가 변경되어도 런타임 에러가 나지 않도록 mock surface 를 동기화한다.
      hasRecentByResource: jest.fn().mockResolvedValue(false),
      // dismiss 도입 (spec/data-flow/8-notifications.md §4) — surface 동기화.
      dismiss: jest.fn(),
      dismissAll: jest.fn().mockResolvedValue({ affected: 0 }),
    };
    workspacesService = {
      findAdminUserIds: jest.fn().mockResolvedValue(['admin-1', 'admin-2']),
    };
    queue = { upsertJobScheduler: jest.fn() };

    evaluator = new AlertsEvaluatorService(
      ruleRepo as never,
      executionRepo as never,
      llmUsageRepo as never,
      workflowRepo as never,
      notificationsService as never,
      workspacesService as never,
      queue as never,
      dataSource as never,
      bookRepo as never,
    );
  });

  it('does nothing when there are no enabled rules', async () => {
    const count = await evaluator.run(new Date());
    expect(count).toBe(0);
    expect(notificationsService.createMany).not.toHaveBeenCalled();
  });

  it('skips failure_rate evaluation when sample size is too small', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'failure_rate', threshold: '10' }),
    ]);
    executionRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ totalCount: 3, failedCount: 3 }),
    );

    const count = await evaluator.run(new Date('2026-04-16T00:00:00Z'));
    expect(count).toBe(0);
    expect(notificationsService.createMany).not.toHaveBeenCalled();
  });

  it('dispatches notifications when failure rate exceeds threshold', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'failure_rate', threshold: '50' }),
    ]);
    executionRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ totalCount: 10, failedCount: 7 }),
    );

    const count = await evaluator.run(new Date('2026-04-16T00:00:00Z'));
    expect(count).toBe(2); // two admins
    expect(notificationsService.createMany).toHaveBeenCalledTimes(1);
    const entries = notificationsService.createMany.mock.calls[0][0] as Array<{
      type: string;
      userId: string;
    }>;
    expect(entries).toHaveLength(2);
    expect(entries[0].type).toBe('alert_failure_rate');
    // 평가하는 동안 사용자가 고친 값을 덮지 않도록 발사 시각만 쓴다. 규칙이 지워졌으면 다시 만들지 않는다.
    expect(claim.execute).toHaveBeenCalledTimes(1);
    expect(claim.set).toHaveBeenCalledWith({
      lastTriggeredAt: new Date('2026-04-16T00:00:00Z'),
    });
    expect(ruleRepo.update).not.toHaveBeenCalled();
  });

  // 7 / 100 * 100 은 7.000000000000001 이다. 100 을 먼저 곱하면 7 이다.
  it('임계치와 정확히 같은 실행 실패율은 알리지 않는다', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'failure_rate', threshold: '7.0000' }),
    ]);
    executionRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ totalCount: 100, failedCount: 7 }),
    );

    expect(await evaluator.run(new Date('2026-04-16T00:00:00Z'))).toBe(0);
    expect(notificationsService.createMany).not.toHaveBeenCalled();
  });

  // 근거: NERV `CLE-OBS-STATS` 「지표 정의」. 통계 화면의 실패율과 같은 식이다.
  it('실행 실패율은 failed 만 세고 분모는 상태를 가리지 않는다', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'failure_rate', threshold: '50' }),
    ]);
    const totalQb = createQbStub({ totalCount: 10, failedCount: 0 });
    executionRepo.createQueryBuilder.mockReturnValue(totalQb);

    await evaluator.run(new Date('2026-04-16T00:00:00Z'));

    const conditions = [
      ...totalQb.where.mock.calls,
      ...totalQb.andWhere.mock.calls,
    ].map(([condition]) => String(condition));
    expect(conditions).toContain('e.started_at >= :since');
    expect(conditions.filter((c) => c.includes('status'))).toEqual([]);

    const failedQb = totalQb.clone.mock.results[0].value as QbStub;
    expect(failedQb.andWhere.mock.calls).toEqual([
      ['e.status = :status', { status: 'failed' }],
    ]);
  });

  // 근거: NERV `CLE-OBS-NOTIFY-RULES` 「알림 규칙 평가」의 발사 순서, REQ-NOTIFY-048.
  describe('발사 순서', () => {
    const NOW = new Date('2026-12-25T00:00:00Z');
    const breached = (partial: Partial<AlertRule> = {}) => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'duration', threshold: '1000', ...partial }),
      ]);
      executionRepo.createQueryBuilder.mockReturnValue(
        createQbStub({ rawAvg: '2500' }),
      );
    };

    it('발사를 차지한 뒤에 알림을 저장한다', async () => {
      breached();
      expect(await evaluator.run(NOW)).toBe(2);
      expect(claim.execute.mock.invocationCallOrder[0]).toBeLessThan(
        notificationsService.createMany.mock.invocationCallOrder[0],
      );
    });

    it('다른 평가가 먼저 차지했으면 보내지 않는다', async () => {
      breached();
      claim.execute.mockResolvedValue({ affected: 0 });
      expect(await evaluator.run(NOW)).toBe(0);
      expect(notificationsService.createMany).not.toHaveBeenCalled();
      expect(ruleRepo.update).not.toHaveBeenCalled();
    });

    it('수신자가 없으면 발사 시각을 쓰지 않는다', async () => {
      breached();
      workspacesService.findAdminUserIds.mockResolvedValue([]);
      expect(await evaluator.run(NOW)).toBe(0);
      expect(notificationsService.createMany).not.toHaveBeenCalled();
      expect(claim.execute).not.toHaveBeenCalled();
      expect(ruleRepo.update).not.toHaveBeenCalled();
    });

    it.each([null, new Date('2026-12-24T00:00:00Z')])(
      '알림 저장이 실패하면 발사 시각을 차지하기 전 값(%s)으로 되돌린다',
      async (lastTriggeredAt) => {
        breached({ lastTriggeredAt });
        notificationsService.createMany.mockRejectedValue(new Error('boom'));
        expect(await evaluator.run(NOW)).toBe(0);
        // 그 사이 다른 평가가 쓴 값은 건드리지 않도록 내가 쓴 시각일 때만 되돌린다
        expect(ruleRepo.update).toHaveBeenCalledTimes(1);
        expect(ruleRepo.update).toHaveBeenCalledWith(
          { id: 'rule-1', lastTriggeredAt: NOW },
          { lastTriggeredAt },
        );
      },
    );

    it('되돌리기까지 실패해도 다음 규칙은 평가한다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ id: 'rule-bad', type: 'duration', threshold: '1000' }),
        makeRule({ id: 'rule-good', type: 'duration', threshold: '1000' }),
      ]);
      executionRepo.createQueryBuilder.mockImplementation(() =>
        createQbStub({ rawAvg: '2500' }),
      );
      notificationsService.createMany.mockRejectedValueOnce(new Error('boom'));
      ruleRepo.update.mockRejectedValue(new Error('db down'));
      expect(await evaluator.run(NOW)).toBe(2);
      expect(notificationsService.createMany).toHaveBeenCalledTimes(2);
    });

    it('저장된 평가 기간 0 은 1시간으로 읽어 그동안 다시 보내지 않는다', async () => {
      breached({
        window: 'PT0S',
        lastTriggeredAt: new Date(NOW.getTime() - 59 * 60 * 1000),
      });
      expect(await evaluator.run(NOW)).toBe(0);
      expect(claim.execute).not.toHaveBeenCalled();
    });
  });

  // 근거: NERV `CLE-OBS-NOTIFY-RULES` 「알림 규칙 평가」의 알림 문구의 대상.
  describe('알림 문구의 대상', () => {
    const NOW = new Date('2026-12-25T00:00:00Z');
    const message = async (partial: Partial<AlertRule>) => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'duration', threshold: '1000', ...partial }),
      ]);
      executionRepo.createQueryBuilder.mockReturnValue(
        createQbStub({ rawAvg: '2500' }),
      );
      await evaluator.run(NOW);
      return (
        notificationsService.createMany.mock.calls[0][0] as {
          message: string;
        }[]
      )[0].message;
    };

    it('워크플로우를 이름으로 적는다', async () => {
      workflowRepo.findOne.mockResolvedValue({ id: 'wf-1', name: '환불 접수' });
      const text = await message({ workflowId: 'wf-1' });
      expect(text).toContain('워크플로우 「환불 접수」');
      expect(text).not.toContain('wf-1');
      expect(workflowRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'wf-1', workspaceId: 'ws-1' },
        }),
      );
    });

    it('이름을 찾지 못하면 id 를 적는다', async () => {
      expect(await message({ workflowId: 'wf-1' })).toContain(
        '워크플로우(wf-1)',
      );
    });

    it('대상이 없으면 이름을 조회하지 않는다', async () => {
      expect(await message({})).toContain('워크스페이스 전체');
      expect(workflowRepo.findOne).not.toHaveBeenCalled();
      expect(bookRepo.findOne).not.toHaveBeenCalled();
    });
  });

  it('does not refire while still in cooldown window', async () => {
    const now = new Date('2026-04-16T00:30:00Z');
    // lastTriggered 10 minutes ago, window is PT1H, so still cooling down
    const lastTriggered = new Date(now.getTime() - 10 * 60 * 1000);
    ruleRepo.find.mockResolvedValue([
      makeRule({
        type: 'failure_rate',
        threshold: '50',
        window: 'PT1H',
        lastTriggeredAt: lastTriggered,
      }),
    ]);
    executionRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ totalCount: 10, failedCount: 9 }),
    );

    const count = await evaluator.run(now);
    expect(count).toBe(0);
    expect(notificationsService.createMany).not.toHaveBeenCalled();
  });

  it('dispatches when avg duration exceeds threshold', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'duration', threshold: '1000' }),
    ]);
    executionRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ rawAvg: '2500' }),
    );

    const count = await evaluator.run(new Date('2026-04-16T00:00:00Z'));
    expect(count).toBe(2);
    const entries = notificationsService.createMany.mock.calls[0][0] as Array<{
      type: string;
    }>;
    expect(entries[0].type).toBe('alert_duration');
  });

  // duration 규칙의 값은 완료 실행 duration_ms(전체 경과) 평균이라 입력 대기 시간이
  // 들어간다. 통계 · 대시보드와 같은 이름 「평균 전체 경과」로 알린다 (CLE-T-42VJAY).
  it('names the duration breach as average total elapsed', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'duration', threshold: '1000' }),
    ]);
    executionRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ rawAvg: '2500' }),
    );

    await evaluator.run(new Date('2026-04-16T00:00:00Z'));
    const entries = notificationsService.createMany.mock.calls[0][0] as Array<{
      title: string;
      message: string;
    }>;
    expect(entries[0].title).toBe('평균 전체 경과 임계값 초과');
    expect(entries[0].message).toContain('평균 전체 경과가 2500ms');
    expect(entries[0].message).not.toContain('평균 실행 시간');
  });

  it('dispatches when LLM cost exceeds threshold', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ type: 'llm_cost', threshold: '5', window: 'P1D' }),
    ]);
    llmUsageRepo.createQueryBuilder.mockReturnValue(
      createQbStub({ rawSum: '12.34' }),
    );

    const count = await evaluator.run(new Date('2026-04-16T00:00:00Z'));
    expect(count).toBe(2);
    const entries = notificationsService.createMany.mock.calls[0][0] as Array<{
      type: string;
    }>;
    expect(entries[0].type).toBe('alert_llm_cost');
  });

  it('continues other rules when one rule throws', async () => {
    ruleRepo.find.mockResolvedValue([
      makeRule({ id: 'rule-bad', type: 'failure_rate' }),
      makeRule({ id: 'rule-good', type: 'duration', threshold: '1000' }),
    ]);
    let callIdx = 0;
    executionRepo.createQueryBuilder.mockImplementation(() => {
      if (callIdx++ === 0) throw new Error('boom');
      return createQbStub({ rawAvg: '5000' });
    });

    const count = await evaluator.run(new Date('2026-04-16T00:00:00Z'));
    expect(count).toBe(2);
  });

  // 근거: NERV `CLE-OBS-NOTIFY-RULES` 「SOP 유형의 평가」, REQ-NOTIFY-055 ~ 058.
  describe('SOP 유형', () => {
    const NOW = new Date('2026-12-25T00:00:00Z');
    const entry = () =>
      (
        notificationsService.createMany.mock.calls[0][0] as Array<{
          type: string;
          title: string;
          message: string;
          resourceType: string;
          resourceId: string;
        }>
      )[0];

    it('위반이 임계치 0 보다 많으면 세 종류의 합으로 알린다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'sop_violation', threshold: '0.0000' }),
      ]);
      buildReport.mockResolvedValue(sopReport({ violations: [1, 2, 3] }));

      expect(await evaluator.run(NOW)).toBe(2);
      expect(buildReport).toHaveBeenCalledWith(dataSource, {
        workspaceId: 'ws-1',
        from: new Date('2026-12-24T23:00:00Z'),
        to: NOW,
        bookId: null,
      });
      expect(entry()).toMatchObject({
        type: 'alert_sop_violation',
        resourceType: 'alert_rule',
        resourceId: 'rule-1',
      });
      expect(entry().message).toContain('워크스페이스 전체');
      expect(entry().message).toContain('PT1H');
      expect(entry().message).toContain('6건');
      expect(entry().message).toContain('임계값 0건');
      expect(claim.set).toHaveBeenCalledWith({ lastTriggeredAt: NOW });
    });

    it('위반이 0건이면 미판정이 있어도 알리지 않는다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'sop_violation', threshold: '0.0000' }),
      ]);
      buildReport.mockResolvedValue(sopReport({ undecided: [4, 0, 1] }));

      expect(await evaluator.run(NOW)).toBe(0);
      expect(buildReport).toHaveBeenCalledTimes(1);
      expect(notificationsService.createMany).not.toHaveBeenCalled();
    });

    it('절차집으로 좁힌 규칙은 그 절차집만 집계하고 본문에 절차집 이름을 싣는다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({
          type: 'sop_violation',
          threshold: '0',
          procedureBookId: 'book-1',
        }),
      ]);
      buildReport.mockResolvedValue(sopReport({ violations: [1, 0, 0] }));
      bookRepo.findOne.mockResolvedValue({ id: 'book-1', name: '환불 절차' });

      expect(await evaluator.run(NOW)).toBe(2);
      expect(buildReport).toHaveBeenCalledWith(
        dataSource,
        expect.objectContaining({ bookId: 'book-1' }),
      );
      expect(bookRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'book-1', workspaceId: 'ws-1' },
        }),
      );
      expect(entry().message).toContain('절차집 「환불 절차」');
      expect(entry().message).not.toContain('book-1');
      expect(entry().message).not.toContain('워크스페이스 전체');
    });

    it('도구 호출 실패율은 모든 도구의 실패 합 ÷ 호출 합이다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'sop_tool_failure_rate', threshold: '20' }),
      ]);
      // 도구별 실패율의 평균은 60.5% 이고 합으로 낸 값은 25% 다
      buildReport.mockResolvedValue(
        sopReport({
          tools: [
            { calls: 19, failed: 4 },
            { calls: 1, failed: 1 },
          ],
        }),
      );

      expect(await evaluator.run(NOW)).toBe(2);
      expect(entry().type).toBe('alert_sop_tool_failure_rate');
      expect(entry().message).toContain('25.0%');
      expect(entry().message).toContain('임계값 20%');
    });

    it('도구 호출이 5건 미만이면 평가하지 않고 5건이면 평가한다', async () => {
      const rule = () =>
        makeRule({ type: 'sop_tool_failure_rate', threshold: '10' });
      ruleRepo.find.mockResolvedValue([rule()]);
      buildReport.mockResolvedValue(
        sopReport({
          tools: [
            { calls: 3, failed: 3 },
            { calls: 1, failed: 1 },
          ],
        }),
      );
      expect(await evaluator.run(NOW)).toBe(0);

      ruleRepo.find.mockResolvedValue([rule()]);
      buildReport.mockResolvedValue(
        sopReport({
          tools: [
            { calls: 3, failed: 3 },
            { calls: 2, failed: 1 },
          ],
        }),
      );
      expect(await evaluator.run(NOW)).toBe(2);
    });

    it('임계치와 정확히 같은 실패율은 알리지 않는다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'sop_tool_failure_rate', threshold: '7.0000' }),
      ]);
      // (7 / 100) * 100 은 부동소수점으로 7.000000000000001 이다
      buildReport.mockResolvedValue(
        sopReport({ tools: [{ calls: 100, failed: 7 }] }),
      );
      expect(await evaluator.run(NOW)).toBe(0);
    });

    it('재발사 억제 중인 SOP 규칙은 지표를 계산하지 않는다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({
          type: 'sop_violation',
          threshold: '0',
          lastTriggeredAt: new Date(NOW.getTime() - 59 * 60 * 1000),
        }),
      ]);
      buildReport.mockResolvedValue(sopReport({ violations: [1, 0, 0] }));

      expect(await evaluator.run(NOW)).toBe(0);
      expect(buildReport).not.toHaveBeenCalled();
    });

    it('재발사 억제가 끝나면 다시 계산해 알린다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({
          type: 'sop_violation',
          threshold: '0',
          lastTriggeredAt: new Date(NOW.getTime() - 60 * 60 * 1000),
        }),
      ]);
      buildReport.mockResolvedValue(sopReport({ violations: [1, 0, 0] }));

      expect(await evaluator.run(NOW)).toBe(2);
    });

    it('워크스페이스 · 절차집 · 평가 기간이 같은 규칙은 계산 결과를 함께 쓴다', async () => {
      const day = { type: 'sop_violation', threshold: '0' } as const;
      ruleRepo.find.mockResolvedValue([
        makeRule({ ...day, id: 'a', window: 'P1D' }),
        // 표기가 달라도 같은 24시간이다
        makeRule({
          ...day,
          id: 'b',
          type: 'sop_tool_failure_rate',
          window: 'PT24H',
        }),
        makeRule({ ...day, id: 'c', window: 'PT1H' }),
        makeRule({ ...day, id: 'd', window: 'P1D', procedureBookId: 'book-1' }),
        makeRule({ ...day, id: 'e', window: 'P1D', workspaceId: 'ws-2' }),
      ]);
      buildReport.mockResolvedValue(
        sopReport({
          violations: [1, 0, 0],
          tools: [{ calls: 10, failed: 10 }],
        }),
      );

      // 규칙 다섯 × 관리자 둘
      expect(await evaluator.run(NOW)).toBe(10);
      expect(buildReport).toHaveBeenCalledTimes(4);

      // 다음 평가는 새로 계산한다
      buildReport.mockClear();
      ruleRepo.find.mockResolvedValue([makeRule({ ...day, window: 'P1D' })]);
      await evaluator.run(NOW);
      expect(buildReport).toHaveBeenCalledTimes(1);
    });

    it('SOP 지표 계산이 실패해도 다음 규칙은 평가한다', async () => {
      ruleRepo.find.mockResolvedValue([
        makeRule({ id: 'rule-bad', type: 'sop_violation', threshold: '0' }),
        makeRule({ id: 'rule-good', type: 'duration', threshold: '1000' }),
      ]);
      buildReport.mockRejectedValue(new Error('boom'));
      executionRepo.createQueryBuilder.mockReturnValue(
        createQbStub({ rawAvg: '5000' }),
      );

      expect(await evaluator.run(NOW)).toBe(2);
      expect(entry().type).toBe('alert_duration');
    });

    it('기존 세 유형은 재발사 억제 중에도 지금처럼 먼저 집계하고 SOP 지표를 읽지 않는다', async () => {
      const lastTriggeredAt = new Date(NOW.getTime() - 60 * 1000);
      ruleRepo.find.mockResolvedValue([
        makeRule({ type: 'failure_rate', lastTriggeredAt }),
        makeRule({ type: 'duration', lastTriggeredAt }),
        makeRule({ type: 'llm_cost', lastTriggeredAt }),
      ]);
      executionRepo.createQueryBuilder.mockReturnValue(
        createQbStub({ totalCount: 10, failedCount: 9, rawAvg: '5000' }),
      );
      llmUsageRepo.createQueryBuilder.mockReturnValue(
        createQbStub({ rawSum: '99' }),
      );

      expect(await evaluator.run(NOW)).toBe(0);
      expect(executionRepo.createQueryBuilder).toHaveBeenCalledTimes(2);
      expect(llmUsageRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(buildReport).not.toHaveBeenCalled();
    });
  });
});
