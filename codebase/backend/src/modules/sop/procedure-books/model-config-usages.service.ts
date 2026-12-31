import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ModelConfigService } from '../../model-config/model-config.service';
import type { ModelConfigUsageListDto } from './dto/responses/model-config-usage-response.dto';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';

interface ModelConfigUsageRow {
  book_id: string;
  book_name: string;
  version: number;
}

/**
 * 모델 설정을 쓰는 절차집 조회. 근거: NERV `CLE-AI-MODELS` 「SOP 절차집이 쓰는 설정」, REQ-MODELS-039.
 *
 * 절차집은 승인할 때 쓴 임베딩 설정 ID 를 승인 버전에 남기고 실행은 최신 승인 버전만 읽는다. 그래서 최신 승인 버전이
 * 이 설정을 가리키는 절차집만 고른다. 이전 버전만 가리키는 절차집은 설정을 바꿔도 영향이 없다.
 */
@Injectable()
export class ModelConfigUsagesService {
  constructor(
    @InjectRepository(ProcedureBookVersion)
    private readonly versionRepository: Repository<ProcedureBookVersion>,
    private readonly modelConfigService: ModelConfigService,
  ) {}

  /**
   * 사용처를 절차집 이름 순으로 돌려준다. 설정이 없거나 다른 워크스페이스 것이면 404 `MODEL_CONFIG_NOT_FOUND` 다.
   *
   * 승인 버전의 `embedding_config_id` 에는 FK 가 없어서 절차집의 워크스페이스로도 거른다. 임베딩이 아닌 설정은 승인
   * 버전이 가리키지 않으므로 빈 목록이 된다.
   */
  async findUsages(
    configId: string,
    workspaceId: string,
  ): Promise<ModelConfigUsageListDto> {
    await this.modelConfigService.findEntity(configId, workspaceId);

    const rows = await this.versionRepository
      .createQueryBuilder('v')
      .innerJoin(ProcedureBook, 'b', 'b.id = v.procedure_book_id')
      .where('b.workspace_id = :workspaceId', { workspaceId })
      .andWhere('v.embedding_config_id = :configId', { configId })
      .andWhere(
        `NOT EXISTS (
          SELECT 1 FROM procedure_book_version newer
          WHERE newer.procedure_book_id = v.procedure_book_id
            AND newer.version > v.version
        )`,
      )
      .select('b.id', 'book_id')
      .addSelect('b.name', 'book_name')
      .addSelect('v.version', 'version')
      .orderBy('b.name', 'ASC')
      .addOrderBy('b.id', 'ASC')
      .getRawMany<ModelConfigUsageRow>();

    return {
      items: rows.map((row) => ({
        procedureBookId: row.book_id,
        procedureBookName: row.book_name,
        version: row.version,
      })),
    };
  }
}
