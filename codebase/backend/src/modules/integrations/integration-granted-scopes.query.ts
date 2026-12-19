import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { isUuidShaped } from '../../common/utils/uuid';
import { grantedScopesOf } from '../../nodes/integration/_ops/scope-status';
import { Integration } from './entities/integration.entity';

/** 통합이 받은 권한 범위 */
export interface IntegrationGrantedScopes {
  /** 자격 증명 `scopes` 목록. 목록이 없으면 `null` 이고 부르는 쪽은 권한 범위를 판정하지 않는다 */
  grantedScopes: ReadonlySet<string> | null;
}

/**
 * 통합 여러 개가 있는지와 받은 권한 범위만 읽는 포트. SOP 에이전트 노드의 그래프 경고가 쓴다
 * (NERV `CLE-NODE-SOP-CONFIG` 「그래프 경고」). 자격 증명의 다른 값은 이 모듈 밖으로 내보내지 않는다.
 */
@Injectable()
export class IntegrationGrantedScopesQuery {
  constructor(
    @InjectRepository(Integration)
    private readonly integrationRepository: Repository<Integration>,
  ) {}

  /**
   * 통합 ID 별 권한 범위. 개인 통합을 거르지 않는다. 실행 가능 여부는 실행할 때 판정한다.
   * 다른 워크스페이스의 통합과 지워진 통합은 Map 에 없다. UUID 모양이 아닌 ID 는 조회하지 않는다.
   */
  async findByIds(
    integrationIds: readonly string[],
    workspaceId: string,
  ): Promise<Map<string, IntegrationGrantedScopes>> {
    const map = new Map<string, IntegrationGrantedScopes>();
    const ids = integrationIds.filter(isUuidShaped);
    if (ids.length === 0) return map;
    const rows = await this.integrationRepository.find({
      where: { id: In(ids), workspaceId },
      select: { id: true, credentials: true },
    });
    for (const row of rows) {
      map.set(row.id, { grantedScopes: grantedScopesOf(row) });
    }
    return map;
  }
}
