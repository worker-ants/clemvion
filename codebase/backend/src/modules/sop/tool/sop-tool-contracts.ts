import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';

/**
 * 1단계의 승인 버전 읽기. 정본은 NERV `CLE-SOP-TOOL-STEPS` 「승인 버전과 계약」이다.
 *
 * `procedure_book_version` 행은 승인할 때만 생기고 고치지 않는다. 그래서 행이 있으면 승인을 거친 버전이고 지금
 * 승인본이 아니어도 된다. 같은 버전의 `compiled` 는 바뀌지 않으므로 버전 ID 로 캐시한다. 워크스페이스 확인은
 * 캐시한 값으로도 호출마다 한다.
 */

export interface SopToolVersion {
  workspaceId: string;
  compiled: CompiledProcedureBook;
}

/** 캐시에 둘 버전 수. 넘치면 가장 오래 쓰지 않은 것부터 버린다. */
const CACHE_LIMIT = 64;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class SopToolContracts {
  private readonly cache = new Map<string, SopToolVersion>();

  constructor(
    @InjectRepository(ProcedureBookVersion)
    private readonly versions: Repository<ProcedureBookVersion>,
  ) {}

  /** 워크스페이스의 절차집에 속한 승인 버전. 없거나 다른 워크스페이스면 `null`. 읽기 실패는 던진다. */
  async find(
    workspaceId: string,
    bookVersionId: string,
  ): Promise<CompiledProcedureBook | null> {
    // UUID 가 아닌 ID 는 DB 가 형식 에러로 거절한다. 없는 버전과 같이 다룬다.
    if (!UUID.test(bookVersionId)) return null;
    const version = await this.load(bookVersionId);
    if (version === null || version.workspaceId !== workspaceId) return null;
    return version.compiled;
  }

  private async load(bookVersionId: string): Promise<SopToolVersion | null> {
    const cached = this.cache.get(bookVersionId);
    if (cached) {
      this.cache.delete(bookVersionId);
      this.cache.set(bookVersionId, cached);
      return cached;
    }
    const row = await this.versions
      .createQueryBuilder('version')
      .innerJoin(
        'procedure_book',
        'book',
        'book.id = version.procedure_book_id',
      )
      .select('version.compiled', 'compiled')
      .addSelect('book.workspace_id', 'workspace_id')
      .where('version.id = :id', { id: bookVersionId })
      .getRawOne<{ compiled: CompiledProcedureBook; workspace_id: string }>();
    if (!row) return null;
    const loaded = { workspaceId: row.workspace_id, compiled: row.compiled };
    this.cache.set(bookVersionId, loaded);
    if (this.cache.size > CACHE_LIMIT) {
      const [oldest] = this.cache.keys();
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return loaded;
  }
}
