import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { assertProcedureBookExists } from '../procedure-books/procedure-book-lookup';
import { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import type { SopBookVersion } from '../runner';
import type { SopInboxEmbeddingSetting } from './sop-inbox-item.query';

/** 임베딩을 만들 수 있는 설정. `config` 에는 자격 증명이 있으므로 응답이나 로그에 싣지 않는다. */
export interface SopInboxUsableEmbedding {
  setting: SopInboxEmbeddingSetting;
  config: ModelConfig;
}

/** 보강함이 절차집에서 읽는 것. 근거: NERV `CLE-SOP-INBOX` 「권한과 워크스페이스 경계」 · 「임베딩」. */
@Injectable()
export class SopInboxBooks {
  constructor(
    @InjectRepository(ProcedureBook)
    private readonly books: Repository<ProcedureBook>,
    private readonly ports: ProcedureBookPortFactory,
    private readonly configs: ModelConfigService,
  ) {}

  /** @throws 이 워크스페이스에 없는 절차집이면 404 `RESOURCE_NOT_FOUND` */
  assertExists(workspaceId: string, bookId: string): Promise<void> {
    return assertProcedureBookExists(this.books, bookId, workspaceId);
  }

  /** 최신 승인 버전. 없으면 null */
  latest(workspaceId: string, bookId: string): Promise<SopBookVersion | null> {
    return this.ports.forBook(workspaceId, bookId).latest();
  }

  /** 승인 버전에 적힌 임베딩 설정. 설정이 지워졌거나 설정의 모델이 버전에 적힌 모델과 다르면 null */
  async usableEmbedding(
    workspaceId: string,
    version: SopBookVersion | null,
  ): Promise<SopInboxUsableEmbedding | null> {
    const embeddings = version?.embeddings;
    if (!embeddings) return null;
    const { configId, model } = embeddings;
    let config: ModelConfig;
    try {
      config = await this.configs.findEntity(
        configId,
        workspaceId,
        'embedding',
      );
    } catch (err) {
      if (err instanceof NotFoundException) return null;
      throw err;
    }
    if (config.defaultModel !== model) return null;
    return { setting: { configId, model }, config };
  }
}
