import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { SopScenarioDefinition } from './sop-scenario-definition';
import type { SopScenarioStoredTurn } from './sop-scenario-play';
import type {
  SopScenarioResultStatus,
  SopScenarioStopReason,
} from './sop-scenario.types';

/**
 * 시나리오 실행 안의 시나리오 하나. 근거: NERV `CLE-SOP-SCENARIO` 「`sop_scenario_result`」.
 *
 * `definition` 은 요청 때 고정한 사본이다. 나중에 시나리오를 고쳐도 무엇을 돌렸는지 남는다. `turns` 는 자격 증명을 가리고
 * 길이를 줄인 뒤 저장한 값이다(`toStoredSopScenarioTurn`).
 */
@Entity('sop_scenario_result')
@Unique('uq_sop_scenario_result_run_scenario', ['runId', 'scenarioId'])
@Check(
  'sop_scenario_result_status_check',
  `status IN ('pending', 'running', 'passed', 'failed', 'unjudged', 'skipped')`,
)
@Check(
  'sop_scenario_result_stop_reason_check',
  `stop_reason IN ('tool_value_missing', 'tool_value_invalid', 'decision_target_missing', 'model_error', 'internal_error')`,
)
@Check(
  'sop_scenario_result_stopped_check',
  `stop_reason IS NULL OR status = 'failed'`,
)
@Index('idx_sop_scenario_result_scenario_id', ['scenarioId'])
export class SopScenarioResult {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ name: 'scenario_id', type: 'uuid' })
  scenarioId: string;

  /** 시나리오 실행 안의 차례. 0부터 */
  @Column({ type: 'integer' })
  position: number;

  @Column({ name: 'scenario_revision', type: 'integer' })
  scenarioRevision: number;

  @Column({ type: 'jsonb' })
  definition: SopScenarioDefinition;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: SopScenarioResultStatus;

  @Column({ name: 'stop_reason', type: 'varchar', length: 32, nullable: true })
  stopReason: SopScenarioStopReason | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  turns: SopScenarioStoredTurn[];
}
