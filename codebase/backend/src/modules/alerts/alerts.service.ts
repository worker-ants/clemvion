import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AlertRule, isSopAlertRuleType } from './entities/alert-rule.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { ProcedureBook } from '../sop/procedure-books/entities/procedure-book.entity';
import {
  assertReferenceInScope,
  type InvalidReference,
  throwInvalidReferences,
} from '../../common/utils/reference-in-scope';
import { windowProblem } from './alert-rule-window';
import { CreateAlertRuleDto, UpdateAlertRuleDto } from './dto/alert-rule.dto';

@Injectable()
export class AlertsService {
  constructor(
    @InjectRepository(AlertRule)
    private readonly repository: Repository<AlertRule>,
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
    @InjectRepository(ProcedureBook)
    private readonly procedureBookRepository: Repository<ProcedureBook>,
  ) {}

  list(workspaceId: string): Promise<AlertRule[]> {
    return this.repository.find({
      where: { workspaceId },
      order: { createdAt: 'DESC' },
    });
  }

  async create(
    workspaceId: string,
    userId: string,
    dto: CreateAlertRuleDto,
  ): Promise<AlertRule> {
    const problems = ruleShapeProblems(dto);
    if (problems.length > 0) throwInvalidReferences(problems);

    // 규칙이 가리키는 워크플로는 같은 워크스페이스의 것만(spec 1-data-model §1.1). 평가 SQL 이 워크스페이스로 걸러 끊긴 참조로 남던 자리다.
    if (dto.workflowId) {
      await assertReferenceInScope(
        this.workflowRepository,
        { id: dto.workflowId, workspaceId },
        'workflowId',
        'Workflow not found in this workspace',
      );
    }
    if (dto.procedureBookId) {
      await assertReferenceInScope(
        this.procedureBookRepository,
        { id: dto.procedureBookId, workspaceId },
        'procedureBookId',
        'Procedure book not found in this workspace',
      );
    }
    const entity = this.repository.create({
      workspaceId,
      createdBy: userId,
      type: dto.type,
      threshold: String(dto.threshold),
      window: dto.window ?? 'PT1H',
      channel: dto.channel ?? 'in_app',
      workflowId: dto.workflowId ?? null,
      procedureBookId: dto.procedureBookId ?? null,
      enabled: dto.enabled ?? true,
    });
    return this.repository.save(entity);
  }

  /**
   * 요청에 있는 필드의 컬럼만 쓴다. 읽은 엔티티를 통째로 저장하면 그 사이 평가가 쓴 `last_triggered_at` 이 되돌아가고
   * 지워진 규칙이 다시 생긴다.
   */
  async update(
    id: string,
    workspaceId: string,
    dto: UpdateAlertRuleDto,
  ): Promise<AlertRule> {
    const entity = await this.findOrThrow(id, workspaceId);
    const problem = windowProblem(entity.type, dto.window);
    if (problem) throwInvalidReferences([problem]);

    const changes: Partial<
      Pick<AlertRule, 'threshold' | 'window' | 'channel' | 'enabled'>
    > = {};
    if (dto.threshold !== undefined) changes.threshold = String(dto.threshold);
    if (dto.window !== undefined) changes.window = dto.window;
    if (dto.channel !== undefined) changes.channel = dto.channel;
    if (dto.enabled !== undefined) changes.enabled = dto.enabled;
    if (Object.keys(changes).length === 0) return entity;

    const { affected } = await this.repository.update(
      { id, workspaceId },
      changes,
    );
    if (!affected) throw ruleNotFound();
    return this.findOrThrow(id, workspaceId);
  }

  async remove(id: string, workspaceId: string): Promise<void> {
    await this.repository.remove(await this.findOrThrow(id, workspaceId));
  }

  private async findOrThrow(
    id: string,
    workspaceId: string,
  ): Promise<AlertRule> {
    const entity = await this.repository.findOne({
      where: { id, workspaceId },
    });
    if (!entity) throw ruleNotFound();
    return entity;
  }
}

function ruleNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'ALERT_RULE_NOT_FOUND',
    message: '알림 규칙을 찾을 수 없습니다.',
  });
}

/**
 * 유형과 맞지 않는 필드. `workflowId` 는 실행 지표로 평가하는 유형에만, `procedureBookId` 는 SOP 유형에만 쓴다.
 * 근거: NERV `CLE-OBS-NOTIFY-RULES` 「API」.
 */
function ruleShapeProblems(dto: CreateAlertRuleDto): InvalidReference[] {
  const problems: InvalidReference[] = [];
  const isSop = isSopAlertRuleType(dto.type);
  if (isSop && dto.workflowId) {
    problems.push({
      field: 'workflowId',
      message: `workflowId cannot be used with ${dto.type} rules`,
    });
  }
  if (!isSop && dto.procedureBookId) {
    problems.push({
      field: 'procedureBookId',
      message: `procedureBookId cannot be used with ${dto.type} rules`,
    });
  }
  const problem = windowProblem(dto.type, dto.window);
  if (problem) problems.push(problem);
  return problems;
}
