import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { SopScenarioDefinition } from './sop-scenario-definition';

/**
 * 절차집에 딸린 대화 시나리오. 근거: NERV `CLE-SOP-SCENARIO` 「`sop_scenario`」.
 *
 * `(procedure_book_id, workspace_id)` 는 절차집을 가리키는 복합 FK 다. 절차집을 지우면 함께 지워진다.
 */
@Entity('sop_scenario')
@Check('sop_scenario_revision_check', `revision >= 1`)
@Index('idx_sop_scenario_procedure_book_id', ['procedureBookId', 'workspaceId'])
export class SopScenario {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'procedure_book_id', type: 'uuid' })
  procedureBookId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'jsonb' })
  definition: SopScenarioDefinition;

  @Column({ type: 'integer', default: 1 })
  revision: number;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'uuid' })
  updatedBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
