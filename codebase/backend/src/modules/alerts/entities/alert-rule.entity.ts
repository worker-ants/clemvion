import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/** SOP 제품 지표로 평가하는 유형. 대상을 워크플로우가 아니라 절차집으로 좁힌다. */
export const SOP_ALERT_RULE_TYPES = [
  'sop_violation',
  'sop_tool_failure_rate',
] as const;

export const ALERT_RULE_TYPES = [
  'failure_rate',
  'duration',
  'llm_cost',
  ...SOP_ALERT_RULE_TYPES,
] as const;

export type AlertRuleType = (typeof ALERT_RULE_TYPES)[number];

export function isSopAlertRuleType(
  type: AlertRuleType,
): type is (typeof SOP_ALERT_RULE_TYPES)[number] {
  return (SOP_ALERT_RULE_TYPES as readonly AlertRuleType[]).includes(type);
}

export type AlertChannel = 'in_app' | 'email';

@Entity('alert_rule')
@Index('idx_alert_rule_workspace', ['workspaceId'])
export class AlertRule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  /** null이면 워크스페이스 전체에 적용 */
  @Column({ name: 'workflow_id', type: 'uuid', nullable: true })
  workflowId: string | null;

  /** SOP 유형의 대상 절차집. null 이면 워크스페이스의 모든 절차집이다. 절차집을 지우면 규칙도 지워진다(V162) */
  @Column({ name: 'procedure_book_id', type: 'uuid', nullable: true })
  procedureBookId: string | null;

  @Column({ type: 'varchar', length: 32 })
  type: AlertRuleType;

  /**
   * - failure_rate: 0~100 (%)
   * - duration: ms
   * - llm_cost: USD
   * - sop_violation: 건
   * - sop_tool_failure_rate: 0~100 (%)
   */
  @Column({ type: 'numeric', precision: 12, scale: 4 })
  threshold: string;

  /**
   * ISO 8601 duration (예: PT1H, PT24H, P1D).
   * DB 컬럼은 `window_iso` — `window`가 PostgreSQL 예약어라 충돌해서 우회.
   */
  @Column({ name: 'window_iso', length: 32, default: 'PT1H' })
  window: string;

  @Column({ length: 16, default: 'in_app' })
  channel: AlertChannel;

  @Column({ default: true })
  enabled: boolean;

  @Column({ name: 'last_triggered_at', type: 'timestamptz', nullable: true })
  lastTriggeredAt: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
