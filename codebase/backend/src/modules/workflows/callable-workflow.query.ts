import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { isUuidShaped } from '../../common/utils/uuid';
import type { TriggerParameterDefinition } from '../execution-engine/types/trigger-parameter.types';
import { loadTriggerParameterSchema } from '../execution-engine/utils/load-trigger-parameter-schema';
import { Node } from '../nodes/entities/node.entity';
import { Workflow } from './entities/workflow.entity';
import { workflowWaitsForUserInput } from './workflow-input-wait';

/**
 * SOP 절차집의 워크플로우 바인딩이 부를 워크플로우에서 필요한 것만 읽는 포트. 노드의 턴 시작 확인, 도구 실행기의 부르기 전 확인,
 * 그래프 경고가 함께 쓴다(NERV `CLE-SOP-TOOL-SERVICE-WF` 「부르기 전」, `CLE-NODE-SOP-WF`).
 *
 * 워크스페이스가 모든 메서드의 필수 인자다. 다른 워크스페이스의 워크플로우와 지워진 워크플로우는 똑같이 없는 것으로 읽힌다.
 */
@Injectable()
export class CallableWorkflowQuery {
  private readonly logger = new Logger(CallableWorkflowQuery.name);

  constructor(
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
  ) {}

  /** 주어진 ID 가운데 이 워크스페이스에 있는 것. UUID 모양이 아닌 값은 조회하지 않는다 */
  async findExistingIds(
    workflowIds: readonly string[],
    workspaceId: string,
  ): Promise<Set<string>> {
    const ids = workflowIds.filter(isUuidShaped);
    if (ids.length === 0) return new Set();
    const rows = await this.workflowRepository.find({
      where: { id: In(ids), workspaceId },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** 실행하면 사용자 입력을 기다릴 수 있는지 */
  waitsForUserInput(workflowId: string, workspaceId: string): Promise<boolean> {
    return workflowWaitsForUserInput(
      this.nodeRepository,
      workflowId,
      workspaceId,
    );
  }

  /** 수동 트리거의 파라미터 정의. 트리거나 정의가 없거나 정의의 모양이 틀렸으면 빈 목록이다 */
  async loadParameters(
    workflowId: string,
    workspaceId: string,
  ): Promise<TriggerParameterDefinition[]> {
    return (
      (await loadTriggerParameterSchema(
        this.nodeRepository,
        workflowId,
        workspaceId,
        this.logger,
      )) ?? []
    );
  }
}
