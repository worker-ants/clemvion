import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  ObjectLiteral,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { KnowledgeBase } from '../entities/knowledge-base.entity';
import { GraphEntity, EntityType } from '../entities/entity.entity';
import { GraphRelation } from '../entities/relation.entity';
import { PaginatedResponseDto } from '../../../common/dto/paginated-response.dto';
import { pickSortColumn } from '../../../common/utils/list-sort';
import { KbStatsHelper } from './kb-stats.helper';

// 목록의 정렬 허용 값 → ORDER BY 대상. 관계 목록은 join 과 skip/take 를 함께 써서 TypeORM 이 DB 컬럼명이 아닌
// 엔티티 속성 경로를 요구한다.
const ENTITY_SORT_COLUMNS = {
  name: 'e.name',
  type: 'e.type',
  mention_count: 'e.mentionCount',
} as const;

const RELATION_SORT_COLUMNS = {
  predicate: 'r.predicate',
  weight: 'r.weight',
  created_at: 'r.createdAt',
} as const;

interface ListEntitiesQuery {
  page?: number;
  limit?: number;
  sort?: string;
  order?: 'asc' | 'desc';
  search?: string;
  type?: EntityType;
}

interface ListRelationsQuery {
  page?: number;
  limit?: number;
  sort?: string;
  order?: 'asc' | 'desc';
  search?: string;
}

export interface EntityDetail extends GraphEntity {
  mentionedInChunks: Array<{
    chunkId: string;
    documentId: string;
    documentName: string;
    contentPreview: string;
  }>;
  /** chunk LIMIT(100) 이 초과되어 일부만 포함됐는지 표시 */
  truncated: boolean;
}

const ENTITY_DETAIL_CHUNK_LIMIT = 100;

export interface GraphVisualizationData {
  nodes: Array<{
    id: string;
    label: string;
    type: string;
    mentionCount: number;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    predicate: string;
    weight: number;
  }>;
  truncated: boolean;
}

@Injectable()
export class GraphQueryService {
  constructor(
    @InjectRepository(KnowledgeBase)
    private readonly kbRepository: Repository<KnowledgeBase>,
    @InjectRepository(GraphEntity)
    private readonly entityRepository: Repository<GraphEntity>,
    @InjectRepository(GraphRelation)
    private readonly relationRepository: Repository<GraphRelation>,
    private readonly dataSource: DataSource,
    private readonly kbStats: KbStatsHelper,
  ) {}

  private async assertGraphKb(
    kbId: string,
    workspaceId: string,
  ): Promise<KnowledgeBase> {
    const kb = await this.kbRepository.findOne({
      where: { id: kbId, workspaceId },
    });
    if (!kb) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Knowledge base not found',
      });
    }
    if (kb.ragMode !== 'graph') {
      throw new BadRequestException({
        code: 'KB_NOT_GRAPH_MODE',
        message: 'This API is only available for graph-mode knowledge bases',
      });
    }
    return kb;
  }

  /**
   * 고른 컬럼으로 정렬하고 값이 같은 행은 `tieBreakers` 오름차순으로 줄 세운다. 호출하는 쪽은 `tieBreakers` 의
   * 마지막에 id 를 넣는다. 그래야 순서가 하나로 정해져서, 그 사이 데이터가 바뀌지 않는 한 페이지를 넘겨도 행이
   * 겹치거나 빠지지 않는다. 같은 컬럼을 다시 쌓으면 앞에서 정한 방향을 덮으므로 건너뛴다.
   */
  private applyListOrder<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    column: string,
    tieBreakers: readonly string[],
    order: 'asc' | 'desc' = 'desc',
  ): void {
    qb.orderBy(column, order === 'asc' ? 'ASC' : 'DESC');
    for (const tieBreaker of tieBreakers) {
      if (tieBreaker !== column) qb.addOrderBy(tieBreaker, 'ASC');
    }
  }

  async listEntities(
    kbId: string,
    workspaceId: string,
    query: ListEntitiesQuery,
  ): Promise<PaginatedResponseDto<GraphEntity>> {
    await this.assertGraphKb(kbId, workspaceId);
    const { page = 1, limit = 20, search, type, sort, order } = query;

    const qb = this.entityRepository
      .createQueryBuilder('e')
      .where('e.knowledge_base_id = :kbId', { kbId });

    if (search) {
      qb.andWhere('(e.name ILIKE :search OR e.display_name ILIKE :search)', {
        search: `%${search}%`,
      });
    }
    if (type) {
      qb.andWhere('e.type = :type', { type });
    }
    this.applyListOrder(
      qb,
      pickSortColumn(ENTITY_SORT_COLUMNS, sort, 'e.mentionCount'),
      ['e.name', 'e.id'],
      order,
    );

    const totalItems = await qb.getCount();
    const data = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();
    return PaginatedResponseDto.create(data, totalItems, page, limit);
  }

  async getEntityDetail(
    kbId: string,
    entityId: string,
    workspaceId: string,
  ): Promise<EntityDetail> {
    await this.assertGraphKb(kbId, workspaceId);
    const entity = await this.entityRepository.findOne({
      where: { id: entityId, knowledgeBaseId: kbId },
    });
    if (!entity) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Entity not found',
      });
    }
    // LIMIT + 1 로 조회해 ENTITY_DETAIL_CHUNK_LIMIT 초과 여부를 truncated 로 알린다.
    const chunks = await this.dataSource.query<
      Array<{
        chunkId: string;
        documentId: string;
        documentName: string;
        contentPreview: string;
      }>
    >(
      `SELECT dc.id AS "chunkId",
              dc.document_id AS "documentId",
              d.name AS "documentName",
              SUBSTRING(dc.content FOR 240) AS "contentPreview"
       FROM chunk_entity ce
       JOIN document_chunk dc ON dc.id = ce.chunk_id
       JOIN document d ON d.id = dc.document_id
       WHERE ce.entity_id = $1 AND d.knowledge_base_id = $2
       ORDER BY dc.created_at DESC
       LIMIT $3`,
      [entityId, kbId, ENTITY_DETAIL_CHUNK_LIMIT + 1],
    );
    const truncated = chunks.length > ENTITY_DETAIL_CHUNK_LIMIT;
    const sliced = truncated
      ? chunks.slice(0, ENTITY_DETAIL_CHUNK_LIMIT)
      : chunks;
    return { ...entity, mentionedInChunks: sliced, truncated };
  }

  async deleteEntity(
    kbId: string,
    entityId: string,
    workspaceId: string,
  ): Promise<void> {
    await this.assertGraphKb(kbId, workspaceId);
    const entity = await this.entityRepository.findOne({
      where: { id: entityId, knowledgeBaseId: kbId },
    });
    if (!entity) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Entity not found',
      });
    }
    await this.entityRepository.remove(entity);
    // 캐시 컬럼 갱신 (relation 도 CASCADE 로 삭제될 수 있어 같이 재계산).
    await this.kbStats.refresh(kbId);
  }

  async listRelations(
    kbId: string,
    workspaceId: string,
    query: ListRelationsQuery,
  ): Promise<PaginatedResponseDto<GraphRelation>> {
    await this.assertGraphKb(kbId, workspaceId);
    const { page = 1, limit = 20, search, sort, order } = query;

    const qb = this.relationRepository
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.headEntity', 'head')
      .leftJoinAndSelect('r.tailEntity', 'tail')
      .where('r.knowledge_base_id = :kbId', { kbId });

    if (search) {
      qb.andWhere(
        '(r.predicate ILIKE :search OR head.name ILIKE :search OR tail.name ILIKE :search)',
        { search: `%${search}%` },
      );
    }
    this.applyListOrder(
      qb,
      pickSortColumn(RELATION_SORT_COLUMNS, sort, 'r.weight'),
      ['r.predicate', 'r.id'],
      order,
    );

    const totalItems = await qb.getCount();
    const data = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();
    return PaginatedResponseDto.create(data, totalItems, page, limit);
  }

  async deleteRelation(
    kbId: string,
    relationId: string,
    workspaceId: string,
  ): Promise<void> {
    await this.assertGraphKb(kbId, workspaceId);
    const relation = await this.relationRepository.findOne({
      where: { id: relationId, knowledgeBaseId: kbId },
    });
    if (!relation) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Relation not found',
      });
    }
    await this.relationRepository.remove(relation);
    await this.kbStats.refresh(kbId);
  }

  // 상위 mention_count entity 와 그 사이의 relation 만 추려 그래프 시각화에 보낼 페이로드를 만든다.
  // entity 가 너무 많으면 시각화가 무거워지므로 상한(`limit`, default 50, max 200) 으로 자른다.
  // 자른 경우 truncated=true 로 표기해 UI 가 안내할 수 있게 한다.
  async getGraphVisualization(
    kbId: string,
    workspaceId: string,
    rawLimit?: number,
  ): Promise<GraphVisualizationData> {
    await this.assertGraphKb(kbId, workspaceId);
    const limit = Math.min(Math.max(rawLimit ?? 50, 1), 200);

    const entities = await this.entityRepository
      .createQueryBuilder('e')
      .where('e.knowledge_base_id = :kbId', { kbId })
      .orderBy('e.mention_count', 'DESC')
      .addOrderBy('e.name', 'ASC')
      .take(limit + 1)
      .getMany();

    const truncated = entities.length > limit;
    const sliced = truncated ? entities.slice(0, limit) : entities;
    const entityIds = sliced.map((e) => e.id);

    if (entityIds.length === 0) {
      return { nodes: [], edges: [], truncated: false };
    }

    // 양 끝이 모두 selected entity 안에 있는 relation 만 가져온다 (양쪽이 잘려 있으면 의미 없음).
    const relations = await this.dataSource.query<
      Array<{
        id: string;
        head_entity_id: string;
        tail_entity_id: string;
        predicate: string;
        weight: number;
      }>
    >(
      `SELECT id, head_entity_id, tail_entity_id, predicate, weight
       FROM relation
       WHERE knowledge_base_id = $1
         AND head_entity_id = ANY($2::uuid[])
         AND tail_entity_id = ANY($2::uuid[])
       ORDER BY weight DESC`,
      [kbId, entityIds],
    );

    return {
      nodes: sliced.map((e) => ({
        id: e.id,
        label: e.displayName,
        type: e.type,
        mentionCount: e.mentionCount,
      })),
      edges: relations.map((r) => ({
        id: r.id,
        source: r.head_entity_id,
        target: r.tail_entity_id,
        predicate: r.predicate,
        weight: r.weight,
      })),
      truncated,
    };
  }
}
