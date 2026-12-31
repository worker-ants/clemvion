import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { Node } from '../../nodes/entities/node.entity';
import { Workflow } from '../../workflows/entities/workflow.entity';
import type { ProcedureBookUsageDto } from './dto/responses/procedure-book-usage-response.dto';
import {
  groupProcedureBookUsages,
  type ProcedureBookUsageRow,
} from './procedure-book-presenter';

/** 절차집을 참조하는 노드 타입. 노드 설정의 `procedureBookId` 가 절차집 ID 다(NERV `CLE-NODE-SOP-CONFIG`). */
export const SOP_AGENT_NODE_TYPE = 'sop_agent';

/**
 * 절차집 사용처 조회. 근거: NERV `CLE-SOP-BOOK` 「삭제」, `CLE-SOP-BOOK-UI` 「사용처 탭」.
 *
 * 같은 워크스페이스 워크플로우의 현재 정의(`node` 행)에서 이 절차집을 고른 SOP 에이전트 노드를 찾는다. 워크플로우 버전
 * 스냅샷은 보지 않는다. 노드 설정의 모양(`procedureBookId`)을 아는 곳을 이 클래스 하나로 모은다. 통합의 사용처 조회
 * (`IntegrationsService.queryUsageNodes`)도 자기 모듈에서 노드 행을 직접 읽는다.
 *
 * 삭제는 절차집 행을 잠근 트랜잭션 안에서 같은 조회를 돌려야 하므로 `manager` 를 받는다.
 */
@Injectable()
export class ProcedureBookUsageQuery {
  constructor(
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
  ) {}

  /**
   * 사용처를 워크플로우별로 묶어 돌려준다. 순서는 워크플로우 이름 · 노드 이름이다.
   * `config @> {"procedureBookId": …}` 는 `node.config` 의 GIN 인덱스(jsonb_path_ops)를 탄다.
   * 절차집이 그 워크스페이스에 있는지는 호출하는 쪽이 먼저 본다.
   */
  async find(
    bookId: string,
    workspaceId: string,
    manager?: EntityManager,
  ): Promise<ProcedureBookUsageDto[]> {
    const repository = manager
      ? manager.getRepository(Node)
      : this.nodeRepository;
    const rows: ProcedureBookUsageRow[] = await repository
      .createQueryBuilder('n')
      .innerJoin(Workflow, 'w', 'w.id = n.workflow_id')
      .where('w.workspace_id = :workspaceId', { workspaceId })
      .andWhere(`n.type = '${SOP_AGENT_NODE_TYPE}'`)
      .andWhere('n.config @> :bookProbe::jsonb', {
        bookProbe: JSON.stringify({ procedureBookId: bookId }),
      })
      .select('w.id', 'workflow_id')
      .addSelect('w.name', 'workflow_name')
      .addSelect('n.id', 'node_id')
      .addSelect('n.label', 'node_label')
      .orderBy('w.name', 'ASC')
      .addOrderBy('w.id', 'ASC')
      .addOrderBy('n.label', 'ASC')
      .addOrderBy('n.id', 'ASC')
      .getRawMany();
    return groupProcedureBookUsages(rows);
  }
}
