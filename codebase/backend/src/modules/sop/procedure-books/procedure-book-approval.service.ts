import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { LlmService } from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import {
  assembleEmbeddingMaps,
  collectEmbeddingTargets,
  compileProcedureBook,
  isUsableEmbeddingBatch,
  normalizeProcedureBookDefinition,
  type ProcedureBookCheckResult,
  type ProcedureBookEmbeddingMaps,
  type ProcedureBookEmbeddingTarget,
  procedureBookServices,
} from '../book';
import { ApproveProcedureBookDto } from './dto/approve-procedure-book.dto';
import { CheckProcedureBookDto } from './dto/check-procedure-book.dto';
import { ProcedureBookVersionDetailDto } from './dto/responses/procedure-book-version-response.dto';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookChecker } from './procedure-book-checker';
import {
  checkFailed,
  definitionInvalid,
  embeddingFailed,
  procedureBookNotFound,
  revisionConflict,
} from './procedure-book-exceptions';
import { assertProcedureBookExists } from './procedure-book-lookup';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';

/** 임베딩 배치 하나의 시한. 지식 저장소 적재와 같은 값이다(`EmbeddingService`). */
const EMBED_TIMEOUT_MS = 60_000;

/** 같은 버전 판정에 쓰는 최신 승인 버전의 열 */
type ApprovalRef = Pick<
  ProcedureBookVersion,
  'version' | 'sourceRevision' | 'embeddingConfigId' | 'embeddingModel'
>;

/** 임베딩을 계산하는 설정. 승인 버전의 `embedding_config_id` · `embedding_model` 이 된다. */
interface EmbeddingSetting {
  configId: string;
  model: string;
}

export interface ProcedureBookApprovalResult {
  /** 새 승인 버전을 만들었으면 true(201), 이미 있는 버전을 돌려주면 false(200) */
  created: boolean;
  version: ProcedureBookVersionDetailDto;
}

/**
 * 최신 승인 버전이 이 revision 을 이 임베딩 설정 · 모델로 승인했는가.
 *
 * 최신 버전만 본다. 옛 버전이 같은 revision · 같은 설정이어도 그 뒤에 다른 설정으로 다시 승인했다면 실행은 최신 버전을 쓴다.
 * 옛 버전을 돌려주면 최신 버전이 바뀌지 않아 「다시 승인 필요」가 풀리지 않는다.
 */
function isSameApproval(
  ref: ApprovalRef,
  revision: number,
  setting: EmbeddingSetting,
): boolean {
  return (
    ref.sourceRevision === revision &&
    ref.embeddingConfigId === setting.configId &&
    ref.embeddingModel === setting.model
  );
}

/** 모델 설정 행에서 임베딩 설정을 만든다. 모델은 그 설정의 기본 모델이다. */
function settingOf(
  config: Pick<ModelConfig, 'id' | 'defaultModel'>,
): EmbeddingSetting {
  return { configId: config.id, model: config.defaultModel };
}

/** 그 절차집의 최신 승인 버전(가장 큰 `version`). 같은 버전 판정에 쓰는 열만 읽는다. */
function findLatestRef(
  repository: Repository<ProcedureBookVersion>,
  bookId: string,
): Promise<ApprovalRef | null> {
  return repository.findOne({
    where: { procedureBookId: bookId },
    order: { version: 'DESC' },
    select: {
      version: true,
      sourceRevision: true,
      embeddingConfigId: true,
      embeddingModel: true,
    },
  });
}

/** 최신 승인 버전이 이 revision 을 이 설정으로 승인한 것이면 그 버전을, 아니면 null 을 돌려준다. */
async function findSameApproval(
  repository: Repository<ProcedureBookVersion>,
  bookId: string,
  revision: number,
  setting: EmbeddingSetting,
): Promise<ApprovalRef | null> {
  const latest = await findLatestRef(repository, bookId);
  return latest && isSameApproval(latest, revision, setting) ? latest : null;
}

/**
 * 승인 검증 요청과 승인. 근거: NERV `CLE-SOP-BOOK` 「승인」 · 「임베딩 저장」, REQ-SOPBOOK-013 ~ 016 · 037,
 * `CLE-SOP-BOOK-UI` 「API」 · 「에러」.
 *
 * - 검증은 모델을 부르지 않는다. 임베딩은 승인만 부른다.
 * - 승인 버전 행은 INSERT 로만 쓴다. 만든 행을 고치는 코드는 없다(REQ-SOPBOOK-016).
 */
@Injectable()
export class ProcedureBookApprovalService {
  private readonly logger = new Logger(ProcedureBookApprovalService.name);

  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    @InjectRepository(ProcedureBookVersion)
    private readonly versionRepository: Repository<ProcedureBookVersion>,
    private readonly checker: ProcedureBookChecker,
    private readonly versionsService: ProcedureBookVersionsService,
    private readonly modelConfigService: ModelConfigService,
    private readonly llmService: LlmService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /**
   * 승인 검증만 돌린다. 정의를 주면 그 정의를, 없으면 지금 초안을 검증한다. 아무것도 저장하지 않는다.
   * 준 정의의 구조가 틀리면 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 다.
   */
  async check(
    id: string,
    workspaceId: string,
    dto: CheckProcedureBookDto,
  ): Promise<ProcedureBookCheckResult> {
    if (dto.definition === undefined) {
      const book = await this.requireBook(id, workspaceId);
      return this.checker.check(book.draft);
    }
    await assertProcedureBookExists(this.bookRepository, id, workspaceId);
    const normalized = normalizeProcedureBookDefinition(dto.definition);
    if (!normalized.ok) throw definitionInvalid(normalized.errors);
    return this.checker.check(normalized.definition);
  }

  /**
   * 지금 초안을 승인한다. 단계 번호는 `CLE-SOP-BOOK` 「승인」의 번호다.
   *
   * 1. `expectedRevision` 이 지금 revision 과 다르면 409.
   * 2. 최신 승인 버전이 이 revision 을 지금 기본 임베딩 설정 · 모델로 승인했으면 그 버전을 돌려준다(200).
   * 3. 승인 검증에 오류가 있으면 422 와 검증 결과.
   * 4. 컴파일한다. 「해당 없음」 개념은 컴파일이 넣는다.
   * 5. 기본 임베딩 설정으로 개념 · 진입 절차 · 안내 문서를 임베딩한다. 설정이 없으면 404 `MODEL_CONFIG_NOT_FOUND`,
   *    호출이 실패하면 502. 외부 호출 동안 다른 저장을 막지 않도록 행을 잠그기 전에 한다.
   * 6. 절차집 행을 잠그고 revision 과 최신 승인 버전을 다시 본 뒤 다음 번호의 버전을 저장한다(201).
   */
  async approve(
    id: string,
    workspaceId: string,
    userId: string,
    dto: ApproveProcedureBookDto,
  ): Promise<ProcedureBookApprovalResult> {
    const book = await this.requireBook(id, workspaceId);
    const revision = book.draftRevision;
    if (dto.expectedRevision !== revision) throw revisionConflict(revision);

    const current = await this.modelConfigService.findDefault(
      workspaceId,
      'embedding',
    );
    if (current) {
      const same = await findSameApproval(
        this.versionRepository,
        id,
        revision,
        settingOf(current),
      );
      if (same) return this.result(false, id, workspaceId, same.version);
    }

    const check = this.checker.check(book.draft);
    if (!check.ok) throw checkFailed(check);
    const compiled = compileProcedureBook(book.draft);

    // 기본 설정이 2단계에서 없었으면 다시 찾는다. 그래도 없으면 resolveEmbedding 이 404 `MODEL_CONFIG_NOT_FOUND` 를 던진다.
    const { config, model } = current
      ? { config: current, model: current.defaultModel }
      : await this.modelConfigService.resolveEmbedding({ workspaceId });
    const setting: EmbeddingSetting = { configId: config.id, model };
    const embeddings = await this.embed(
      config,
      model,
      collectEmbeddingTargets(compiled),
    );

    const saved = await this.dataSource.transaction(async (manager) => {
      const locked = await manager
        .getRepository(ProcedureBook)
        .createQueryBuilder('pb')
        .setLock('pessimistic_write')
        .select(['pb.id', 'pb.draftRevision'])
        .where('pb.id = :id', { id })
        .andWhere('pb.workspace_id = :workspaceId', { workspaceId })
        .getOne();
      if (!locked) throw procedureBookNotFound();
      if (locked.draftRevision !== revision) {
        throw revisionConflict(locked.draftRevision);
      }

      const versions = manager.getRepository(ProcedureBookVersion);
      const latest = await findLatestRef(versions, id);
      if (latest && isSameApproval(latest, revision, setting)) {
        return { created: false, version: latest.version };
      }
      const version = (latest?.version ?? 0) + 1;
      await versions.save(
        versions.create({
          procedureBookId: id,
          version,
          definition: book.draft,
          compiled,
          services: procedureBookServices(book.draft),
          warnings: check.issues.filter(
            (issue) => issue.severity === 'warning',
          ),
          embeddingConfigId: setting.configId,
          embeddingModel: setting.model,
          conceptEmbeddings: embeddings.concepts,
          procedureEmbeddings: embeddings.procedures,
          guideEmbeddings: embeddings.guides,
          sourceRevision: revision,
          note: dto.note ?? null,
          approvedBy: userId,
        }),
      );
      return { created: true, version };
    });
    return this.result(saved.created, id, workspaceId, saved.version);
  }

  /**
   * 대상 하나에 벡터 하나씩 문서 쪽 입력 유형으로 임베딩한다. 호출이 실패하거나 돌아온 벡터를 그대로 저장할 수 없으면
   * 502 다. 글을 자르거나 나누지 않는다. 안내 문서 글의 3,000자 한도는 승인 검증이 이미 막았다.
   * 임베딩 호출은 사용량을 기록하지 않는다(`CLE-AI-USAGE`).
   */
  private async embed(
    config: ModelConfig,
    model: string,
    targets: ProcedureBookEmbeddingTarget[],
  ): Promise<ProcedureBookEmbeddingMaps> {
    if (targets.length === 0) return assembleEmbeddingMaps([], []);
    let vectors: unknown[];
    try {
      vectors = await this.llmService.embed(
        config,
        targets.map((target) => target.text),
        model,
        { timeoutMs: EMBED_TIMEOUT_MS },
        'document',
      );
    } catch (err) {
      this.logger.warn(
        `Procedure book embedding call failed (config ${config.id}, model ${model}, ${targets.length} targets): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw embeddingFailed();
    }
    if (!isUsableEmbeddingBatch(vectors, targets.length)) {
      this.logger.warn(
        `Procedure book embedding returned unusable vectors (config ${config.id}, model ${model}, expected ${targets.length}, got ${vectors.length})`,
      );
      throw embeddingFailed();
    }
    return assembleEmbeddingMaps(targets, vectors);
  }

  private async result(
    created: boolean,
    id: string,
    workspaceId: string,
    version: number,
  ): Promise<ProcedureBookApprovalResult> {
    return {
      created,
      version: await this.versionsService.findOne(id, workspaceId, version),
    };
  }

  private async requireBook(
    id: string,
    workspaceId: string,
  ): Promise<ProcedureBook> {
    const book = await this.bookRepository.findOne({
      where: { id, workspaceId },
    });
    if (!book) throw procedureBookNotFound();
    return book;
  }
}
