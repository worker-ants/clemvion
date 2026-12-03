import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DeleteResult } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { ModelConfigService } from './model-config.service';
import { ModelConfig } from './entities/model-config.entity';
import { encrypt, decrypt } from '../../common/utils/crypto.util';
import * as ssrfUtil from '../../common/utils/ssrf.util';
import { randomBytes } from 'crypto';

const ENCRYPTION_KEY = randomBytes(32).toString('hex');

describe('ModelConfigService', () => {
  let service: ModelConfigService;
  let mockRepo: Record<string, any>;
  let auditLogs: { record: jest.Mock };

  beforeEach(async () => {
    mockRepo = {
      createQueryBuilder: jest.fn(() => ({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      })),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((data) => ({ ...data, id: 'test-id' })),
      save: jest.fn((entity) => Promise.resolve(entity)),
      update: jest.fn().mockResolvedValue(undefined),
      // 동시 삭제 판별자 — 기본은 «한 행을 지웠다». 진 쪽·드라이버 미보고는 테스트가 덮어쓴다.
      // 반환 타입을 `DeleteResult` 로 **명시**해야 `mockResolvedValueOnce` 의 파라미터가
      // 추론된 리터럴로 좁혀지지 않는다(#1374 에서 타입체크 ratchet 이 실측으로 잡은 형태).
      delete: jest
        .fn<Promise<DeleteResult>, [unknown]>()
        .mockResolvedValue({ affected: 1, raw: [] }),
      manager: {
        transaction: jest.fn(
          async (cb: (manager: { update: jest.Mock }) => Promise<void>) => {
            const txManager = {
              update: jest.fn().mockResolvedValue(undefined),
            };
            await cb(txManager);
          },
        ),
      },
    };

    auditLogs = { record: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: auditLogs },
        ModelConfigService,
        { provide: getRepositoryToken(ModelConfig), useValue: mockRepo },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'llm.encryptionKey' ? ENCRYPTION_KEY : undefined,
            ),
          },
        },
      ],
    }).compile();

    service = module.get<ModelConfigService>(ModelConfigService);
  });

  describe('create', () => {
    it('encrypts the API key and stamps the given kind (chat)', async () => {
      const dto = {
        kind: 'chat' as const,
        provider: 'openai' as const,
        name: 'Test OpenAI',
        apiKey: 'sk-test123456789abcdef',
        defaultModel: 'gpt-4o',
      };
      const result = await service.create('workspace-1', 'chat', dto, 'u-spec');

      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.kind).toBe('chat');
      expect(saved.apiKey).not.toBe(dto.apiKey);
      expect(decrypt(saved.apiKey, ENCRYPTION_KEY)).toBe(dto.apiKey);
      expect(result.apiKey).toMatch(/^\*{4}/);
    });

    it('persists dimension for embedding kind', async () => {
      const dto = {
        kind: 'embedding' as const,
        provider: 'openai' as const,
        name: 'Embed',
        apiKey: 'sk-embed-key-123456789',
        defaultModel: 'text-embedding-3-small',
        dimension: 1536,
      };
      await service.create('ws-1', 'embedding', dto, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.kind).toBe('embedding');
      expect(saved.dimension).toBe(1536);
      expect(saved.defaultParams).toEqual({});
    });

    it('allows a null API key for self-hosted tei (rerank)', async () => {
      const dto = {
        kind: 'rerank' as const,
        provider: 'tei' as const,
        name: 'Self-hosted reranker',
        defaultModel: 'bge-reranker-v2-m3',
        baseUrl: 'http://tei:8080',
      };
      const result = await service.create('ws-1', 'rerank', dto, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.apiKey).toBeNull();
      expect(result.apiKey).toBeNull();
    });

    it('rejects a missing API key for an external provider', async () => {
      const dto = {
        kind: 'rerank' as const,
        provider: 'cohere' as const,
        name: 'Cohere',
        defaultModel: 'rerank-3.5',
      };
      await expect(
        service.create('ws-1', 'rerank', dto, 'u-spec'),
      ).rejects.toThrow();
    });
  });

  describe('findById', () => {
    it('returns a masked API key', async () => {
      const encrypted = encrypt('sk-test123456789abcdef', ENCRYPTION_KEY);
      mockRepo.findOne.mockResolvedValue({
        id: 'test-id',
        workspaceId: 'ws-1',
        kind: 'chat',
        provider: 'openai',
        name: 'Test',
        apiKey: encrypted,
        defaultModel: 'gpt-4o',
      });
      const result = await service.findById('test-id', 'ws-1');
      expect(result.apiKey).toMatch(/^\*{4}/);
      expect(result.apiKey).not.toBe('sk-test123456789abcdef');
    });

    it('throws NotFoundException when missing', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(service.findById('nope', 'ws-1')).rejects.toThrow();
    });
  });

  describe('getDecryptedApiKey', () => {
    it('decrypts a present key', () => {
      const original = 'sk-test123456789abcdef';
      const config = {
        apiKey: encrypt(original, ENCRYPTION_KEY),
      } as ModelConfig;
      expect(service.getDecryptedApiKey(config)).toBe(original);
    });

    it('returns null for a self-hosted config without a key', () => {
      expect(
        service.getDecryptedApiKey({ apiKey: null } as ModelConfig),
      ).toBeNull();
    });
  });

  describe('findAll', () => {
    it('filters by kind and masks keys', async () => {
      const encrypted = encrypt('sk-test123456789abcdef', ENCRYPTION_KEY);
      const qbMock = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([
          [
            {
              id: 'config-1',
              workspaceId: 'ws-1',
              kind: 'chat',
              provider: 'openai',
              name: 'Test',
              apiKey: encrypted,
              defaultModel: 'gpt-4o',
            },
          ],
          1,
        ]),
      };
      mockRepo.createQueryBuilder.mockReturnValue(qbMock);

      const result = await service.findAll('ws-1', 'chat', {
        page: 1,
        limit: 20,
      });
      expect(qbMock.andWhere).toHaveBeenCalledWith('mc.kind = :kind', {
        kind: 'chat',
      });
      expect(result.data).toHaveLength(1);
      expect(result.data[0].apiKey).toMatch(/^\*{4}/);
    });

    // CONV-URL §4.1 규칙 2: 기본 설정 카드를 늘 맨 앞에 두고 그 안에서 고른 컬럼으로 정렬한다.
    // 허용 밖 sort 는 created_at 으로 폴백하고 order 는 반영한다.
    describe('정렬 (CONV-URL §4.1 규칙 2)', () => {
      function mockListQb() {
        const qb = {
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          addOrderBy: jest.fn().mockReturnThis(),
          skip: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
        };
        mockRepo.createQueryBuilder.mockReturnValue(qb);
        return qb;
      }

      it('sort · order 가 없으면 is_default DESC, created_at DESC 다', async () => {
        const qb = mockListQb();
        await service.findAll('ws-1', 'chat', {});
        expect(qb.orderBy).toHaveBeenCalledWith('mc.is_default', 'DESC');
        expect(qb.addOrderBy).toHaveBeenCalledWith('mc.created_at', 'DESC');
        expect(qb.addOrderBy).toHaveBeenCalledWith('mc.id', 'DESC');
      });

      it.each([
        ['name', 'mc.name'],
        ['provider', 'mc.provider'],
        ['created_at', 'mc.created_at'],
        ['updated_at', 'mc.updated_at'],
      ])(
        '허용 sort=%s 는 기본 설정 다음 %s 로 정렬하고 order 를 반영한다',
        async (sort, col) => {
          const qb = mockListQb();
          await service.findAll('ws-1', 'chat', { sort, order: 'asc' });
          expect(qb.orderBy).toHaveBeenCalledWith('mc.is_default', 'DESC');
          expect(qb.addOrderBy).toHaveBeenCalledWith(col, 'ASC');
        },
      );

      it.each(['api_key', 'is_default', 'createdAt', 'unknown'])(
        '허용 밖 sort=%s 는 created_at 으로 폴백하고 order 는 반영한다',
        async (sort) => {
          const qb = mockListQb();
          await service.findAll('ws-1', 'chat', { sort, order: 'asc' });
          expect(qb.orderBy).toHaveBeenCalledWith('mc.is_default', 'DESC');
          expect(qb.addOrderBy).toHaveBeenCalledWith('mc.created_at', 'ASC');
        },
      );
    });
  });

  // ── update ──────────────────────────────────────────────────────────────────

  describe('update', () => {
    const baseConfig = (overrides: Partial<ModelConfig> = {}): ModelConfig =>
      ({
        id: 'cfg-1',
        workspaceId: 'ws-1',
        kind: 'chat',
        provider: 'openai',
        name: 'Test',
        apiKey: encrypt('sk-original-key-1234', ENCRYPTION_KEY),
        baseUrl: null,
        defaultModel: 'gpt-4o',
        defaultParams: {},
        dimension: null,
        isDefault: false,
        ...overrides,
      }) as ModelConfig;

    it('patches defaultParams only for chat kind', async () => {
      mockRepo.findOne.mockResolvedValue(baseConfig({ kind: 'chat' }));
      const dto = { defaultParams: { temperature: 0.5 } };
      await service.update('cfg-1', 'ws-1', dto, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.defaultParams).toEqual({ temperature: 0.5 });
    });

    it('ignores defaultParams for embedding kind', async () => {
      mockRepo.findOne.mockResolvedValue(
        baseConfig({ kind: 'embedding', defaultParams: {} }),
      );
      const dto = { defaultParams: { temperature: 0.9 } };
      await service.update('cfg-1', 'ws-1', dto, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      // embedding kind must not absorb defaultParams
      expect(saved.defaultParams).toEqual({});
    });

    it('patches dimension only for embedding kind', async () => {
      mockRepo.findOne.mockResolvedValue(
        baseConfig({ kind: 'embedding', dimension: null }),
      );
      const dto = { dimension: 768 };
      await service.update('cfg-1', 'ws-1', dto, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.dimension).toBe(768);
    });

    it('ignores dimension for chat kind', async () => {
      mockRepo.findOne.mockResolvedValue(baseConfig({ kind: 'chat' }));
      const dto = { dimension: 512 };
      await service.update('cfg-1', 'ws-1', dto, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.dimension).toBeNull();
    });

    it('re-encrypts apiKey when provided', async () => {
      mockRepo.findOne.mockResolvedValue(baseConfig());
      const newKey = 'sk-new-key-abcde12345';
      await service.update('cfg-1', 'ws-1', { apiKey: newKey }, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.apiKey).not.toBe(newKey);
      expect(decrypt(saved.apiKey, ENCRYPTION_KEY)).toBe(newKey);
    });

    it('does NOT change apiKey when apiKey is absent from dto', async () => {
      const original = encrypt('sk-original-key-1234', ENCRYPTION_KEY);
      mockRepo.findOne.mockResolvedValue(baseConfig({ apiKey: original }));
      await service.update('cfg-1', 'ws-1', { name: 'Renamed' }, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.apiKey).toBe(original);
    });

    it('isDefault=true triggers saveWithDefaultSwap transaction', async () => {
      mockRepo.findOne.mockResolvedValue(baseConfig());
      let txCalled = false;
      mockRepo.manager.transaction.mockImplementation(
        async (
          cb: (m: {
            update: jest.Mock;
            save: jest.Mock;
          }) => Promise<ModelConfig>,
        ) => {
          txCalled = true;
          const txManager = {
            update: jest.fn().mockResolvedValue(undefined),
            save: jest
              .fn()
              .mockImplementation((_, entity) => Promise.resolve(entity)),
          };
          return cb(txManager);
        },
      );
      await service.update('cfg-1', 'ws-1', { isDefault: true }, 'u-spec');
      expect(txCalled).toBe(true);
    });

    it('isDefault=false sets isDefault to false without transaction', async () => {
      mockRepo.findOne.mockResolvedValue(baseConfig({ isDefault: true }));
      await service.update('cfg-1', 'ws-1', { isDefault: false }, 'u-spec');
      const saved = mockRepo.save.mock.calls[0][0];
      expect(saved.isDefault).toBe(false);
      expect(mockRepo.manager.transaction).not.toHaveBeenCalled();
    });
  });

  // ── invalidation observer — update/remove notify subscribers ──────────────
  // Cache invalidation (LlmService.clearClientCache) used to live in the
  // controller; it moved here as an observer hook to break the model-config ↔
  // llm forwardRef cycle (C-2 cluster 4). LlmService subscribes via
  // onConfigInvalidated in its onModuleInit.
  describe('onConfigInvalidated / notifyInvalidated', () => {
    const cfg = (overrides: Partial<ModelConfig> = {}): ModelConfig =>
      ({
        id: 'cfg-1',
        workspaceId: 'ws-1',
        kind: 'chat',
        provider: 'openai',
        name: 'Test',
        apiKey: encrypt('sk-original-key-1234', ENCRYPTION_KEY),
        baseUrl: null,
        defaultModel: 'gpt-4o',
        defaultParams: {},
        dimension: null,
        isDefault: false,
        ...overrides,
      }) as ModelConfig;

    it('notifies registered listeners with the config id after update', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      mockRepo.findOne.mockResolvedValue(cfg());

      await service.update('cfg-1', 'ws-1', { name: 'Renamed' }, 'u-spec');

      expect(listener).toHaveBeenCalledWith('cfg-1');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('notifies registered listeners with the config id after remove', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      mockRepo.findOne.mockResolvedValue(cfg({ id: 'cfg-9' }));

      await service.remove('cfg-9', 'ws-1', 'u-spec');

      // 원자적 DELETE 로 전환된 뒤의 호출부를 겨냥한다 — `remove` 를 겨냥하면 아무도 부르지
      // 않는 mock 을 보는 vacuous 단언이 된다(#1372 에서 리뷰가 뮤테이션으로 실측한 형태).
      expect(mockRepo.delete).toHaveBeenCalledWith({
        id: 'cfg-9',
        workspaceId: 'ws-1',
      });
      expect(listener).toHaveBeenCalledWith('cfg-9');
    });

    it('notifies all registered listeners (multi-subscriber)', async () => {
      const a = jest.fn();
      const b = jest.fn();
      service.onConfigInvalidated(a);
      service.onConfigInvalidated(b);
      mockRepo.findOne.mockResolvedValue(cfg());

      await service.update('cfg-1', 'ws-1', { name: 'X' }, 'u-spec');

      expect(a).toHaveBeenCalledWith('cfg-1');
      expect(b).toHaveBeenCalledWith('cfg-1');
    });

    it('does NOT notify when update fails (config not found)', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      mockRepo.findOne.mockResolvedValue(null); // findEntity → MODEL_CONFIG_NOT_FOUND

      await expect(
        service.update('missing', 'ws-1', { name: 'X' }, 'u-spec'),
      ).rejects.toThrow();
      expect(listener).not.toHaveBeenCalled();
    });

    it('does NOT notify when remove fails (config not found)', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      mockRepo.findOne.mockResolvedValue(null);

      await expect(
        service.remove('missing', 'ws-1', 'u-spec'),
      ).rejects.toThrow();
      expect(mockRepo.delete).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
    });

    it('registers each listener once (Set dedup)', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      service.onConfigInvalidated(listener); // duplicate registration ignored
      mockRepo.findOne.mockResolvedValue(cfg());

      await service.update('cfg-1', 'ws-1', { name: 'X' }, 'u-spec');

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('notifies listeners on the isDefault=true transaction path', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      mockRepo.findOne.mockResolvedValue(cfg());
      mockRepo.manager.transaction.mockImplementation(
        async (
          cb: (m: {
            update: jest.Mock;
            save: jest.Mock;
          }) => Promise<ModelConfig>,
        ) => {
          const txManager = {
            update: jest.fn().mockResolvedValue(undefined),
            save: jest
              .fn()
              .mockImplementation((_, entity) => Promise.resolve(entity)),
          };
          return cb(txManager);
        },
      );

      await service.update('cfg-1', 'ws-1', { isDefault: true }, 'u-spec');

      expect(listener).toHaveBeenCalledWith('cfg-1');
    });

    it('isolates a throwing listener — update resolves and other listeners still run', async () => {
      const bad = jest.fn(() => {
        throw new Error('listener boom');
      });
      const good = jest.fn();
      service.onConfigInvalidated(bad);
      service.onConfigInvalidated(good);
      mockRepo.findOne.mockResolvedValue(cfg());

      await expect(
        service.update('cfg-1', 'ws-1', { name: 'X' }, 'u-spec'),
      ).resolves.toBeDefined();
      expect(bad).toHaveBeenCalled();
      // bad throwing must not skip subsequent listeners
      expect(good).toHaveBeenCalledWith('cfg-1');
    });

    it('isolates a throwing listener on remove — remove still resolves', async () => {
      const bad = jest.fn(() => {
        throw new Error('listener boom');
      });
      service.onConfigInvalidated(bad);
      mockRepo.findOne.mockResolvedValue(cfg({ id: 'cfg-9' }));

      await expect(
        service.remove('cfg-9', 'ws-1', 'u-spec'),
      ).resolves.toBeUndefined();
      expect(bad).toHaveBeenCalledWith('cfg-9');
    });
  });

  // ── create — ENCRYPTION_KEY_MISSING error path ───────────────────────────

  describe('ENCRYPTION_KEY_MISSING', () => {
    it('throws ENCRYPTION_KEY_MISSING when encryptionKey is empty', async () => {
      // Build a service instance with no encryption key configured
      const moduleNoKey: TestingModule = await Test.createTestingModule({
        providers: [
          // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
          // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
          { provide: AuditLogsService, useValue: { record: jest.fn() } },
          ModelConfigService,
          { provide: getRepositoryToken(ModelConfig), useValue: mockRepo },
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn().mockReturnValue(''), // empty encryption key
            },
          },
        ],
      }).compile();
      const svcNoKey = moduleNoKey.get<ModelConfigService>(ModelConfigService);

      const dto = {
        kind: 'chat' as const,
        provider: 'openai' as const,
        name: 'X',
        apiKey: 'sk-anything',
        defaultModel: 'gpt-4o',
      };
      await expect(
        svcNoKey.create('ws-1', 'chat', dto, 'u-spec'),
      ).rejects.toMatchObject({
        response: { code: 'ENCRYPTION_KEY_MISSING' },
      });
    });
  });

  // ── setDefault — kind scope isolation ────────────────────────────────────

  describe('setDefault', () => {
    it('swaps default within the entity kind scope', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'test-id',
        workspaceId: 'ws-1',
        kind: 'embedding',
      });
      await service.setDefault('test-id', 'ws-1', 'u-spec');
      expect(mockRepo.manager.transaction).toHaveBeenCalled();
    });

    it('scopes the "unset default" UPDATE to workspaceId × kind', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'cfg-emb',
        workspaceId: 'ws-1',
        kind: 'embedding',
      });

      const updateCalls: Array<Record<string, unknown>> = [];
      mockRepo.manager.transaction.mockImplementation(
        async (cb: (m: { update: jest.Mock }) => Promise<void>) => {
          const txManager = {
            update: jest.fn().mockImplementation((_, condition) => {
              updateCalls.push(condition as Record<string, unknown>);
              return Promise.resolve(undefined);
            }),
          };
          await cb(txManager);
        },
      );

      await service.setDefault('cfg-emb', 'ws-1', 'u-spec');

      // The first update call (unset old default) must scope to workspaceId × kind
      expect(updateCalls[0]).toMatchObject({
        workspaceId: 'ws-1',
        kind: 'embedding',
        isDefault: true,
      });
    });
  });

  // ── resolveConfig ─────────────────────────────────────────────────────────

  describe('resolveConfig', () => {
    it('throws when no id and no default for the kind', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.resolveConfig(undefined, 'ws-1', 'rerank'),
      ).rejects.toThrow();
    });

    it('returns entity by id when id is provided (happy path)', async () => {
      const entity = {
        id: 'cfg-1',
        workspaceId: 'ws-1',
        kind: 'chat',
        apiKey: null,
      } as ModelConfig;
      mockRepo.findOne.mockResolvedValue(entity);
      const result = await service.resolveConfig('cfg-1', 'ws-1', 'chat');
      expect(result).toBe(entity);
      expect(mockRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'cfg-1', workspaceId: 'ws-1' },
      });
    });

    it('throws MODEL_CONFIG_NOT_FOUND when id is provided but entity.kind != requested kind (cross-kind leak prevention)', async () => {
      // A rerank config id must not be accessible via the chat kind path
      mockRepo.findOne.mockResolvedValue({
        id: 'rerank-cfg',
        workspaceId: 'ws-1',
        kind: 'rerank',
        apiKey: null,
      } as ModelConfig);
      await expect(
        service.resolveConfig('rerank-cfg', 'ws-1', 'chat'),
      ).rejects.toMatchObject({ response: { code: 'MODEL_CONFIG_NOT_FOUND' } });
    });

    it('returns default entity when id is undefined and default exists', async () => {
      const defaultEntity = {
        id: 'default-cfg',
        workspaceId: 'ws-1',
        kind: 'chat',
        isDefault: true,
        apiKey: null,
      } as ModelConfig;
      // findEntity (for id path) returns null; findDefault returns defaultEntity
      mockRepo.findOne.mockResolvedValueOnce(defaultEntity); // called by findDefault
      const result = await service.resolveConfig(undefined, 'ws-1', 'chat');
      expect(result).toBe(defaultEntity);
    });

    it('throws MODEL_CONFIG_DEFAULT_MISSING (400) when no id and no default exists', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.resolveConfig(undefined, 'ws-1', 'chat'),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_DEFAULT_MISSING' },
        status: 400,
      });
    });
  });

  describe('resolveEmbedding (1급 폴백 체인 — PR4b: legacy step-3 제거)', () => {
    it('(1) embeddingModelConfigId 지정 → kind=embedding config + config.defaultModel', async () => {
      mockRepo.findOne.mockResolvedValueOnce({
        id: 'emb-1',
        workspaceId: 'ws-1',
        kind: 'embedding',
        defaultModel: 'text-embedding-3-large',
        dimension: 3072,
      } as ModelConfig);
      const { config, model } = await service.resolveEmbedding({
        embeddingModelConfigId: 'emb-1',
        workspaceId: 'ws-1',
      });
      expect(config.id).toBe('emb-1');
      expect(model).toBe('text-embedding-3-large');
    });

    it('(1) embeddingModelConfigId 가 embedding kind 아니면 NOT_FOUND', async () => {
      mockRepo.findOne.mockResolvedValueOnce({
        id: 'x',
        workspaceId: 'ws-1',
        kind: 'chat',
      } as ModelConfig);
      await expect(
        service.resolveEmbedding({
          embeddingModelConfigId: 'x',
          workspaceId: 'ws-1',
        }),
      ).rejects.toMatchObject({ response: { code: 'MODEL_CONFIG_NOT_FOUND' } });
    });

    it('(2) 미지정 + ws default kind=embedding → 그 default + defaultModel', async () => {
      mockRepo.findOne.mockImplementation(
        (opts: { where: Record<string, unknown> }) =>
          opts.where.kind === 'embedding' && opts.where.isDefault
            ? Promise.resolve({
                id: 'emb-def',
                workspaceId: 'ws-1',
                kind: 'embedding',
                defaultModel: 'emb-model',
              } as ModelConfig)
            : Promise.resolve(null),
      );
      const { config, model } = await service.resolveEmbedding({
        workspaceId: 'ws-1',
      });
      expect(config.id).toBe('emb-def');
      expect(model).toBe('emb-model');
    });

    it('(2) ws default kind=embedding 없으면 NOT_FOUND (NotFoundException 404) — legacy 폴백 없음', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.resolveEmbedding({ workspaceId: 'ws-1' }),
      ).rejects.toMatchObject({ response: { code: 'MODEL_CONFIG_NOT_FOUND' } });
    });

    it('(1) embeddingModelConfigId 명시 → 반환 model == config.defaultModel', async () => {
      mockRepo.findOne.mockResolvedValueOnce({
        id: 'emb-cfg',
        workspaceId: 'ws-1',
        kind: 'embedding',
        defaultModel: 'cfg-model',
      } as ModelConfig);
      const { model } = await service.resolveEmbedding({
        embeddingModelConfigId: 'emb-cfg',
        workspaceId: 'ws-1',
      });
      expect(model).toBe('cfg-model');
    });

    it('embeddingModelConfigId: null 명시 전달 → (2) ws default 폴백으로 진행', async () => {
      // null 명시 전달 시 (1) 경로 skip → (2) embedding default 조회
      mockRepo.findOne.mockImplementation(
        (opts: { where: Record<string, unknown> }) =>
          opts.where.kind === 'embedding' && opts.where.isDefault
            ? Promise.resolve({
                id: 'fallback-emb',
                workspaceId: 'ws-1',
                kind: 'embedding',
                defaultModel: 'fallback-model',
              } as ModelConfig)
            : Promise.resolve(null),
      );
      const { config, model } = await service.resolveEmbedding({
        embeddingModelConfigId: null,
        workspaceId: 'ws-1',
      });
      expect(config.id).toBe('fallback-emb');
      expect(model).toBe('fallback-model');
    });
  });

  // ── SSRF guard ────────────────────────────────────────────────────────────

  describe('SSRF guard', () => {
    it('rejects an external (cohere) baseUrl pointing to a loopback/link-local host', async () => {
      const dto = {
        kind: 'rerank' as const,
        provider: 'cohere' as const,
        name: 'Evil',
        apiKey: 'co-test123456789abcdef',
        baseUrl: 'http://169.254.169.254/latest/meta-data',
        defaultModel: 'rerank-3.5',
      };
      await expect(
        service.create('ws-1', 'rerank', dto, 'u-spec'),
      ).rejects.toMatchObject({ response: { code: 'MODEL_CONFIG_INVALID' } });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('allows a self-hosted (tei) baseUrl to target a private host', async () => {
      const dto = {
        kind: 'rerank' as const,
        provider: 'tei' as const,
        name: 'TEI private',
        baseUrl: 'http://10.0.0.5:8080',
        defaultModel: 'bge-reranker-v2-m3',
      };
      await expect(
        service.create('ws-1', 'rerank', dto, 'u-spec'),
      ).resolves.toBeDefined();
      expect(mockRepo.save).toHaveBeenCalled();
    });

    it('rejects switching provider to cohere while keeping a private baseUrl', async () => {
      mockRepo.findOne.mockResolvedValueOnce({
        id: 'r1',
        workspaceId: 'ws-1',
        kind: 'rerank',
        provider: 'tei',
        baseUrl: 'http://127.0.0.1:8080',
        apiKey: null,
      });
      await expect(
        service.update('r1', 'ws-1', { provider: 'cohere' }, 'u-spec'),
      ).rejects.toMatchObject({ response: { code: 'MODEL_CONFIG_INVALID' } });
      expect(mockRepo.save).not.toHaveBeenCalled();
    });

    it('rejects a domain-based SSRF that resolves to a private address', async () => {
      // Mock resolvesToPrivate to simulate attacker.com → 10.0.0.1
      const spy = jest
        .spyOn(ssrfUtil, 'resolvesToPrivate')
        .mockResolvedValue(true);

      const dto = {
        kind: 'chat' as const,
        provider: 'openai' as const,
        name: 'SSRF via DNS',
        apiKey: 'sk-test-dns-ssrf-1234',
        baseUrl: 'http://attacker.com/evil',
        defaultModel: 'gpt-4o',
      };
      await expect(
        service.create('ws-1', 'chat', dto, 'u-spec'),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_INVALID' },
      });
      expect(spy).toHaveBeenCalled();
      expect(mockRepo.save).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('allows a domain whose DNS does NOT resolve to a private address', async () => {
      const spy = jest
        .spyOn(ssrfUtil, 'resolvesToPrivate')
        .mockResolvedValue(false);

      const dto = {
        kind: 'chat' as const,
        provider: 'openai' as const,
        name: 'External LLM proxy',
        apiKey: 'sk-test-proxy-key-1234',
        baseUrl: 'https://proxy.example.com/v1',
        defaultModel: 'gpt-4o',
      };
      await expect(
        service.create('ws-1', 'chat', dto, 'u-spec'),
      ).resolves.toBeDefined();
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  // ── MODEL_CONFIG_NOT_FOUND — 404 전용 보강 ───────────────────────────────

  describe('MODEL_CONFIG_NOT_FOUND 404 전용 검증', () => {
    it('findEntity: 미존재 id → 404 NotFoundException', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.findEntity('no-such-id', 'ws-1'),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_NOT_FOUND' },
        status: 404,
      });
    });

    it('findEntity: cross-kind (chat id 로 embedding 접근) → 404 NotFoundException', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'chat-cfg',
        workspaceId: 'ws-1',
        kind: 'chat',
      });
      await expect(
        service.findEntity('chat-cfg', 'ws-1', 'embedding'),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_NOT_FOUND' },
        status: 404,
      });
    });

    it('resolveEmbedding: id 명시 + 미존재 → 404 NotFoundException', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.resolveEmbedding({
          embeddingModelConfigId: 'no-such-id',
          workspaceId: 'ws-1',
        }),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_NOT_FOUND' },
        status: 404,
      });
    });

    it('resolveEmbedding: ws default 없음 → 404 NotFoundException (400 아님)', async () => {
      // MODEL_CONFIG_NOT_FOUND 는 id 부재 전용 — 400 과 혼동 금지
      mockRepo.findOne.mockResolvedValue(null);
      await expect(
        service.resolveEmbedding({ workspaceId: 'ws-1' }),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_NOT_FOUND' },
        status: 404,
      });
    });
  });

  // ── findManyByIds ─────────────────────────────────────────────────────────

  describe('findManyByIds', () => {
    it('(a) ids=[] → [] を返し DB を呼ばない', async () => {
      const result = await service.findManyByIds([], 'ws-1');
      expect(result).toEqual([]);
      expect(mockRepo.find).not.toHaveBeenCalled();
    });

    it('(b) 일부 존재하는 id 조회 — In() 조건으로 배치 단건 조회', async () => {
      const configs = [
        { id: 'cfg-1', workspaceId: 'ws-1', kind: 'embedding' },
        { id: 'cfg-2', workspaceId: 'ws-1', kind: 'embedding' },
      ] as ModelConfig[];
      mockRepo.find = jest.fn().mockResolvedValue(configs);

      const result = await service.findManyByIds(
        ['cfg-1', 'cfg-2', 'cfg-missing'],
        'ws-1',
      );

      expect(mockRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspaceId: 'ws-1' }),
        }),
      );
      // 존재하는 2건만 반환 (cfg-missing 은 DB 에 없으므로 결과에서 빠짐)
      expect(result).toHaveLength(2);
      expect(result.map((c) => c.id)).toEqual(['cfg-1', 'cfg-2']);
    });

    it('(c) 타 workspaceId config 는 결과에 포함되지 않는다 (격리 검증)', async () => {
      // DB mock 은 workspaceId 필터를 적용 — ws-2 config 는 반환되지 않는다
      const wsOneConfig = [
        { id: 'cfg-ws1', workspaceId: 'ws-1', kind: 'embedding' },
      ] as ModelConfig[];
      mockRepo.find = jest.fn().mockResolvedValue(wsOneConfig);

      const result = await service.findManyByIds(
        ['cfg-ws1', 'cfg-ws2'],
        'ws-1',
      );

      // find 에 workspaceId: 'ws-1' 조건이 전달됐는지 확인
      expect(mockRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspaceId: 'ws-1' }),
        }),
      );
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('cfg-ws1');
    });
  });

  // ── findEntity — expectedKind guard ──────────────────────────────────────

  describe('findEntity expectedKind guard', () => {
    it('returns entity when kind matches expectedKind', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'cfg-1',
        workspaceId: 'ws-1',
        kind: 'chat',
      });
      const entity = await service.findEntity('cfg-1', 'ws-1', 'chat');
      expect(entity).toBeDefined();
    });

    it('throws NOT_FOUND when kind mismatches expectedKind (cross-kind leak prevention)', async () => {
      // rerank config accessed via chat alias path
      mockRepo.findOne.mockResolvedValue({
        id: 'rerank-1',
        workspaceId: 'ws-1',
        kind: 'rerank',
      });
      await expect(
        service.findEntity('rerank-1', 'ws-1', 'chat'),
      ).rejects.toMatchObject({ response: { code: 'MODEL_CONFIG_NOT_FOUND' } });
    });
  });

  describe('감사 로깅 (model_config.*)', () => {
    const dto = {
      kind: 'chat' as const,
      provider: 'openai' as const,
      name: 'GPT',
      apiKey: 'sk-abc',
      defaultModel: 'gpt-4o',
    };

    it('create 는 model_config.create 를 행위자·대상과 함께 남긴다', async () => {
      await service.create('ws-1', 'chat', dto as any, 'u-1');

      expect(auditLogs.record).toHaveBeenCalledTimes(1);
      expect(auditLogs.record).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        userId: 'u-1',
        action: 'model_config.create',
        resourceType: 'model_config',
        resourceId: 'test-id',
        details: { kind: 'chat' },
      });
    });

    it('update 는 model_config.update 를 남긴다', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'cfg-1',
        workspaceId: 'ws-1',
        kind: 'embedding',
        provider: 'openai',
        name: 'E',
        apiKey: null,
        defaultModel: 'text-embedding-3',
      });

      await service.update('cfg-1', 'ws-1', { name: 'E2' } as any, 'u-2');

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u-2',
          action: 'model_config.update',
          resourceId: 'cfg-1',
          details: { kind: 'embedding' },
        }),
      );
    });

    it('setDefault 는 트랜잭션 **커밋 뒤**에 남긴다', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'cfg-3',
        workspaceId: 'ws-1',
        kind: 'rerank',
      });
      // 트랜잭션이 롤백(throw)되면 감사도 남지 않아야 한다 — 안에서 기록하면
      // 일어나지 않은 일이 감사에 남는다. 순서를 관측 가능한 형태로 고정한다.
      // 경계를 **양쪽** 다 찍어야 안/밖이 구분된다. 'tx-start' 만 찍으면 기록이
      // 트랜잭션 안으로 들어가도 순서가 같아 단언이 통과한다(실측: 그 뮤턴트가 GREEN).
      const order: string[] = [];
      mockRepo.manager.transaction.mockImplementation(async (cb: any) => {
        order.push('tx-start');
        await cb({ update: jest.fn().mockResolvedValue(undefined) });
        order.push('tx-commit');
      });
      auditLogs.record.mockImplementation(async () => {
        order.push('audit');
      });

      await service.setDefault('cfg-3', 'ws-1', 'u-3');

      expect(order).toEqual(['tx-start', 'tx-commit', 'audit']);
      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'model_config.set_default',
          resourceId: 'cfg-3',
          details: { kind: 'rerank' },
        }),
      );
    });

    it('트랜잭션이 실패하면 setDefault 는 감사를 남기지 않는다', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'cfg-4',
        workspaceId: 'ws-1',
        kind: 'chat',
      });
      // 본문을 **실행한 뒤** 커밋에서 실패하는 형태여야 한다. 콜백을 아예 안 부르고
      // reject 하면 기록이 트랜잭션 안에 있어도 실행되지 않아 단언이 무의미해진다.
      mockRepo.manager.transaction.mockImplementation(async (cb: any) => {
        await cb({ update: jest.fn().mockResolvedValue(undefined) });
        throw new Error('deadlock');
      });

      await expect(service.setDefault('cfg-4', 'ws-1', 'u-4')).rejects.toThrow(
        'deadlock',
      );
      expect(auditLogs.record).not.toHaveBeenCalled();
    });

    it('create(isDefault:true) 도 트랜잭션 커밋 뒤에 기록한다 (W1)', async () => {
      // isDefault 분기는 saveWithDefaultSwap 트랜잭션을 타는데, setDefault 에만 순서
      // 테스트가 있고 같은 헬퍼를 쓰는 이 진입점은 한 번도 방문되지 않았다.
      const order: string[] = [];
      mockRepo.manager.transaction.mockImplementation(async (cb: any) => {
        order.push('tx-start');
        const r = await cb({
          update: jest.fn().mockResolvedValue(undefined),
          save: jest.fn(async (_e: unknown, x: unknown) => x),
          create: jest.fn((_e: unknown, x: unknown) => ({
            ...(x as object),
            id: 'test-id',
          })),
        });
        order.push('tx-commit');
        return r;
      });
      auditLogs.record.mockImplementation(async () => {
        order.push('audit');
      });

      await service.create(
        'ws-1',
        'chat',
        { ...dto, isDefault: true } as any,
        'u-d',
      );

      expect(order).toEqual(['tx-start', 'tx-commit', 'audit']);
      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'model_config.create' }),
      );
    });

    it('remove 는 조회한 엔티티의 kind 를 감사에 남긴다', async () => {
      // **이 테스트가 지키던 위험은 사라졌다.** 종전엔 `repo.remove(entity)` 가 엔티티의 id 를
      // 지우므로 «삭제 후에 읽으면 undefined» 였고, 그래서 mock 이 그 파괴를 흉내 내
      // (`delete entity.id; delete entity.kind`) 순서를 고정했다. 원자적
      // `repo.delete(criteria)` 는 **엔티티를 건드리지 않으므로** 그 흉내는 허구가 된다 —
      // 남겨 두면 «위험을 막고 있다» 고 읽히는 vacuous 단언이다. 그래서 흉내는 지우고,
      // 여전히 참인 계약(감사가 조회한 `kind`·`resourceId` 를 싣는다)만 남긴다.
      const entity: Record<string, unknown> = {
        id: 'cfg-5',
        workspaceId: 'ws-1',
        kind: 'embedding',
      };
      mockRepo.findOne.mockResolvedValue(entity);

      await service.remove('cfg-5', 'ws-1', 'u-5');

      expect(auditLogs.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'model_config.delete',
          resourceId: 'cfg-5',
          details: { kind: 'embedding' },
        }),
      );
    });
  });

  /**
   * 동시 삭제 두 건이 `model_config.delete` 감사를 두 번 남기던 결함의 회귀 테스트.
   * 형제 일곱(#1369~#1374)과 같은 클래스이고, 이 경로엔 락이 없어 처방도 같다 —
   * 원자적 `DELETE` 의 `affected` 를 판별자로 쓴다.
   */
  describe('remove — 동시 삭제', () => {
    const entity = () => ({
      id: 'cfg-race',
      workspaceId: 'ws-1',
      kind: 'chat',
    });

    it('진 쪽은 404 MODEL_CONFIG_NOT_FOUND 이고 감사도 무효화 통지도 없다', async () => {
      const listener = jest.fn();
      service.onConfigInvalidated(listener);
      mockRepo.findOne.mockResolvedValue(entity());
      // 둘 다 무락 findEntity 를 통과했지만 원자적 DELETE 는 하나만 1행을 지운다.
      mockRepo.delete.mockResolvedValueOnce({ affected: 0, raw: [] });

      await expect(
        service.remove('cfg-race', 'ws-1', 'u-race'),
      ).rejects.toMatchObject({
        response: { code: 'MODEL_CONFIG_NOT_FOUND' },
      });
      expect(auditLogs.record).not.toHaveBeenCalled();
      // 통지 자체는 멱등이지만(리스너가 캐시 축출 하나뿐), **진 쪽이 아예 부르지 않는다** 가
      // 이 수정의 계약이다 — 「멱등이라 상관없다」와는 다른 주장이다.
      expect(listener).not.toHaveBeenCalled();
    });

    /**
     * 판정이 `affected === 0` **명시 비교**인 이유를 붙드는 대조군.
     * `null`·`undefined` 는 드라이버가 «보고하지 않았다» 는 뜻이지 «못 지웠다» 가 아니다 —
     * `!affected` 로 되돌리면 정상 삭제가 404 로 뒤집힌다. #1371 에서 이 대조군이 빠져
     * 같은 뮤턴트가 32건을 통과했다.
     */
    it.each([[undefined], [null]])(
      'affected 가 %p(드라이버 미보고)면 정상 삭제로 취급한다',
      async (affected) => {
        mockRepo.findOne.mockResolvedValue(entity());
        mockRepo.delete.mockResolvedValueOnce({
          affected,
          raw: [],
        } as unknown as DeleteResult);

        await expect(
          service.remove('cfg-race', 'ws-1', 'u-race'),
        ).resolves.toBeUndefined();
        expect(auditLogs.record).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'model_config.delete' }),
        );
      },
    );
  });
});
