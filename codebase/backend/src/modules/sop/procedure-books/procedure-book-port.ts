import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { SopBookPort, SopBookVersion } from '../runner/sop-runner.ports';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';

/**
 * 프로세스 하나가 메모리에 두는 승인 버전의 수. 한 버전에는 컴파일 결과와 개념 · 진입 절차 벡터가 들어 있다.
 * 넘치면 가장 오래 쓰지 않은 버전부터 버린다. 버린 버전은 다음에 쓸 때 다시 읽는다.
 */
export const PROCEDURE_BOOK_PORT_CACHE_SIZE = 32;

interface VersionHead {
  id: string;
  version: number;
}

/**
 * SOP 에이전트 노드가 쓰는 절차집 포트(`SopBookPort`). 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-025 · 「실행이 읽는 버전」,
 * `CLE-SOP-TURN-RESIL` 「포트」, `CLE-SOP-TOOL-STEPS`(버전 ID 키 캐시).
 *
 * - 부를 때마다 그 시점의 최신 승인 버전(또는 요청한 번호의 버전)의 ID 와 번호만 읽는다. 다른 워크스페이스의 절차집은 읽지 않는다.
 * - 컴파일 결과와 벡터는 버전 ID 를 키로 캐시한다. 승인 버전 행은 고치지 않으므로 같은 ID 의 내용은 바뀌지 않는다.
 * - 안내 문서 벡터는 싣지 않는다. 안내 문서 검색이 따로 읽는다.
 */
@Injectable()
export class ProcedureBookPortFactory {
  /** 버전 ID → 승인 버전. `Map` 의 삽입 순서를 최근 사용 순서로 쓴다. */
  private readonly cache = new Map<string, SopBookVersion>();

  constructor(
    @InjectRepository(ProcedureBookVersion)
    private readonly versionRepository: Repository<ProcedureBookVersion>,
  ) {}

  /** 워크스페이스의 절차집 하나를 읽는 포트 */
  forBook(workspaceId: string, bookId: string): SopBookPort {
    return {
      latest: () => this.read(workspaceId, bookId, null),
      byVersion: (version) => this.read(workspaceId, bookId, version),
    };
  }

  private async read(
    workspaceId: string,
    bookId: string,
    version: number | null,
  ): Promise<SopBookVersion | null> {
    const head = await this.findHead(workspaceId, bookId, version);
    if (!head) return null;
    const cached = this.cache.get(head.id);
    if (cached) {
      this.cache.delete(head.id);
      this.cache.set(head.id, cached);
      return cached;
    }
    const loaded = await this.load(head.id);
    if (loaded) this.remember(loaded);
    return loaded;
  }

  /** 버전의 ID 와 번호만 읽는다. `(procedure_book_id, version)` 유일 인덱스로 찾는다. */
  private async findHead(
    workspaceId: string,
    bookId: string,
    version: number | null,
  ): Promise<VersionHead | null> {
    const qb = this.versionRepository
      .createQueryBuilder('v')
      .innerJoin(ProcedureBook, 'pb', 'pb.id = v.procedure_book_id')
      .select('v.id', 'id')
      .addSelect('v.version', 'version')
      .where('v.procedure_book_id = :bookId', { bookId })
      .andWhere('pb.workspace_id = :workspaceId', { workspaceId });
    if (version !== null) qb.andWhere('v.version = :version', { version });
    const row = await qb
      .orderBy('v.version', 'DESC')
      .limit(1)
      .getRawOne<VersionHead>();
    return row ?? null;
  }

  /** 노드가 쓰는 열만 읽는다. 정의 원본과 안내 문서 벡터는 읽지 않는다. 그 사이 절차집이 지워졌으면 null 이다. */
  private async load(versionId: string): Promise<SopBookVersion | null> {
    const row = await this.versionRepository.findOne({
      where: { id: versionId },
      select: {
        id: true,
        procedureBookId: true,
        version: true,
        compiled: true,
        embeddingConfigId: true,
        embeddingModel: true,
        conceptEmbeddings: true,
        procedureEmbeddings: true,
      },
    });
    if (!row) return null;
    return {
      bookId: row.procedureBookId,
      versionId: row.id,
      version: row.version,
      book: row.compiled,
      embeddings: {
        configId: row.embeddingConfigId,
        model: row.embeddingModel,
        concepts: row.conceptEmbeddings,
        entryProcedures: row.procedureEmbeddings,
      },
    };
  }

  private remember(version: SopBookVersion): void {
    this.cache.set(version.versionId, version);
    // 앞쪽 키가 가장 오래 쓰지 않은 버전이다. 순회 중 지운 키는 다시 나오지 않는다.
    for (const key of this.cache.keys()) {
      if (this.cache.size <= PROCEDURE_BOOK_PORT_CACHE_SIZE) break;
      this.cache.delete(key);
    }
  }
}
