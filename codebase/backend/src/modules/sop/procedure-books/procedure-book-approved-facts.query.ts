import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUuidShaped } from '../../../common/utils/uuid';
import {
  type ProcedureBookBinding,
  type ProcedureBookTool,
  searchesKnowledgeBase,
} from '../book/procedure-book-definition.schema';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';

/** 최신 승인 버전이 쓰는 서비스 · 도구 바인딩과 지식 저장소를 찾는지 */
export interface ApprovedProcedureBookFacts {
  services: readonly string[];
  /** 도구 정의 순서다. 바인딩이 없는 도구는 뺀다 */
  bindings: readonly ProcedureBookBinding[];
  /** 노드가 고른 지식 저장소에서 찾는 계약이 있는가 */
  usesKnowledgeBase: boolean;
}

interface ApprovedBookRow {
  bookId: string;
  services: string[] | null;
  tools: ProcedureBookTool[] | null;
}

/**
 * 절차집 여러 개의 최신 승인 버전에서 서비스와 도구 계약만 읽는 포트. SOP 에이전트 노드의 그래프 경고가 쓴다
 * (NERV `CLE-NODE-SOP-CONFIG` 「그래프 경고」).
 *
 * 노드 실행이 쓰는 절차집 포트(`ProcedureBookPortFactory`)는 절차집 하나의 컴파일 결과와 벡터를 통째로 캐시한다. 이 포트는
 * 저장할 때마다 부르므로 쿼리 한 번으로 필요한 값만 읽고 임베딩은 읽지 않는다.
 */
@Injectable()
export class ProcedureBookApprovedFactsQuery {
  constructor(
    @InjectRepository(ProcedureBookVersion)
    private readonly versionRepository: Repository<ProcedureBookVersion>,
  ) {}

  /**
   * 절차집 ID 별 최신 승인 버전. 다른 워크스페이스의 절차집, 지워졌거나 승인 버전이 없는 절차집은 Map 에 없다. UUID 모양이
   * 아닌 ID 는 조회하지 않는다.
   *
   * 컴파일 결과의 `tools` 가 도구 배열이 아니면 절차집 ID 를 담아 던진다. 바인딩 없음으로 읽으면 있어야 할 경고가 조용히
   * 사라진다.
   */
  async findLatest(
    bookIds: readonly string[],
    workspaceId: string,
  ): Promise<Map<string, ApprovedProcedureBookFacts>> {
    const map = new Map<string, ApprovedProcedureBookFacts>();
    const ids = bookIds.filter(isUuidShaped);
    if (ids.length === 0) return map;
    const rows = await this.versionRepository
      .createQueryBuilder('v')
      .innerJoin(ProcedureBook, 'pb', 'pb.id = v.procedure_book_id')
      .select('v.procedure_book_id', 'bookId')
      .addSelect('v.services', 'services')
      .addSelect(`v.compiled -> 'tools'`, 'tools')
      .distinctOn(['v.procedure_book_id'])
      .where('v.procedure_book_id IN (:...ids)', { ids })
      .andWhere('pb.workspace_id = :workspaceId', { workspaceId })
      .orderBy('v.procedure_book_id')
      .addOrderBy('v.version', 'DESC')
      .getRawMany<ApprovedBookRow>();
    for (const row of rows) {
      if (
        row.tools != null &&
        (!Array.isArray(row.tools) || row.tools.some((tool) => tool == null))
      ) {
        throw new Error(
          `절차집 ${row.bookId} 의 컴파일 결과 tools 가 도구 배열이 아니다`,
        );
      }
      map.set(row.bookId, {
        services: row.services ?? [],
        bindings: (row.tools ?? []).flatMap((tool) =>
          tool.binding ? [tool.binding] : [],
        ),
        usesKnowledgeBase: (row.tools ?? []).some(searchesKnowledgeBase),
      });
    }
    return map;
  }
}
