import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { parseIso8601Duration } from './alert-rule-window';
import {
  AlertRule,
  AlertRuleType,
  isSopAlertRuleType,
} from './entities/alert-rule.entity';
import { Execution } from '../executions/entities/execution.entity';
import { LlmUsageLog } from '../llm/entities/llm-usage-log.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { ProcedureBook } from '../sop/procedure-books/entities/procedure-book.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
// 배럴(`sop/metrics`)은 스크립트만 가져온다(`sop-metrics-nest-boundary.spec.ts`).
import {
  buildSopMetricsReport,
  type SopMetricsReport,
} from '../sop/metrics/sop-metrics-report';

export const ALERTS_EVALUATOR_QUEUE = 'alerts-evaluator';

interface AlertsJobData {
  triggeredAt: string;
}

interface BreachInfo {
  rule: AlertRule;
  observedValue: number;
  windowMs: number;
}

/** 한 번의 평가 안에서 함께 쓰는 SOP 지표. 키는 워크스페이스 · 절차집 · 평가 기간이다. */
type SopReportCache = Map<string, Promise<SopMetricsReport>>;

/** 비율을 평가하는 최소 표본. 1건 중 1건 실패가 50% 규칙을 울리지 않게 한다. */
const MIN_RATE_SAMPLES = 5;

const RUN_PATTERN_EVERY_5_MIN = '*/5 * * * *';

/**
 * Evaluates alert_rule rows on a 5-minute schedule and emits notifications
 * for breached rules. Mirrors the IntegrationExpiryScannerService pattern:
 * a single Worker consumes a repeatable job and runs the evaluation loop.
 *
 * Cooldown: a rule cannot re-fire while still within its own evaluation window
 * after a prior trigger. This prevents notification spam on persistent breaches
 * — the user gets one alert per window, not one per 5-min tick. 평가가 겹칠 때는 발사 시각을 쓰는 조건부 UPDATE
 * (`claimDispatch`)가 같은 조건을 다시 보고 하나만 통과시킨다.
 *
 * SOP 유형(NERV `CLE-OBS-NOTIFY-RULES` 「SOP 유형의 평가」)은 통계 화면 · 리포트 명령과 같은 계산
 * (`buildSopMetricsReport`)을 쓴다. 이 계산은 다른 유형의 집계보다 무거워서 재발사 억제 중인 규칙은 계산하지 않고
 * 같은 조건의 규칙은 결과를 함께 쓴다.
 */
@Injectable()
@Processor(ALERTS_EVALUATOR_QUEUE)
export class AlertsEvaluatorService extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(AlertsEvaluatorService.name);

  constructor(
    @InjectRepository(AlertRule)
    private readonly ruleRepository: Repository<AlertRule>,
    @InjectRepository(Execution)
    private readonly executionRepository: Repository<Execution>,
    @InjectRepository(LlmUsageLog)
    private readonly llmUsageRepository: Repository<LlmUsageLog>,
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
    private readonly notificationsService: NotificationsService,
    private readonly workspacesService: WorkspacesService,
    @InjectQueue(ALERTS_EVALUATOR_QUEUE)
    private readonly queue: Queue<AlertsJobData>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(ProcedureBook)
    private readonly procedureBookRepository: Repository<ProcedureBook>,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'alerts-evaluator-5min',
      { pattern: RUN_PATTERN_EVERY_5_MIN, tz: 'UTC' },
      { name: 'evaluate', data: { triggeredAt: new Date().toISOString() } },
    );
    this.logger.log('Registered alerts evaluator (every 5 minutes)');
  }

  async process(job: Job<AlertsJobData>): Promise<void> {
    this.logger.log(`Running alert evaluation (${job.data.triggeredAt})`);
    await this.run(new Date());
  }

  /**
   * Evaluate all enabled rules and dispatch notifications for breaches.
   * Returns the number of notifications created.
   */
  async run(now: Date): Promise<number> {
    const rules = await this.ruleRepository.find({ where: { enabled: true } });
    if (rules.length === 0) return 0;

    const sopReports: SopReportCache = new Map();
    let notificationCount = 0;
    for (const rule of rules) {
      try {
        if (
          isSopAlertRuleType(rule.type) &&
          this.isInCooldown(rule, parseIso8601Duration(rule.window), now)
        ) {
          continue;
        }
        const breach = await this.evaluateRule(rule, now, sopReports);
        if (!breach) continue;
        if (this.isInCooldown(rule, breach.windowMs, now)) continue;
        notificationCount += await this.dispatchBreach(breach, now);
      } catch (err) {
        // Per-rule failure must not abort the rest of the batch — log and move on.
        this.logger.error(
          `Failed to evaluate rule ${rule.id} (${rule.type}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (notificationCount > 0) {
      this.logger.log(
        `Alert evaluation dispatched ${notificationCount} notification(s)`,
      );
    }
    return notificationCount;
  }

  private async evaluateRule(
    rule: AlertRule,
    now: Date,
    sopReports: SopReportCache,
  ): Promise<BreachInfo | null> {
    const windowMs = parseIso8601Duration(rule.window);
    const since = new Date(now.getTime() - windowMs);
    const threshold = Number(rule.threshold);

    let observed: number | null;
    switch (rule.type) {
      case 'failure_rate':
        observed = await this.computeFailureRate(rule, since);
        break;
      case 'duration':
        observed = await this.computeAvgDuration(rule, since);
        break;
      case 'llm_cost':
        observed = await this.computeLlmCost(rule, since);
        break;
      case 'sop_violation':
        observed = sopViolationCount(
          await this.sopReport(rule, since, now, sopReports),
        );
        break;
      case 'sop_tool_failure_rate':
        observed = sopToolFailureRate(
          await this.sopReport(rule, since, now, sopReports),
        );
        break;
      default:
        return null;
    }

    if (observed === null || observed <= threshold) return null;
    return { rule, observedValue: observed, windowMs };
  }

  private async computeFailureRate(
    rule: AlertRule,
    since: Date,
  ): Promise<number | null> {
    const qb = this.executionRepository
      .createQueryBuilder('e')
      .innerJoin(Workflow, 'w', 'w.id = e.workflow_id')
      .where('e.started_at >= :since', { since })
      .andWhere('w.workspace_id = :wsId', { wsId: rule.workspaceId });
    if (rule.workflowId) {
      qb.andWhere('e.workflow_id = :wfId', { wfId: rule.workflowId });
    }
    const total = await qb.getCount();
    // Ignore tiny sample sizes — a 1/1 failure shouldn't trip a 50% rule.
    if (total < MIN_RATE_SAMPLES) return null;

    const failedQb = qb.clone().andWhere('e.status = :status', {
      status: 'failed',
    });
    const failed = await failedQb.getCount();
    return percentOf(failed, total);
  }

  private async computeAvgDuration(
    rule: AlertRule,
    since: Date,
  ): Promise<number | null> {
    const qb = this.executionRepository
      .createQueryBuilder('e')
      .innerJoin(Workflow, 'w', 'w.id = e.workflow_id')
      .select('AVG(e.duration_ms)', 'avg')
      .where('e.started_at >= :since', { since })
      .andWhere('w.workspace_id = :wsId', { wsId: rule.workspaceId })
      .andWhere('e.status = :status', { status: 'completed' })
      .andWhere('e.duration_ms IS NOT NULL');
    if (rule.workflowId) {
      qb.andWhere('e.workflow_id = :wfId', { wfId: rule.workflowId });
    }
    const row = await qb.getRawOne<{ avg: string | null }>();
    if (!row?.avg) return null;
    return Number(row.avg);
  }

  private async computeLlmCost(
    rule: AlertRule,
    since: Date,
  ): Promise<number | null> {
    const qb = this.llmUsageRepository
      .createQueryBuilder('u')
      .select('COALESCE(SUM(u.cost_usd), 0)', 'sum')
      .where('u.created_at >= :since', { since })
      .andWhere('u.workspace_id = :wsId', { wsId: rule.workspaceId });
    if (rule.workflowId) {
      qb.andWhere('u.workflow_id = :wfId', { wfId: rule.workflowId });
    }
    const row = await qb.getRawOne<{ sum: string | null }>();
    if (!row?.sum) return 0;
    return Number(row.sum);
  }

  /** 같은 평가에서 조건이 같은 규칙은 한 번만 계산한다. 계산이 실패하면 그 규칙들이 함께 이번 평가를 건너뛴다. */
  private sopReport(
    rule: AlertRule,
    since: Date,
    now: Date,
    cache: SopReportCache,
  ): Promise<SopMetricsReport> {
    const key = [
      rule.workspaceId,
      rule.procedureBookId ?? '*',
      since.getTime(),
    ].join(':');
    let report = cache.get(key);
    if (!report) {
      report = buildSopMetricsReport(this.dataSource, {
        workspaceId: rule.workspaceId,
        from: since,
        to: now,
        bookId: rule.procedureBookId,
      });
      cache.set(key, report);
    }
    return report;
  }

  private isInCooldown(rule: AlertRule, windowMs: number, now: Date): boolean {
    if (!rule.lastTriggeredAt) return false;
    return now.getTime() - rule.lastTriggeredAt.getTime() < windowMs;
  }

  private async dispatchBreach(breach: BreachInfo, now: Date): Promise<number> {
    const { rule, windowMs } = breach;
    const recipients = await this.workspacesService.findAdminUserIds(
      rule.workspaceId,
    );
    if (recipients.length === 0) return 0;

    const title = titleFor(rule.type);
    const message = messageFor(breach, await this.targetLabel(rule));
    const channel: 'in_app' | 'email' | 'both' =
      rule.channel === 'email' ? 'both' : 'in_app';

    if (!(await this.claimDispatch(rule.id, windowMs, now))) return 0;
    try {
      await this.notificationsService.createMany(
        recipients.map((userId) => ({
          workspaceId: rule.workspaceId,
          userId,
          type: `alert_${rule.type}`,
          title,
          message,
          resourceType: 'alert_rule',
          resourceId: rule.id,
          channel,
        })),
      );
    } catch (err) {
      // 메일 발송 실패는 여기로 오지 않는다. `createMany` 는 알림 행을 저장하지 못했을 때만 던진다.
      await this.releaseDispatch(rule, now);
      throw err;
    }
    return recipients.length;
  }

  /**
   * 발사를 차지한다. 규칙을 읽은 뒤에 다른 평가가 먼저 보냈거나 규칙이 꺼지거나 지워졌으면 바뀌는 행이 없어 `false` 다.
   * 발사 시각만 쓴다. 읽은 규칙을 통째로 저장하면 그 사이 사용자가 고친 값이 되돌아가고 지운 규칙이 다시 생긴다.
   */
  private async claimDispatch(
    ruleId: string,
    windowMs: number,
    now: Date,
  ): Promise<boolean> {
    const { affected } = await this.ruleRepository
      .createQueryBuilder()
      .update()
      .set({ lastTriggeredAt: now })
      .where('id = :ruleId AND enabled = true', { ruleId })
      .andWhere('(last_triggered_at IS NULL OR last_triggered_at <= :cutoff)', {
        cutoff: new Date(now.getTime() - windowMs),
      })
      .execute();
    return !!affected;
  }

  /** 알림을 저장하지 못했으면 발사 시각을 되돌려 다음 평가가 다시 보내게 한다. 그 사이 값이 또 바뀌었으면 두고 나온다. */
  private async releaseDispatch(rule: AlertRule, now: Date): Promise<void> {
    try {
      await this.ruleRepository.update(
        { id: rule.id, lastTriggeredAt: now },
        { lastTriggeredAt: rule.lastTriggeredAt },
      );
    } catch (err) {
      this.logger.error(
        `Failed to restore last_triggered_at of rule ${rule.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** 알림 문구에 적을 대상. 이름을 찾지 못하면 id 를 적는다. */
  private async targetLabel(rule: AlertRule): Promise<string> {
    const { workspaceId, workflowId, procedureBookId } = rule;
    if (workflowId) {
      const workflow = await this.workflowRepository.findOne({
        where: { id: workflowId, workspaceId },
        select: { id: true, name: true },
      });
      return workflow
        ? `워크플로우 「${workflow.name}」`
        : `워크플로우(${workflowId})`;
    }
    if (procedureBookId) {
      const book = await this.procedureBookRepository.findOne({
        where: { id: procedureBookId, workspaceId },
        select: { id: true, name: true },
      });
      return book ? `절차집 「${book.name}」` : `절차집(${procedureBookId})`;
    }
    return '워크스페이스 전체';
  }
}

/** 1단계 위반 세 종류의 합. 미판정은 위반이 확인된 것이 아니라 세지 않는다. */
function sopViolationCount(report: SopMetricsReport): number {
  return Object.values(report.violations.counts).reduce(
    (sum, count) => sum + count,
    0,
  );
}

/** 모든 도구 계약 · operation 의 실패 호출 합 ÷ 호출 합 × 100. 표본이 모자라면 null 이다. */
function sopToolFailureRate(report: SopMetricsReport): number | null {
  let calls = 0;
  let failed = 0;
  for (const tool of report.metrics.toolCallFailure) {
    calls += tool.calls;
    failed += tool.failed;
  }
  if (calls < MIN_RATE_SAMPLES) return null;
  return percentOf(failed, calls);
}

/** 100 을 먼저 곱한다. 나눈 뒤 곱하면 7/100 이 7.000000000000001 이 되어 임계치 7 과 같은 값이 초과로 보인다. */
function percentOf(part: number, total: number): number {
  return (part * 100) / total;
}

function titleFor(type: AlertRuleType): string {
  switch (type) {
    case 'failure_rate':
      return '실행 실패율 임계값 초과';
    case 'duration':
      return '평균 전체 경과 임계값 초과';
    case 'llm_cost':
      return 'LLM 비용 임계값 초과';
    case 'sop_violation':
      return 'SOP 1단계 위반 임계값 초과';
    case 'sop_tool_failure_rate':
      return 'SOP 도구 호출 실패율 임계값 초과';
  }
}

function messageFor(breach: BreachInfo, scope: string): string {
  const { rule, observedValue } = breach;
  switch (rule.type) {
    case 'failure_rate':
      return `${scope} 최근 ${rule.window} 동안 실패율이 ${observedValue.toFixed(1)}% (임계값 ${rule.threshold}%)에 도달했습니다.`;
    case 'duration':
      return `${scope} 최근 ${rule.window} 동안 평균 전체 경과가 ${Math.round(observedValue)}ms (임계값 ${rule.threshold}ms)에 도달했습니다.`;
    case 'llm_cost':
      return `${scope} 최근 ${rule.window} 동안 LLM 비용이 $${observedValue.toFixed(4)} (임계값 $${rule.threshold})에 도달했습니다.`;
    // 고객 식별값과 실행 id 는 싣지 않는다. 어떤 실행인지는 통계 화면의 SOP 탭에서 본다.
    case 'sop_violation':
      return `${scope} 최근 ${rule.window} 동안 SOP 1단계 위반이 ${observedValue}건 발생했습니다 (임계값 ${Number(rule.threshold)}건).`;
    case 'sop_tool_failure_rate':
      return `${scope} 최근 ${rule.window} 동안 SOP 도구 호출 실패율이 ${observedValue.toFixed(1)}% (임계값 ${Number(rule.threshold)}%)에 도달했습니다.`;
  }
}
