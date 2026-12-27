import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LlmService } from '../../llm/llm.service';
import { ModelConfigService } from '../../model-config/model-config.service';
import {
  collectEmbeddingTargets,
  compileProcedureBook,
  type CompiledProcedureBook,
} from '../book';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { ProcedureBookChecker } from '../procedure-books/procedure-book-checker';
import { embedProcedureBookTargets } from '../procedure-books/procedure-book-embedding';
import {
  checkFailed,
  procedureBookNotFound,
  procedureBookVersionNotFound,
  revisionConflict,
} from '../procedure-books/procedure-book-exceptions';
import { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import type { SopBookEmbeddings, SopBookVersion } from '../runner';
import { sopServerLimits } from '../sop-limits.config';
import type {
  SopScenarioScope,
  SopScenarioTargetRow,
} from './sop-scenario.query';

/** 시나리오 실행 요청의 대상 */
export type SopScenarioTargetRequest =
  | { kind: 'draft'; expectedRevision: number }
  | { kind: 'version'; version: number };

export type SopScenarioLoadedTarget =
  | { ok: true; version: SopBookVersion }
  | { ok: false; reason: 'draft_changed' | 'embedding_failed' };

/**
 * 개념이나 진입 절차가 한 번에 분류할 수 있는 수를 넘는가. 넘으면 runner 가 임베딩으로 후보를 추린다. 넘지 않으면 임베딩이
 * 없어도 결과가 같다.
 */
export function needsScenarioEmbedding(
  book: Pick<CompiledProcedureBook, 'concepts' | 'procedures'>,
  limit: number,
): boolean {
  return (
    book.concepts.filter((concept) => !concept.system).length > limit ||
    book.procedures.filter((procedure) => procedure.entry).length > limit
  );
}

/**
 * 시나리오를 돌릴 절차집을 준비한다. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」 · 「모델과 임베딩」.
 *
 * 요청 때는 돌릴 수 있는지만 보고(`assertRunnable`) 워커가 한 번 읽어(`load`) 시나리오 실행이 끝날 때까지 쓴다.
 */
@Injectable()
export class SopScenarioTargets {
  private readonly logger = new Logger(SopScenarioTargets.name);

  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    private readonly checker: ProcedureBookChecker,
    private readonly books: ProcedureBookPortFactory,
    private readonly modelConfigs: ModelConfigService,
    private readonly llm: LlmService,
  ) {}

  /** 대상을 돌릴 수 있는지 보고 저장할 컬럼 값을 돌려준다. 초안의 승인 검증 오류는 422 다. 모델은 부르지 않는다. */
  async assertRunnable(
    scope: SopScenarioScope,
    target: SopScenarioTargetRequest,
  ): Promise<SopScenarioTargetRow> {
    const book = await this.findBook(scope);
    if (!book) throw procedureBookNotFound();
    if (target.kind === 'version') {
      const found = await this.books
        .forBook(scope.workspaceId, scope.bookId)
        .byVersion(target.version);
      if (!found) throw procedureBookVersionNotFound();
      return { draftRevision: null, version: target.version };
    }
    if (book.draftRevision !== target.expectedRevision) {
      throw revisionConflict(book.draftRevision);
    }
    const check = this.checker.check(book.draft);
    if (!check.ok) throw checkFailed(check);
    if (this.needsEmbedding(compileProcedureBook(book.draft))) {
      await this.modelConfigs.resolveEmbedding({
        workspaceId: scope.workspaceId,
      });
    }
    return { draftRevision: book.draftRevision, version: null };
  }

  /**
   * 대상 절차집을 읽는다. 초안은 컴파일하고 필요하면 임베딩을 계산한다. 임베딩 설정은 여기서 한 번 정하고 후보와 고객 발화에
   * 함께 쓴다.
   *
   * 절차집이나 버전이 지워졌으면 시나리오 실행도 함께 지워지므로 `draft_changed` 로 끝내도 남는 행이 없다.
   *
   * @param signal 끊기면 임베딩의 남은 배치와 재시도를 보내지 않는다. 기다리지 않고 끝내는 것은 부르는 쪽이 한다.
   */
  async load(
    scope: SopScenarioScope,
    target: SopScenarioTargetRow,
    signal?: AbortSignal,
  ): Promise<SopScenarioLoadedTarget> {
    if (target.version !== null) {
      const version = await this.books
        .forBook(scope.workspaceId, scope.bookId)
        .byVersion(target.version);
      return version
        ? { ok: true, version }
        : { ok: false, reason: 'draft_changed' };
    }
    const book = await this.findBook(scope);
    if (!book || book.draftRevision !== target.draftRevision) {
      return { ok: false, reason: 'draft_changed' };
    }
    const compiled = compileProcedureBook(book.draft);
    let embeddings: SopBookEmbeddings | null = null;
    if (this.needsEmbedding(compiled)) {
      embeddings = await this.embed(scope.workspaceId, compiled, signal);
      if (!embeddings) return { ok: false, reason: 'embedding_failed' };
    }
    return {
      ok: true,
      version: {
        bookId: scope.bookId,
        // 초안에는 버전 행이 없다. runner 는 이 두 값을 도구 실행기와 추적에만 넘기고 시나리오는 둘 다 쓰지 않는다.
        versionId: '',
        version: 0,
        book: compiled,
        embeddings,
      },
    };
  }

  private needsEmbedding(compiled: CompiledProcedureBook): boolean {
    return needsScenarioEmbedding(
      compiled,
      sopServerLimits().candidateClassifyLimit,
    );
  }

  /** 승인 때와 같은 글로 임베딩한다. 안내 문서는 도구 값으로 돌려주므로 임베딩하지 않는다. */
  private async embed(
    workspaceId: string,
    compiled: CompiledProcedureBook,
    signal: AbortSignal | undefined,
  ): Promise<SopBookEmbeddings | null> {
    try {
      const { config, model } = await this.modelConfigs.resolveEmbedding({
        workspaceId,
      });
      const { concepts, procedures } = await embedProcedureBookTargets(
        this.llm,
        this.logger,
        config,
        model,
        collectEmbeddingTargets(compiled).filter(
          ({ kind }) => kind !== 'guide',
        ),
        signal,
      );
      return {
        configId: config.id,
        model,
        concepts,
        entryProcedures: procedures,
      };
    } catch (err) {
      // 신호가 끊겨 멈춘 것은 임베딩의 실패가 아니다.
      if (signal?.aborted) return null;
      this.logger.warn(
        `scenario draft embedding failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private findBook({
    workspaceId,
    bookId,
  }: SopScenarioScope): Promise<ProcedureBook | null> {
    return this.bookRepository.findOne({ where: { id: bookId, workspaceId } });
  }
}
