import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { isUuidShaped } from '../../common/utils/uuid';
import { KnowledgeBase } from './entities/knowledge-base.entity';

/**
 * 지식 저장소 여러 개가 있는지만 읽는 포트. SOP 에이전트 노드의 그래프 경고가 쓴다
 * (NERV `CLE-NODE-SOP-KB` 「그래프 경고」). 저장소의 이름이나 설정은 이 모듈 밖으로 내보내지 않는다.
 */
@Injectable()
export class KnowledgeBaseExistenceQuery {
  constructor(
    @InjectRepository(KnowledgeBase)
    private readonly knowledgeBaseRepository: Repository<KnowledgeBase>,
  ) {}

  /**
   * 주어진 ID 가운데 이 워크스페이스에 있는 것. 다른 워크스페이스의 저장소와 지워진 저장소는 똑같이 빠진다.
   * UUID 모양이 아닌 ID 는 조회하지 않는다.
   */
  async findExistingIds(
    knowledgeBaseIds: readonly string[],
    workspaceId: string,
  ): Promise<Set<string>> {
    const ids = knowledgeBaseIds.filter(isUuidShaped);
    if (ids.length === 0) return new Set();
    const rows = await this.knowledgeBaseRepository.find({
      where: { id: In(ids), workspaceId },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }
}
