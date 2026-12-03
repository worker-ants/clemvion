import {
  AUDIT_ACTIONS,
  AuditActionFor,
} from '../audit-logs/audit-action.const';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { ModelConfig, ModelConfigKind } from './entities/model-config.entity';
import { CreateModelConfigDto } from './dto/create-model-config.dto';
import { UpdateModelConfigDto } from './dto/update-model-config.dto';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { encrypt, decrypt } from '../../common/utils/crypto.util';
import { pickSortColumn } from '../../common/utils/list-sort';
import { isPrivateHost, resolvesToPrivate } from '../../common/utils/ssrf.util';

/**
 * SSRF 가드 면제 provider — 자가호스팅 endpoint 가 사설망/loopback 을 가리키는 게
 * 정상인 provider. 동시에 apiKey 가 선택(필수 아님)인 provider 집합이기도 하다.
 * spec/5-system/7-llm-client.md §5.5 (tei/local 사설망 예외).
 */
const SELF_HOSTED_PROVIDERS = new Set(['tei', 'local']);

/** `audit_log.resource_type` 값 — 액션 prefix(`model_config.`)와 동일 어휘를 쓴다. */
const MODEL_CONFIG_RESOURCE_TYPE = 'model_config';

@Injectable()
export class ModelConfigService {
  private readonly logger = new Logger(ModelConfigService.name);
  private readonly encryptionKey: string;

  /**
   * config 가 update/remove 될 때 통지받을 in-process 리스너 집합.
   *
   * LLM 클라이언트/listModels 캐시 무효화처럼 config 변경에 반응해야 하는 외부
   * 소비자(`LlmService`)를 위한 것이다. `ModelConfigController` 가 직접
   * `LlmService.clearClientCache` 를 호출하면 model-config → llm 역의존이 생겨
   * 모듈 간 forwardRef 순환을 만든다 — 이를 옵저버 등록으로 역전해(소비자가
   * 등록, model-config 는 통지만) 의존을 llm → model-config 단방향으로 만든다.
   * EventEmitter2 가 코드베이스에 도입되지 않았으므로
   * 신규 프레임워크 의존 없이 경량 훅으로 구현한다. 리스너는 throw 하지 않는
   * 멱등 무효화여야 한다(캐시 delete 류).
   */
  private readonly invalidationListeners = new Set<
    (configId: string) => void
  >();

  constructor(
    @InjectRepository(ModelConfig)
    private readonly repo: Repository<ModelConfig>,
    private readonly configService: ConfigService,
    private readonly auditLogsService: AuditLogsService,
  ) {
    this.encryptionKey =
      this.configService.get<string>('llm.encryptionKey') || '';
  }

  /**
   * config update/remove 시 호출될 무효화 리스너를 등록한다 (예: `LlmService` 가
   * `onModuleInit` 에서 `clearClientCache` 를 연결). 중복 등록은 Set 으로 무시된다.
   */
  onConfigInvalidated(listener: (configId: string) => void): void {
    this.invalidationListeners.add(listener);
  }

  /**
   * 등록된 모든 리스너에 configId 무효화를 통지한다.
   *
   * 각 리스너 호출을 격리한다 — 한 리스너가 throw 해도 나머지 리스너 통지와
   * mutation 응답(update/remove)을 깨지 않는다. 무효화는 best-effort 부수효과이지
   * mutation 성공의 전제가 아니기 때문이다 (DB 커밋은 이미 완료된 시점).
   */
  private notifyInvalidated(configId: string): void {
    for (const listener of this.invalidationListeners) {
      try {
        listener(configId);
      } catch (err) {
        this.logger.warn(
          `config invalidation listener failed for ${configId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  async findAll(
    workspaceId: string,
    kind: ModelConfigKind,
    query: PaginationQueryDto,
  ): Promise<PaginatedResponseDto<Record<string, unknown>>> {
    const { page = 1, limit = 20, search, sort, order = 'desc' } = query;
    const qb = this.repo
      .createQueryBuilder('mc')
      .where('mc.workspace_id = :workspaceId', { workspaceId })
      .andWhere('mc.kind = :kind', { kind });

    if (search) {
      qb.andWhere('mc.name ILIKE :search', { search: `%${search}%` });
    }
    // 기본 설정 카드는 정렬과 무관하게 맨 앞에 둔다.
    const direction = order.toUpperCase() as 'ASC' | 'DESC';
    qb.orderBy('mc.is_default', 'DESC')
      .addOrderBy(ModelConfigService.resolveOrderBy(sort), direction)
      .addOrderBy('mc.id', direction);

    const [data, totalItems] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const masked = data.map((item) => this.maskApiKey(item));
    return PaginatedResponseDto.create(masked, totalItems, page, limit);
  }

  /** 목록 정렬 컬럼. 허용 밖 값은 created_at 으로 폴백한다(CONV-URL §4.1 규칙 2). */
  private static resolveOrderBy(sort: string | undefined): string {
    const allowed: Record<string, string> = {
      name: 'mc.name',
      provider: 'mc.provider',
      created_at: 'mc.created_at',
      updated_at: 'mc.updated_at',
    };
    return pickSortColumn(allowed, sort, 'mc.created_at');
  }

  async findById(
    id: string,
    workspaceId: string,
  ): Promise<Record<string, unknown>> {
    const config = await this.findEntity(id, workspaceId);
    return this.maskApiKey(config);
  }

  /**
   * id+workspace 로 단건 엔티티 조회. `expectedKind` 가 주어지면 kind 가 다른
   * 엔티티는 not-found 로 취급한다 (cross-kind 노출 방지). resolveConfig·
   * resolveEmbedding 등 kind 가 명확한 내부 해석 경로에서 사용한다.
   */
  async findEntity(
    id: string,
    workspaceId: string,
    expectedKind?: ModelConfigKind,
  ): Promise<ModelConfig> {
    const config = await this.repo.findOne({ where: { id, workspaceId } });
    if (!config) {
      throw this.notFound();
    }
    if (expectedKind && config.kind !== expectedKind) {
      // Cross-kind access via deprecated alias endpoints is a security violation —
      // treat as not-found so as not to leak existence of other-kind configs.
      throw this.notFound();
    }
    return config;
  }

  private notFound(): NotFoundException {
    return new NotFoundException({
      code: 'MODEL_CONFIG_NOT_FOUND',
      message: 'Model config not found',
    });
  }

  async findDefault(
    workspaceId: string,
    kind: ModelConfigKind,
  ): Promise<ModelConfig | null> {
    return this.repo.findOne({ where: { workspaceId, kind, isDefault: true } });
  }

  /**
   * 워크스페이스 범위에서 id 들을 일괄 조회한다 (N+1 회피). 존재하지 않는 id 는 결과에서 빠진다.
   * 표시용 derive (예: KB.embeddingModel = config.defaultModel) 처럼 throw 없이 부분 조회가 필요한 곳에 쓴다.
   */
  async findManyByIds(
    ids: string[],
    workspaceId: string,
  ): Promise<ModelConfig[]> {
    if (ids.length === 0) return [];
    return this.repo.find({ where: { id: In(ids), workspaceId } });
  }

  /**
   * 호출 시점에 사용할 ModelConfig 를 해석한다. id 가 있으면 해당 설정(없으면 throw),
   * 없으면 workspace×kind default. 둘 다 없으면 `MODEL_CONFIG_DEFAULT_MISSING` (400) BadRequest.
   */
  async resolveConfig(
    id: string | undefined,
    workspaceId: string,
    kind: ModelConfigKind,
  ): Promise<ModelConfig> {
    if (id) {
      return this.findEntity(id, workspaceId, kind);
    }
    const def = await this.findDefault(workspaceId, kind);
    if (!def) {
      throw new BadRequestException({
        code: 'MODEL_CONFIG_DEFAULT_MISSING',
        message: `No ${kind} model config resolved for workspace`,
      });
    }
    return def;
  }

  /**
   * KB 임베딩에 사용할 `(config, model)` 을 1급 폴백 체인으로 해석한다
   * (spec/5-system/8-embedding-pipeline.md §5.2):
   *   (1) `embeddingModelConfigId` 지정 → 1급 kind=embedding config + `config.defaultModel`
   *   (2) 미지정 → 워크스페이스 default kind=embedding config + 그 `defaultModel`
   *
   * PR4b(V094): 구 chat piggyback 폴백(legacy step-3, `embeddingLlmConfigId`+`embedding_model`)은
   * legacy 컬럼 DROP 과 함께 제거됐다. 모든 기존 KB 는 V093 repoint 로 1급 config 에 고정된다.
   *
   * @param opts.embeddingModelConfigId - null 또는 undefined 전달 시 (1) 경로를 skip 하고
   *   (2) 워크스페이스 default kind=embedding config 로 폴백한다. 명시 id 전달 시 (1) 경로.
   * @param opts.workspaceId - 조회 범위를 격리할 워크스페이스 ID.
   * @throws {NotFoundException} MODEL_CONFIG_NOT_FOUND — 두 경로 모두에서 config 가 없을 때
   */
  async resolveEmbedding(opts: {
    embeddingModelConfigId?: string | null;
    workspaceId: string;
  }): Promise<{ config: ModelConfig; model: string }> {
    const { embeddingModelConfigId, workspaceId } = opts;

    // (1) 명시 지정된 1급 embedding config
    if (embeddingModelConfigId) {
      const config = await this.findEntity(
        embeddingModelConfigId,
        workspaceId,
        'embedding',
      );
      return { config, model: config.defaultModel };
    }

    // (2) 워크스페이스 default kind=embedding
    const embDefault = await this.findDefault(workspaceId, 'embedding');
    if (embDefault) {
      return { config: embDefault, model: embDefault.defaultModel };
    }

    throw this.notFound();
  }

  /**
   * `model_config.*` 감사 기록. named 필드 — positional 이면 동일 타입(string) 인자 순서
   * 스왑을 컴파일러가 못 잡아 감사 주체·대상이 조용히 뒤바뀐다 (auth-configs W-1 과 동일 근거).
   *
   * `details.kind` 를 함께 남긴다: chat/embedding/rerank 는 같은 리소스 타입이지만 운영상
   * 영향 범위가 달라, 사후 감사에서 이것 없이는 어떤 계열이 바뀐 건지 알 수 없다.
   */
  private recordAudit(params: {
    workspaceId: string;
    userId: string;
    action: AuditActionFor<typeof MODEL_CONFIG_RESOURCE_TYPE>;
    resourceId: string;
    kind: ModelConfigKind;
  }): Promise<void> {
    return this.auditLogsService.record({
      workspaceId: params.workspaceId,
      userId: params.userId,
      action: params.action,
      resourceType: MODEL_CONFIG_RESOURCE_TYPE,
      resourceId: params.resourceId,
      details: { kind: params.kind },
    });
  }

  async create(
    workspaceId: string,
    kind: ModelConfigKind,
    dto: CreateModelConfigDto,
    userId: string,
  ): Promise<Record<string, unknown>> {
    await this.assertBaseUrlNotSsrf(dto.provider, dto.baseUrl);

    const encryptedKey = this.encryptOptionalKey(dto.provider, dto.apiKey);

    const entityFields = {
      workspaceId,
      kind,
      provider: dto.provider,
      name: dto.name,
      apiKey: encryptedKey,
      baseUrl: dto.baseUrl || null,
      defaultModel: dto.defaultModel,
      defaultParams: kind === 'chat' ? dto.defaultParams || {} : {},
      dimension: kind === 'embedding' ? (dto.dimension ?? null) : null,
      isDefault: dto.isDefault || false,
    };

    const saved = dto.isDefault
      ? await this.saveWithDefaultSwap(workspaceId, kind, (manager) =>
          manager.save(ModelConfig, manager.create(ModelConfig, entityFields)),
        )
      : await this.repo.save(this.repo.create(entityFields));
    // 커밋 뒤 기록 — `saveWithDefaultSwap` 분기는 트랜잭션이라, 안에서 기록하면 롤백 시
    // 일어나지 않은 생성이 감사에 남는다. (다른 진입점·서비스와 같은 규칙.)
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.MODEL_CONFIG_CREATE,
      resourceId: saved.id,
      kind,
    });
    return this.maskApiKey(saved);
  }

  async update(
    id: string,
    workspaceId: string,
    dto: UpdateModelConfigDto,
    userId: string,
  ): Promise<Record<string, unknown>> {
    const config = await this.findEntity(id, workspaceId);

    const effectiveProvider = dto.provider ?? config.provider;
    const effectiveBaseUrl =
      dto.baseUrl !== undefined ? dto.baseUrl || null : config.baseUrl;
    await this.assertBaseUrlNotSsrf(effectiveProvider, effectiveBaseUrl);

    if (dto.apiKey) {
      config.apiKey = this.encryptOptionalKey(effectiveProvider, dto.apiKey);
    }
    if (dto.provider !== undefined) config.provider = dto.provider;
    if (dto.name !== undefined) config.name = dto.name;
    if (dto.baseUrl !== undefined) config.baseUrl = dto.baseUrl || null;
    if (dto.defaultModel !== undefined) config.defaultModel = dto.defaultModel;
    if (dto.defaultParams !== undefined && config.kind === 'chat')
      config.defaultParams = dto.defaultParams;
    if (dto.dimension !== undefined && config.kind === 'embedding')
      config.dimension = dto.dimension ?? null;

    if (dto.isDefault === false) {
      config.isDefault = false;
    }

    let saved: ModelConfig;
    if (dto.isDefault === true) {
      config.isDefault = true;
      saved = await this.saveWithDefaultSwap(
        workspaceId,
        config.kind,
        (manager) => manager.save(ModelConfig, config),
      );
    } else {
      saved = await this.repo.save(config);
    }
    // config 변경 → 의존 캐시(LLM client·listModels) 무효화 통지.
    // 이전 controller 의 `llmService.clearClientCache(id)` 호출과 동일 시점·동일 효과.
    this.notifyInvalidated(id);
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.MODEL_CONFIG_UPDATE,
      resourceId: id,
      kind: config.kind,
    });
    return this.maskApiKey(saved);
  }

  /**
   * `isDefault=true` 저장 시 동일 (workspace, kind) 의 기존 default 해제와 새 저장을
   * 하나의 트랜잭션으로 묶어 동시 요청에 의한 중복 default 를 차단한다.
   */
  private async saveWithDefaultSwap(
    workspaceId: string,
    kind: ModelConfigKind,
    write: (manager: EntityManager) => Promise<ModelConfig>,
  ): Promise<ModelConfig> {
    return this.repo.manager.transaction(async (manager) => {
      await manager.update(
        ModelConfig,
        { workspaceId, kind, isDefault: true },
        { isDefault: false },
      );
      return write(manager);
    });
  }

  async setDefault(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    const config = await this.findEntity(id, workspaceId);
    await this.repo.manager.transaction(async (manager) => {
      await manager.update(
        ModelConfig,
        { workspaceId, kind: config.kind, isDefault: true },
        { isDefault: false },
      );
      await manager.update(
        ModelConfig,
        { id, workspaceId },
        { isDefault: true },
      );
    });
    // 트랜잭션 **커밋 뒤**에 기록한다 — 안에서 남기면 롤백 시 일어나지 않은 일이 감사에 남는다.
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.MODEL_CONFIG_SET_DEFAULT,
      resourceId: id,
      kind: config.kind,
    });
  }

  /**
   * config 를 삭제한다. 동시 DELETE 두 건 중 진 쪽은 조용히 넘어가지 않고 404 를 받는다.
   * @throws {NotFoundException} MODEL_CONFIG_NOT_FOUND
   */
  async remove(id: string, workspaceId: string, userId: string): Promise<void> {
    const config = await this.findEntity(id, workspaceId);
    // 감사 payload 에 실을 kind — 아래 `delete(criteria)` 는 엔티티를 건드리지 않으므로
    // 순서 때문이 아니라 단순히 조회 결과에서 읽는 것이다. (종전 `remove(entity)` 는 엔티티의
    // id 를 지웠기에 «삭제 전에 읽어둔다» 는 주석이 붙어 있었는데, 그 위험은 이제 없다.)
    const { kind } = config;

    // 위 `findEntity` 는 잠그지 않으므로 동시 삭제 두 건이 **둘 다** 여기까지 온다. 종전의
    // `remove(config)` 는 0행이어도 던지지 않아 둘 다 감사를 남겼다 (실측: 한 id 에
    // `model_config.delete` 2건). 형제 일곱(#1369~#1374)과 달리 이 경로엔 잠글 것이 없으므로 —
    // advisory lock 도 행 락도 없다 — 락을 새로 들이지 않고 **단일 원자적 DELETE** 로 가른다.
    //
    // 판정은 `affected === 0` **명시 비교**다. `null`·`undefined` 는 드라이버가 «보고하지
    // 않았다» 는 뜻이지 «지우지 못했다» 가 아니며, 그것을 0 과 같이 읽으면 정상 삭제를 404 로
    // 뒤집는다 (같은 규율: `rewriteTriggerConfigLocked`).
    //
    // 404 는 형제들의 `RESOURCE_NOT_FOUND` 가 아니라 이 모듈 고유의 `MODEL_CONFIG_NOT_FOUND`
    // 다 — 진 쪽은 `findEntity` 실패와 **같은 코드**를 받아야 한다.
    //
    // `remove(entity)` → `delete(criteria)` 전환은 동작을 바꾸지 않는다(실측): `ModelConfig` 에
    // `cascade: true` 도 `@OneToMany` 도 없고, 저장소 전체에 remove 계열 ORM 라이프사이클 훅이
    // 0건이다. 이 행을 참조하는 FK 둘(`knowledge_base.rerank_config_id` `V090:22` · KB embedding
    // `V091:23`)은 `ON DELETE SET NULL` 이라 DB 레벨에서 두 방식 모두 동일하게 발화한다.
    const { affected } = await this.repo.delete({ id, workspaceId });
    if (affected === 0) {
      throw this.notFound();
    }

    // 삭제된 config 의 의존 캐시 무효화 통지 (이전 controller clearClientCache 와 동일).
    // 진 쪽은 위에서 던지므로 여기 오지 않는다 — 통지 자체는 멱등이지만(리스너가
    // `clearClientCache` 하나뿐), «진 쪽이 아예 부르지 않는다» 가 이 경로의 계약이다.
    this.notifyInvalidated(id);
    await this.recordAudit({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.MODEL_CONFIG_DELETE,
      resourceId: id,
      kind,
    });
  }

  /** 저장된 (암호화된) apiKey 를 평문으로 복호화. 키가 없으면(local/tei) null. */
  getDecryptedApiKey(config: ModelConfig): string | null {
    if (!config.apiKey) return null;
    return decrypt(config.apiKey, this.encryptionKey);
  }

  private encryptOptionalKey(
    provider: string,
    apiKey: string | undefined,
  ): string | null {
    if (!apiKey) {
      if (!SELF_HOSTED_PROVIDERS.has(provider)) {
        throw new BadRequestException({
          code: 'MODEL_CONFIG_INVALID',
          message: `API key is required for provider '${provider}'`,
        });
      }
      return null;
    }
    if (!this.encryptionKey) {
      throw new BadRequestException({
        code: 'ENCRYPTION_KEY_MISSING',
        message: 'ENCRYPTION_KEY environment variable is not configured',
      });
    }
    return encrypt(apiKey, this.encryptionKey);
  }

  /**
   * 사용자 지정 baseUrl 의 SSRF(사설망/loopback) 시도를 차단한다. tei/local 만 예외.
   * spec/5-system/7-llm-client.md §5.5.
   */
  private async assertBaseUrlNotSsrf(
    provider: string,
    baseUrl: string | undefined | null,
  ): Promise<void> {
    if (!baseUrl) return;
    if (SELF_HOSTED_PROVIDERS.has(provider)) return;
    if (isPrivateHost(baseUrl)) {
      throw new BadRequestException({
        code: 'MODEL_CONFIG_INVALID',
        message:
          'Private/loopback addresses are only allowed for the tei/local provider.',
      });
    }
    if (await resolvesToPrivate(baseUrl)) {
      throw new BadRequestException({
        code: 'MODEL_CONFIG_INVALID',
        message:
          'Hostname resolves to a private/loopback address; only the tei/local provider may target such hosts.',
      });
    }
  }

  private maskApiKey(config: ModelConfig): Record<string, unknown> {
    const MASKED_SUFFIX_LEN = 4;
    const { apiKey, ...rest } = config;
    if (!apiKey) {
      return { ...rest, apiKey: null };
    }
    let masked = '****';
    try {
      const decrypted = decrypt(apiKey, this.encryptionKey);
      if (decrypted.length > MASKED_SUFFIX_LEN) {
        masked = `****${decrypted.substring(decrypted.length - MASKED_SUFFIX_LEN)}`;
      }
    } catch {
      // If decryption fails, just show masked
    }
    return { ...rest, apiKey: masked };
  }
}
