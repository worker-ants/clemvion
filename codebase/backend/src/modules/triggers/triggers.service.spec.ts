import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectionToken, Provider } from '@nestjs/common';
import { In, Repository } from 'typeorm';
import { makePgUniqueViolation } from '../../shared/testing/pg-error-fixtures';
import {
  TriggersService,
  isEndpointPathUniqueViolation,
} from './triggers.service';
import {
  assertConfigCarriesNoInternalFields,
  CONFIG_INTERNAL_FIELDS,
} from './trigger-config-internal-fields';
import { credentialRejectedError } from '../chat-channel/types';
import { ChatChannelBinderService } from './chat-channel-binder.service';
import { CONFIG_KEY_AXES } from './trigger-response-strip';
import { TriggerResourceReleaserService } from './trigger-resource-releaser.service';
import { NotificationSigningSecretService } from './notification-signing-secret.service';
import { WebChatIdentitySecretService } from './webchat-identity-secret.service';
import { Integration } from '../integrations/entities/integration.entity';
import { Trigger } from './entities/trigger.entity';
import {
  withTransactionMock,
  type TransactionMockOptions,
} from './__test-utils__/trigger-transaction-mock';
import { Execution } from '../executions/entities/execution.entity';
import { Schedule } from '../schedules/entities/schedule.entity';
import { AuthConfig } from '../auth-configs/entities/auth-config.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { ChannelAdapterRegistry } from '../chat-channel/channel-adapter.registry';
import type { ChannelListenerBus } from '../chat-channel/channel-listener.bus';
import { ChannelListenerRegistry } from '../chat-channel/channel-listener.registry';
import {
  SecretResolverService,
  SecretWorkspaceMismatchError,
} from '../secret-store/secret-resolver.service';
import { ScheduleRunnerService } from '../schedules/schedule-runner.service';
import type { InteractionConfigDto } from './dto/interaction-config.dto';
import type { NotificationConfigDto } from './dto/notification-config.dto';
import { NOTIFICATION_URL_CREDENTIALS_REASON } from './notification-url.util';
import { INTERACTION_STREAM_CLOSER } from '../external-interaction/interaction-stream-closer';
import {
  CHAT_CHANNEL_BLOCKED_FIELDS,
  CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES,
} from './chat-channel-rejection-messages.const';

/**
 * [SUMMARY W-3] createBaseProviders — Secret rotation / itk revoke / setupChatChannel
 * describe 블록들이 공유하는 프로바이더 설정 헬퍼.
 * triggerRepo mock 은 suite마다 메서드가 달라 개별 override 후 spread 한다.
 */
function createBaseProviders(
  triggerRepoMock: Record<string, unknown>,
  txOptions: TransactionMockOptions = {},
): Provider[] {
  return [
    TriggersService,
    ChatChannelBinderService,
    TriggerResourceReleaserService,
    NotificationSigningSecretService,
    WebChatIdentitySecretService,
    {
      provide: getRepositoryToken(Trigger),
      useValue: withTransactionMock(triggerRepoMock, txOptions),
    },
    { provide: getRepositoryToken(Execution), useValue: {} },
    // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다. 이 팩토리는
    // 모듈 레벨이라 describe 스코프의 공유 mock 을 참조할 수 없어 매번 새로 만든다.
    { provide: AuditLogsService, useValue: { record: jest.fn() } },
    {
      provide: getRepositoryToken(Schedule),
      // 역방향 동기화 도입 후 update(isActive)/remove 가 schedule lookup 을 수행 —
      // 본 suite 들은 schedule row 부재(graceful skip) 경로로 통과시킨다.
      useValue: {
        findOne: jest.fn().mockResolvedValue(null),
        save: jest.fn(),
      },
    },
    {
      provide: getRepositoryToken(AuthConfig),
      useValue: { findOne: jest.fn() },
    },
    {
      // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
      provide: getRepositoryToken(Workflow),
      useValue: { exists: jest.fn().mockResolvedValue(true) },
    },
    {
      // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
      provide: getRepositoryToken(Integration),
      useValue: { exists: jest.fn().mockResolvedValue(true) },
    },
    {
      provide: ChannelAdapterRegistry,
      useValue: { has: jest.fn(() => false), get: jest.fn() },
    },
    {
      provide: ChannelListenerRegistry,
      useValue: {
        register: jest.fn(),
        unregister: jest.fn().mockResolvedValue(undefined),
        has: jest.fn(() => false),
        get: jest.fn(),
        size: jest.fn(() => 0),
        bulkRegister: jest.fn(),
      },
    },
    {
      provide: ConfigService,
      useValue: { get: jest.fn(() => 'http://localhost:3000') },
    },
    {
      provide: ScheduleRunnerService,
      useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
    },
    {
      provide: SecretResolverService,
      useValue: {
        resolve: jest.fn(),
        store: jest.fn(),
        rotate: jest.fn(),
        delete: jest.fn(),
        deleteByPrefix: jest.fn().mockResolvedValue(0),
        exists: jest.fn(),
      },
    },
  ];
}

/**
 * `createBaseProviders` 가 돌려준 목록에서 `token` 의 provider 를 `useValue` 로 바꾼다. describe 마다 같은
 * `findIndex` 술어를 인라인으로 복제하던 자리를 한 곳으로 모았다. 목록에 없는 token 이면 던진다.
 * `providers[-1] = …` 은 아무 provider 도 바꾸지 않고 지나가서 대역이 빠진 채 테스트가 도는 것을 못 본다.
 */
function overrideProvider(
  providers: Provider[],
  token: InjectionToken,
  useValue: unknown,
): void {
  const idx = providers.findIndex(
    (p) => 'provide' in p && (p as { provide: unknown }).provide === token,
  );
  if (idx < 0) {
    throw new Error(
      `createBaseProviders 에 ${(token as { name?: string }).name ?? String(token)} provider 가 없다`,
    );
  }
  providers[idx] = { provide: token, useValue };
}

describe('TriggersService.findOneDetail', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let scheduleRepo: jest.Mocked<Repository<Schedule>>;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          // `save` 는 `update()` 경로가 쓴다 — 이 describe 의 다른 테스트는 조회만 하지만
          // 생략-필드 보존 회귀가 같은 서비스의 수정 경로를 탄다.
          useValue: withTransactionMock({
            findOne: jest.fn(),
            save: jest.fn(),
          }),
        },
        {
          provide: getRepositoryToken(Execution),
          useValue: {},
        },
        {
          provide: getRepositoryToken(Schedule),
          useValue: { findOne: jest.fn() },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { has: jest.fn(() => false), get: jest.fn() },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'http://localhost:3000') },
        },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: jest.fn(),
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(0),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    scheduleRepo = moduleRef.get(getRepositoryToken(Schedule));
  });

  it('schedule 타입 + 매칭 schedule 존재 시 cron/timezone/nextRunAt을 평탄화하여 반환', async () => {
    const nextRunAt = new Date('2026-05-06T00:00:00Z');
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'schedule',
      name: '매일 날씨 알림',
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue({
      id: 's1',
      triggerId: 't1',
      workspaceId: 'ws',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Seoul',
      nextRunAt,
    } as unknown as Schedule);

    const result = await service.findOneDetail('t1', 'ws');

    expect(scheduleRepo.findOne).toHaveBeenCalledWith({
      where: { triggerId: 't1', workspaceId: 'ws' },
    });
    expect(result).toEqual(
      expect.objectContaining({
        id: 't1',
        type: 'schedule',
        cronExpression: '0 9 * * *',
        timezone: 'Asia/Seoul',
        nextRunAt,
      }),
    );
  });

  /**
   * **생략된 필드가 지워지지 않는다.**
   *
   * `target: ES2023` 에서 DTO 의 optional 필드는 값이 없어도 `undefined` 인 own property
   * 로 생성된다(`useDefineForClassFields`). 그대로 `Object.assign` 하면 로드된 값을
   * 덮어써 **응답에서만** 필드가 사라진다(DB 는 TypeORM 이 undefined 를 건너뛰어 무사).
   *
   * e2e 가 `name [missing]` 으로 이 결함을 잡았고, 여기서 unit 으로도 고정한다
   * (`review/code/2026/09/05/22_24_58` W1).
   */
  it('PATCH 에서 생략된 필드는 로드된 값을 유지한다', async () => {
    const loaded = {
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: '원래 이름',
      isActive: true,
      config: {},
    } as unknown as Trigger;
    triggerRepo.findOne.mockResolvedValue(loaded);
    triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));

    // DTO 인스턴스처럼 **값 없는 키가 `undefined` 로 존재**하는 입력.
    const dto = { name: undefined, isActive: false } as never;
    const result = (await service.update(
      't1',
      'ws',
      dto,
      'user-1',
    )) as unknown as Record<string, unknown>;

    expect(result.name).toBe('원래 이름');
    expect(result.isActive).toBe(false);
  });

  /**
   * 응답 정화 회귀 — **e2e 만이 이 결함을 물던 상태였다.**
   *
   * 종전 unit fixture 에는 `notificationSecretV2`/`chatChannelTokenV2` 필드가 아예 없어서,
   * 스트립 로직을 통째로 되돌려도 이 파일의 테스트는 전부 그린으로 남았다
   * (`review/code/2026/09/05/18_23_02` W3). fixture 에 비밀을 채워 그 사각지대를 없앤다.
   */
  it('응답에서 회전 secret 컬럼과 notification.signing 비밀이 제거된다', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      // 평문 서명 secret — 24h rotation grace 동안 non-null 이다.
      notificationSecretV2: 'wsk_live_secret',
      // secret store ref.
      chatChannelTokenV2: 'secret://triggers/t1/bot-token.v2',
      config: {
        chatChannel: {
          provider: 'telegram',
          botToken: 'bot_plaintext_should_not_leak',
          botTokenRef: 'secret://triggers/t1/bot-token.v2',
          inboundSigningRef: 'secret://triggers/t1/inbound-signing',
        },
        interaction: {
          tokenStrategy: 'per_trigger',
          triggerToken: 'itk_should_not_leak',
        },
        notification: {
          url: 'https://example.com/hook',
          signing: {
            // 두 키를 **모두** 채운다 — 종전에는 `secretRef` 만 넣고 `secret` 까지
            // 단언해서, 스트립 목록에서 `'secret'` 을 빼는 뮤턴트가 GREEN 이었다
            // (`review/code/2026/09/05/19_08_18` W4).
            secret: 'plaintext-should-be-stripped',
            secretRef: 'secret://triggers/t1/notification-signing',
          },
        },
      },
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = (await service.findOneDetail(
      't1',
      'ws',
    )) as unknown as Record<string, unknown>;

    expect(result).not.toHaveProperty('notificationSecretV2');
    expect(result).not.toHaveProperty('chatChannelTokenV2');
    // `config.interaction.triggerToken` — `secret-store.md §1.1` 이 이름으로 금지한 세
    // 필드 중 셋째다. 종전엔 둘만 닫혀 있었다
    // (`review/consistency/2026/09/05/22_25_00` Critical 1).
    const interaction = ((result.config as { interaction?: unknown })
      .interaction ?? {}) as Record<string, unknown>;
    expect(interaction).not.toHaveProperty('triggerToken');
    // 같은 블록의 비-비밀 필드는 살아 있어야 한다 — 통째로 지우는 것이 아니다.
    expect(interaction.tokenStrategy).toBe('per_trigger');
    const signing = ((result.config as { notification?: { signing?: unknown } })
      .notification?.signing ?? {}) as Record<string, unknown>;
    expect(signing).not.toHaveProperty('secretRef');
    expect(signing).not.toHaveProperty('secret');
    // 같은 config 의 비-비밀 필드는 살아 있어야 한다 — 통째로 지우는 것이 아니다.
    expect(
      (result.config as { notification?: { url?: string } }).notification?.url,
    ).toBe('https://example.com/hook');
    // 네 번째 축 — `config.chatChannel`. 종전 이 fixture 에는 이 블록이 없어서
    // 스트립을 항등으로 바꾸는 뮤턴트가 **unit 에서만 GREEN** 이었다(e2e 만이 물었다).
    const chatChannel = ((result.config as { chatChannel?: unknown })
      .chatChannel ?? {}) as Record<string, unknown>;
    expect(chatChannel).not.toHaveProperty('botToken');
    expect(chatChannel).not.toHaveProperty('botTokenRef');
    expect(chatChannel).not.toHaveProperty('inboundSigningRef');
    // 비-비밀 필드 보존 + `botTokenRef` 존재에서 파생하는 플래그.
    expect(chatChannel.provider).toBe('telegram');
    expect(chatChannel.hasBotToken).toBe(true);
  });

  // 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「고객 식별 시크릿」](CLE-WEBCHAT-IDENTITY-SECRET#고객-식별-시크릿)
  it('응답의 config.interaction.identity 에는 다섯 키만 남는다', async () => {
    const identity = {
      mode: 'required',
      memberSource: { service: 'cafe24', integrationId: 'int-1' },
      maskedSecret: '***abcd',
      issuedAt: '2026-12-04T00:00:00.000Z',
      previousExpiresAt: null,
    };
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config: {
        interaction: {
          enabled: true,
          identity: {
            ...identity,
            // 저장 경로가 쓰지 않는 키다. 그래도 어느 경로로 들어오든 응답에는 싣지 않는다.
            secretRef: 'secret://triggers/t1/identity-signing',
            secret: 'wci_should_not_leak',
          },
        },
      },
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = (await service.findOneDetail('t1', 'ws')) as unknown as {
      config: { interaction: Record<string, unknown> };
    };

    expect(result.config.interaction.identity).toEqual(identity);
    expect(JSON.stringify(result)).not.toContain('wci_should_not_leak');
  });

  /**
   * 분류 표의 JSONB 축 전부를 서비스 응답으로 확인한다. 축마다 모든 키에 센티널을 채워 `strip` 키는 사라지고
   * `expose` 키는 남는지 본다. 서비스가 축의 경로를 바꾸거나 표를 쓰지 않으면 여기서 실패한다.
   */
  it.each(Object.entries(CONFIG_KEY_AXES))(
    '응답에서 JSONB 축 %s 의 strip 키는 사라지고 expose 키는 남는다',
    async (_name, axis) => {
      const block: Record<string, unknown> = {};
      for (const key of Object.keys(axis.table)) block[key] = `sentinel-${key}`;
      const config: Record<string, unknown> = {};
      let cursor = config;
      axis.prefix.forEach((segment, i) => {
        if (i === axis.prefix.length - 1) {
          cursor[segment] = block;
        } else {
          const next: Record<string, unknown> = {};
          cursor[segment] = next;
          cursor = next;
        }
      });
      triggerRepo.findOne.mockResolvedValue({
        id: 't1',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
        config,
      } as unknown as Trigger);
      scheduleRepo.findOne.mockResolvedValue(null);

      const result = (await service.findOneDetail('t1', 'ws')) as unknown as {
        config: Record<string, unknown>;
      };
      let out: unknown = result.config;
      for (const segment of axis.prefix) {
        out = (out as Record<string, unknown>)[segment];
      }
      const outBlock = out as Record<string, unknown>;

      for (const [key, response] of Object.entries(axis.table)) {
        if (response === 'strip') {
          expect(outBlock).not.toHaveProperty(key);
        } else {
          expect(outBlock[key]).toBe(`sentinel-${key}`);
        }
      }
    },
  );

  /**
   * 마지막 오류 칸의 응답 마스킹(NERV Task `CLE-T-H0GF4K`). 두 칸은 진단 원문이라 저장값은 그대로
   * 두고 나가는 응답에서 자격 증명 모양만 가린다. 이 조회는 역할 게이트가 없어 뷰어도 받는다.
   */
  it('응답에서 두 마지막 오류 칸의 자격 증명 모양을 가리고 엔티티 원본은 바꾸지 않는다', async () => {
    const chatRaw =
      'Slack auth.test failed: Headers.append: "Bearer xoxb-AAA\nBBBB" is an invalid header value.';
    const notificationRaw =
      'network: Request cannot be constructed from a URL that includes credentials: https://user:s3cretpass@hooks.example.com/in';
    const entity = {
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      chatChannelLastError: chatRaw,
      notificationLastError: notificationRaw,
      config: {},
    } as unknown as Trigger;
    triggerRepo.findOne.mockResolvedValue(entity);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = await service.findOneDetail('t1', 'ws');

    expect(result.chatChannelLastError).toBe(
      'Slack auth.test failed: Headers.append: "***" is an invalid header value.',
    );
    expect(result.notificationLastError).toBe(
      'network: Request cannot be constructed from a URL that includes credentials: https://***@hooks.example.com/in',
    );
    // 저장값(엔티티)은 그대로다. 응답만 새 객체로 가린다.
    expect(entity.chatChannelLastError).toBe(chatRaw);
    expect(entity.notificationLastError).toBe(notificationRaw);
  });

  /**
   * 등록 거부가 생기기 전에 저장된 userinfo 알림 URL 은 응답에서 `***@` 로 가린다(NERV Task `CLE-T-RCQGCC`, 사람 결정 B).
   * 편집 폼이 가린 값을 다시 보내면 userinfo 거부(400)에 걸려 마커가 저장되지 않는다(CLE-API-EGRESS 규칙 9).
   */
  it.each([
    [
      'https://alice:s3cr3t@hooks.example.com/in?x=1#f',
      'https://***@hooks.example.com/in?x=1#f',
    ],
    ['https://tok3n@hooks.example.com/in', 'https://***@hooks.example.com/in'],
    [
      'https://:s3cr3t@hooks.example.com:8443/in',
      'https://***@hooks.example.com:8443/in',
    ],
  ])(
    '응답의 config.notification.url %s 는 userinfo 를 가리고 저장값은 두다',
    async (stored, expected) => {
      const entity = {
        id: 't1',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
        config: {
          notification: { url: stored, events: ['execution.completed'] },
        },
      } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(entity);
      scheduleRepo.findOne.mockResolvedValue(null);

      const result = await service.findOneDetail('t1', 'ws');

      const notification = (result.config as Record<string, unknown>)
        .notification as Record<string, unknown>;
      expect(notification.url).toBe(expected);
      expect(notification.events).toEqual(['execution.completed']);
      expect(
        (entity.config as { notification: { url: string } }).notification.url,
      ).toBe(stored);
    },
  );

  it.each([
    'https://hooks.example.com/in',
    'https://@hooks.example.com/in',
    'https://hooks.example.com/in?next=https://a:b@x.example.com',
  ])(
    'userinfo 가 없는 config.notification.url %s 는 그대로 둔다',
    async (url) => {
      triggerRepo.findOne.mockResolvedValue({
        id: 't1',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
        config: { notification: { url, events: [] } },
      } as unknown as Trigger);
      scheduleRepo.findOne.mockResolvedValue(null);

      const result = await service.findOneDetail('t1', 'ws');

      expect(
        (
          (result.config as Record<string, unknown>).notification as {
            url: string;
          }
        ).url,
      ).toBe(url);
    },
  );

  it('서명 설정과 userinfo URL 이 함께 있으면 둘 다 정화한다', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config: {
        notification: {
          url: 'https://a:b@hooks.example.com/in',
          events: [],
          signing: { algorithm: 'hmac-sha256', secretRef: 'secret://x' },
        },
      },
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = await service.findOneDetail('t1', 'ws');

    expect((result.config as Record<string, unknown>).notification).toEqual({
      url: 'https://***@hooks.example.com/in',
      events: [],
      signing: { algorithm: 'hmac-sha256' },
    });
  });

  it('응답에서 가린 알림 URL 을 그대로 PATCH 하면 INVALID_NOTIFICATION_URL 로 거부한다', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config: {
        notification: {
          url: 'https://alice:s3cr3t@hooks.example.com/in',
          events: ['execution.failed'],
        },
      },
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);
    const shown = await service.findOneDetail('t1', 'ws');
    const shownUrl = (
      (shown.config as Record<string, unknown>).notification as { url: string }
    ).url;

    await expect(
      service.update(
        't1',
        'ws',
        { notification: { url: shownUrl, events: ['execution.failed'] } },
        'u-spec',
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_NOTIFICATION_URL' },
    });
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  // 공유 값 패턴은 `user:pass@` 만 가린다. 알림 마지막 오류에는 사용자명만 · 빈 사용자명 형태도 가리는 국소 패턴을 더 건다.
  // 채팅 채널 마지막 오류에는 걸지 않는다(NERV Task `CLE-T-RCQGCC`).
  it.each([
    [
      'network: Request cannot be constructed from a URL that includes credentials: https://tok3n@hooks.example.com/in',
      'network: Request cannot be constructed from a URL that includes credentials: https://***@hooks.example.com/in',
    ],
    [
      'network: Request cannot be constructed from a URL that includes credentials: https://:s3cr3t@hooks.example.com/in',
      'network: Request cannot be constructed from a URL that includes credentials: https://***@hooks.example.com/in',
    ],
  ])(
    'notificationLastError 의 사용자명만 · 빈 사용자명 userinfo 도 가린다 (%s)',
    async (stored, expected) => {
      triggerRepo.findOne.mockResolvedValue({
        id: 't1',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
        chatChannelLastError:
          'Slack failed: see https://tok3n@slack.example.com',
        notificationLastError: stored,
        config: {},
      } as unknown as Trigger);
      scheduleRepo.findOne.mockResolvedValue(null);

      const result = await service.findOneDetail('t1', 'ws');

      expect(result.notificationLastError).toBe(expected);
      expect(result.chatChannelLastError).toBe(
        'Slack failed: see https://tok3n@slack.example.com',
      );
    },
  );

  /**
   * 이 변경 전에는 시크릿 저장소의 «없음» 오류가 참조를 실었다(`Secret not found: secret://…`).
   * 그렇게 저장된 옛 값이 다음 갱신 전까지 남아 있다. 값 패턴의 단독 `secret` 키워드 패턴
   * (`secret` + `:` + 값)이 참조를 통째로 가리므로 응답에는 참조가 나가지 않는다(시크릿 저장소
   * 「규칙」 4, NERV Task `CLE-T-H0GF4K`). 그 패턴을 좁히면 여기가 깨진다.
   */
  it('[캐너리] 마지막 오류에 남은 옛 시크릿 참조는 값 패턴이 가린다', async () => {
    const stored =
      'Telegram getMe failed: Secret not found: secret://triggers/7b0f2c1e-1111-4222-8333-944455556666/bot-token.v2';
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      chatChannelLastError: stored,
      notificationLastError:
        'signing: secret://triggers/t1/notification-signing',
      config: {},
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = await service.findOneDetail('t1', 'ws');

    expect(result.chatChannelLastError).toBe(
      'Telegram getMe failed: Secret not found: ***',
    );
    expect(result.notificationLastError).toBe('signing: ***');
  });

  // 응답 마스킹은 자르지 않는다(EGRESS §3.10). 저장 칸은 1024 · 500자를 담으므로 200자에서 자르는
  // `sanitizeLastErrorMessage` 로 바뀌면 뒤쪽 원문이 사라진다. 그 회귀를 막는다.
  it('응답 마스킹은 자르지 않고 긴 원문 뒤쪽의 자격 증명만 가린다', async () => {
    const prefix = `Slack chat.postMessage failed: ${'x'.repeat(300)} `;
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      chatChannelLastError: `${prefix}Authorization: Bearer xoxb-tail-secret`,
      notificationLastError: null,
      config: {},
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = await service.findOneDetail('t1', 'ws');

    expect(result.chatChannelLastError).toBe(`${prefix}***`);
  });

  it('자격 증명 모양이 없는 마지막 오류와 null 은 그대로 둔다', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      chatChannelLastError: 'Slack chat.postMessage failed: channel_not_found',
      notificationLastError: null,
      config: {},
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = await service.findOneDetail('t1', 'ws');

    expect(result.chatChannelLastError).toBe(
      'Slack chat.postMessage failed: channel_not_found',
    );
    expect(result.notificationLastError).toBeNull();
  });

  /**
   * 마지막 오류 칸은 오류 표면이라 자격 증명 없는 DB 연결 문자열도 `***` 로 가린다(NERV Task
   * `CLE-T-MEA38B`, 2026-11-28 사용자 결정 Q9 B). 일반 URL 과 « at » 이 든 문장은 그대로다.
   */
  it('두 마지막 오류 칸에서 자격 증명 없는 DB 연결 문자열을 가린다', async () => {
    const chatRaw = 'adapter failed: redis://cache.internal:6379/0 refused';
    const notificationRaw =
      'POST https://hooks.example.com/in failed at 12:00: mongodb://mongo.internal/app';
    const entity = {
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      chatChannelLastError: chatRaw,
      notificationLastError: notificationRaw,
      config: {},
    } as unknown as Trigger;
    triggerRepo.findOne.mockResolvedValue(entity);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = await service.findOneDetail('t1', 'ws');

    expect(result.chatChannelLastError).toBe('adapter failed: *** refused');
    expect(result.notificationLastError).toBe(
      'POST https://hooks.example.com/in failed at 12:00: ***',
    );
    expect(entity.chatChannelLastError).toBe(chatRaw);
  });

  // CLE-T-M9QKKX — 정상 클라이언트가 GET 한 config 를 그대로 PATCH 로 보내도 원시 config 의 내부 필드
  // 거부에 걸리지 않아야 한다. 응답 정화가 지우는 키가 거부 대상을 모두 덮는다는 관계를 여기서 묶는다.
  it('내부 필드를 모두 담은 config 도 응답 정화를 거치면 원시 config 거부를 통과한다', async () => {
    const config: Record<string, unknown> = {};
    for (const { path } of CONFIG_INTERNAL_FIELDS) {
      let node = config;
      path.slice(0, -1).forEach((key) => {
        node[key] = (node[key] as Record<string, unknown>) ?? {};
        node = node[key] as Record<string, unknown>;
      });
      node[path[path.length - 1]] = 'secret://triggers/t1/x';
    }
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config,
    } as unknown as Trigger);

    const result = await service.findOneDetail('t1', 'ws');

    expect(() =>
      assertConfigCarriesNoInternalFields(result.config),
    ).not.toThrow();
  });

  it('chat-channel 이 아닌 트리거도 정화를 거친다 — 조기 return 회귀 방지', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't2',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'plain',
      notificationSecretV2: 'wsk_live_secret',
      // `config.chatChannel` 이 **없다** — 종전 구현은 여기서 조기 return 했다.
      config: { notification: { url: 'https://example.com/x' } },
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = (await service.findOneDetail(
      't2',
      'ws',
    )) as unknown as Record<string, unknown>;
    expect(result).not.toHaveProperty('notificationSecretV2');
  });

  it('schedule 타입인데 매칭 schedule이 없으면 트리거를 그대로 반환 (cron 필드 없음)', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'schedule',
      name: '매일 날씨 알림',
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue(null);

    const result = (await service.findOneDetail(
      't1',
      'ws',
    )) as unknown as Record<string, unknown>;

    expect(result.id).toBe('t1');
    expect(result.cronExpression).toBeUndefined();
    expect(result.timezone).toBeUndefined();
    expect(result.nextRunAt).toBeUndefined();
  });

  it('schedule 의 nextRunAt 이 null 이면 응답에 그 키가 없다 (§5.5 기준 b)', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'schedule',
      name: '일시정지',
    } as unknown as Trigger);
    scheduleRepo.findOne.mockResolvedValue({
      id: 's1',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Seoul',
      nextRunAt: null,
    } as unknown as Schedule);

    const result = (await service.findOneDetail(
      't1',
      'ws',
    )) as unknown as Record<string, unknown>;

    expect(result.cronExpression).toBe('0 9 * * *');
    expect(result.timezone).toBe('Asia/Seoul');
    expect(result).not.toHaveProperty('nextRunAt');
  });

  it('webhook 타입은 schedule 조회를 skip', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't2',
      workspaceId: 'ws',
      type: 'webhook',
      name: '웹훅',
    } as unknown as Trigger);

    const result = await service.findOneDetail('t2', 'ws');

    expect(scheduleRepo.findOne).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ id: 't2', type: 'webhook' }),
    );
  });

  it('manual 타입은 schedule 조회를 skip', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't3',
      workspaceId: 'ws',
      type: 'manual',
      name: '수동',
    } as unknown as Trigger);

    const result = await service.findOneDetail('t3', 'ws');

    expect(scheduleRepo.findOne).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ id: 't3', type: 'manual' }),
    );
  });

  it('트리거가 존재하지 않으면 RESOURCE_NOT_FOUND NotFoundException을 throw', async () => {
    triggerRepo.findOne.mockResolvedValue(null);

    await expect(service.findOneDetail('missing', 'ws')).rejects.toMatchObject({
      response: { code: 'RESOURCE_NOT_FOUND' },
    });
    await expect(service.findOneDetail('missing', 'ws')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(scheduleRepo.findOne).not.toHaveBeenCalled();
  });
});

describe('TriggersService.findAll — schedule 목록 enrichment (V-10)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let scheduleRepo: jest.Mocked<Repository<Schedule>>;

  function mockQb(rows: Trigger[]): { orderBy: jest.Mock } {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      offset: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(rows.length),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    (triggerRepo.createQueryBuilder as jest.Mock).mockReturnValue(qb);
    return qb;
  }

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock({ createQueryBuilder: jest.fn() }),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          useValue: { find: jest.fn() },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { has: jest.fn(() => false), get: jest.fn() },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'http://localhost:3000') },
        },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: jest.fn(),
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(0),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    scheduleRepo = moduleRef.get(getRepositoryToken(Schedule));
  });

  /**
   * **목록 경로**의 비밀 스트립 — `findOneDetail` 과 **다른 코드 경로**다(배열 `map`).
   * 종전 unit fixture 에는 비밀 컬럼이 없어, 이 경로의 `sanitizeForResponse` 호출을
   * 통째로 지워도 GREEN 이었다 (`review/code/2026/09/05/22_24_58` W2).
   */
  it('목록 응답에서도 회전 secret 컬럼과 workflow 가 좁혀진다', async () => {
    mockQb([
      {
        id: 'w-trig',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
        notificationSecretV2: 'wsk_should_not_leak',
        chatChannelTokenV2: 'secret://triggers/w-trig/bot-token.v2',
        workflow: {
          id: 'wf-1',
          name: 'WF',
          isActive: false,
          description: 'internal',
        },
      } as unknown as Trigger,
    ]);

    const page = await service.findAll('ws', {} as never);
    const row = (page.data as unknown as Record<string, unknown>[])[0];

    expect(row).not.toHaveProperty('notificationSecretV2');
    expect(row).not.toHaveProperty('chatChannelTokenV2');
    // 조인된 workflow 는 참조 3필드로 좁혀진다. `description` 은 남지 않는다.
    expect(row.workflow).toEqual({ id: 'wf-1', name: 'WF', isActive: false });
  });

  // 목록 경로도 같은 관문을 지난다(`findOneDetail` 과 다른 코드 경로). NERV Task `CLE-T-H0GF4K`.
  it('목록 응답에서도 두 마지막 오류 칸의 자격 증명 모양을 가린다', async () => {
    mockQb([
      {
        id: 'c-trig',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'chat',
        chatChannelLastError:
          'Slack chat.postMessage failed: Authorization: Bearer xoxb-leak',
        notificationLastError:
          'network: Request cannot be constructed from a URL that includes credentials: https://u:pw@h/x',
      } as unknown as Trigger,
    ]);

    const page = await service.findAll('ws', {} as never);
    const row = (page.data as unknown as Record<string, unknown>[])[0];

    expect(row.chatChannelLastError).toBe('Slack chat.postMessage failed: ***');
    expect(row.notificationLastError).toBe(
      'network: Request cannot be constructed from a URL that includes credentials: https://***@h/x',
    );
  });

  it('목록에서도 nextRunAt 이 null 인 schedule 은 그 키를 싣지 않는다 (§5.5 기준 b)', async () => {
    mockQb([
      {
        id: 's-trig-1',
        workspaceId: 'ws',
        type: 'schedule',
        name: 'paused',
      } as unknown as Trigger,
    ]);
    scheduleRepo.find.mockResolvedValue([
      {
        id: 's1',
        triggerId: 's-trig-1',
        cronExpression: '0 9 * * *',
        timezone: 'UTC',
        nextRunAt: null,
      } as unknown as Schedule,
    ]);

    const page = await service.findAll('ws', {} as never);
    const row = (page.data as unknown as Record<string, unknown>[])[0];

    expect(row.cronExpression).toBe('0 9 * * *');
    expect(row).not.toHaveProperty('nextRunAt');
  });

  it('여러 schedule 행을 단일 IN 배치로 enrichment 하고 webhook 행은 건드리지 않는다 (N+1 회피)', async () => {
    const next1 = new Date('2026-05-06T00:00:00Z');
    const next2 = new Date('2026-05-07T09:00:00Z');
    // schedule 2건 + webhook 1건 — per-row findOne 루프로 퇴행하면 find 가
    // 2회 호출돼 아래 toHaveBeenCalledTimes(1) 가 깨진다(배치성의 실질 가드).
    mockQb([
      {
        id: 's-trig-1',
        workspaceId: 'ws',
        type: 'schedule',
        name: 'daily',
      } as unknown as Trigger,
      {
        id: 'w-trig',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
      } as unknown as Trigger,
      {
        id: 's-trig-2',
        workspaceId: 'ws',
        type: 'schedule',
        name: 'weekly',
      } as unknown as Trigger,
    ]);
    scheduleRepo.find.mockResolvedValue([
      {
        id: 's1',
        triggerId: 's-trig-1',
        workspaceId: 'ws',
        cronExpression: '0 9 * * *',
        timezone: 'Asia/Seoul',
        nextRunAt: next1,
      } as unknown as Schedule,
      {
        id: 's2',
        triggerId: 's-trig-2',
        workspaceId: 'ws',
        cronExpression: '0 9 * * 1',
        timezone: 'UTC',
        nextRunAt: next2,
      } as unknown as Schedule,
    ]);

    const result = await service.findAll('ws', { page: 1, limit: 20 });

    // 두 schedule 행이 있어도 조회는 IN [양쪽 id] 배치 1회 — per-row 였다면 2회.
    expect(scheduleRepo.find).toHaveBeenCalledTimes(1);
    expect(scheduleRepo.find).toHaveBeenCalledWith({
      where: { triggerId: In(['s-trig-1', 's-trig-2']), workspaceId: 'ws' },
    });
    const rows = result.data as unknown as Array<Record<string, unknown>>;
    const sched1 = rows.find((r) => r.id === 's-trig-1')!;
    expect(sched1.cronExpression).toBe('0 9 * * *');
    expect(sched1.timezone).toBe('Asia/Seoul');
    expect(sched1.nextRunAt).toBe(next1);
    const sched2 = rows.find((r) => r.id === 's-trig-2')!;
    expect(sched2.cronExpression).toBe('0 9 * * 1');
    expect(sched2.nextRunAt).toBe(next2);
    const hook = rows.find((r) => r.id === 'w-trig')!;
    expect(hook.cronExpression).toBeUndefined();
  });

  it('schedule 행이 없으면 schedule 조회를 skip', async () => {
    mockQb([
      {
        id: 'w-trig',
        workspaceId: 'ws',
        type: 'webhook',
        name: 'hook',
      } as unknown as Trigger,
    ]);
    await service.findAll('ws', { page: 1, limit: 20 });
    expect(scheduleRepo.find).not.toHaveBeenCalled();
  });

  it('schedule 행이 있으나 매칭 schedule row 부재 시 cron 필드 없이 반환', async () => {
    mockQb([
      {
        id: 's-trig',
        workspaceId: 'ws',
        type: 'schedule',
        name: 'daily',
      } as unknown as Trigger,
    ]);
    scheduleRepo.find.mockResolvedValue([]);
    const result = await service.findAll('ws', { page: 1, limit: 20 });
    const row = (result.data as unknown as Array<Record<string, unknown>>)[0];
    expect(row.cronExpression).toBeUndefined();
    expect(row.nextRunAt).toBeUndefined();
  });

  /**
   * REQ-TRIG-025 — 목록이 `sort` · `order` 를 정렬에 쓴다(CLE-T-FKYM4N).
   * 매핑 규칙은 `triggers-list-sort.spec.ts` 가 보고, 여기서는 쿼리 파라미터가 ORDER BY 까지 가는지만 본다.
   */
  it('sort · order 를 ORDER BY 로 넘긴다', async () => {
    const qb = mockQb([]);
    await service.findAll('ws', { sort: 'name', order: 'asc' });
    expect(qb.orderBy).toHaveBeenCalledTimes(1);
    expect(qb.orderBy).toHaveBeenCalledWith({ 't.name': 'ASC', 't.id': 'ASC' });
  });

  it('sort · order 가 없으면 created_at DESC 다', async () => {
    const qb = mockQb([]);
    await service.findAll('ws', {} as never);
    expect(qb.orderBy).toHaveBeenCalledWith({
      't.created_at': 'DESC',
      't.id': 'DESC',
    });
  });
});

describe('TriggersService — notification/interaction config 병합 (External Interaction API)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let authConfigRepo: jest.Mocked<Repository<AuthConfig>>;
  let workflowRepo: { exists: jest.Mock };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock({
            // 실제 `create` 처럼 새 객체를 돌려준다. 생성은 INSERT 한 엔티티의 `config` 를 같은 트랜잭션 안에서 다시
            // 정하므로, 받은 객체를 그대로 돌려주면 `create` 호출 인자의 기록까지 바뀐다.
            create: jest.fn((x: Partial<Trigger>) => ({ ...x }) as Trigger),
            save: jest.fn((x: Trigger) => Promise.resolve(x)),
            findOne: jest.fn(),
          }),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          // 역방향 동기화 도입 후 update(isActive)/remove 가 schedule lookup 을 수행 —
          // 본 suite 들은 schedule row 부재(graceful skip) 경로로 통과시킨다.
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            save: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { has: jest.fn(() => false), get: jest.fn() },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'http://localhost:3000') },
        },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: jest.fn(),
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(0),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    authConfigRepo = moduleRef.get(getRepositoryToken(AuthConfig));
    workflowRepo = moduleRef.get(getRepositoryToken(Workflow));
  });

  // spec 1-data-model §1.1 — 실행 엔진은 워크플로를 id 로만 읽어, 종전엔 다른 워크스페이스의 워크플로가 이 트리거로 그쪽 실행으로 돌았다.
  it('create — workflowId 는 워크스페이스로 조회하고, 아니면 400 + create 미호출', async () => {
    workflowRepo.exists.mockResolvedValue(false);
    const err = await service
      .create(
        'ws',
        { workflowId: 'other-ws-wf', type: 'webhook', name: 'hook' },
        'u-spec',
      )
      .catch((err_: unknown) => err_ as BadRequestException);
    expect(workflowRepo.exists).toHaveBeenCalledWith({
      where: { id: 'other-ws-wf', workspaceId: 'ws' },
    });
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'workflowId', code: 'INVALID_FIELD' }],
    });
    expect(triggerRepo.create).not.toHaveBeenCalled();
  });

  // CLE-T-M9QKKX — 원시 `config` 는 `@IsObject` 뿐이라 타입 필드 검사를 지나쳤다. 판정 표는
  // `trigger-config-internal-fields.spec.ts` 가 덮고, 여기서는 두 진입점이 저장 전에 부르는지만 본다.
  it('create — 원시 config 의 botTokenRef 는 저장 전에 400', async () => {
    const err = await service
      .create(
        'ws',
        {
          workflowId: 'wf-1',
          type: 'webhook',
          name: 'hook',
          config: {
            chatChannel: { botTokenRef: 'secret://triggers/other/bot-token' },
          },
        },
        'u-spec',
      )
      .catch((err_: unknown) => err_ as BadRequestException);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      details: { field: 'config.chatChannel.botTokenRef' },
    });
    expect(triggerRepo.create).not.toHaveBeenCalled();
  });

  it('update — 원시 config 의 notification.signing.secretRef 는 저장 전에 400', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't-1',
      workspaceId: 'ws',
      type: 'webhook',
      config: {},
    } as unknown as Trigger);
    const err = await service
      .update(
        't-1',
        'ws',
        {
          config: {
            notification: {
              signing: { secretRef: 'secret://triggers/other/x' },
            },
          },
        },
        'u-spec',
      )
      .catch((err_: unknown) => err_ as BadRequestException);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      details: { field: 'config.notification.signing.secretRef' },
    });
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  it('create — authConfigId 가 같은 워크스페이스면 통과', async () => {
    authConfigRepo.findOne.mockResolvedValue({
      id: 'ac-1',
      workspaceId: 'ws',
    } as AuthConfig);
    await service.create(
      'ws',
      {
        workflowId: 'wf-1',
        type: 'webhook',
        name: 'hook',
        authConfigId: 'ac-1',
      },
      'u-spec',
    );
    expect(authConfigRepo.findOne).toHaveBeenCalledWith({
      where: { id: 'ac-1', workspaceId: 'ws' },
    });
    expect(triggerRepo.create).toHaveBeenCalled();
  });

  it('create — authConfigId 가 다른 워크스페이스(미존재)면 AUTH_CONFIG_NOT_FOUND + create 미호출', async () => {
    authConfigRepo.findOne.mockResolvedValue(null);
    const err = await service
      .create(
        'ws',
        {
          workflowId: 'wf-1',
          type: 'webhook',
          name: 'hook',
          authConfigId: 'other-ws-ac',
        },
        'u-spec',
      )
      .catch((err_: unknown) => err_ as BadRequestException);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'AUTH_CONFIG_NOT_FOUND',
      // 종전에는 `code` 만 보고 `details` 를 아예 단언하지 않아, 이 자리의 페이로드가
      // 어떤 모양이든 통과했다 — `code: 'INVALID_FIELD'` 배선이 뮤테이션에서 **생존**한 것이
      // 그 사각지대의 증거다. top-level 은 도메인 코드(`AUTH_CONFIG_NOT_FOUND`)를 쓰고
      // `details` 는 어느 필드가 문제인지 + generic 사유를 싣는다 — §5.3 의
      // *「둘을 겹쳐 쓰지 않는다」* 를 어기지 않는다(서로 다른 층의 서로 다른 정보다).
      details: { field: 'authConfigId', code: 'INVALID_FIELD' },
    });
    expect(triggerRepo.create).not.toHaveBeenCalled();
  });

  it('create — notification/interaction 을 config JSONB 안으로 병합 (1급 컬럼 아님)', async () => {
    const result = await service.create(
      'ws',
      {
        workflowId: 'wf-1',
        type: 'webhook',
        name: 'hook',
        notification: {
          url: 'https://customer.example.com/cb',
          events: ['execution.completed'],
        },
        interaction: { enabled: true, tokenStrategy: 'per_execution' },
      },
      'u-spec',
    );

    expect(triggerRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws',
        config: expect.objectContaining({
          notification: {
            url: 'https://customer.example.com/cb',
            events: ['execution.completed'],
          },
          interaction: { enabled: true, tokenStrategy: 'per_execution' },
        }),
      }),
    );
    // 1급 컬럼으로 들어가지 않았는지 (entity 상의 notification/interaction 프로퍼티 없음)
    expect(result).not.toHaveProperty('notification');
    expect(result).not.toHaveProperty('interaction');
  });

  it('create — 기존 config 보존 + notification 병합 + inline 인증 키 strip', async () => {
    await service.create(
      'ws',
      {
        workflowId: 'wf-1',
        type: 'webhook',
        name: 'hook',
        // method 는 비인증 키 → 보존. hmacAlgorithm/bearerToken 은 폐기된 inline 인증
        // 키 → strip (인증은 authConfigId 로만; spec 5-system/12-webhook.md §2.2).
        config: { method: 'POST', hmacAlgorithm: 'sha256', bearerToken: 'x' },
        notification: {
          url: 'https://customer.example.com/cb',
          events: ['execution.completed'],
        },
      },
      'u-spec',
    );

    expect(triggerRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          method: 'POST',
          notification: expect.any(Object),
        }),
      }),
    );
    const createdConfig = (
      triggerRepo.create.mock.calls[0][0] as { config: Record<string, unknown> }
    ).config;
    expect(createdConfig).not.toHaveProperty('hmacAlgorithm');
    expect(createdConfig).not.toHaveProperty('bearerToken');
  });

  it('create — notification.url 이 사설 IP 면 INVALID_NOTIFICATION_URL', async () => {
    await expect(
      service.create(
        'ws',
        {
          workflowId: 'wf-1',
          type: 'webhook',
          name: 'hook',
          notification: {
            url: 'https://192.168.0.1/x',
            events: ['execution.completed'],
          },
        },
        'u-spec',
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_NOTIFICATION_URL' },
    });
    expect(triggerRepo.create).not.toHaveBeenCalled();
  });

  // IPv4 를 품은 IPv6 리터럴은 품은 IPv4 로 판정한다(NERV Task `CLE-T-DCQWEB`). URL 이 hex 형으로 바꿔도 등록에서 막는다.
  it.each([
    ['https://[::ffff:127.0.0.1]/x', 'IPv4-mapped → loopback'],
    ['https://[::ffff:169.254.169.254]/x', 'IPv4-mapped → 메타데이터'],
    ['https://[::127.0.0.1]/x', 'IPv4-compatible → loopback'],
    ['https://[::ffff:0:a00:1]/x', 'SIIT → 10/8'],
    ['https://[64:ff9b::a9fe:a9fe]/x', 'NAT64 → 메타데이터'],
    // 앞뒤 16비트가 달라서 순서를 바꿔 읽으면 `1.1.192.168` 이 되어 통과하는 값
    ['https://[::ffff:c0a8:101]/x', 'IPv4-mapped → 192.168.1.1 (hi/lo 비대칭)'],
  ])(
    'create — notification.url %s (%s) 면 INVALID_NOTIFICATION_URL',
    async (url) => {
      await expect(
        service.create(
          'ws',
          {
            workflowId: 'wf-1',
            type: 'webhook',
            name: 'hook',
            notification: { url, events: ['execution.completed'] },
          },
          'u-spec',
        ),
      ).rejects.toMatchObject({
        response: { code: 'INVALID_NOTIFICATION_URL' },
      });
      expect(triggerRepo.create).not.toHaveBeenCalled();
    },
  );

  it('update — notification.url 을 IPv4-mapped loopback 으로 바꾸면 INVALID_NOTIFICATION_URL', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'old',
      config: {
        notification: {
          url: 'https://old.example.com',
          events: ['execution.failed'],
        },
      },
    } as unknown as Trigger);

    await expect(
      service.update(
        't1',
        'ws',
        {
          notification: {
            url: 'https://[::ffff:7f00:1]/x',
            events: ['execution.failed'],
          },
        },
        'u-spec',
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_NOTIFICATION_URL' },
    });
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  it('create — notification.url 이 https 미사용 → INVALID_NOTIFICATION_URL', async () => {
    const orig = process.env.ALLOW_HTTP_HOOKS;
    delete process.env.ALLOW_HTTP_HOOKS;
    try {
      await expect(
        service.create(
          'ws',
          {
            workflowId: 'wf-1',
            type: 'webhook',
            name: 'hook',
            notification: {
              url: 'http://customer.example.com/cb',
              events: ['execution.completed'],
            },
          },
          'u-spec',
        ),
      ).rejects.toMatchObject({
        response: { code: 'INVALID_NOTIFICATION_URL' },
      });
    } finally {
      if (orig !== undefined) process.env.ALLOW_HTTP_HOOKS = orig;
    }
  });

  // userinfo 가 있는 알림 URL 은 Node fetch 가 요청을 만들지 않아 발송이 늘 실패한다(NERV Task `CLE-T-RCQGCC`).
  it.each([
    ['https://user:pass@customer.example.com/cb', '사용자명과 비밀번호'],
    ['https://tok@customer.example.com/cb', '사용자명만'],
    ['https://:pw@customer.example.com/cb', '빈 사용자명'],
  ])(
    'create — notification.url %s (%s) 면 INVALID_NOTIFICATION_URL',
    async (url) => {
      await expect(
        service.create(
          'ws',
          {
            workflowId: 'wf-1',
            type: 'webhook',
            name: 'hook',
            notification: { url, events: ['execution.completed'] },
          },
          'u-spec',
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'INVALID_NOTIFICATION_URL',
          message: NOTIFICATION_URL_CREDENTIALS_REASON,
        },
      });
      expect(triggerRepo.create).not.toHaveBeenCalled();
    },
  );

  it('update — notification.url 에 userinfo 를 넣으면 INVALID_NOTIFICATION_URL', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'old',
      config: {
        notification: {
          url: 'https://old.example.com',
          events: ['execution.failed'],
        },
      },
    } as unknown as Trigger);

    await expect(
      service.update(
        't1',
        'ws',
        {
          notification: {
            url: 'https://tok@old.example.com/x',
            events: ['execution.failed'],
          },
        },
        'u-spec',
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_NOTIFICATION_URL' },
    });
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  it('update — notification 미명시면 기존 config.notification 유지', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'old',
      config: {
        notification: {
          url: 'https://old.example.com',
          events: ['execution.failed'],
        },
        interaction: { enabled: true },
      },
    } as unknown as Trigger);

    const result = await service.update('t1', 'ws', { name: 'new' }, 'u-spec');
    expect(result.name).toBe('new');
    expect(result.config).toEqual(
      expect.objectContaining({
        notification: {
          url: 'https://old.example.com',
          events: ['execution.failed'],
        },
        interaction: { enabled: true },
      }),
    );
  });

  it('update — schedule 타입은 name·isActive 외 키를 거부 (VALIDATION_ERROR)', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't-sch',
      workspaceId: 'ws',
      type: 'schedule',
      name: 'daily',
      config: {},
    } as unknown as Trigger);

    await expect(
      service.update('t-sch', 'ws', { endpointPath: '/new-path' }, 'u-spec'),
    ).rejects.toMatchObject({
      response: {
        code: 'VALIDATION_ERROR',
        details: {
          field: 'type',
          disallowed: expect.arrayContaining(['endpointPath']),
          // `code` 를 기대에 박는다 — 없으면 `toMatchObject` 의 재귀 부분일치가
          // 조용히 통과한다(§5.3 「field 를 실으면 code 도」 회귀 캐너리).
          code: 'INVALID_FIELD',
        },
      },
    });
  });

  it('update — schedule 타입은 복수 거부 필드 조합도 disallowed 배열에 모두 포함', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't-sch',
      workspaceId: 'ws',
      type: 'schedule',
      name: 'daily',
      config: {},
    } as unknown as Trigger);

    await expect(
      service.update(
        't-sch',
        'ws',
        {
          endpointPath: '/new-path',
          config: { authType: 'hmac' },
        },
        'u-spec',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VALIDATION_ERROR',
        details: {
          field: 'type',
          disallowed: expect.arrayContaining(['endpointPath', 'config']),
          code: 'INVALID_FIELD',
        },
      },
    });
  });

  it('update — schedule 타입의 name 변경은 허용', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't-sch',
      workspaceId: 'ws',
      type: 'schedule',
      name: 'old',
      config: {},
    } as unknown as Trigger);

    const result = await service.update(
      't-sch',
      'ws',
      {
        name: 'renamed',
        isActive: false,
      },
      'u-spec',
    );
    expect(result.name).toBe('renamed');
    expect(result.isActive).toBe(false);
    expect(triggerRepo.save).toHaveBeenCalledTimes(1);
  });

  it('update — notification 명시 시 기존 값 대체', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'old',
      config: {
        notification: {
          url: 'https://old.example.com',
          events: ['execution.failed'],
        },
      },
    } as unknown as Trigger);

    const result = await service.update(
      't1',
      'ws',
      {
        notification: {
          url: 'https://new.example.com/cb',
          events: ['execution.completed'],
        },
      },
      'u-spec',
    );
    // 요청 바디로 통째로 바뀐다. 서버가 만든 `signing.secretRef` 는 응답에서 벗겨지므로 빈 `signing` 만 남는다.
    // 저장된 행에 참조가 없었으니 첫 시크릿을 발급해 이 응답에만 싣는다(NERV Task `CLE-T-M6PERB`).
    expect(result.config.notification).toEqual({
      url: 'https://new.example.com/cb',
      events: ['execution.completed'],
      signing: {},
    });
    expect(result.secrets?.notificationSigningSecret).toMatch(
      /^wsk_[a-f0-9]{64}$/,
    );
  });
});

describe('TriggersService.findOneDetail (helper)', () => {
  // placeholder for original suite structure — 위 새 describe 들이 동일 모듈 안에 있어
  // closing brace 정렬을 위한 빈 describe (실제 테스트 없음, lint 무시).
  it.skip('structural anchor', () => {
    expect(true).toBe(true);
  });
});

describe('TriggersService — Secret rotation / itk revoke [Spec EIA §3.1·§3.3]', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: createBaseProviders({
        findOne: jest.fn(),
        save: jest.fn((t: Trigger) => Promise.resolve(t)),
        // 이 describe 의 네 경로는 이제 `save(entity)` 가 아니라 컬럼 한정 `update` 또는
        // 락 안 재작성(`m.update` 위임)으로 쓴다 — `save` 는 읽은 시점의 `config` 까지
        // 되써서 동시 PATCH 가 커밋한 `inboundSigningRef` 를 되돌리기 때문이다.
        update: jest.fn().mockResolvedValue(undefined),
        createQueryBuilder: jest.fn(),
      }),
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
  });

  function makeTrigger(config: Record<string, unknown>): Trigger {
    return {
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config,
      notificationSecretV2: null,
      notificationRotatedAt: null,
    } as unknown as Trigger;
  }

  it('rotateNotificationSecret — 새 wsk_* secret 발급 + v2 컬럼 저장', async () => {
    triggerRepo.findOne.mockResolvedValue(
      makeTrigger({
        notification: {
          url: 'https://x.com/cb',
          events: ['execution.completed'],
        },
      }),
    );
    const result = await service.rotateNotificationSecret('t1', 'ws', 'user-1');
    expect(result.secret).toMatch(/^wsk_[a-f0-9]{64}$/);
    expect(typeof result.rotatedAt).toBe('string');
    // **컬럼 한정 쓰기다.** patch 에 `config` 가 섞이면 같은 결함이 update 형태로 재발한다.
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: 't1' },
      {
        notificationSecretV2: result.secret,
        notificationRotatedAt: expect.any(Date),
      },
    );
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  it('rotateNotificationSecret — notification 미설정 시 NOTIFICATION_NOT_CONFIGURED', async () => {
    triggerRepo.findOne.mockResolvedValue(makeTrigger({}));
    await expect(
      service.rotateNotificationSecret('t1', 'ws', 'user-1'),
    ).rejects.toMatchObject({
      response: { code: 'NOTIFICATION_NOT_CONFIGURED' },
    });
  });

  it('revokePerTriggerToken — 새 itk_* + config.interaction.triggerToken 교체', async () => {
    triggerRepo.findOne.mockResolvedValue(
      makeTrigger({
        interaction: {
          enabled: true,
          tokenStrategy: 'per_trigger',
          triggerToken: 'itk_old',
        },
      }),
    );
    const result = await service.revokePerTriggerToken('t1', 'ws', 'user-1');
    expect(result.token).toMatch(/^itk_[a-f0-9]{64}$/);
    // 락 안 재작성이므로 `m.update` → `repo.update` 로 위임돼 온다.
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: 't1' },
      expect.objectContaining({
        config: expect.objectContaining({
          interaction: expect.objectContaining({ triggerToken: result.token }),
        }),
      }),
    );
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  it('revokePerTriggerToken — per_execution 전략이면 NOT_PER_TRIGGER_STRATEGY', async () => {
    triggerRepo.findOne.mockResolvedValue(
      makeTrigger({
        interaction: { enabled: true, tokenStrategy: 'per_execution' },
      }),
    );
    await expect(
      service.revokePerTriggerToken('t1', 'ws', 'user-1'),
    ).rejects.toMatchObject({
      response: { code: 'NOT_PER_TRIGGER_STRATEGY' },
    });
  });

  it('revokePerTriggerToken — interaction 미설정 시 NOT_PER_TRIGGER_STRATEGY', async () => {
    triggerRepo.findOne.mockResolvedValue(makeTrigger({}));
    await expect(
      service.revokePerTriggerToken('t1', 'ws', 'user-1'),
    ).rejects.toMatchObject({
      response: { code: 'NOT_PER_TRIGGER_STRATEGY' },
    });
  });

  describe('promoteRotatedNotificationSecrets — grace 24h 종료 cron', () => {
    function mockQueryBuilder(triggers: Trigger[]): void {
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(triggers),
      };
      (triggerRepo.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      // **락 안 재읽기도 같은 행을 봐야 한다.** 승격은 이제 `rewriteTriggerConfigLocked` 를
      // 지나는데, 그 안의 `findOne` 이 비면 «그 사이 삭제됨» 으로 판정해 쓰기를 건너뛴다 —
      // 그러면 단언이 «0 calls» 로 죽는다. cron 이 방금 고른 행이니 존재하는 것이 맞다.
      (triggerRepo.findOne as jest.Mock).mockImplementation(
        (options: { where?: { id?: string } }) =>
          Promise.resolve(
            triggers.find((t) => t.id === options?.where?.id) ?? null,
          ),
      );
    }

    it('grace 경과 trigger 의 v2 → primary 승격', async () => {
      const old = makeTrigger({
        notification: {
          url: 'https://x.com/cb',
          events: ['execution.completed'],
          signing: { algorithm: 'hmac-sha256', secret: 'wsk_old' },
        },
      });
      old.notificationSecretV2 = 'wsk_new';
      old.notificationRotatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      mockQueryBuilder([old]);
      const result = await service.promoteRotatedNotificationSecrets();
      expect(result.promoted).toBe(1);
      // [리뷰 C3 fix] 승격은 평문 기록이 아니라 secret store canonical ref 회전 + secretRef 연결.
      // 승격은 이제 **락 안 재작성**이다 — `m.update` 가 바깥 `repo.update` 로 위임된다.
      // `save(entity)` 로 통째로 쓰면 cron 이 도는 동안 커밋된 `chatChannel` 변경을 되돌린다.
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: old.id },
        expect.objectContaining({
          notificationSecretV2: null,
          notificationRotatedAt: null,
          config: expect.objectContaining({
            notification: expect.objectContaining({
              signing: expect.objectContaining({
                secretRef: `secret://triggers/${old.id}/notification-signing`,
              }),
            }),
          }),
        }),
      );
      expect(triggerRepo.save).not.toHaveBeenCalled();
      const savedSigning = (
        (triggerRepo.update as jest.Mock).mock.calls[0][1] as {
          config: { notification: { signing: Record<string, unknown> } };
        }
      ).config;
      expect(savedSigning.notification.signing.secret).toBeUndefined();
    });

    it('대상 0건 → no-op', async () => {
      mockQueryBuilder([]);
      const result = await service.promoteRotatedNotificationSecrets();
      expect(result.promoted).toBe(0);
      expect(triggerRepo.save).not.toHaveBeenCalled();
      expect(triggerRepo.update).not.toHaveBeenCalled();
    });

    it('notification config 부재 trigger → v2/rotatedAt 클리어 (W-2 fix)', async () => {
      // [SUMMARY W-2] notification config 없이 v2 컬럼이 채워진 비정상 데이터.
      // 매 cron skip 으로 평문이 영구 잔류하지 않도록 v2/rotatedAt 를 클리어해야 한다.
      const stale = makeTrigger({});
      stale.notificationSecretV2 = 'wsk_newsecret';
      stale.notificationRotatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      mockQueryBuilder([stale]);

      const result = await service.promoteRotatedNotificationSecrets();
      expect(result.promoted).toBe(0);
      // 클리어 쓰기가 한 번 (평문 영구 잔류 방지). **컬럼 한정**이라 `save` 가 아니다.
      expect(triggerRepo.update).toHaveBeenCalledTimes(1);
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: stale.id },
        { notificationSecretV2: null, notificationRotatedAt: null },
      );
      expect(triggerRepo.save).not.toHaveBeenCalled();
      // [testing-W-3] skip 경로는 `config` 를 **아예 쓰지 않는다** — 종전엔 «바뀌지 않았다»
      // 였는데, 컬럼 한정 쓰기로 바뀐 지금은 patch 에 키가 없는 것이 더 강한 단언이다.
      const patch = (triggerRepo.update as jest.Mock).mock
        .calls[0][1] as Record<string, unknown>;
      expect(patch).not.toHaveProperty('config');
    });

    it('secrets.rotate 실패 시 예외가 전파된다 (testing-W-2)', async () => {
      // [testing-W-2] secrets.rotate 실패 시 에러 계약 — rethrow 로 BullMQ job retry 유도.
      const old = makeTrigger({
        notification: {
          url: 'https://x.com/cb',
          events: ['execution.completed'],
          signing: { algorithm: 'hmac-sha256', secret: 'wsk_old' },
        },
      });
      old.notificationSecretV2 = 'wsk_new';
      old.notificationRotatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      mockQueryBuilder([old]);

      // secrets 는 모듈에서 꺼내야 한다 — Secret rotation describe 의 beforeEach 가
      // createBaseProviders 의 기본 rotate mock(jest.fn()) 을 사용한다.
      const secretsService = (
        service as unknown as {
          secrets: { rotate: jest.Mock };
        }
      ).secrets;
      secretsService.rotate.mockRejectedValueOnce(new Error('store error'));

      await expect(service.promoteRotatedNotificationSecrets()).rejects.toThrow(
        'store error',
      );
      // 실패 전까지 쓰기는 없었어야 한다 (partial write 없음)
      expect(triggerRepo.save).not.toHaveBeenCalled();
      expect(triggerRepo.update).not.toHaveBeenCalled();
    });
  });
});

describe('TriggersService — setupChatChannel secret store 경로 — **생성(POST)** (SUMMARY#12)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let secrets: jest.Mocked<SecretResolverService>;
  let mockAdapter: { setupChannel: jest.Mock };
  let adapterRegistry: jest.Mocked<ChannelAdapterRegistry>;

  const baseTrigger = {
    id: 'trig-1',
    workspaceId: 'ws-1',
    type: 'webhook',
    endpointPath: 'hook-abc',
    config: {},
    chatChannelHealth: 'unknown',
    chatChannelLastError: null,
  } as unknown as Trigger;

  beforeEach(async () => {
    mockAdapter = {
      setupChannel: jest.fn().mockResolvedValue({
        configUpdates: { botIdentity: { botId: 111, username: 'bot' } },
        issuedInboundSigning: 'issued-secret-xyz',
      }),
    };
    adapterRegistry = {
      has: jest.fn().mockReturnValue(true),
      get: jest.fn().mockReturnValue(mockAdapter),
    } as unknown as jest.Mocked<ChannelAdapterRegistry>;

    // [SUMMARY W-3] createBaseProviders 재사용 — ChannelAdapterRegistry 와
    // SecretResolverService 는 이 suite 특화 mock 으로 override.
    const baseProviders = createBaseProviders({
      findOne: jest.fn().mockResolvedValue(baseTrigger),
      update: jest.fn().mockResolvedValue(undefined),
      save: jest.fn((t: Trigger) => Promise.resolve(t)),
      // 이 suite 는 **생성 경로**를 탄다 — `create()` 가 엔티티를 만든 뒤 저장하므로
      // repo.create 가 필요하다. id/endpointPath 는 baseTrigger 에서 가져온다.
      create: jest.fn((t: object) => ({ ...baseTrigger, ...t })),
      createQueryBuilder: jest.fn(),
    });
    overrideProvider(baseProviders, ChannelAdapterRegistry, adapterRegistry);
    overrideProvider(baseProviders, SecretResolverService, {
      resolve: jest.fn(),
      store: jest.fn(),
      rotate: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn(),
      deleteByPrefix: jest.fn().mockResolvedValue(0),
      exists: jest.fn(),
    });

    const moduleRef = await Test.createTestingModule({
      providers: baseProviders,
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    secrets = moduleRef.get(SecretResolverService);
  });

  /**
   * **이 suite 의 모든 케이스는 생성(POST) 경로다.**
   *
   * 종전에는 같은 케이스들을 `service.update()` 로 태웠다 — 그때는 PATCH·POST 가 DTO 와
   * 검증 함수를 공유했기 때문이다. R-CC-21(D-1/D-2) 이후 **PATCH 는 `botToken` 도
   * `inboundSigningPlaintext` 도 받지 않으므로**, 비밀 저장을 검증하려면 생성 경로여야 한다.
   * PATCH 쪽 계약은 별도 suite(*"chatChannel PATCH 는 사용자 비밀을 쓰지 않는다"*)가 본다.
   */
  const createWithChannel = (chatChannel: unknown) =>
    service.create(
      'ws-1',
      {
        workflowId: 'wf-1',
        type: 'webhook',
        name: 'T',
        endpointPath: 'hook-abc',
        chatChannel,
      } as never,
      'u-spec',
    );

  it('setupChatChannel 성공 — secrets.rotate 2회 호출 (botToken + webhookSecret) (SUMMARY#12-a)', async () => {
    const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
    triggerRepo.findOne.mockResolvedValue(trigger);

    await createWithChannel({
      provider: 'telegram',
      botToken: '111:TestToken',
    });

    // botToken 저장
    expect(secrets.rotate).toHaveBeenCalledWith(
      'secret://triggers/trig-1/bot-token',
      'ws-1',
      '111:TestToken',
    );
    // issuedInboundSigning 저장
    expect(secrets.rotate).toHaveBeenCalledWith(
      'secret://triggers/trig-1/inbound-signing',
      'ws-1',
      'issued-secret-xyz',
    );
    // chatChannelHealth = healthy
    expect(triggerRepo.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatChannelHealth: 'healthy' }),
    );
  });

  it('issuedInboundSigning 없을 때 webhookSecret rotate 미호출 (SUMMARY#12-b)', async () => {
    mockAdapter.setupChannel.mockResolvedValueOnce({
      configUpdates: {},
      // issuedInboundSigning 없음
    });
    const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
    triggerRepo.findOne.mockResolvedValue(trigger);

    await createWithChannel({
      provider: 'telegram',
      botToken: '111:TestToken',
    });

    const rotateCalls = (secrets.rotate as jest.Mock).mock.calls;
    const webhookCalls = rotateCalls.filter(([ref]) =>
      (ref as string).includes('inbound-signing'),
    );
    expect(webhookCalls).toHaveLength(0);
  });

  it('setupChannel throw 시 chatChannelHealth=degraded + warn 로그 (SUMMARY#12-c)', async () => {
    mockAdapter.setupChannel.mockRejectedValueOnce(
      new Error('Telegram API error'),
    );
    const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
    triggerRepo.findOne.mockResolvedValue(trigger);

    await createWithChannel({
      provider: 'telegram',
      botToken: '111:TestToken',
    });

    // botToken 은 이미 저장됨 (setupChannel 실패 이전)
    expect(secrets.rotate).toHaveBeenCalledWith(
      'secret://triggers/trig-1/bot-token',
      'ws-1',
      '111:TestToken',
    );
    // degraded 상태로 저장
    expect(triggerRepo.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatChannelHealth: 'degraded' }),
    );
  });

  // [Spec providers/_overview.md §1 v1 supported: telegram / slack / discord]
  // [secret-store.md §5.5 (b) provider-issued plaintext 흐름]
  describe('provider-issued inbound-signing (slack/discord)', () => {
    const SLACK_SIGNING_SECRET = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'; // hex 32
    const DISCORD_PUBLIC_KEY =
      'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'; // hex 64

    beforeEach(() => {
      // slack/discord adapter 의 setupChannel 은 issuedInboundSigning 을 비움 (provider-issued).
      mockAdapter.setupChannel.mockResolvedValue({
        configUpdates: { botIdentity: { botId: 222, username: 'slackbot' } },
        // issuedInboundSigning 없음
      });
    });

    it('slack — valid plaintext → rotate(botToken) + rotate(inboundSigning, plaintext) 2회 + inboundSigningRef 가 config 에 set', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await createWithChannel({
        provider: 'slack',
        botToken: 'xoxb-fake-token',
        inboundSigningPlaintext: SLACK_SIGNING_SECRET,
      });

      // botToken 저장
      expect(secrets.rotate).toHaveBeenCalledWith(
        'secret://triggers/trig-1/bot-token',
        'ws-1',
        'xoxb-fake-token',
      );
      // provider-issued inbound-signing plaintext 저장 (setupChannel 호출 전)
      expect(secrets.rotate).toHaveBeenCalledWith(
        'secret://triggers/trig-1/inbound-signing',
        'ws-1',
        SLACK_SIGNING_SECRET,
      );
      // healthy 상태로 저장 + chatChannel.inboundSigningRef 가 config 에 반영
      expect(triggerRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          chatChannelHealth: 'healthy',
          config: expect.objectContaining({
            chatChannel: expect.objectContaining({
              inboundSigningRef: 'secret://triggers/trig-1/inbound-signing',
            }),
          }),
        }),
      );
    });

    it('slack — plaintext 누락 → 400 VALIDATION_ERROR (details.field=inboundSigningPlaintext)', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await expect(
        createWithChannel({ provider: 'slack', botToken: 'xoxb-fake-token' }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { field: 'inboundSigningPlaintext', code: 'INVALID_FIELD' },
        }),
      });
    });

    it('slack — 잘못된 hex 형식 → 400 VALIDATION_ERROR', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await expect(
        createWithChannel({
          provider: 'slack',
          botToken: 'xoxb-fake-token',
          inboundSigningPlaintext: 'too-short-not-hex',
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { field: 'inboundSigningPlaintext', code: 'INVALID_FIELD' },
        }),
      });
    });

    it('discord — valid plaintext (hex 64) → 200 + ref 가 config 에 set', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await createWithChannel({
        provider: 'discord',
        botToken: 'discord-bot-token',
        inboundSigningPlaintext: DISCORD_PUBLIC_KEY,
      });

      expect(secrets.rotate).toHaveBeenCalledWith(
        'secret://triggers/trig-1/inbound-signing',
        'ws-1',
        DISCORD_PUBLIC_KEY,
      );
      expect(triggerRepo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ chatChannelHealth: 'healthy' }),
      );
    });

    it('discord — 잘못된 hex 64 형식 → 400 VALIDATION_ERROR', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await expect(
        createWithChannel({
          provider: 'discord',
          botToken: 'discord-bot-token',
          inboundSigningPlaintext: SLACK_SIGNING_SECRET, // hex 32 — too short for discord
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { field: 'inboundSigningPlaintext', code: 'INVALID_FIELD' },
        }),
      });
    });

    it('telegram — inboundSigningPlaintext 입력 시 400 (server-issued 만 허용)', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await expect(
        createWithChannel({
          provider: 'telegram',
          botToken: '111:TestToken',
          inboundSigningPlaintext: SLACK_SIGNING_SECRET,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { field: 'inboundSigningPlaintext', code: 'INVALID_FIELD' },
        }),
      });
    });

    it('slack — plaintext 가 trigger.config 에 흘러가지 않음 (SS-SE-01)', async () => {
      const trigger = { ...baseTrigger, config: {} } as unknown as Trigger;
      triggerRepo.findOne.mockResolvedValue(trigger);

      await createWithChannel({
        provider: 'slack',
        botToken: 'xoxb-fake-token',
        inboundSigningPlaintext: SLACK_SIGNING_SECRET,
      });

      // (a) 최종 update 시 plaintext 가 config 에 없어야 함.
      const updateCalls = (triggerRepo.update as jest.Mock).mock.calls;
      const lastUpdatePatch = updateCalls[updateCalls.length - 1][1] as {
        config?: { chatChannel?: Record<string, unknown> };
      };
      const persistedChatChannel = lastUpdatePatch.config?.chatChannel ?? {};
      expect(persistedChatChannel).not.toHaveProperty(
        'inboundSigningPlaintext',
      );
      expect(persistedChatChannel).not.toHaveProperty('botToken');

      // (b) 최초 save 시점 plaintext 가 config 에 없어야 함 —
      // stripChatChannelPlaintext 가 mergeExternalConfig 전에 호출됐음을 검증
      // (DB JSONB 일시 기록 회피 — adapter 미등록 early-return 경로 SS-SE-01 보장).
      const saveCalls = (triggerRepo.save as jest.Mock).mock.calls;
      const firstSaved = saveCalls[0][0] as {
        config?: { chatChannel?: Record<string, unknown> };
      };
      const initialChatChannel = firstSaved.config?.chatChannel ?? {};
      expect(initialChatChannel).not.toHaveProperty('inboundSigningPlaintext');
      expect(initialChatChannel).not.toHaveProperty('botToken');
    });
  });
});

/**
 * 회귀: triggers.service 가 webhook callbackUrl 을 조립할 때
 * 등록되지 않은 config key (`app.publicBaseUrl` / `publicBaseUrl`) 를 읽어
 * 항상 http://localhost:3000 fallback 으로 떨어졌고, 그 결과 Telegram setWebhook 이
 * "An HTTPS URL must be provided for webhook" 로 거절되어 trigger 가 degraded 로 저장됐다.
 * `app.config.ts` 가 등록하는 canonical key 는 `app.url` 이다.
 */
describe('TriggersService — webhook callbackUrl 조립 (app.url 사용 회귀 방지)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let mockAdapter: { setupChannel: jest.Mock };
  let configGet: jest.Mock;

  // 이 suite 는 **callback URL 조립**만 본다 — 비밀 저장은 대상이 아니다. R-CC-21(D-1) 이후
  // PATCH 는 `botToken` 을 받지 않고 최초 setup 도 못 하므로, **이미 setup 된 채널** 위에서
  // 편집 PATCH 를 태우는 것이 이 검증의 올바른 형태다.
  const baseTrigger = {
    id: 'trig-tg',
    workspaceId: 'ws-1',
    type: 'webhook',
    endpointPath: 'hook-abc',
    config: {
      chatChannel: {
        provider: 'telegram',
        botTokenRef: 'secret://triggers/trig-tg/bot-token',
      },
    },
    chatChannelHealth: 'healthy',
    chatChannelLastError: null,
  } as unknown as Trigger;

  async function buildService(getImpl: (key: string) => unknown) {
    configGet = jest.fn(getImpl);
    mockAdapter = {
      setupChannel: jest.fn().mockResolvedValue({
        configUpdates: { botIdentity: { botId: 111, username: 'bot' } },
        issuedInboundSigning: 'issued-secret-xyz',
      }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock({
            findOne: jest.fn().mockResolvedValue(baseTrigger),
            update: jest.fn().mockResolvedValue(undefined),
            save: jest.fn((t: Trigger) => Promise.resolve(t)),
            createQueryBuilder: jest.fn(),
          }),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          // 역방향 동기화 도입 후 update(isActive)/remove 가 schedule lookup 을 수행 —
          // 본 suite 들은 schedule row 부재(graceful skip) 경로로 통과시킨다.
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            save: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: {
            has: jest.fn().mockReturnValue(true),
            get: jest.fn().mockReturnValue(mockAdapter),
          },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        { provide: ConfigService, useValue: { get: configGet } },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: jest.fn().mockResolvedValue(undefined),
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(0),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
  }

  it('app.url=https://workflow-api.getit.co.kr 가 set 되어 있으면 adapter.setupChannel 이 https callback URL 로 호출된다', async () => {
    await buildService((key) =>
      key === 'app.url' ? 'https://workflow-api.getit.co.kr' : undefined,
    );

    await service.update(
      'trig-tg',
      'ws-1',
      {
        // `botToken` 을 싣지 않는다 — PATCH 는 비밀을 받지 않는다 (R-CC-21 / D-1).
        chatChannel: { provider: 'telegram' },
      },
      'u-spec',
    );

    expect(mockAdapter.setupChannel).toHaveBeenCalledWith(
      expect.anything(),
      'https://workflow-api.getit.co.kr/api/hooks/hook-abc',
    );
    expect(triggerRepo.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatChannelHealth: 'healthy' }),
    );
  });

  it('config 가 `app.url` key 를 읽는다 (registered key) — 미등록 alias 는 무시', async () => {
    // 운영 회귀 재현: app.publicBaseUrl 같은 key 에만 값이 있고 app.url 은 비어 있는 경우,
    // 코드는 절대 publicBaseUrl 을 fallback 으로 쓰지 말아야 한다 (해당 key 는 등록된 적이 없다).
    await buildService((key) =>
      key === 'app.publicBaseUrl' || key === 'publicBaseUrl'
        ? 'https://should-not-be-used.example.com'
        : undefined,
    );

    await service.update(
      'trig-tg',
      'ws-1',
      {
        // `botToken` 을 싣지 않는다 — PATCH 는 비밀을 받지 않는다 (R-CC-21 / D-1).
        chatChannel: { provider: 'telegram' },
      },
      'u-spec',
    );

    const passedCallback = mockAdapter.setupChannel.mock.calls[0][1] as string;
    expect(passedCallback).not.toContain('should-not-be-used.example.com');
    // app.url 이 undefined 이면 fallback (http://localhost:3011) 로 떨어져야 한다.
    expect(passedCallback).toBe('http://localhost:3011/api/hooks/hook-abc');
    // 그리고 ConfigService 는 'app.url' 을 적어도 한 번은 조회해야 한다.
    expect(configGet).toHaveBeenCalledWith('app.url');
  });

  it('endpointPath 의 leading slash 와 baseUrl 의 trailing slash 가 정규화된다', async () => {
    await buildService((key) =>
      key === 'app.url' ? 'https://workflow-api.getit.co.kr/' : undefined,
    );
    triggerRepo.findOne.mockResolvedValue({
      ...baseTrigger,
      endpointPath: '/hook-abc',
    } as unknown as Trigger);

    await service.update(
      'trig-tg',
      'ws-1',
      {
        // `botToken` 을 싣지 않는다 — PATCH 는 비밀을 받지 않는다 (R-CC-21 / D-1).
        chatChannel: { provider: 'telegram' },
      },
      'u-spec',
    );

    expect(mockAdapter.setupChannel).toHaveBeenCalledWith(
      expect.anything(),
      'https://workflow-api.getit.co.kr/api/hooks/hook-abc',
    );
  });
});

describe('TriggersService.remove — deleteByPrefix 호출 검증 (SUMMARY#13)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let secrets: jest.Mocked<SecretResolverService>;
  let binder: ChatChannelBinderService;

  const trigger = {
    id: 'trig-42',
    workspaceId: 'ws-1',
    config: {},
  } as unknown as Trigger;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock({
            findOne: jest.fn().mockResolvedValue(trigger),
            remove: jest.fn().mockResolvedValue(undefined),
            update: jest.fn().mockResolvedValue(undefined),
          }),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          // 역방향 동기화 도입 후 update(isActive)/remove 가 schedule lookup 을 수행 —
          // 본 suite 들은 schedule row 부재(graceful skip) 경로로 통과시킨다.
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            save: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { has: jest.fn(() => false), get: jest.fn() },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'http://localhost:3000') },
        },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: jest.fn(),
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(2),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    secrets = moduleRef.get(SecretResolverService);
    binder = moduleRef.get(ChatChannelBinderService);
  });

  it('remove 시 deleteByPrefix 를 올바른 prefix 로 호출 (SUMMARY#13)', async () => {
    await service.remove('trig-42', 'ws-1', 'u-spec');

    expect(secrets.deleteByPrefix).toHaveBeenCalledWith(
      'secret://triggers/trig-42/',
    );
    expect(triggerRepo.remove).toHaveBeenCalledWith(trigger);
  });

  /**
   * **배선 자체를 고정한다.** `remove()` 에서 이 한 줄을 통째로 지워도 **backend 9,598개가
   * 전부 GREEN** 이었다 — 직접 뮤테이션으로 실증했다
   * (`/ai-review` `review/code/2026/09/11/19_06_54` W1).
   *
   * 사전 존재 갭이다 — 옮기기 전에도 `this.teardownChatChannel(trigger)` 호출을 아무도
   * 단언하지 않았다. 다만 **클래스 경계가 생겨 이제 싸게 닫힌다**: 협력자를 spy 하면 된다.
   *
   * 자매 호출부(`create`/`update` → `setupChatChannel`)는 adapter mock 값까지 두껍게
   * 단언하는데 이쪽만 비어 있던 **비대칭**을 없앤다.
   *
   * `config` 에 `chatChannel` 이 없어도 성립한다 — 그 분기는 binder **안**에 있고
   * (`chat-channel-binder.service.spec.ts` 가 따로 덮는다), 여기서 보는 것은 **위임 여부**다.
   */
  it('remove 는 chat-channel teardown 을 binder 에 위임한다', async () => {
    const teardown = jest.spyOn(binder, 'teardownChatChannel');

    await service.remove('trig-42', 'ws-1', 'u-spec');

    expect(teardown).toHaveBeenCalledTimes(1);
    expect(teardown).toHaveBeenCalledWith(trigger);
  });
});

/**
 * rotateBotToken — Controller 에서 위임된 6단계 오케스트레이션 검증.
 * 기존 chat-channel.controller.spec.ts 의 6단계 검증을 본 service 차원으로 이관.
 */
describe('TriggersService.rotateBotToken — 6단계 오케스트레이션', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let secrets: jest.Mocked<SecretResolverService>;
  let adapterRegistry: jest.Mocked<ChannelAdapterRegistry>;
  let mockAdapter: { setupChannel: jest.Mock };
  let auditLogs: { record: jest.Mock };

  const WORKSPACE_ID = 'ws-1';
  const TRIGGER_ID = 'trig-1';
  const BOT_TOKEN_REF = 'secret://triggers/trig-1/bot-token';
  const SECRET_TOKEN_REF = 'secret://triggers/trig-1/inbound-signing';
  const OLD_TOKEN = '111111111:OldToken';
  const NEW_TOKEN = '222222222:NewToken';
  const ISSUED_SECRET = 'newWebhookSecret';

  beforeEach(async () => {
    mockAdapter = {
      setupChannel: jest.fn().mockResolvedValue({
        registeredAt: new Date().toISOString(),
        configUpdates: {},
        issuedInboundSigning: ISSUED_SECRET,
      }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock({
            findOne: jest.fn().mockResolvedValue({
              id: TRIGGER_ID,
              workspaceId: WORKSPACE_ID,
              endpointPath: 'hook-abc',
              config: {
                chatChannel: {
                  provider: 'telegram',
                  botTokenRef: BOT_TOKEN_REF,
                  inboundSigningRef: SECRET_TOKEN_REF,
                },
              },
            } as unknown as Trigger),
            update: jest.fn().mockResolvedValue(undefined),
            save: jest.fn((t: Trigger) => Promise.resolve(t)),
          }),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          // 역방향 동기화 도입 후 update(isActive)/remove 가 schedule lookup 을 수행 —
          // 본 suite 들은 schedule row 부재(graceful skip) 경로로 통과시킨다.
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            save: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: {
            has: jest.fn().mockReturnValue(true),
            get: jest.fn().mockReturnValue(mockAdapter),
          },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          // **키를 본다.** 종전엔 아무 키에나 같은 값을 돌려줘서, 코드가 `app.url` 대신
          // 다른 키를 읽도록 바뀌어도 callback URL 이 그대로라 아무도 못 잡았다
          // (`/ai-review` `review/code/2026/09/11/18_42_05` W1 — 뮤테이션으로 실증).
          useValue: {
            get: jest.fn((key: string) =>
              key === 'app.url' ? 'http://localhost:3000' : undefined,
            ),
          },
        },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn().mockResolvedValue(OLD_TOKEN),
            store: jest.fn(),
            rotate: jest.fn().mockResolvedValue(undefined),
            delete: jest.fn(),
            deleteByPrefix: jest.fn(),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    secrets = moduleRef.get(SecretResolverService);
    adapterRegistry = moduleRef.get(ChannelAdapterRegistry);
    auditLogs = moduleRef.get(AuditLogsService) as unknown as {
      record: jest.Mock;
    };
  });

  // CLE-T-M9QKKX — 저장 경계가 막기 전에 저장된 행에는 다른 트리거의 ref 가 들어 있을 수 있다.
  // 회전이 그 ref 를 믿으면 그 트리거의 비밀을 읽어 백업하고 덮어쓴다.
  it('저장된 config 의 ref 가 다른 트리거를 가리켜도 그 참조로 비밀 저장소와 어댑터를 부르지 않는다', async () => {
    const FOREIGN_BOT = 'secret://triggers/other-trig/bot-token';
    const FOREIGN_SIGNING = 'secret://triggers/other-trig/inbound-signing';
    triggerRepo.findOne.mockResolvedValue({
      id: TRIGGER_ID,
      workspaceId: WORKSPACE_ID,
      endpointPath: 'hook-abc',
      config: {
        chatChannel: {
          provider: 'telegram',
          botTokenRef: FOREIGN_BOT,
          inboundSigningRef: FOREIGN_SIGNING,
        },
      },
    } as unknown as Trigger);
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    // `mockRestore()` 는 호출 기록까지 지우므로 복원 전에 옮겨 둔다.
    let errorMessages: unknown[];
    try {
      await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'u-bot',
      );
      errorMessages = errorSpy.mock.calls.map((call) => call[0]);
    } finally {
      errorSpy.mockRestore();
    }

    // 읽기 경로와 같은 규칙으로 저장값 불일치를 로그에 남긴다(NERV Task `CLE-T-XYR067`).
    expect(errorMessages).toEqual([
      expect.stringContaining('chatChannel.botTokenRef'),
      expect.stringContaining('chatChannel.inboundSigningRef'),
    ]);
    const touched = [
      ...secrets.resolve.mock.calls,
      ...secrets.rotate.mock.calls,
    ].map((call) => call[0]);
    expect(touched).not.toContain(FOREIGN_BOT);
    expect(touched).not.toContain(FOREIGN_SIGNING);
    expect(secrets.resolve).toHaveBeenCalledWith(BOT_TOKEN_REF);
    expect(secrets.rotate).toHaveBeenCalledWith(
      BOT_TOKEN_REF,
      WORKSPACE_ID,
      NEW_TOKEN,
    );
    expect(secrets.rotate).toHaveBeenCalledWith(
      SECRET_TOKEN_REF,
      WORKSPACE_ID,
      ISSUED_SECRET,
    );
    // 어댑터 입력에도 저장된 참조가 남지 않는다(Discord 어댑터는 inboundSigningRef 를 resolve 한다).
    expect(mockAdapter.setupChannel.mock.calls[0][0]).toMatchObject({
      botTokenRef: BOT_TOKEN_REF,
      inboundSigningRef: SECRET_TOKEN_REF,
    });
    // 재저장 델타가 행을 자기 참조로 되돌린다.
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: TRIGGER_ID },
      expect.objectContaining({
        config: expect.objectContaining({
          chatChannel: expect.objectContaining({
            botTokenRef: BOT_TOKEN_REF,
            inboundSigningRef: SECRET_TOKEN_REF,
          }),
        }),
      }),
    );
  });

  it('저장된 행에 inboundSigningRef 가 없으면 어댑터 입력에도 넣지 않는다(레거시 행)', async () => {
    triggerRepo.findOne.mockResolvedValue({
      id: TRIGGER_ID,
      workspaceId: WORKSPACE_ID,
      endpointPath: 'hook-abc',
      config: {
        chatChannel: { provider: 'discord', botTokenRef: BOT_TOKEN_REF },
      },
    } as unknown as Trigger);

    await service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot');

    expect(mockAdapter.setupChannel.mock.calls[0][0]).not.toHaveProperty(
      'inboundSigningRef',
    );
  });

  /**
   * 재발급이 저장하는 `chatChannel` 에 `inboundSigningRef` 를 싣는 조건(NERV Task `CLE-T-TJAHCN`).
   * 이번에 서명 자료를 새로 썼거나 저장된 행에 참조가 이미 있을 때만 싣는다. 참조가 없는 옛
   * Slack · Discord 행은 어댑터가 서명 자료를 돌려주지 않으므로 시크릿 저장소에 값이 없는 참조를
   * 얻게 되고, 인바운드 인증기가 그 참조를 풀지 못해 모든 인바운드가 401 이 됐다.
   */
  describe('저장하는 inboundSigningRef', () => {
    const legacyRow = (provider: string) =>
      ({
        id: TRIGGER_ID,
        workspaceId: WORKSPACE_ID,
        endpointPath: 'hook-abc',
        config: { chatChannel: { provider, botTokenRef: BOT_TOKEN_REF } },
      }) as unknown as Trigger;
    const withRef = (provider: string) =>
      ({
        id: TRIGGER_ID,
        workspaceId: WORKSPACE_ID,
        endpointPath: 'hook-abc',
        config: {
          chatChannel: {
            provider,
            botTokenRef: BOT_TOKEN_REF,
            inboundSigningRef: SECRET_TOKEN_REF,
          },
        },
      }) as unknown as Trigger;
    const savedChannel = (): Record<string, unknown> | undefined => {
      const call = triggerRepo.update.mock.calls.at(-1) as
        | [unknown, { config?: { chatChannel?: Record<string, unknown> } }]
        | undefined;
      return call?.[1]?.config?.chatChannel;
    };
    const noIssuedSigning = () =>
      mockAdapter.setupChannel.mockResolvedValue({
        registeredAt: new Date().toISOString(),
        configUpdates: {},
      });

    it.each(['slack', 'discord'])(
      '%s — 참조가 없는 행을 재발급해도 참조를 저장하지 않고 서명 자료도 쓰지 않는다',
      async (provider) => {
        triggerRepo.findOne.mockResolvedValue(legacyRow(provider));
        noIssuedSigning();

        await service.rotateBotToken(
          TRIGGER_ID,
          WORKSPACE_ID,
          NEW_TOKEN,
          'u-bot',
        );

        expect(savedChannel()).toMatchObject({ botTokenRef: BOT_TOKEN_REF });
        expect(savedChannel()).not.toHaveProperty('inboundSigningRef');
        expect(secrets.rotate.mock.calls.map((call) => call[0])).not.toContain(
          SECRET_TOKEN_REF,
        );
      },
    );

    it.each(['slack', 'discord'])(
      '%s — 참조가 있는 행은 서명 자료를 새로 받지 않아도 참조를 그대로 저장한다',
      async (provider) => {
        triggerRepo.findOne.mockResolvedValue(withRef(provider));
        noIssuedSigning();

        await service.rotateBotToken(
          TRIGGER_ID,
          WORKSPACE_ID,
          NEW_TOKEN,
          'u-bot',
        );

        expect(savedChannel()).toMatchObject({
          botTokenRef: BOT_TOKEN_REF,
          inboundSigningRef: SECRET_TOKEN_REF,
        });
      },
    );

    it('telegram — 참조가 없는 행도 어댑터가 서명 자료를 발급하면 쓰고 참조를 저장한다', async () => {
      triggerRepo.findOne.mockResolvedValue(legacyRow('telegram'));

      await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'u-bot',
      );

      expect(secrets.rotate).toHaveBeenCalledWith(
        SECRET_TOKEN_REF,
        WORKSPACE_ID,
        ISSUED_SECRET,
      );
      expect(savedChannel()).toMatchObject({
        inboundSigningRef: SECRET_TOKEN_REF,
      });
    });

    // 바인더의 `survivesWithFresh` 와 같은 이유다. 요청을 시작할 때 참조가 없었어도 락 안에서 다시
    // 읽은 행에 참조가 생겼으면 지우지 않고 이 트리거의 참조로 맞춰 저장한다.
    it('요청 시작 때 없던 참조가 락 안 재읽기에 있으면 이 트리거의 참조로 저장한다', async () => {
      const FOREIGN_SIGNING = 'secret://triggers/other-trig/inbound-signing';
      triggerRepo.findOne
        .mockResolvedValueOnce(legacyRow('slack'))
        .mockResolvedValue({
          ...withRef('slack'),
          config: {
            chatChannel: {
              provider: 'slack',
              botTokenRef: BOT_TOKEN_REF,
              inboundSigningRef: FOREIGN_SIGNING,
            },
          },
        } as unknown as Trigger);
      noIssuedSigning();

      await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'u-bot',
      );

      expect(savedChannel()).toMatchObject({
        inboundSigningRef: SECRET_TOKEN_REF,
      });
    });

    it('참조를 싣지 않은 재발급은 응답 설정 · 되돌리기 입력에도 참조를 넣지 않는다', async () => {
      noIssuedSigning();
      // 락 안 재읽기에서 행이 사라지면 쓰기가 건너뛰어지고 되돌리기가 이번 재발급의 설정을 받는다.
      triggerRepo.findOne
        .mockResolvedValueOnce(legacyRow('discord'))
        .mockResolvedValueOnce(null);
      const releaser = (
        service as unknown as {
          resourceReleaser: { undoAbsentWrite: jest.Mock };
        }
      ).resourceReleaser;
      const undoSpy = jest
        .spyOn(releaser, 'undoAbsentWrite')
        .mockResolvedValue(undefined);

      await expect(
        service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot'),
      ).rejects.toThrow();

      expect(undoSpy).toHaveBeenCalledTimes(1);
      expect(undoSpy.mock.calls[0][1]).not.toHaveProperty('inboundSigningRef');
    });
  });

  /**
   * 유예 중 재교체(A→B 뒤 24시간 안에 B→C)는 유예 백업 칸의 A 를 B 로 덮는다. A 는 그 뒤 어디에도
   * 남지 않아 유예 종료 정리가 revoke 하지 못한다. 그래서 교체가 끝난 뒤 A 를 best-effort 로
   * revoke 한다. 근거: NERV Task `CLE-T-6ZTPZ8` 4번(2026-11-13 답 A).
   */
  describe('유예 중 다시 교체하면 덮이는 유예 백업 토큰', () => {
    const V2_REF = 'secret://triggers/trig-1/bot-token.v2';
    const GRACE_TOKEN = '000000000:GraceToken'; // A — 두 세대 전 토큰
    let revokeBotToken: jest.Mock;

    const resolveByRef =
      (v2: string | null) =>
      (ref: string): Promise<string> => {
        if (ref === V2_REF) {
          return v2 === null
            ? Promise.reject(new NotFoundException('absent'))
            : Promise.resolve(v2);
        }
        return Promise.resolve(OLD_TOKEN); // B — 지금 primary
      };

    beforeEach(() => {
      revokeBotToken = jest.fn().mockResolvedValue(undefined);
      (mockAdapter as Record<string, unknown>).revokeBotToken = revokeBotToken;
    });

    it('교체가 끝난 뒤 덮인 토큰을 revoke 한다', async () => {
      secrets.resolve.mockImplementation(resolveByRef(GRACE_TOKEN));

      await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'u-bot',
      );

      expect(secrets.rotate).toHaveBeenCalledWith(
        V2_REF,
        WORKSPACE_ID,
        OLD_TOKEN,
      );
      expect(revokeBotToken).toHaveBeenCalledTimes(1);
      expect(revokeBotToken).toHaveBeenCalledWith(GRACE_TOKEN);
      // 컬럼 갱신(6단계)이 끝난 뒤에 부른다.
      expect(revokeBotToken.mock.invocationCallOrder[0]).toBeGreaterThan(
        triggerRepo.update.mock.invocationCallOrder[0],
      );
    });

    it('revoke 가 실패해도 교체는 성공하고 경고만 남긴다', async () => {
      secrets.resolve.mockImplementation(resolveByRef(GRACE_TOKEN));
      revokeBotToken.mockRejectedValue(new Error('slack down'));
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      let warnings: unknown[];
      let result: Awaited<ReturnType<TriggersService['rotateBotToken']>>;
      try {
        result = await service.rotateBotToken(
          TRIGGER_ID,
          WORKSPACE_ID,
          NEW_TOKEN,
          'u-bot',
        );
        warnings = warnSpy.mock.calls.map((call) => call[0]);
      } finally {
        warnSpy.mockRestore();
      }

      expect(result.chatChannelHealth).toBe('healthy');
      expect(warnings).toContainEqual(expect.stringContaining('slack down'));
    });

    it('유예 백업이 비어 있으면(첫 교체) revoke 하지 않는다', async () => {
      secrets.resolve.mockImplementation(resolveByRef(null));

      await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'u-bot',
      );

      expect(revokeBotToken).not.toHaveBeenCalled();
    });

    it.each([
      ['새 토큰과 같으면(A 로 되돌리는 교체)', NEW_TOKEN],
      ['지금 primary 와 같으면(덮어도 남는 값)', OLD_TOKEN],
      ['빈 값이면', '   '],
    ])('덮이는 토큰이 %s revoke 하지 않는다', async (_label, v2) => {
      secrets.resolve.mockImplementation(resolveByRef(v2));

      await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'u-bot',
      );

      expect(revokeBotToken).not.toHaveBeenCalled();
    });

    it('교체가 실패하면 revoke 하지 않는다 — 유예 백업이 되돌아가 A 가 다시 남는다', async () => {
      secrets.resolve.mockImplementation(resolveByRef(GRACE_TOKEN));
      mockAdapter.setupChannel.mockRejectedValue(new Error('network'));

      await expect(
        service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot'),
      ).rejects.toThrow();

      expect(revokeBotToken).not.toHaveBeenCalled();
    });
  });

  /**
   * **감사 기록 — 성공/실패 양쪽.**
   *
   * 이 자리가 셋 중 유일하게 비어 있었다: 다른 두 회전은 `TriggersService — 감사 로깅`
   * describe 에 회귀가 있는데 `rotateBotToken` 만 없었고, 그 결과 **감사 호출을 통째로
   * 지우는 뮤턴트가 81건 전부 GREEN** 이었다(`review/code/2026/08/11/12_22_23`
   * testing CRITICAL — requirement·security 도 같은 자리를 독립 지적).
   *
   * 여기 두는 이유는 6단계 mock 이 이미 갖춰진 describe 라서다 — 실패 경로를 실제 단계
   * 실패로 만들 수 있는 유일한 자리다.
   */
  it('감사 — 성공 시 trigger.chat_channel_bot_token_rotated 를 남긴다', async () => {
    await service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot');

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        userId: 'u-bot',
        // 문자열로 박는다 — 상수를 참조하면 상수를 잘못 바꿔도 함께 따라가 통과한다.
        action: 'trigger.chat_channel_bot_token_rotated',
        resourceType: 'trigger',
        resourceId: TRIGGER_ID,
      }),
    );
  });

  it('감사 — 오케스트레이션이 중간에 실패하면 남기지 않는다', async () => {
    // setupChannel(4단계) 실패 → 컬럼 갱신(6단계)에 도달하지 못한다. 여기서 감사가
    // 남으면 "회전됐다" 는 거짓 기록이 되고 사고 조사가 틀린 타임라인을 그린다.
    mockAdapter.setupChannel.mockRejectedValueOnce(new Error('telegram down'));

    await expect(
      service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot'),
    ).rejects.toBeDefined();

    expect(auditLogs.record).not.toHaveBeenCalled();
  });

  /**
   * §5.4 — setupChannel 실패의 **상태 코드**까지 서비스 경유로 고정한다.
   *
   * 변환 자체는 `chat-channel-input-rules.spec.ts` 가 단위로 덮지만, **배선**(호출부가 그
   * 변환을 쓰는가)은 여기서만 관측된다. 그리고 `502` 는 이 저장소의 첫 사용이다.
   */
  it('setupChannel 이 자격 증명 거부(code) 로 실패 → 400 BOT_TOKEN_INVALID', async () => {
    mockAdapter.setupChannel.mockRejectedValueOnce(
      credentialRejectedError('Slack auth.test failed: invalid_auth'),
    );

    const caught: unknown = await service
      .rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot')
      .then(() => null)
      .catch((err: unknown) => err);

    expect((caught as BadRequestException).getStatus()).toBe(400);
    expect((caught as BadRequestException).getResponse()).toMatchObject({
      code: 'BOT_TOKEN_INVALID',
    });
  });

  /**
   * **원문은 응답이 아니라 로그로 간다** (§5.4 + §7.5.2 보안 게이트). 응답 본문의 부재만
   * 단언하면 *"어디에도 남지 않는다"* 와 구별되지 않아, 로그 쪽을 함께 고정한다 — 이 warn 을
   * 지우면 진단 단서가 **아무 데도** 없다.
   */
  it('그 밖의 실패 → 502 + provider 원문은 응답이 아니라 warn 로그에만', async () => {
    // afterEach 없이 mockRestore() 를 마지막 줄 하나에만 맡기면 앞선 expect 실패 시
    // spy 가 파일 전체(다른 describe 포함)로 누출된다 — try/finally 로 원복을 보장.
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      mockAdapter.setupChannel.mockRejectedValueOnce(
        new Error('getaddrinfo ENOTFOUND api.telegram.org'),
      );

      const caught: unknown = await service
        .rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'u-bot')
        .then(() => null)
        .catch((err: unknown) => err);

      expect((caught as BadGatewayException).getStatus()).toBe(502);
      const body = (caught as BadGatewayException).getResponse();
      expect(body).toMatchObject({ code: 'CHAT_CHANNEL_SETUP_FAILED' });
      expect(JSON.stringify(body)).not.toContain('api.telegram.org');
      const logged = warn.mock.calls.map(([m]) => String(m)).join('\n');
      expect(logged).toContain('api.telegram.org');
      expect(logged).toContain(TRIGGER_ID);
    } finally {
      warn.mockRestore();
    }
  });

  it('정상 — old token resolve → v2 백업 → primary rotate → setupChannel → webhook secret store → trigger 갱신', async () => {
    const result = await service.rotateBotToken(
      TRIGGER_ID,
      WORKSPACE_ID,
      NEW_TOKEN,
      'user-1',
    );
    expect(secrets.resolve).toHaveBeenCalledWith(BOT_TOKEN_REF);
    expect(secrets.rotate).toHaveBeenCalledWith(
      'secret://triggers/trig-1/bot-token.v2',
      WORKSPACE_ID,
      OLD_TOKEN,
    );
    expect(secrets.rotate).toHaveBeenCalledWith(
      BOT_TOKEN_REF,
      WORKSPACE_ID,
      NEW_TOKEN,
    );
    // **호출 여부가 아니라 넘긴 URL 을 본다.** `rotateBotToken` 은
    // `buildTriggerCallbackUrl` 의 두 호출부 중 하나인데, 자매 경로
    // (`setupChatChannel`)만 URL 을 단언하고 있어 커버리지가 비대칭이었다.
    expect(mockAdapter.setupChannel).toHaveBeenCalledWith(
      expect.anything(),
      'http://localhost:3000/api/hooks/hook-abc',
    );
    expect(secrets.rotate).toHaveBeenCalledWith(
      SECRET_TOKEN_REF,
      WORKSPACE_ID,
      ISSUED_SECRET,
    );
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: TRIGGER_ID },
      expect.objectContaining({
        chatChannelHealth: 'healthy',
        chatChannelTokenV2: 'secret://triggers/trig-1/bot-token.v2',
      }),
    );
    expect(result).toHaveProperty('rotatedAt');
  });

  it('§5.4 — 성공 응답에 triggerId / chatChannelHealth / botIdentity 3필드 동봉', async () => {
    mockAdapter.setupChannel.mockResolvedValueOnce({
      registeredAt: new Date().toISOString(),
      configUpdates: { botIdentity: { botId: 999, username: 'rotatedbot' } },
      issuedInboundSigning: ISSUED_SECRET,
    });
    const result = await service.rotateBotToken(
      TRIGGER_ID,
      WORKSPACE_ID,
      NEW_TOKEN,
      'user-1',
    );
    expect(result).toEqual(
      expect.objectContaining({
        triggerId: TRIGGER_ID,
        chatChannelHealth: 'healthy',
        botIdentity: { botId: 999, username: 'rotatedbot' },
      }),
    );
    expect(typeof result.rotatedAt).toBe('string');
  });

  /**
   * **provider 별 부가 필드가 응답까지 살아 오는가** — Slack `teamId` · Discord `publicKey`.
   *
   * 세 라운드 연속 지적된 자리다(`review/code/2026/09/12/17_02_19` INFO 9 →
   * `review/code/2026/09/12/17_23_34` INFO 8 → `review/code/2026/09/12/17_39_51` WARNING).
   * 내 유예 근거는 *"전체 스프레드라 지금은 안전하다"* 였는데, 그 말은 **지금 형태에 대한
   * 진술**이지 계약이 아니다 — 누가 `botIdentity` 를 명시 필드 나열로 바꾸면 두 필드가
   * 조용히 사라지고, 그게 바로 이 PR 이 고친 결함(**선언이 실제 반환보다 좁다**)의 재발이다.
   * 유예를 네 번째로 방어하는 것보다 열 줄을 쓰는 쪽이 싸다.
   */
  it.each([
    ['slack', { botId: 1, username: 'slackbot', teamId: 'T0123ABC' }],
    ['discord', { botId: 2, username: 'discordbot', publicKey: 'a1b2c3' }],
  ])(
    '§5.4 — %s 의 부가 identity 필드가 응답까지 그대로 온다',
    async (_provider, botIdentity) => {
      mockAdapter.setupChannel.mockResolvedValueOnce({
        registeredAt: new Date().toISOString(),
        configUpdates: { botIdentity },
        issuedInboundSigning: ISSUED_SECRET,
      });

      const result = await service.rotateBotToken(
        TRIGGER_ID,
        WORKSPACE_ID,
        NEW_TOKEN,
        'user-1',
      );

      // `toEqual` 이라 **필드가 하나라도 빠지면 RED** 다 — `objectContaining` 이면
      // 누락을 못 본다(그 차이가 이 테스트의 존재 이유다).
      expect(result.botIdentity).toEqual(botIdentity);
    },
  );

  it('§5.4 — setupChannel 이 botIdentity 미반환 시 botIdentity=null', async () => {
    mockAdapter.setupChannel.mockResolvedValueOnce({
      registeredAt: new Date().toISOString(),
      configUpdates: {},
      issuedInboundSigning: ISSUED_SECRET,
    });
    const result = await service.rotateBotToken(
      TRIGGER_ID,
      WORKSPACE_ID,
      NEW_TOKEN,
      'user-1',
    );
    expect(result.botIdentity).toBeNull();
  });

  it('첫 rotation — old token resolve 실패 시 v2 백업 skip + chatChannelTokenV2=null', async () => {
    secrets.resolve.mockRejectedValueOnce(new Error('not found'));
    await service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'user-1');
    // v2 ref rotate 미호출.
    const v2Calls = secrets.rotate.mock.calls.filter(([ref]) =>
      ref.endsWith('bot-token.v2'),
    );
    expect(v2Calls).toHaveLength(0);
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: TRIGGER_ID },
      expect.objectContaining({ chatChannelTokenV2: null }),
    );
  });

  // 저장소가 빈 평문을 거부하기 전에 저장된 옛 빈 행이 있을 수 있다(NERV Task `CLE-T-94Z6A5`). 빈 값은 보존할
  // 토큰이 아니라 v2 백업을 건너뛴다. 백업하려 들면 저장소가 거부해 재발급 전체가 실패한다.
  it.each([
    ['빈 문자열', ''],
    ['공백만', '  \n'],
  ])(
    '저장된 이전 토큰이 %s 이면 v2 백업 skip + chatChannelTokenV2=null · 새 토큰은 저장한다',
    async (_label, storedOld) => {
      secrets.resolve.mockResolvedValueOnce(storedOld);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await service.rotateBotToken(
          TRIGGER_ID,
          WORKSPACE_ID,
          NEW_TOKEN,
          'user-1',
        );
        expect(warn.mock.calls.map(([m]) => String(m)).join('\n')).toContain(
          TRIGGER_ID,
        );
      } finally {
        warn.mockRestore();
      }
      const v2Calls = secrets.rotate.mock.calls.filter(([ref]) =>
        ref.endsWith('bot-token.v2'),
      );
      expect(v2Calls).toHaveLength(0);
      expect(secrets.rotate).toHaveBeenCalledWith(
        BOT_TOKEN_REF,
        WORKSPACE_ID,
        NEW_TOKEN,
      );
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: TRIGGER_ID },
        expect.objectContaining({ chatChannelTokenV2: null }),
      );
    },
  );

  it('issuedInboundSigning 없을 때 inbound-signing ref rotate 미호출', async () => {
    mockAdapter.setupChannel.mockResolvedValueOnce({
      registeredAt: new Date().toISOString(),
      configUpdates: {},
    });
    await service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'user-1');
    const webhookSecretCalls = secrets.rotate.mock.calls.filter(([ref]) =>
      ref.includes('inbound-signing'),
    );
    expect(webhookSecretCalls).toHaveLength(0);
  });

  it('chatChannel 미설정 시 BadRequestException', async () => {
    triggerRepo.findOne.mockResolvedValueOnce({
      id: TRIGGER_ID,
      workspaceId: WORKSPACE_ID,
      endpointPath: 'hook-abc',
      config: {},
    } as unknown as Trigger);
    await expect(
      service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'user-1'),
    ).rejects.toMatchObject({
      response: { code: 'CHAT_CHANNEL_NOT_CONFIGURED' },
    });
  });

  it('provider 미등록 시 BadRequestException', async () => {
    adapterRegistry.has.mockReturnValueOnce(false);
    await expect(
      service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'user-1'),
    ).rejects.toMatchObject({
      response: { code: 'CHAT_CHANNEL_PROVIDER_UNKNOWN' },
    });
  });

  it('endpointPath 누락 시 BadRequestException', async () => {
    triggerRepo.findOne.mockResolvedValueOnce({
      id: TRIGGER_ID,
      workspaceId: WORKSPACE_ID,
      endpointPath: null,
      config: {
        chatChannel: {
          provider: 'telegram',
          botTokenRef: BOT_TOKEN_REF,
        },
      },
    } as unknown as Trigger);
    await expect(
      service.rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'user-1'),
    ).rejects.toMatchObject({
      response: { code: 'CHAT_CHANNEL_ENDPOINT_REQUIRED' },
    });
  });

  /**
   * NERV Task `CLE-T-Q353Y4` — 재발급이 중간에 실패하면 앞서 쓴 비밀을 재발급 전 값으로 되돌린다.
   *
   * 종전엔 되돌리지 않아 provider 가 거부한 토큰이 primary 에 남았고, 유예 백업(v2)은 덮이거나 행이
   * 가리키지 않는 채로 남았다. 저장소를 `Map` 으로 흉내 내 **남은 값**을 단언한다. 호출 기록만 보면
   * «되돌렸다» 와 «되돌리는 척 다른 값을 썼다» 가 구별되지 않는다.
   */
  describe('실패하면 앞서 쓴 비밀을 되돌린다 (CLE-T-Q353Y4)', () => {
    const V2_REF = 'secret://triggers/trig-1/bot-token.v2';
    const GRACE_TOKEN = '000000000:GraceToken';
    const OLD_SIGNING = 'oldWebhookSecret';
    let store: Map<string, string>;
    let warnSpy: jest.SpyInstance;
    let errorSpy: jest.SpyInstance;

    /** `failRotate` 가 참을 돌려주는 쓰기는 저장하지 않고 던진다. */
    function useStore(
      initial: Record<string, string>,
      failRotate: (ref: string, plaintext: string) => boolean = () => false,
    ): void {
      store = new Map(Object.entries(initial));
      secrets.resolve.mockImplementation((ref: string) => {
        const value = store.get(ref);
        return value === undefined
          ? Promise.reject(new NotFoundException('Secret not found'))
          : Promise.resolve(value);
      });
      secrets.rotate.mockImplementation(
        (ref: string, _ws: string, plaintext: string) => {
          if (failRotate(ref, plaintext)) {
            return Promise.reject(new Error(`rotate failed: ${ref}`));
          }
          store.set(ref, plaintext);
          return Promise.resolve();
        },
      );
      secrets.delete.mockImplementation((ref: string) => {
        store.delete(ref);
        return Promise.resolve();
      });
    }

    function rotateCaught(): Promise<unknown> {
      return service
        .rotateBotToken(TRIGGER_ID, WORKSPACE_ID, NEW_TOKEN, 'user-1')
        .then(() => null)
        .catch((err: unknown) => err);
    }

    beforeEach(() => {
      warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });

    it('성공하면 새 값을 그대로 둔다', async () => {
      useStore({ [BOT_TOKEN_REF]: OLD_TOKEN, [SECRET_TOKEN_REF]: OLD_SIGNING });

      await expect(rotateCaught()).resolves.toBeNull();

      expect(Object.fromEntries(store)).toEqual({
        [BOT_TOKEN_REF]: NEW_TOKEN,
        [V2_REF]: OLD_TOKEN,
        [SECRET_TOKEN_REF]: ISSUED_SECRET,
      });
      expect(secrets.delete).not.toHaveBeenCalled();
    });

    it('④ 자격 증명 거부 — 유예 중이던 v2 와 primary 를 되돌리고 400 은 그대로다', async () => {
      useStore({
        [BOT_TOKEN_REF]: OLD_TOKEN,
        [V2_REF]: GRACE_TOKEN,
        [SECRET_TOKEN_REF]: OLD_SIGNING,
      });
      mockAdapter.setupChannel.mockRejectedValueOnce(
        credentialRejectedError('Telegram setWebhook failed: 401 Unauthorized'),
      );

      const caught = await rotateCaught();

      expect((caught as BadRequestException).getResponse()).toMatchObject({
        code: 'BOT_TOKEN_INVALID',
      });
      expect(Object.fromEntries(store)).toEqual({
        [BOT_TOKEN_REF]: OLD_TOKEN,
        [V2_REF]: GRACE_TOKEN,
        [SECRET_TOKEN_REF]: OLD_SIGNING,
      });
    });

    it('④ 그 밖의 실패 — 없던 v2 는 지우고 502 는 그대로다', async () => {
      useStore({ [BOT_TOKEN_REF]: OLD_TOKEN, [SECRET_TOKEN_REF]: OLD_SIGNING });
      mockAdapter.setupChannel.mockRejectedValueOnce(
        new Error('telegram down'),
      );

      const caught = await rotateCaught();

      expect((caught as BadGatewayException).getStatus()).toBe(502);
      expect(Object.fromEntries(store)).toEqual({
        [BOT_TOKEN_REF]: OLD_TOKEN,
        [SECRET_TOKEN_REF]: OLD_SIGNING,
      });
    });

    it('④ 실패 — 첫 재발급이면 새로 만든 primary 를 지운다', async () => {
      useStore({});
      mockAdapter.setupChannel.mockRejectedValueOnce(
        new Error('telegram down'),
      );

      await rotateCaught();

      expect(Object.fromEntries(store)).toEqual({});
    });

    it('③ primary 쓰기 실패 — 먼저 쓴 v2 만 되돌린다', async () => {
      useStore(
        { [BOT_TOKEN_REF]: OLD_TOKEN, [V2_REF]: GRACE_TOKEN },
        (ref) => ref === BOT_TOKEN_REF,
      );

      const caught = await rotateCaught();

      expect((caught as Error).message).toContain(BOT_TOKEN_REF);
      expect(Object.fromEntries(store)).toEqual({
        [BOT_TOKEN_REF]: OLD_TOKEN,
        [V2_REF]: GRACE_TOKEN,
      });
      expect(mockAdapter.setupChannel).not.toHaveBeenCalled();
    });

    it('⑤ 인입 서명 쓰기 실패 — primary 와 v2 를 되돌린다', async () => {
      useStore(
        { [BOT_TOKEN_REF]: OLD_TOKEN, [SECRET_TOKEN_REF]: OLD_SIGNING },
        (ref) => ref === SECRET_TOKEN_REF,
      );

      await rotateCaught();

      expect(Object.fromEntries(store)).toEqual({
        [BOT_TOKEN_REF]: OLD_TOKEN,
        [SECRET_TOKEN_REF]: OLD_SIGNING,
      });
    });

    it('⑥ 행 갱신 실패 — 인입 서명까지 되돌리고 원래 오류를 던진다', async () => {
      useStore({ [BOT_TOKEN_REF]: OLD_TOKEN, [SECRET_TOKEN_REF]: OLD_SIGNING });
      const dbDown = new Error('db down');
      triggerRepo.update.mockRejectedValueOnce(dbDown);

      const caught = await rotateCaught();

      expect(caught).toBe(dbDown);
      expect(Object.fromEntries(store)).toEqual({
        [BOT_TOKEN_REF]: OLD_TOKEN,
        [SECRET_TOKEN_REF]: OLD_SIGNING,
      });
      expect(auditLogs.record).not.toHaveBeenCalled();
    });

    it('그 사이 다른 요청이 primary 를 바꿨으면 덮지 않는다', async () => {
      useStore({ [BOT_TOKEN_REF]: OLD_TOKEN });
      const CONCURRENT = '333333333:Concurrent';
      mockAdapter.setupChannel.mockImplementationOnce(() => {
        store.set(BOT_TOKEN_REF, CONCURRENT);
        return Promise.reject(new Error('telegram down'));
      });

      await rotateCaught();

      expect(store.get(BOT_TOKEN_REF)).toBe(CONCURRENT);
      expect(store.has(V2_REF)).toBe(false);
    });

    it('쓰기 전 primary 를 읽지 못했으면(unreadable) 새 값을 지우지 않고 error 로그만 남긴다', async () => {
      useStore({ [BOT_TOKEN_REF]: OLD_TOKEN });
      // 재발급 1단계의 읽기만 복호화 실패로 만든다. 그 뒤의 읽기는 저장소 값을 그대로 돌려준다.
      const stored = secrets.resolve.getMockImplementation()!;
      let primaryReads = 0;
      secrets.resolve.mockImplementation((ref: string) => {
        if (ref === BOT_TOKEN_REF && primaryReads++ === 0) {
          return Promise.reject(new Error('decrypt failed'));
        }
        return stored(ref);
      });
      mockAdapter.setupChannel.mockRejectedValueOnce(
        new Error('telegram down'),
      );

      const caught = await rotateCaught();

      expect((caught as BadGatewayException).getStatus()).toBe(502);
      // 원래 값을 모르므로 지우거나 되살리지 않는다. 읽지 못했을 뿐인 행을 잃지 않는다.
      expect(store.get(BOT_TOKEN_REF)).toBe(NEW_TOKEN);
      // 읽지 못한 값은 유예 백업으로도 옮기지 않는다.
      expect(store.has(V2_REF)).toBe(false);
      const logged = errorSpy.mock.calls.map(([m]) => String(m)).join('\n');
      expect(logged).toContain(BOT_TOKEN_REF);
      expect(logged).not.toContain(NEW_TOKEN);
    });

    it('저장된 primary 가 공백뿐이면 백업 없이 진행하고, 실패하면 새 primary 를 지운다', async () => {
      // 저장소는 빈 평문을 받지 않는다. 공백뿐인 값을 백업하거나 되살리려 들면 거부된다.
      useStore({ [BOT_TOKEN_REF]: '   ' }, (_ref, plaintext) => {
        return plaintext.trim() === '';
      });
      mockAdapter.setupChannel.mockRejectedValueOnce(
        new Error('telegram down'),
      );

      const caught = await rotateCaught();

      expect((caught as BadGatewayException).getStatus()).toBe(502);
      expect(secrets.rotate.mock.calls.some(([ref]) => ref === V2_REF)).toBe(
        false,
      );
      expect(Object.fromEntries(store)).toEqual({});
    });

    it('되돌리기가 실패해도 원래 오류(400)를 던지고 error 로그에 평문을 싣지 않는다', async () => {
      useStore({ [BOT_TOKEN_REF]: OLD_TOKEN });
      secrets.delete.mockRejectedValueOnce(new Error('secret store down'));
      mockAdapter.setupChannel.mockRejectedValueOnce(
        credentialRejectedError('Telegram setWebhook failed: 401 Unauthorized'),
      );

      const caught = await rotateCaught();

      expect((caught as BadRequestException).getResponse()).toMatchObject({
        code: 'BOT_TOKEN_INVALID',
      });
      // v2 는 지우지 못했지만 primary 는 되돌렸다.
      expect(store.get(BOT_TOKEN_REF)).toBe(OLD_TOKEN);
      const logged = errorSpy.mock.calls.map(([m]) => String(m)).join('\n');
      expect(logged).toContain(V2_REF);
      expect(logged).toContain(TRIGGER_ID);
      expect(logged).not.toContain(OLD_TOKEN);
      expect(logged).not.toContain(NEW_TOKEN);
    });
  });
});

describe('TriggersService — Schedule 역방향 동기화 (data-flow 10-triggers §1.4)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let scheduleRepo: jest.Mocked<Repository<Schedule>>;
  let runner: { registerJob: jest.Mock; removeJob: jest.Mock };

  const scheduleTrigger = () =>
    ({
      id: 'trig-1',
      workspaceId: 'ws-1',
      type: 'schedule',
      name: 'daily',
      isActive: true,
      config: {},
    }) as unknown as Trigger;

  const scheduleRow = () =>
    ({
      id: 'sched-1',
      triggerId: 'trig-1',
      workspaceId: 'ws-1',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Seoul',
      isActive: true,
    }) as unknown as Schedule;

  beforeEach(async () => {
    runner = { registerJob: jest.fn(), removeJob: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock({
            findOne: jest.fn(),
            save: jest.fn(async (t: Trigger) => t),
            remove: jest.fn(),
          }),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          useValue: {
            findOne: jest.fn(),
            // 삭제의 외부 해제는 스케줄 행을 일괄 조회한다(`TriggerResourceReleaserService`).
            find: jest.fn().mockResolvedValue([]),
            save: jest.fn(async (s: Schedule) => s),
          },
        },
        {
          provide: getRepositoryToken(AuthConfig),
          useValue: { findOne: jest.fn() },
        },
        {
          // 생성의 workflowId 소속 검사(spec 1-data-model §1.1) — 기본은 같은 워크스페이스의 워크플로.
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { has: jest.fn(() => false), get: jest.fn() },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'http://localhost:3000') },
        },
        {
          provide: ScheduleRunnerService,
          useValue: runner,
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: jest.fn(),
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(0),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    scheduleRepo = moduleRef.get(getRepositoryToken(Schedule));
  });

  it('PATCH isActive:false (schedule 타입) → schedule.is_active 동기 저장 + removeJob 호출', async () => {
    triggerRepo.findOne.mockResolvedValue(scheduleTrigger());
    scheduleRepo.findOne.mockResolvedValue(scheduleRow());

    await service.update('trig-1', 'ws-1', { isActive: false }, 'u-spec');

    expect(scheduleRepo.findOne).toHaveBeenCalledWith({
      where: { triggerId: 'trig-1' },
    });
    expect(scheduleRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sched-1', isActive: false }),
    );
    expect(runner.removeJob).toHaveBeenCalledWith('sched-1');
    expect(runner.registerJob).not.toHaveBeenCalled();
  });

  it('PATCH isActive:true (schedule 타입) → schedule.is_active 동기 저장 + registerJob 호출', async () => {
    triggerRepo.findOne.mockResolvedValue({
      ...scheduleTrigger(),
      isActive: false,
    } as Trigger);
    scheduleRepo.findOne.mockResolvedValue({
      ...scheduleRow(),
      isActive: false,
    } as Schedule);

    await service.update('trig-1', 'ws-1', { isActive: true }, 'u-spec');

    expect(scheduleRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sched-1', isActive: true }),
    );
    expect(runner.registerJob).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sched-1', cronExpression: '0 9 * * *' }),
    );
    expect(runner.removeJob).not.toHaveBeenCalled();
  });

  it('schedule row 부재(고아 trigger) → graceful skip (throw 없음, runner 미호출)', async () => {
    triggerRepo.findOne.mockResolvedValue(scheduleTrigger());
    scheduleRepo.findOne.mockResolvedValue(null);

    await expect(
      service.update('trig-1', 'ws-1', { isActive: false }, 'u-spec'),
    ).resolves.toBeDefined();
    expect(scheduleRepo.save).not.toHaveBeenCalled();
    expect(runner.removeJob).not.toHaveBeenCalled();
    expect(runner.registerJob).not.toHaveBeenCalled();
  });

  it('isActive 미포함 PATCH (schedule 타입, name 만) → schedule 동기 경로 미진입', async () => {
    triggerRepo.findOne.mockResolvedValue(scheduleTrigger());

    await service.update('trig-1', 'ws-1', { name: 'renamed' }, 'u-spec');

    expect(scheduleRepo.findOne).not.toHaveBeenCalled();
    expect(runner.registerJob).not.toHaveBeenCalled();
    expect(runner.removeJob).not.toHaveBeenCalled();
  });

  it('webhook 타입 PATCH isActive → schedule 동기 경로 미진입', async () => {
    triggerRepo.findOne.mockResolvedValue({
      ...scheduleTrigger(),
      type: 'webhook',
    } as Trigger);

    await service.update('trig-1', 'ws-1', { isActive: false }, 'u-spec');

    expect(scheduleRepo.findOne).not.toHaveBeenCalled();
    expect(runner.removeJob).not.toHaveBeenCalled();
  });

  it('DELETE (schedule 타입) → trigger 삭제 전 removeJob 으로 BullMQ 엔트리 정리', async () => {
    triggerRepo.findOne.mockResolvedValue(scheduleTrigger());
    (scheduleRepo.find as jest.Mock).mockResolvedValue([scheduleRow()]);

    await service.remove('trig-1', 'ws-1', 'u-spec');

    expect(runner.removeJob).toHaveBeenCalledWith('sched-1');
    expect(triggerRepo.remove).toHaveBeenCalled();
    // removeJob 이 row 삭제보다 먼저 — 호출 순서 검증
    const removeJobOrder = runner.removeJob.mock.invocationCallOrder[0];
    const removeTriggerOrder = (triggerRepo.remove as jest.Mock).mock
      .invocationCallOrder[0];
    expect(removeJobOrder).toBeLessThan(removeTriggerOrder);
  });

  it('DELETE (webhook 타입) → removeJob 미호출', async () => {
    triggerRepo.findOne.mockResolvedValue({
      ...scheduleTrigger(),
      type: 'webhook',
    } as Trigger);

    await service.remove('trig-1', 'ws-1', 'u-spec');

    expect(runner.removeJob).not.toHaveBeenCalled();
    expect(triggerRepo.remove).toHaveBeenCalled();
  });
});

describe('TriggersService.promoteRotatedNotificationSecrets — secret store 경유 승격 (리뷰 C3)', () => {
  let service: TriggersService;
  let triggerRepo: {
    createQueryBuilder: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let secrets: { rotate: jest.Mock };

  const CANONICAL_REF = 'secret://triggers/trig-1/notification-signing';
  const baseTrigger = (signing: Record<string, unknown> | undefined) =>
    ({
      id: 'trig-1',
      workspaceId: 'ws-1',
      type: 'webhook',
      notificationSecretV2: 'wsk_newsecret',
      notificationRotatedAt: new Date('2026-06-01T00:00:00Z'),
      config: signing
        ? { notification: { url: 'https://example.com/hook', signing } }
        : {},
    }) as unknown as Trigger;

  async function build(candidates: Trigger[]) {
    triggerRepo = {
      createQueryBuilder: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(candidates),
      })),
      save: jest.fn(async (t: Trigger) => t),
      // **락 안 재읽기도 같은 행을 봐야 한다** — 비면 «그 사이 삭제됨» 으로 판정해 쓰기를
      // 건너뛴다. cron 이 방금 고른 행이니 존재하는 것이 맞다.
      findOne: jest.fn((options: { where?: { id?: string } }) =>
        Promise.resolve(
          candidates.find((t) => t.id === options?.where?.id) ?? null,
        ),
      ),
      update: jest.fn().mockResolvedValue(undefined),
    };
    secrets = { rotate: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        // 감사 로깅은 부수 효과 — 대상 동작의 단언을 흐리지 않도록 mock 한다.
        // 실제 기록 여부는 audit 전용 describe 가 따로 단언한다.
        { provide: AuditLogsService, useValue: { record: jest.fn() } },
        TriggersService,
        ChatChannelBinderService,
        TriggerResourceReleaserService,
        NotificationSigningSecretService,
        WebChatIdentitySecretService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: withTransactionMock(triggerRepo),
        },
        { provide: getRepositoryToken(Execution), useValue: {} },
        {
          provide: getRepositoryToken(Schedule),
          useValue: {
            findOne: jest.fn().mockResolvedValue(null),
            save: jest.fn(),
          },
        },
        { provide: getRepositoryToken(AuthConfig), useValue: {} },
        {
          provide: getRepositoryToken(Workflow),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          // 회원 ID 출처 소속 검사(REQ-WCIDENT-035) — 기본은 같은 워크스페이스의 조직 Cafe24 통합.
          provide: getRepositoryToken(Integration),
          useValue: { exists: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { has: jest.fn(() => false), get: jest.fn() },
        },
        {
          provide: ChannelListenerRegistry,
          useValue: {
            register: jest.fn(),
            unregister: jest.fn().mockResolvedValue(undefined),
            has: jest.fn(() => false),
            get: jest.fn(),
            size: jest.fn(() => 0),
            bulkRegister: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'http://localhost:3000') },
        },
        {
          provide: ScheduleRunnerService,
          useValue: { registerJob: jest.fn(), removeJob: jest.fn() },
        },
        {
          provide: SecretResolverService,
          useValue: {
            resolve: jest.fn(),
            store: jest.fn(),
            rotate: secrets.rotate,
            delete: jest.fn(),
            deleteByPrefix: jest.fn().mockResolvedValue(0),
            exists: jest.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
  }

  it('secretRef 보유 trigger → canonical ref 로 secrets.rotate + 평문 미기록 + v2 클리어', async () => {
    const trigger = baseTrigger({
      algorithm: 'sha256',
      secretRef: CANONICAL_REF,
    });
    await build([trigger]);

    const result = await service.promoteRotatedNotificationSecrets(
      new Date('2026-06-10T00:00:00Z').getTime(),
    );

    expect(result.promoted).toBe(1);
    // 네 번째 인자는 설정 잠금을 쥔 트랜잭션의 매니저다(풀 연결을 더 빌리지 않는다).
    expect(secrets.rotate).toHaveBeenCalledWith(
      CANONICAL_REF,
      'ws-1',
      'wsk_newsecret',
      expect.objectContaining({ query: expect.any(Function) }),
    );
    // 승격은 **락 안 재작성**이라 `m.update` → `repo.update` 로 위임돼 온다.
    const patch = triggerRepo.update.mock.calls[0][1] as {
      config: { notification: { signing: Record<string, unknown> } };
      notificationSecretV2: unknown;
      notificationRotatedAt: unknown;
    };
    const signing = patch.config.notification.signing;
    expect(signing.secretRef).toBe(CANONICAL_REF);
    expect(signing.secret).toBeUndefined(); // 평문을 config 에 남기지 않는다
    expect(patch.notificationSecretV2).toBeNull();
    expect(patch.notificationRotatedAt).toBeNull();
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  // NERV Task `CLE-T-XYR067`. 다른 워크스페이스 소유 행은 재시도해도 결과가 같다. 그 트리거 하나가
  // 매시 배치 전체를 멈추면 안 된다. 다른 실패는 위 testing-W-2 대로 던진다.
  it('rotate 가 워크스페이스 불일치로 거부되면 그 트리거만 건너뛰고 나머지를 승격한다', async () => {
    const poisoned = baseTrigger({
      algorithm: 'sha256',
      secretRef: CANONICAL_REF,
    });
    const healthy = {
      ...baseTrigger({
        algorithm: 'sha256',
        secretRef: 'secret://triggers/trig-2/notification-signing',
      }),
      id: 'trig-2',
    } as unknown as Trigger;
    await build([poisoned, healthy]);
    secrets.rotate.mockRejectedValueOnce(new SecretWorkspaceMismatchError());
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    // `mockRestore()` 는 호출 기록까지 지우므로 복원 전에 옮겨 둔다.
    let result: { promoted: number };
    let errorMessages: unknown[];
    try {
      result = await service.promoteRotatedNotificationSecrets(
        new Date('2026-06-10T00:00:00Z').getTime(),
      );
      errorMessages = errorSpy.mock.calls.map((call) => call[0]);
    } finally {
      errorSpy.mockRestore();
    }

    expect(result.promoted).toBe(1);
    expect(secrets.rotate).toHaveBeenCalledTimes(2);
    expect(triggerRepo.update).toHaveBeenCalledTimes(1);
    // 승격된 것은 둘째 트리거다. 첫째(거부)의 v2 컬럼은 그대로 남는다.
    expect(triggerRepo.update.mock.calls[0][0]).toEqual({ id: 'trig-2' });
    expect(errorMessages).toHaveLength(1);
    expect(errorMessages[0]).toContain('trig-1');
  });

  it('legacy 평문 secret 만 보유 trigger → canonical ref 신설 + 평문 키 제거', async () => {
    const trigger = baseTrigger({ algorithm: 'sha256', secret: 'old-plain' });
    await build([trigger]);

    await service.promoteRotatedNotificationSecrets(
      new Date('2026-06-10T00:00:00Z').getTime(),
    );

    // 네 번째 인자는 설정 잠금을 쥔 트랜잭션의 매니저다(풀 연결을 더 빌리지 않는다).
    expect(secrets.rotate).toHaveBeenCalledWith(
      CANONICAL_REF,
      'ws-1',
      'wsk_newsecret',
      expect.objectContaining({ query: expect.any(Function) }),
    );
    const patch = triggerRepo.update.mock.calls[0][1] as {
      config: { notification: { signing: Record<string, unknown> } };
    };
    const signing = patch.config.notification.signing;
    expect(signing.secretRef).toBe(CANONICAL_REF);
    expect(signing.secret).toBeUndefined();
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });

  it('notification config 부재 trigger → v2/rotatedAt 클리어 (W-2 fix)', async () => {
    // [SUMMARY W-2] 비정상 데이터(config 부재 + v2 컬럼 존재) — 매 cron skip 으로
    // 평문이 영구 잔류하지 않도록 v2/rotatedAt 를 클리어하고 경고 로그를 남긴다.
    const trigger = baseTrigger(undefined);
    await build([trigger]);

    const result = await service.promoteRotatedNotificationSecrets(
      new Date('2026-06-10T00:00:00Z').getTime(),
    );

    expect(result.promoted).toBe(0);
    expect(secrets.rotate).not.toHaveBeenCalled();
    // [testing-W-3] 클리어 쓰기가 한 번. **컬럼 한정**이라 `save` 가 아니고, patch 에
    // `config` 키가 아예 없어야 한다 — 있으면 같은 결함이 update 형태로 재발한다.
    expect(triggerRepo.update).toHaveBeenCalledTimes(1);
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: trigger.id },
      { notificationSecretV2: null, notificationRotatedAt: null },
    );
    expect(triggerRepo.save).not.toHaveBeenCalled();
  });
});

describe('TriggersService — 감사 로깅 (trigger.*)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let auditLogs: { record: jest.Mock };
  let secretStore: { rotate: jest.Mock };
  let binder: ChatChannelBinderService;

  const webhookTrigger = {
    id: 'trg-1',
    workspaceId: 'ws-1',
    type: 'webhook',
    name: 'W',
    config: {},
  } as unknown as Trigger;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: createBaseProviders({
        findOne: jest.fn().mockResolvedValue(webhookTrigger),
        update: jest.fn().mockResolvedValue(undefined),
        save: jest.fn(async (t: Trigger) => ({ ...webhookTrigger, ...t })),
        create: jest.fn((t: Partial<Trigger>) => t as Trigger),
        remove: jest.fn().mockResolvedValue(undefined),
        createQueryBuilder: jest.fn(),
      }),
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    // createBaseProviders 는 모듈 레벨이라 describe 스코프 mock 을 못 받는다 —
    // 주입된 인스턴스를 컨테이너에서 되찾아 단언 대상으로 삼는다.
    auditLogs = moduleRef.get(AuditLogsService) as unknown as {
      record: jest.Mock;
    };
    secretStore = moduleRef.get(SecretResolverService);
    binder = moduleRef.get(ChatChannelBinderService);
  });

  it('create 는 trigger.created 를 details.type 과 함께 남긴다', async () => {
    (triggerRepo.create as jest.Mock).mockReturnValue(webhookTrigger);
    (triggerRepo.save as jest.Mock).mockResolvedValue(webhookTrigger);

    await service.create(
      'ws-1',
      { workflowId: 'wf-1', type: 'webhook', name: 'W' } as never,
      'u-c',
    );

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        userId: 'u-c',
        action: 'trigger.created',
        resourceType: 'trigger',
        details: { type: 'webhook' },
      }),
    );
  });

  it('update 는 trigger.updated 를 남긴다', async () => {
    (triggerRepo.save as jest.Mock).mockResolvedValue(webhookTrigger);

    await service.update('trg-1', 'ws-1', { name: 'W2' } as never, 'u-u');

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-u',
        action: 'trigger.updated',
        resourceId: 'trg-1',
        details: { type: 'webhook' },
      }),
    );
  });

  /**
   * **회전/폐기 3종 — CRUD 와 같은 자리에서 전수로 본다.**
   *
   * 이 셋은 Editor+ 가 부를 수 있는 특권 작업이고 실행되면 기존 자격증명이 무효화되는데,
   * 2026-08-11 까지 `recordAudit` 호출이 **0건**이었다(실측). 계정 탈취 후의 조용한 시크릿
   * 교체를 `audit_log` 만으로 재구성할 수 없던 자리다.
   *
   * 액션명을 문자열로 **박아서** 단언한다 — `AUDIT_ACTIONS.X` 를 쓰면 상수를 잘못 바꿔도
   * 테스트가 함께 따라가 통과한다(자기 자신과 비교하는 셈).
   */
  it('rotateNotificationSecret 는 trigger.notification_secret_rotated 를 남긴다', async () => {
    (triggerRepo.findOne as jest.Mock).mockResolvedValue({
      ...webhookTrigger,
      config: { notification: { url: 'https://x.test/cb', events: [] } },
    });

    await service.rotateNotificationSecret('trg-1', 'ws-1', 'u-rot');

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        userId: 'u-rot',
        action: 'trigger.notification_secret_rotated',
        resourceType: 'trigger',
        resourceId: 'trg-1',
      }),
    );
  });

  it('revokePerTriggerToken 는 trigger.interaction_token_revoked 를 남긴다', async () => {
    (triggerRepo.findOne as jest.Mock).mockResolvedValue({
      ...webhookTrigger,
      config: { interaction: { tokenStrategy: 'per_trigger' } },
    });

    await service.revokePerTriggerToken('trg-1', 'ws-1', 'u-rev');

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-rev',
        // **`*_rotated` 가 아니다** — 이전 토큰이 즉시 무효화되므로 회전과 구분한다.
        action: 'trigger.interaction_token_revoked',
        resourceId: 'trg-1',
      }),
    );
  });

  /**
   * **실패하면 남기지 않는다.** 회전이 던졌는데 감사 row 만 남으면 "회전됐다" 는 거짓
   * 기록이 되고, 사고 조사에서 그 행을 근거로 잘못된 타임라인을 그린다.
   */
  it('rotateNotificationSecret 가 던지면 감사를 남기지 않는다', async () => {
    (triggerRepo.findOne as jest.Mock).mockResolvedValue({
      ...webhookTrigger,
      config: {}, // notification 미설정 → NOTIFICATION_NOT_CONFIGURED
    });

    await expect(
      service.rotateNotificationSecret('trg-1', 'ws-1', 'u-rot'),
    ).rejects.toBeDefined();

    expect(auditLogs.record).not.toHaveBeenCalled();
  });

  /**
   * **위 테스트만으로는 부족하다** — 거기서 던지는 것은 `save()` 앞의 *검증* 예외라,
   * `recordAudit` 를 검증 뒤·저장 앞으로 옮기는 뮤턴트가 그대로 GREEN 으로 산다
   * (`review/code/2026/08/11/12_37_14` testing 이 두 메서드 모두에서 생존을 실측). 그 뮤턴트가 곧
   * 원래 잡으려던 결함 — "상태는 안 바뀌었는데 감사에는 회전됐다고 남는다" — 이다.
   *
   * 그래서 실패 지점을 **`save()` 자체**로 옮겨 자매 둘을 같은 자리에서 고정한다.
   * `create`/`update` 가 이미 쓰는 패턴(아래 "저장이 실패하면 …")과 같은 형태다.
   *
   * **자매를 각각 자기 `it()` 로 세운다.** 처음엔 둘을 한 블록에 담았는데, 그러면 앞
   * 단언이 깨지는 순간 뒤 절반은 실행조차 안 된다 — 뮤테이션을 두 번 따로 돌려야 했던
   * 이유가 그것이고, "자매를 한 자리에 몰아 놓아 하나가 다른 하나를 가린다" 는 이 PR 이
   * 세 번 반복한 형태다. 진단하는 문장만 쓰고 구조는 그대로 두면 다음 사람이 이 파일을
   * 본떠 같은 함정을 재현한다 (`review/code/2026/08/11/12_56_06` maintainability WARNING ·
   * testing INFO).
   *
   * 회전 3종 중 `rotateBotToken` 은 6단계 mock 이 필요해 자기 describe 에 따로 있다.
   */
  it('rotateNotificationSecret — 저장이 실패하면 감사를 남기지 않는다', async () => {
    // 이 경로의 쓰기는 이제 **컬럼 한정 `update`** 다 — `save` 를 거부시키면 실패가 주입되지
    // 않아 테스트가 «아무 일도 안 일어났는데 통과» 한다(vacuous).
    (triggerRepo.update as jest.Mock).mockRejectedValue(new Error('db down'));
    (triggerRepo.findOne as jest.Mock).mockResolvedValue({
      ...webhookTrigger,
      // validation 을 통과해야 `save()` 까지 간다 — 여기서 걸리면 검증 예외를 보는
      // 위 테스트와 같아져 이 테스트의 존재 이유가 사라진다.
      config: { notification: { url: 'https://x.example/hook' } },
    });

    await expect(
      service.rotateNotificationSecret('trg-1', 'ws-1', 'u-rot'),
    ).rejects.toThrow('db down');

    expect(auditLogs.record).not.toHaveBeenCalled();
  });

  it('revokePerTriggerToken — 저장이 실패하면 감사를 남기지 않는다', async () => {
    // 이 경로의 쓰기는 이제 **락 안 재작성**이다 — `m.update` 가 바깥 `update` 로 위임되므로
    // 실패는 거기에 주입해야 한다.
    (triggerRepo.update as jest.Mock).mockRejectedValue(new Error('db down'));
    (triggerRepo.findOne as jest.Mock).mockResolvedValue({
      ...webhookTrigger,
      config: { interaction: { tokenStrategy: 'per_trigger' } },
    });

    await expect(
      service.revokePerTriggerToken('trg-1', 'ws-1', 'u-rev'),
    ).rejects.toThrow('db down');

    expect(auditLogs.record).not.toHaveBeenCalled();
  });

  it('create 는 트랜잭션 안의 시크릿 쓰기가 끝난 뒤, 채팅 채널 설정(외부 호출) 전에 기록한다 (순서 고정)', async () => {
    // 첫 알림 서명 시크릿은 INSERT 와 같은 트랜잭션에서 쓴다(NERV Task `CLE-T-EQDYC1`). 감사가 그보다 앞서면 롤백된
    // 생성이 감사에 남는다. 채팅 채널 설정은 실패할 수 있는 외부 호출이라 감사가 그 뒤로 밀리면 트리거는 생겼는데
    // 감사가 안 남는다(W6). 코드로만 맞춰 두면 리팩터링이 조용히 되돌려도 GREEN 이라 순서를 고정한다.
    const order: string[] = [];
    const created = {
      ...webhookTrigger,
      config: { notification: { url: 'https://x.example/hook' } },
    } as unknown as Trigger;
    (triggerRepo.create as jest.Mock).mockReturnValue(created);
    (triggerRepo.findOne as jest.Mock).mockResolvedValue(created);
    (triggerRepo.save as jest.Mock).mockImplementation(async () => {
      order.push('insert');
      return created;
    });
    auditLogs.record.mockImplementation(async () => {
      order.push('audit');
    });
    secretStore.rotate.mockImplementation(async () => {
      order.push('secret');
    });
    jest.spyOn(binder, 'setupChatChannel').mockImplementation(async () => {
      order.push('chat-channel-setup');
    });

    await service.create(
      'ws-1',
      {
        workflowId: 'wf-1',
        type: 'webhook',
        name: 'W',
        notification: { url: 'https://x.example/hook' },
        chatChannel: { provider: 'telegram' },
      } as never,
      'u-o',
    );

    expect(order).toEqual(['insert', 'secret', 'audit', 'chat-channel-setup']);
  });

  it('chatChannel 분기가 있어도 기록은 **한 번**이다 (W5 회귀)', async () => {
    // 분기별로 recordAudit 을 두던 시절엔 chat_channel 트리거가 감사 2행을 남겼다.
    const chatTrigger = {
      ...webhookTrigger,
      type: 'chat_channel',
      config: { chatChannel: { provider: 'slack' } },
    } as unknown as Trigger;
    (triggerRepo.create as jest.Mock).mockReturnValue(chatTrigger);
    (triggerRepo.save as jest.Mock).mockResolvedValue(chatTrigger);
    (triggerRepo.findOne as jest.Mock).mockResolvedValue(chatTrigger);

    await service
      .create(
        'ws-1',
        {
          workflowId: 'wf-1',
          type: 'chat_channel',
          name: 'C',
          // 채널은 top-level `chatChannel` 로만 붙인다(원시 `config` 는 400, NERV Task `CLE-T-EA7B5M`). telegram 은
          // 생성 본문에 서명 평문이 필요 없어 타입 필드 검사를 지난다.
          chatChannel: { provider: 'telegram' },
        } as never,
        'u-cc',
      )
      .catch(() => undefined); // 어댑터 미등록 시 setup 이 던져도 기록 횟수는 검증 대상

    const created = auditLogs.record.mock.calls.filter(
      (c: unknown[]) =>
        (c[0] as { action?: string }).action === 'trigger.created',
    );
    expect(created).toHaveLength(1);
  });

  it('update 는 schedule 역동기화(BullMQ) **전에** 기록한다 (C1 회귀)', async () => {
    // 4차 리뷰가 잡은 자리다. 같은 함수의 다른 두 외부 호출은 감사 뒤에 있었는데
    // syncScheduleActivation 만 앞에 남아, schedule 타입 + isActive 변경 경로에서만
    // 불변식이 깨져 있었다. registerJob 이 throw 하면 트리거는 커밋됐는데 감사가 유실된다.
    const order: string[] = [];
    const scheduleTrigger = {
      ...webhookTrigger,
      type: 'schedule',
    } as unknown as Trigger;
    (triggerRepo.findOne as jest.Mock).mockResolvedValue(scheduleTrigger);
    (triggerRepo.save as jest.Mock).mockImplementation(async () => {
      order.push('commit');
      return scheduleTrigger;
    });
    auditLogs.record.mockImplementation(async () => {
      order.push('audit');
    });
    const svc = service as unknown as {
      syncScheduleActivation: (t: unknown, a: boolean) => Promise<void>;
    };
    svc.syncScheduleActivation = async () => {
      order.push('bullmq');
    };

    await service.update('trg-1', 'ws-1', { isActive: false } as never, 'u-s');

    expect(order).toEqual(['commit', 'audit', 'bullmq']);
  });

  it('저장이 실패하면 감사를 남기지 않는다 (create/update)', async () => {
    // 자매 모듈 3개는 이 불변식을 갖고 있는데 여기만 없었다 — 하필 순서 버그(C1)가
    // 실제로 났던 파일이라 회귀 방지 가치가 크다.
    (triggerRepo.create as jest.Mock).mockReturnValue(webhookTrigger);
    (triggerRepo.save as jest.Mock).mockRejectedValue(new Error('db down'));

    await expect(
      service.create(
        'ws-1',
        { workflowId: 'wf-1', type: 'webhook', name: 'W' } as never,
        'u-f',
      ),
    ).rejects.toThrow('db down');
    expect(auditLogs.record).not.toHaveBeenCalled();

    await expect(
      service.update('trg-1', 'ws-1', { name: 'W2' } as never, 'u-f'),
    ).rejects.toThrow('db down');
    expect(auditLogs.record).not.toHaveBeenCalled();
  });

  it('remove 는 삭제 **전에** 읽은 type 을 남긴다', async () => {
    // TypeORM `remove` 는 엔티티의 id 를 지운다 — 삭제 후 읽으면 undefined 가 감사에 남는다.
    const entity: Record<string, unknown> = { ...webhookTrigger };
    triggerRepo.findOne.mockResolvedValue(entity as unknown as Trigger);
    (triggerRepo.remove as jest.Mock).mockImplementation(async () => {
      delete entity.id;
      delete entity.type;
    });

    await service.remove('trg-1', 'ws-1', 'u-9');

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        userId: 'u-9',
        action: 'trigger.deleted',
        resourceType: 'trigger',
        resourceId: 'trg-1',
        details: { type: 'webhook' },
      }),
    );
  });
});

/**
 * `endpoint_path` 전역 UNIQUE 충돌의 **문서한 형태**.
 *
 * `2-trigger-list.md §3` 은 *"409 `RESOURCE_CONFLICT` (세부 코드
 * `TRIGGER_ENDPOINT_PATH_CONFLICT`, `details.field='endpoint_path'`)"* 를 계약으로
 * 적어 뒀는데 **그 문자열이 저장소 어디에도 없었다** — 전역 필터의 `isUniqueViolation`
 * 분기가 `details` 없이 `RESOURCE_CONFLICT` 만 내고 있었다
 * (`review/consistency/2026/09/06/14_26_32` Critical 1).
 */
describe('TriggersService — endpoint_path UNIQUE 충돌 계약', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;

  const webhookTrigger = {
    id: 'trg-1',
    workspaceId: 'ws-1',
    type: 'webhook',
    name: 'W',
    config: {},
  } as unknown as Trigger;

  /**
   * **두 wrap 표면을 각각 만든다** — TypeORM 은 호출 경로(raw / `insert` / `save`)에 따라
   * `err.code` 로 올리기도 하고 `err.driverError.code` 로 올리기도 한다. 첫 판의 술어는
   * `driverError` 만 봤고, fixture 도 그 표면만 만들어서 **반쪽인 것이 관측되지 않았다**
   * (`review/code/2026/09/06/14_59_48` W1).
   *
   * 그 fixture 를 여기서 다시 짜면 `pg-error.spec.ts` 와 두 벌이 된다 — 이 PR 이
   * 프로덕션에서 막은 중복이 테스트에 재발한다 (`review/code/2026/09/06/15_52_58` W3).
   * 공유 모듈을 쓴다.
   */
  const uniqueViolation = makePgUniqueViolation;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: createBaseProviders({
        findOne: jest.fn().mockResolvedValue(webhookTrigger),
        update: jest.fn().mockResolvedValue(undefined),
        save: jest.fn(),
        create: jest.fn((t: Partial<Trigger>) => t as Trigger),
        remove: jest.fn().mockResolvedValue(undefined),
        createQueryBuilder: jest.fn(),
      }),
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
  });

  /**
   * **wire 에 실제로 도달하는 자리를 문는다.** `GlobalExceptionFilter` 는 봉투에
   * `code`·`message`·`requestId`·`details` 만 복사한다 — 세부 코드를 top-level
   * `subCode` 로 실으면 클라이언트에 **닿지 않는다**. 그래서 `details` 안에 둔다.
   */
  /**
   * **이름 축**: 전역 UNIQUE 인덱스(V132)와 예약 트리거의 라벨(V133)은 같은 응답이어야 한다. 다른 워크스페이스의 경로와
   * 겹치면 BEFORE 트리거라 **라벨 쪽이 먼저** 걸린다 — 서비스가 인덱스 이름만 알면 그 흔한 경우가 500 으로 나간다
   * (`spec/1-data-model.md` §2.8.1).
   */
  const CONFLICT_NAMES = [
    'idx_trigger_endpoint_path',
    'webhook_endpoint_reservation_owner',
  ] as const;

  it.each(
    (['update', 'create'] as const).flatMap((method) =>
      (['driverError', 'top'] as const).flatMap((surface) =>
        CONFLICT_NAMES.map((name) => [method, surface, name] as const),
      ),
    ),
  )(
    '%s (%s 표면 · %s) — 409 + RESOURCE_CONFLICT + details 두 키',
    async (method, surface, name) => {
      // **표면 축을 여기에도 건다.** 술어 테스트만 두 표면을 태우고 통합 경로는
      // `driverError` 하나였다 — 서비스가 술어를 안 거치고 자기 판정으로 돌아가도
      // 통합 테스트가 안 보는 상태였다 (`review/code/2026/09/06/15_30_59` INFO#11).
      const call =
        method === 'update'
          ? () =>
              service.update(
                'trg-1',
                'ws-1',
                { endpointPath: 'p' } as never,
                'u-1',
              )
          : () =>
              service.create(
                'ws-1',
                {
                  workflowId: 'wf-1',
                  type: 'webhook',
                  name: 'W',
                  endpointPath: 'p',
                } as never,
                'u-1',
              );
      (triggerRepo.save as jest.Mock).mockRejectedValue(
        uniqueViolation(name, surface),
      );

      const rejected = call();
      await expect(rejected).rejects.toBeInstanceOf(ConflictException);
      await expect(rejected).rejects.toMatchObject({
        response: {
          code: 'RESOURCE_CONFLICT',
          details: {
            field: 'endpoint_path',
            code: 'TRIGGER_ENDPOINT_PATH_CONFLICT',
          },
        },
      });
      // 충돌 상대가 다른 워크스페이스의 트리거일 수 있다 — 메시지가 «같은 워크스페이스» 를
      // 말하면 거짓이다(유일성이 전역이 된 뒤, V132).
      const err = (await rejected.catch(
        (err_: unknown) => err_,
      )) as ConflictException;
      expect(JSON.stringify(err.getResponse())).not.toContain('워크스페이스');
    },
  );

  /**
   * **두 이름의 응답이 한 글자도 다르지 않다.** 예약만 남은 경로(지웠거나 바꾼 경로)와 지금 쓰는 경로를 응답으로 가르면
   * 그 경로가 한때 쓰였다는 사실이 새어 나간다(`spec/1-data-model.md` Rationale «지운 · 바꾼 웹훅 경로의 영구 예약»).
   * 메시지도 두 경우 모두에 참이어야 한다 — «이미 쓰고 있다» 는 예약만 남은 경로에는 거짓이다.
   */
  it('두 이름의 409 응답이 같고, 메시지는 «지금 쓰고 있다» 를 말하지 않는다', async () => {
    const responses: unknown[] = [];
    for (const name of CONFLICT_NAMES) {
      (triggerRepo.save as jest.Mock).mockRejectedValueOnce(
        uniqueViolation(name),
      );
      const err = (await service
        .update('trg-1', 'ws-1', { endpointPath: 'p' } as never, 'u-1')
        .catch((err_: unknown) => err_)) as ConflictException;
      expect(err).toBeInstanceOf(ConflictException);
      responses.push(err.getResponse());
    }
    expect(responses[1]).toEqual(responses[0]);
    expect(JSON.stringify(responses[0])).not.toMatch(/쓰고 있/);
  });

  /**
   * 부정 케이스 두 경로의 호출부. `update`/`create` 를 대칭으로 태우려고 뽑았다
   * (`review/code/2026/09/06/15_52_58` INFO#8).
   */
  const callFor = (method: 'update' | 'create') =>
    method === 'update'
      ? () => service.update('trg-1', 'ws-1', { name: 'W2' } as never, 'u-1')
      : () =>
          service.create(
            'ws-1',
            { workflowId: 'wf-1', type: 'webhook', name: 'W' } as never,
            'u-1',
          );

  /**
   * **반대 방향 대조군.** 이게 없으면 술어가 `23505` 만 보는 쪽으로 넓어져도 통과해,
   * 이 테이블의 **다른** UNIQUE 위반까지 `endpoint_path` 충돌로 오보한다.
   *
   * 두 경로를 대칭으로 문는다 — 종전엔 `update` 에만 있었다. 지금은 헬퍼를 공유하니
   * 위험이 낮지만, 한쪽이 자기 판정으로 갈라져도 관측되지 않는 상태였다.
   */
  it.each([['update'], ['create']] as const)(
    '%s — 다른 UNIQUE 인덱스 위반은 가로채지 않고 그대로 흘려보낸다',
    async (method) => {
      const other = uniqueViolation('idx_trigger_workspace_name');
      (triggerRepo.save as jest.Mock).mockRejectedValue(other);

      await expect(callFor(method)()).rejects.toBe(other);
    },
  );

  it.each([['update'], ['create']] as const)(
    '%s — unique 위반이 아닌 오류도 그대로 흘려보낸다',
    async (method) => {
      const boom = new Error('db down');
      (triggerRepo.save as jest.Mock).mockRejectedValue(boom);

      await expect(callFor(method)()).rejects.toBe(boom);
    },
  );

  it.each([['driverError'], ['top']] as const)(
    '[술어] %s 표면에서도 인덱스명으로 가른다',
    (surface) => {
      for (const name of CONFLICT_NAMES) {
        expect(
          isEndpointPathUniqueViolation(uniqueViolation(name, surface)),
        ).toBe(true);
      }
      expect(
        isEndpointPathUniqueViolation(
          uniqueViolation('some_other_index', surface),
        ),
      ).toBe(false);
      // V132 가 지운 옛 워크스페이스 단위 인덱스 이름은 더 이상 좁히지 않는다 — 그 이름이 다시
      // 나타난다면 다른 인덱스이고, 전역 `RESOURCE_CONFLICT` 로 흘려보내는 쪽이 안전하다.
      expect(
        isEndpointPathUniqueViolation(
          uniqueViolation('idx_trigger_workspace_endpoint', surface),
        ),
      ).toBe(false);
    },
  );

  it('[술어] unique 위반이 아니면 false', () => {
    expect(isEndpointPathUniqueViolation(new Error('nope'))).toBe(false);
    expect(isEndpointPathUniqueViolation(null)).toBe(false);
  });
});

/**
 * `chatChannel` 이 실린 PATCH 는 **사용자가 보낸 비밀을 쓰지 않는다** — D-1·D-2·D-3.
 * SoT: Chat Channel §5.4.1 · §5.4.1.1 · R-CC-21 (planner PR #1311 · #1313).
 *
 * **이 suite 의 존재 이유는 "쓰기 3개 중 2개만 막는다" 는 비대칭을 고정하는 것이다.**
 * `setupChatChannel` 안의 secret 쓰기는 셋이고 PATCH 에서의 처분이 서로 다르다:
 *
 * | 쓰기 | 자원 | PATCH |
 * |---|---|---|
 * | bot token rotate | 사용자 입력 | **안 쓴다** |
 * | provider-issued signing (slack/discord) | 사용자 입력 | **안 쓴다** |
 * | server-issued signing (telegram) | adapter 가 provider 와 합의해 발급 | **무조건 쓴다** |
 *
 * 세 번째를 함께 막으면 DB 는 옛 `secret_token`, Telegram 은 새 값으로 서명하게 되어
 * **그 트리거의 인입 웹훅이 전부 401** 이 된다. 그래서 telegram 케이스는 rotate 가
 * 호출됐다는 것을 **적극적으로** 단언한다 — 빠뜨리면 조용히 깨지는 자리다.
 */
describe('TriggersService — chatChannel PATCH 는 사용자 비밀을 쓰지 않는다 (R-CC-21)', () => {
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let secrets: jest.Mocked<SecretResolverService>;
  let mockAdapter: { setupChannel: jest.Mock };

  const BOT_TOKEN_REF = 'secret://triggers/trig-p/bot-token';
  const SIGNING_REF = 'secret://triggers/trig-p/inbound-signing';

  /** 이미 setup 이 끝난 트리거 — PATCH 는 이 상태 위에서만 정당하다 (§5.4.1 표 1행: 생성 POST 한정). */
  const existing = (provider: string) =>
    ({
      id: 'trig-p',
      workspaceId: 'ws-1',
      type: 'webhook',
      endpointPath: 'hook-p',
      config: {
        chatChannel: {
          provider,
          botTokenRef: BOT_TOKEN_REF,
          inboundSigningRef: SIGNING_REF,
        },
      },
      chatChannelHealth: 'healthy',
      chatChannelLastError: null,
    }) as unknown as Trigger;

  const setup = async (issuedInboundSigning?: string) => {
    mockAdapter = {
      setupChannel: jest.fn().mockResolvedValue({
        configUpdates: { botIdentity: { botId: 111, username: 'bot' } },
        ...(issuedInboundSigning ? { issuedInboundSigning } : {}),
      }),
    };
    const baseProviders = createBaseProviders({
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
      save: jest.fn((t: Trigger) => Promise.resolve(t)),
      create: jest.fn((t: unknown) => t),
      createQueryBuilder: jest.fn(),
    });
    overrideProvider(baseProviders, ChannelAdapterRegistry, {
      has: jest.fn().mockReturnValue(true),
      get: jest.fn().mockReturnValue(mockAdapter),
    });
    overrideProvider(baseProviders, SecretResolverService, {
      resolve: jest.fn(),
      store: jest.fn(),
      rotate: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn(),
      deleteByPrefix: jest.fn().mockResolvedValue(0),
      exists: jest.fn().mockResolvedValue(true),
    });
    const moduleRef = await Test.createTestingModule({
      providers: baseProviders,
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    secrets = moduleRef.get(SecretResolverService);
  };

  /** `ChatChannelCard` 가 실제로 보내는 바디 — 비밀 필드가 하나도 없다. */
  const cardBody = (provider: string) => ({
    provider,
    uiMapping: { formMode: 'multi_step', visualNode: 'auto' },
    rateLimitPerMinute: 30,
    languageLocale: 'ko',
  });

  // ── D-2: 사용자 입력 두 축은 안 쓴다 ────────────────────────────────────
  it('telegram — 카드 편집 PATCH 가 bot token 을 rotate 하지 않는다', async () => {
    await setup('issued-new-xyz');
    triggerRepo.findOne.mockResolvedValue(existing('telegram'));

    await service.update(
      'trig-p',
      'ws-1',
      { chatChannel: cardBody('telegram') } as never,
      'u-1',
    );

    const refs = secrets.rotate.mock.calls.map((c) => c[0]);
    expect(refs).not.toContain(BOT_TOKEN_REF);
  });

  it('slack — 카드 편집 PATCH 가 두 비밀 중 어느 것도 쓰지 않는다', async () => {
    await setup(); // slack adapter 는 issuedInboundSigning 을 비운다
    triggerRepo.findOne.mockResolvedValue(existing('slack'));

    await service.update(
      'trig-p',
      'ws-1',
      { chatChannel: cardBody('slack') } as never,
      'u-1',
    );

    expect(secrets.rotate).not.toHaveBeenCalled();
  });

  // ── carve-out: telegram server-issued 는 **무조건 쓴다** ─────────────────
  it('telegram — server-issued 서명은 PATCH 에서도 재저장된다 (건너뛰면 인입 401)', async () => {
    await setup('issued-new-xyz');
    triggerRepo.findOne.mockResolvedValue(existing('telegram'));

    await service.update(
      'trig-p',
      'ws-1',
      { chatChannel: cardBody('telegram') } as never,
      'u-1',
    );

    expect(secrets.rotate).toHaveBeenCalledWith(
      SIGNING_REF,
      'ws-1',
      'issued-new-xyz',
    );
  });

  // ── D-1: 값 필드는 서비스 층에서도 거부한다 (전역 파이프와 이중 방어) ────
  it('botToken 이 실리면 400 — DTO 뿐 아니라 서비스도 막는다', async () => {
    await setup('x');
    triggerRepo.findOne.mockResolvedValue(existing('telegram'));

    await expect(
      service.update(
        'trig-p',
        'ws-1',
        {
          chatChannel: { ...cardBody('telegram'), botToken: '111:New' },
        } as never,
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'VALIDATION_ERROR', details: { field: 'botToken' } },
    });
  });

  /**
   * 차단 5필드 × (payload, provider) 목록이다. 아래 `[A]` fixture 단언과 `[A][등가성]` `it.each` 가 함께 쓴다.
   *
   * 필드 집합의 기준은 `CHAT_CHANNEL_BLOCKED_FIELDS` 다. 아래 `toEqual` 단언이 그 배열과
   * 이 fixture 가 같은 집합인지 고정한다.
   */
  const BLOCKED_FIELD_CASES = [
    ['botToken', { botToken: '111:New' }, 'telegram'],
    [
      'inboundSigningPlaintext',
      { inboundSigningPlaintext: 'a'.repeat(32) },
      'slack',
    ],
    ['botTokenRef', { botTokenRef: 'secret://x' }, 'telegram'],
    ['inboundSigningRef', { inboundSigningRef: 'secret://y' }, 'telegram'],
    ['inboundSigning', { inboundSigning: 'z'.repeat(40) }, 'slack'],
  ] as const;

  /**
   * **fixture 가 차단 필드 집합 전체를 덮는지 고정한다.**
   *
   * 위 배열은 손으로 적은 것이라 `CHAT_CHANNEL_BLOCKED_FIELDS` 에 6번째 필드가 추가되면
   * 조용히 한 필드를 안 보게 된다 — 그때 이 단언이 RED 가 된다. **중복을 지우는 것만으로는
   * 그 갈래가 닫히지 않는다**(한 배열이 되었을 뿐 여전히 손으로 적은 목록이다).
   */
  it('[A] fixture 가 차단 5필드 전체를 덮는다', () => {
    expect(BLOCKED_FIELD_CASES.map(([f]) => f).sort()).toEqual(
      [...CHAT_CHANNEL_BLOCKED_FIELDS].sort(),
    );
  });

  /**
   * **[A] 서비스 가드의 `details` 는 `field` 와 `code` 를 함께 싣는다.**
   *
   * 에러 응답 규약(CLE-API-ERROR §2.5)은 «`details` 항목이 `field` 를 실으면 `code` 도 싣는다» 고
   * 정한다. `message` 는 사람이 읽을 짧은 설명이라 사유를 기계가 읽을 자리는 `code` 다.
   * `toEqual` 로 `details` 객체 전체를 고정한다. `toMatchObject` 는 `code` 가 빠져도 통과한다.
   *
   * 세 거부 사유(내부 필드 금지 / PATCH 불변 / 최초 설정 한정)는 모두 `INVALID_FIELD` 라
   * 소비자가 이 코드만으로는 사유를 가르지 못한다. 사유별 세부 코드는 이 테스트가 정하지 않는다.
   *
   * **[등가성] 서비스 층의 `message` 는 공유 상수와 같다.** 파이프 층은
   * `trigger-dto-validation.spec.ts` 의 «차단 5필드의 message 는 공유 상수에서 온다» 가 본다.
   * 두 층이 같은 상수를 보므로 한쪽만 고치면 그쪽 단언이 RED 가 된다.
   *
   * `details` 와 `message` 는 같은 거부 응답에서 나오므로 한 `it.each` 에서 함께 본다. 따로 두면
   * 같은 `update()` 를 필드마다 두 번 부른다(CLE-T-AJKC48 (d)).
   */
  it.each(BLOCKED_FIELD_CASES)(
    '[A][등가성] %s — 서비스 가드가 details 를 { field, code } 로, message 를 공유 상수로 낸다',
    async (field, payload, provider) => {
      await setup('x');
      triggerRepo.findOne.mockResolvedValue(existing(provider));

      let thrown: unknown = null;
      try {
        await service.update(
          'trig-p',
          'ws-1',
          { chatChannel: { ...cardBody(provider), ...payload } } as never,
          'u-1',
        );
      } catch (err) {
        thrown = (err as BadRequestException).getResponse();
      }
      expect(thrown).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect((thrown as { details?: unknown }).details).toEqual({
        field,
        code: 'INVALID_FIELD',
      });
      expect((thrown as { message?: string }).message).toBe(
        CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES[field],
      );
    },
  );

  it('inboundSigningPlaintext 가 실리면 400 — slack 도 예외가 아니다', async () => {
    await setup();
    triggerRepo.findOne.mockResolvedValue(existing('slack'));

    await expect(
      service.update(
        'trig-p',
        'ws-1',
        {
          chatChannel: {
            ...cardBody('slack'),
            inboundSigningPlaintext: 'a'.repeat(32),
          },
        } as never,
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VALIDATION_ERROR',
        details: { field: 'inboundSigningPlaintext' },
      },
    });
  });

  it('slack/discord 의 plaintext **부재**는 더 이상 400 이 아니다 (생성 전용 요구였다)', async () => {
    await setup();
    triggerRepo.findOne.mockResolvedValue(existing('discord'));

    await expect(
      service.update(
        'trig-p',
        'ws-1',
        { chatChannel: cardBody('discord') } as never,
        'u-1',
      ),
    ).resolves.toBeDefined();
  });

  // ── D-3: ref 는 보존이 아니라 재유도로 살아남는다 ────────────────────────
  it('config 를 통째로 교체해도 botTokenRef 가 재유도돼 살아남는다', async () => {
    await setup('issued-new-xyz');
    triggerRepo.findOne.mockResolvedValue(existing('telegram'));

    await service.update(
      'trig-p',
      'ws-1',
      { chatChannel: cardBody('telegram') } as never,
      'u-1',
    );

    const merged = triggerRepo.update.mock.calls
      .map(
        ([, patch]) =>
          patch as { config?: { chatChannel?: Record<string, unknown> } },
      )
      .find((p) => p.config?.chatChannel);
    expect(merged?.config?.chatChannel?.botTokenRef).toBe(BOT_TOKEN_REF);
  });

  // ── 회귀: 실패가 보이는 형태에서 조용한 형태로 바뀌면 안 된다 ────────────
  it('setup 안 된 트리거에 PATCH 로 chatChannel 을 처음 붙이면 400 (조용한 degraded 금지)', async () => {
    await setup('x');
    triggerRepo.findOne.mockResolvedValue({
      id: 'trig-p',
      workspaceId: 'ws-1',
      type: 'webhook',
      endpointPath: 'hook-p',
      config: {},
      chatChannelHealth: 'unknown',
      chatChannelLastError: null,
    } as unknown as Trigger);

    await expect(
      service.update(
        'trig-p',
        'ws-1',
        { chatChannel: cardBody('telegram') } as never,
        'u-1',
      ),
      // `details.field` 까지 박는다. `code` 만 보면 **인접 가드가 같은 입력을 다른 이유로
      // 거부해도 GREEN** 이라 이 분기를 실제로 밟았는지 알 수 없다 — 이 저장소가 반복 겪은
      // vacuous 형태다 (`/ai-review` `review/code/2026/09/11/00_21_55` requirement W).
    ).rejects.toMatchObject({
      response: {
        code: 'VALIDATION_ERROR',
        details: { field: 'chatChannel', code: 'INVALID_FIELD' },
      },
    });
    expect(secrets.rotate).not.toHaveBeenCalled();
  });

  // ── CRITICAL 회귀: 두 ref 가 **대칭으로** 살아남아야 한다 ────────────────
  //
  // D-3 테스트를 `botTokenRef` 하나만 걸었더니 **자매 ref 를 잃는 결함**을 못 잡았다.
  // `botTokenRef` 는 `chatChannelSecretRef(trigger.id, 'botTokenRef')` 로 매번 재유도돼 무조건 실리는 반면,
  // `inboundSigningRef` 는 *"이번 호출에서 값을 새로 썼을 때만"* 실리게 짜여 있었다 —
  // D-2 가 그 쓰기를 게이팅하자 slack/discord PATCH 에서 그 조건이 **구조적으로 항상 거짓**이
  // 되어 ref 가 config 에서 통째로 사라졌다. 그리고 `ChatChannelInboundAuthenticator` 는
  // 세 provider 모두 `if (!config.inboundSigningRef) return;` 으로 **검증을 건너뛴다** —
  // 즉 카드 편집 PATCH 한 번으로 그 트리거의 인입 웹훅이 **서명 없이 통과**하게 된다.
  // (`/ai-review` `review/code/2026/09/10/23_21_57` — security·requirement·side_effect 3인 독립 발견)
  const persistedChannel = () =>
    triggerRepo.update.mock.calls
      .map(
        ([, patch]) =>
          patch as { config?: { chatChannel?: Record<string, unknown> } },
      )
      .filter((p) => p.config?.chatChannel)
      .pop()?.config?.chatChannel;

  it.each(['slack', 'discord'])(
    '%s — 카드 편집 PATCH 후에도 inboundSigningRef 가 살아남는다 (fail-open 회귀)',
    async (provider) => {
      await setup(); // provider-issued 축 — issuedInboundSigning 없음
      triggerRepo.findOne.mockResolvedValue(existing(provider));

      await service.update(
        'trig-p',
        'ws-1',
        { chatChannel: cardBody(provider) } as never,
        'u-1',
      );

      expect(persistedChannel()?.inboundSigningRef).toBe(SIGNING_REF);
    },
  );

  it('telegram — server-issued 재발급 경로에서도 ref 가 실린다', async () => {
    await setup('issued-new-xyz');
    triggerRepo.findOne.mockResolvedValue(existing('telegram'));

    await service.update(
      'trig-p',
      'ws-1',
      { chatChannel: cardBody('telegram') } as never,
      'u-1',
    );

    expect(persistedChannel()?.inboundSigningRef).toBe(SIGNING_REF);
  });

  it('setupChannel 이 실패해도(degraded) inboundSigningRef 를 잃지 않는다', async () => {
    await setup();
    mockAdapter.setupChannel.mockRejectedValue(new Error('provider down'));
    triggerRepo.findOne.mockResolvedValue(existing('slack'));

    await service.update(
      'trig-p',
      'ws-1',
      { chatChannel: cardBody('slack') } as never,
      'u-1',
    );

    expect(persistedChannel()?.inboundSigningRef).toBe(SIGNING_REF);
    expect(persistedChannel()?.botTokenRef).toBe(BOT_TOKEN_REF);
  });

  // ── WARNING: `@IsEmpty()` 가 통과시키는 null/'' 를 서비스가 잡는가 ───────
  //
  // `@IsEmpty()` 는 `null`·`''` 를 **통과**시킨다. 그래서 그 두 값에 대한 실제 방어선은
  // 서비스의 `assertPatchCarriesNoSecrets`(`typeof x !== 'undefined'`)다. 종전 테스트는
  // 비어있지 않은 값만 넣어 **그 방어선 자체를 한 번도 안 밟았다**.
  //
  // **두 필드 × 두 값 네 조합을 전부 건다.** 한쪽 필드에만 `null` 을 걸었더니
  // *"자매 필드 검사만 `if (carried.x)` 같은 falsy 체크로 바뀌어도 두 spec 이 GREEN"* 이라는
  // 지적을 받았다 — 이 세션이 반복한 **"축은 대칭인데 한쪽만 고정"** 의 또 다른 사례다
  // (`/ai-review` `review/code/2026/09/10/23_55_23` W5).
  it.each([
    ['botToken', 'telegram', 'null', null],
    ['botToken', 'telegram', '빈 문자열', ''],
    ['inboundSigningPlaintext', 'slack', 'null', null],
    ['inboundSigningPlaintext', 'slack', '빈 문자열', ''],
    // 기존 **내부 3필드**도 같은 `typeof !== 'undefined'` 형태인데 `null`/`''` 케이스가
    // 없었다. 세 가드를 전부 falsy 체크로 완화한 뮤턴트에 **207개가 그대로 GREEN** 이었다
    // (실측, `/ai-review` `review/code/2026/09/11/01_27_26` testing W). 신규 2필드만 채우고
    // 자매 3필드를 안 본 것이라 — 이 세션이 반복한 **"축은 대칭인데 한쪽만"** 의 또 한 번이다.
    ['botTokenRef', 'telegram', 'null', null],
    ['botTokenRef', 'telegram', '빈 문자열', ''],
    ['inboundSigningRef', 'telegram', 'null', null],
    ['inboundSigningRef', 'telegram', '빈 문자열', ''],
    ['inboundSigning', 'telegram', 'null', null],
    ['inboundSigning', 'telegram', '빈 문자열', ''],
  ])(
    '%s: %s 인 경우도 서비스가 400 으로 잡는다 (%s)',
    async (field, provider, _label, value) => {
      await setup('x');
      triggerRepo.findOne.mockResolvedValue(existing(provider as string));

      await expect(
        service.update(
          'trig-p',
          'ws-1',
          {
            chatChannel: {
              ...cardBody(provider as string),
              [field as string]: value,
            },
          } as never,
          'u-1',
        ),
      ).rejects.toMatchObject({
        response: { code: 'VALIDATION_ERROR', details: { field } },
      });
    },
  );

  // ── WARNING: provider 전환은 PATCH 로 못 한다 ────────────────────────────
  //
  // 전환을 허용하면 telegram 용으로 재유도된 `botTokenRef` 를 slack adapter 에 그대로
  // 넘기게 된다 — 그 ref 뒤의 평문은 telegram 토큰이다. `2-trigger-list.md` R-12 도
  // *"변경하려면 트리거 삭제·재생성"* 이라 적는다.
  it('PATCH 로 provider 를 바꾸면 400 (다른 provider 의 토큰을 넘기게 된다)', async () => {
    await setup('x');
    triggerRepo.findOne.mockResolvedValue(existing('telegram'));

    await expect(
      service.update(
        'trig-p',
        'ws-1',
        { chatChannel: cardBody('slack') } as never,
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VALIDATION_ERROR',
        details: { field: 'provider', code: 'INVALID_FIELD' },
      },
    });
  });
});

/**
 * **락 안 재읽기가 «동시 요청이 방금 커밋한 값» 을 본다.**
 *
 * 이 suite 가 없으면 이 PR 의 핵심 수정이 **어떤 테스트로도 보호되지 않는다.** 실측:
 * 보존 게이트의 «재읽은 행» 항을 통째로 지워도 `src/modules/triggers` 279건이 전부
 * GREEN 이었고, `rotateBotToken` 의 머지 콜백을 스냅샷으로 되돌려도 마찬가지였다
 * (`/ai-review` `review/code/2026/09/14/18_17_44` testing CRITICAL#2·#3).
 *
 * 원인은 기존 mock 이 전부 `findOne.mockResolvedValue(...)` 라 **최초 읽기와 락 안 재읽기가
 * 늘 같은 값**이었다는 것이다. 두 읽기가 같으면 «다시 읽는다» 는 동작은 관측될 수 없다.
 *
 * ## 재읽기가 **두 번** 일어난다 — 그래서 순서를 나눈다
 *
 * `chatChannel` 을 실은 PATCH 는 락 안 재읽기를 두 번 한다: ① `update()` 의 창 1,
 * ② `setupChatChannel` 의 쓰기. 두 호출에 **같은 값**을 주면 어느 항이 일하는지 갈리지
 * 않는다 — 한쪽만 지우는 뮤턴트가 살아남는다(실측으로 확인했다). 그래서 `freshFindOne` 에
 * **호출 순서열**을 주고, 테스트마다 다른 자리에 «동시 확립» 을 놓는다.
 *
 * | 테스트 | 재읽기 ① | 재읽기 ② | 죽이는 뮤턴트 |
 * |---|---|---|---|
 * | binder 재읽기 (성공) | ref 없음 | **ref 있음** | `buildChannel` 의 `survivesWithFresh` 항 제거 |
 * | binder 재읽기 (degraded) | ref 없음 | **ref 있음** | 위와 같은 항 (실패 경로도 같은 함수를 쓴다) |
 * | 창 1 게이트 | **ref 있음** | ref 없음 | `previousInboundSigningRef` 를 락 밖 스냅샷으로 되돌리기 |
 * | `chatChannel` 없는 PATCH | ref 있음 | — | 창 1 의 `fresh?.config` → `trigger.config` |
 * | `rotateBotToken` | ref 있음 | — | 머지 콜백을 `trigger.config` 스냅샷으로 되돌리기 |
 */
describe('TriggersService — 락 안 재읽기가 동시 확립분을 본다 (lost update)', () => {
  const BOT_TOKEN_REF = 'secret://triggers/trig-l/bot-token';
  const SIGNING_REF = 'secret://triggers/trig-l/inbound-signing';

  const row = (
    config: Record<string, unknown>,
    columns: Record<string, unknown> = {},
  ) =>
    ({
      id: 'trig-l',
      workspaceId: 'ws-1',
      type: 'webhook',
      endpointPath: 'hook-l',
      config,
      chatChannelHealth: 'healthy',
      chatChannelLastError: null,
      ...columns,
    }) as unknown as Trigger;

  /**
   * ref 가 **없는** 상태 — 요청 시작 시점에 읽히는 값이다.
   *
   * `untouchedByThisRequest` 를 **여기에 넣지 않는 것이 핵심**이다. 두 상태가 같은 키를
   * 가지면 «스냅샷으로 병합» 뮤턴트가 살아남는다 — 실제로 한 번 살려 보냈다: 처음엔 이
   * 키를 양쪽에 뒀고 `rotateBotToken` 뮤턴트가 그대로 GREEN 이었다. 대조군은 **두 상태가
   * 다르게 판정하는 값**이어야 한다.
   */
  const withoutRef = () =>
    row({ chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF } });

  /**
   * 동시 요청이 ref 를 **방금 확립하고**, 손대지 않은 키와 **컬럼**까지 함께 커밋한 상태.
   *
   * `chatChannelHealth` 를 `withoutRef` 와 다르게 두는 것이 핵심이다 — 창 1 이 pre-lock
   * 스냅샷을 기준으로 저장하면 이 컬럼이 `healthy` 로 되돌아간다. (지금 창 1 은 이 요청이
   * 바꾸는 필드만 저장해 이 컬럼을 아예 싣지 않는다 — «저장 대상은 이 요청이 바꾸는 필드뿐».)
   */
  const withRef = () =>
    row(
      {
        chatChannel: {
          provider: 'slack',
          botTokenRef: BOT_TOKEN_REF,
          inboundSigningRef: SIGNING_REF,
        },
        untouchedByThisRequest: 'kept',
      },
      { chatChannelHealth: 'degraded', chatChannelLastError: 'provider down' },
    );

  const cardBody = {
    provider: 'slack',
    uiMapping: { formMode: 'multi_step', visualNode: 'auto' },
    rateLimitPerMinute: 30,
  };

  /**
   * @param freshSequence 락 안 재읽기가 **호출 순서대로** 돌려줄 행. 모자라면 마지막 값을
   *   반복한다 — 재읽기가 한 번뿐인 경로(`rotateBotToken`)도 같은 헬퍼로 쓰기 위해서다.
   */
  async function makeService(
    freshSequence: Array<() => Trigger>,
    opts: { setupChannelRejects?: boolean; removeRejects?: boolean } = {},
  ) {
    // **한 배열에 모은다** — «락을 잡았는가» 와 «삭제했는가» 를 따로 담으면 그 둘의
    // **순서**를 단언할 수 없다. 순서가 이 배선의 보증이고, 뒤집는 뮤턴트를 잡는 유일한 고리다
    // (`/ai-review` `review/code/2026/09/14/20_49_15` testing WARNING#3).
    //
    // provider teardown · 비밀 쓰기 · 비밀 삭제도 같은 배열에 넣는다 — «외부 해제 → 행 삭제 →
    // 비밀» 과 «teardown → 비밀» 이 자원 정리의 보증이다(spec 트리거 목록 §3·§4.3).
    const events: string[] = [];
    const adapter = {
      setupChannel: opts.setupChannelRejects
        ? jest.fn().mockRejectedValue(new Error('provider down'))
        : jest.fn().mockResolvedValue({ configUpdates: {} }),
      teardownChannel: jest.fn(() => {
        events.push('teardown');
        return Promise.resolve();
      }),
    };
    const repoMock = {
      // 바깥(락 밖) 읽기 — 요청 시작 시점. 언제나 ref 가 없다.
      findOne: jest.fn().mockResolvedValue(withoutRef()),
      update: jest.fn().mockResolvedValue(undefined),
      save: jest.fn((t: Trigger) => Promise.resolve(t)),
      remove: jest.fn((t: Trigger) => {
        events.push('remove');
        if (opts.removeRejects)
          return Promise.reject(new Error('lock timeout'));
        return Promise.resolve(t);
      }),
      create: jest.fn((t: unknown) => t),
      createQueryBuilder: jest.fn(),
    };
    let freshCall = 0;
    const lockKeys: string[] = [];
    const listenerRegistry = {
      register: jest.fn(),
      unregister: jest.fn().mockResolvedValue(undefined),
      has: jest.fn(() => false),
      get: jest.fn(),
      size: jest.fn(() => 0),
      bulkRegister: jest.fn(),
    };
    // 락 안 재조회가 **어떤 조건으로** 읽는지도 관측 대상이다 — `workspaceId` 가 빠지면 다른
    // 워크스페이스의 같은 id 를 읽어 인가가 새는데, 값만 보는 mock 은 그것을 못 본다.
    const freshFindOptions: unknown[] = [];
    const providers = createBaseProviders(repoMock, {
      freshFindOne: (findOptions) => {
        freshFindOptions.push(findOptions);
        const idx = Math.min(freshCall, freshSequence.length - 1);
        freshCall += 1;
        return freshSequence[idx]();
      },
      onLock: (key) => {
        lockKeys.push(key);
        events.push(`lock:${key}`);
      },
      onLockTimeout: (statement) => events.push(`timeout:${statement}`),
    });
    overrideProvider(providers, ChannelListenerRegistry, listenerRegistry);
    overrideProvider(providers, ChannelAdapterRegistry, {
      has: jest.fn().mockReturnValue(true),
      get: jest.fn().mockReturnValue(adapter),
    });
    overrideProvider(providers, SecretResolverService, {
      resolve: jest.fn().mockResolvedValue('old-token'),
      store: jest.fn(),
      rotate: jest.fn((ref: string) => {
        events.push(`rotate:${ref}`);
        return Promise.resolve();
      }),
      delete: jest.fn(),
      deleteByPrefix: jest.fn((prefix: string) => {
        events.push(`deleteByPrefix:${prefix}`);
        return Promise.resolve(0);
      }),
      exists: jest.fn().mockResolvedValue(true),
    });
    const moduleRef = await Test.createTestingModule({ providers }).compile();
    return {
      adapter,
      service: moduleRef.get(TriggersService),
      repo: moduleRef.get(getRepositoryToken(Trigger)) as jest.Mocked<
        Repository<Trigger>
      >,
      audit: moduleRef.get(AuditLogsService) as unknown as {
        record: jest.Mock;
      },
      lockKeys,
      events,
      listenerRegistry,
      freshFindOptions,
    };
  }

  /** binder 가 쓴 마지막 `config.chatChannel`. */
  const persistedChannel = (repo: jest.Mocked<Repository<Trigger>>) =>
    repo.update.mock.calls
      .map(
        ([, patch]) =>
          patch as { config?: { chatChannel?: Record<string, unknown> } },
      )
      .filter((pt) => pt.config?.chatChannel)
      .pop()?.config?.chatChannel;

  const patchChatChannel = async (service: TriggersService) =>
    service.update('trig-l', 'ws-1', { chatChannel: cardBody } as never, 'u-1');

  it('binder 재읽기 — 창 1 시점엔 없던 ref 가 그 뒤에 확립돼도 보존된다', async () => {
    // 재읽기 ①(창 1)은 ref 없음 → 게이트 첫 항 거짓. 재읽기 ②(binder)에서 확립됐다.
    const { service, repo } = await makeService([withoutRef, withRef]);

    await patchChatChannel(service);

    expect(persistedChannel(repo)?.inboundSigningRef).toBe(SIGNING_REF);
  });

  it('binder 재읽기 — degraded 경로도 같은 보존을 한다', async () => {
    const { service, repo } = await makeService([withoutRef, withRef], {
      setupChannelRejects: true,
    });

    await patchChatChannel(service);

    expect(persistedChannel(repo)?.inboundSigningRef).toBe(SIGNING_REF);
  });

  it('창 1 게이트 — 창 1 이 본 ref 는 binder 가 자기 쓰기를 되읽어도 살아남는다', async () => {
    // 재읽기 ②가 ref 없음인 것은 **창 1 자신이 방금 chatChannel 을 교체**했기 때문이다.
    // 게이트 첫 항을 락 밖 스냅샷에서 집으면 여기서 ref 가 사라진다.
    const { service, repo } = await makeService([withRef, withoutRef]);

    await patchChatChannel(service);

    expect(persistedChannel(repo)?.inboundSigningRef).toBe(SIGNING_REF);
  });

  it('update() — chatChannel 을 싣지 않은 PATCH 가 동시 확립분을 되돌리지 않는다', async () => {
    // 창 1 회귀. `chatChannel` 이 없는 PATCH(이름 변경)도 종전엔 옛 스냅샷으로 `config` 를
    // 통째로 덮어 ref 를 지웠다 (`review/code/2026/09/14/18_17_44` security CRITICAL#1).
    const { service, repo } = await makeService([withRef]);

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    const savedConfig = (
      repo.save.mock.calls.at(-1)?.[0] as unknown as {
        config?: {
          chatChannel?: Record<string, unknown>;
          untouchedByThisRequest?: string;
        };
      }
    )?.config;
    expect(savedConfig?.chatChannel?.inboundSigningRef).toBe(SIGNING_REF);
    expect(savedConfig?.untouchedByThisRequest).toBe('kept');
  });

  it('update() — 저장 대상은 이 요청이 바꾸는 필드뿐이다 (다른 컬럼은 싣지 않는다)', async () => {
    // `save` 는 **엔티티와 다른 컬럼**을 UPDATE 한다. 재읽은 엔티티를 통째로 넘기면 재읽기
    // **뒤에** 락 밖에서 커밋된 컬럼(`notificationSecretV2`·`lastTriggeredAt` 등)이 옛 값으로
    // 되써진다 — 실제 Postgres 에서 재현했다(`test/trigger-update-save-window.e2e-spec.ts` ②).
    //
    // 종전 이 테스트는 반대를 단언했다 — «형제 창이 커밋한 `chatChannelHealth` 가 저장 객체에
    // **실려 있다**». 재읽은 값을 다시 실어 막는 방식이었는데, 락 밖 쓰기에는 재읽기 이후의
    // 커밋을 못 보므로 뚫렸다. **싣지 않는 것**이 타이밍과 무관하게 막는다
    // (`review/code/2026/09/14/19_07_43` database WARNING#2 의 보호는 그대로 유지된다).
    const { service, repo } = await makeService([withRef]);

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    const savedEntity = repo.save.mock.calls.at(-1)?.[0] as unknown as Record<
      string,
      unknown
    >;
    // **키 집합을 단언한다** — 값이 아니라 «무엇을 실었는가» 가 계약이다. 통째 엔티티로
    // 되돌리면 `chatChannelHealth`·`workflow` 등이 끼어들어 RED 가 된다.
    expect(Object.keys(savedEntity).sort()).toEqual(['config', 'id', 'name']);
    // 이번 요청의 변경은 그대로 실린다 — 좁힌 것이 요청까지 빼지 않았다는 반대 방향.
    expect(savedEntity.name).toBe('새 이름');
  });

  it('update() — save 반환값의 null 이 재읽은 값을 덮지 않는다 (updatedAt 만 취한다)', async () => {
    // 부분 객체 `save` 의 반환값은 DB 재조회가 아니다 — 넘기지 않은 nullable 컬럼을 `null` 로
    // 채워 돌려주고 실값은 `updatedAt` 뿐이다(실측). 그 반환값을 통째로 덮었더니 `endpointPath`
    // 가 `null` 이 되어 `chatChannel` PATCH 가 전부 400 이 됐다 — mock 은 그 모양을 흉내내지
    // 않아 이 파일이 못 봤고 e2e 가 잡았다. 그래서 **실측한 반환 모양 그대로** 흉내낸다.
    // 재읽은 행에 **null 이 아닌** 값을 둔다 — 반환값의 `null` 이 덮으면 갈리도록. 픽스처에
    // 없는 컬럼이면 `undefined` 와 `null` 이 같은 «없음» 으로 보여 단언이 판별하지 못한다.
    //
    // **응답에 남는 컬럼으로 고른다.** `notificationSecretV2`·`chatChannelTokenV2` 는
    // `TRIGGER_RESPONSE_STRIP_COLUMNS` 가 응답에서 지우므로 반환값으로는 덮였는지 볼 수 없다 —
    // 처음 그 둘로 단언했다가 «`undefined`» 로 실패해 알았다.
    const rereadTriggeredAt = new Date('2026-09-10T00:00:00.000Z');
    const reread = () =>
      row(withRef().config as Record<string, unknown>, {
        lastTriggeredAt: rereadTriggeredAt,
        authConfigId: 'ac-reread',
      });
    const { service, repo } = await makeService([reread]);
    const newUpdatedAt = new Date('2026-09-17T00:00:00.000Z');
    repo.save.mockImplementation(
      // `as never` — 흉내내는 것이 바로 **타입과 다른 런타임 모양**(nullable 컬럼이 `null` 로 온다)
      // 이라 `Repository<Trigger>.save` 시그니처에 맞출 수 없다.
      (async (partial: unknown) => ({
        ...(partial as Record<string, unknown>),
        endpointPath: null,
        lastTriggeredAt: null,
        authConfigId: null,
        notificationSecretV2: null,
        chatChannelTokenV2: null,
        updatedAt: newUpdatedAt,
      })) as never,
    );

    const result = (await service.update(
      'trig-l',
      'ws-1',
      { name: '새 이름' } as never,
      'u-1',
    )) as unknown as Record<string, unknown>;

    // 재읽은 값이 살아 있다 — 반환값의 `null` 로 덮이지 않았다. 세 컬럼 모두 본다: 하나만
    // 보면 «특정 필드만 골라 덮는» 편집이 빠져나간다.
    expect(result.endpointPath).toBe('hook-l');
    expect(result.lastTriggeredAt).toEqual(rereadTriggeredAt);
    expect(result.authConfigId).toBe('ac-reread');
    // 이 요청의 변경과 새 `updatedAt` 은 반영된다 — 좁힌 것이 둘까지 빼지 않았다는 반대 방향.
    expect(result.name).toBe('새 이름');
    expect(result.updatedAt).toEqual(newUpdatedAt);
  });

  it('update() — 그 사이 삭제된 트리거를 되살리지 않는다 (save 는 없으면 INSERT 한다)', async () => {
    // `save(entity)` 는 PK 로 재조회해 행이 없으면 **INSERT** 한다. 락 안 재읽기가 비었는데
    // pre-lock 스냅샷으로 저장하면, 삭제 경로가 외부 해제(teardown·BullMQ)와 행 삭제를 마친(비밀은
    // 커밋 뒤에 지운다) 트리거가 같은 id 로 **고아 상태로 부활**한다
    // (`review/code/2026/09/14/19_44_08` side_effect·concurrency CRITICAL#1).
    //
    // 형제 세 창은 이미 «행이 없으면 쓰지 않고 `false`» 다 — 창 1 만 다르면 비대칭이다.
    const { service, repo } = await makeService([() => undefined as never]);

    await expect(
      service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1'),
    ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });

    // **부재 단언이 핵심이다** — 저장이 한 번이라도 일어나면 부활한다.
    expect(repo.save).not.toHaveBeenCalled();
  });

  /**
   * 동시 DELETE 두 건 — advisory lock 은 둘을 **줄 세우기만** 한다. 락을 얻은 쪽이 «행이 아직
   * 있나» 를 묻지 않으면, 먼저 커밋한 쪽이 지운 뒤에도 `m.remove` 가 0행으로 조용히 성공해
   * `trigger.deleted` 감사가 두 번 남는다(e2e 로 재현했다: `[204, 204]` · 감사 2건).
   */
  it('remove() — 락 안에서 행이 사라졌으면 404 이고 삭제·감사·비밀 정리를 하지 않는다', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      // 바깥 `findById` 는 행을 보지만 **락 안 재읽기는 못 본다** — 그 사이 다른 요청이 커밋했다.
      const { service, repo, audit, events, freshFindOptions } =
        await makeService([() => null as unknown as Trigger]);

      await expect(
        service.remove('trig-l', 'ws-1', 'u-1'),
      ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });

      expect(repo.remove).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      // **재조회는 워크스페이스로 스코프된다** — `workspaceId` 가 빠지면 다른 워크스페이스의
      // 같은 id 행을 «있다» 로 읽어 인가가 샌다. 값만 보는 단언으로는 그 회귀가 GREEN 으로
      // 남는다(`/ai-review` `review/code/2026/09/20/22_39_21` testing WARNING 1).
      expect(freshFindOptions.at(-1)).toMatchObject({
        where: { id: 'trig-l', workspaceId: 'ws-1' },
      });
      // 커밋 뒤 비밀 정리도 하지 않는다 — 이긴 쪽이 이미 했다.
      expect(events.some((e) => e.startsWith('deleteByPrefix:'))).toBe(false);
      // **거짓 경보를 내지 않는다**: 이 404 는 «반쯤 삭제된 상태» 가 아니다. 그 로그는
      // «수동 정리가 필요하다» 고 말하므로 여기까지 실으면 운영자가 없는 일을 쫓는다.
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('remove() 도 같은 config 락을 잡는다 (쓰기 시점 삭제 경합)', async () => {
    // 창 1 은 `save(entity)` 를 쓰고, 그것은 행이 없으면 **INSERT** 한다. 읽기 시점
    // 가드(`!fresh`)는 «읽었을 땐 있었는데 저장 직전에 삭제되는» 경합을 못 막는다 —
    // 삭제를 같은 락으로 직렬화하는 것이 그 창을 닫는 유일한 방법이다
    // (`review/code/2026/09/14/20_17_16` database·concurrency WARNING#2).
    const { service, repo, events } = await makeService([withRef]);

    await service.remove('trig-l', 'ws-1', 'u-1');

    // **존재가 아니라 순서를 단언한다.** 종전엔 «락 키가 들어 있다» + «remove 가 불렸다» 만
    // 봐서, 둘을 뒤집는 뮤턴트가 그대로 통과했다(실측: 전건 GREEN).
    //
    // 상한(`SET LOCAL lock_timeout`)도 같은 배열에 들어간다 — 삭제 경로는 되돌릴 수 없는
    // 정리를 이미 끝낸 뒤라 무한 대기가 «반쯤 삭제된 상태» 로 굳는다. 그래서 **삭제만**
    // 상한을 두고, 그 사실을 순서와 함께 고정한다.
    expect(
      events.filter(
        (e) =>
          e.startsWith('timeout:') || e.startsWith('lock:') || e === 'remove',
      ),
    ).toEqual([
      "timeout:SET LOCAL lock_timeout = '5000ms'",
      'lock:trigger-config:trig-l',
      'remove',
    ]);
    expect(repo.remove).toHaveBeenCalled();
  });

  /**
   * **외부 해제 → 행 삭제 → 비밀** (spec 트리거 목록 §4.3).
   *
   * 종전엔 비밀을 락·행 삭제 **전에** 지웠다. 그러면 정리와 행 삭제 사이에 커밋된 쓰기가 남긴
   * 비밀을 아무도 지우지 않고, 락 대기 5초를 넘기면 «비밀까지 지워졌는데 행은 남은» 트리거가
   * 남는다. teardown 은 그 비밀(bot token)을 읽으므로 비밀보다 앞서야 한다.
   */
  it('remove() — provider teardown → 락·행 삭제 → 비밀 삭제 순서다', async () => {
    const { service, events } = await makeService([withRef]);

    await service.remove('trig-l', 'ws-1', 'u-1');

    expect(events).toEqual([
      'teardown',
      "timeout:SET LOCAL lock_timeout = '5000ms'",
      'lock:trigger-config:trig-l',
      'remove',
      'deleteByPrefix:secret://triggers/trig-l/',
    ]);
  });

  it('remove() — 행 삭제가 실패하면 비밀은 지우지 않는다 (트리거가 살아 있다)', async () => {
    const { service, events } = await makeService([withRef], {
      removeRejects: true,
    });

    await expect(service.remove('trig-l', 'ws-1', 'u-1')).rejects.toThrow(
      'lock timeout',
    );

    expect(events.filter((e) => e.startsWith('deleteByPrefix:'))).toEqual([]);
  });

  /**
   * genuine(비-404) 실패는 «반쯤 삭제된 상태다 · 수동 정리가 필요하다» 로그를 **실제로 남겨야**
   * 운영자가 알 수 있다. 위 두 테스트는 `removeRejects: true` 를 쓰면서도 `logger.error` 호출
   * 자체는 단언하지 않아, 그 로그를 지워도(`// swallow` 아닌 «로그만 삭제») 11/11 GREEN 으로
   * 남는 공백이 있었다(뮤테이션으로 실측 — `review/code/2026/09/20/22_07_23` testing WARNING 4).
   * 형제 `workflows.service.spec.ts` «remove — 행 삭제가 실패하면 외부 해제가 이미 끝났다는 사실을
   * 남기고 던진다» 와 대칭.
   */
  it('remove() — genuine 삭제 실패는 반쯤 삭제된 상태를 logger.error 로 남긴다', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      const { service } = await makeService([withRef], {
        removeRejects: true,
      });

      await expect(service.remove('trig-l', 'ws-1', 'u-1')).rejects.toThrow(
        'lock timeout',
      );

      expect(error).toHaveBeenCalledTimes(1);
      const logged = error.mock.calls.map(([m]) => String(m)).join('\n');
      expect(logged).toContain('trig-l');
      expect(logged).toContain('이미 끝났으므로');
      expect(logged).toContain('반쯤 삭제된 상태');
    } finally {
      error.mockRestore();
    }
  });

  it('update() 는 락 대기에 상한을 두지 않는다 (삭제만 예외다)', async () => {
    // 대칭 단언 — 상한을 «모든 경로» 로 넓히는 편집도 잡는다. 다른 경로는 기다렸다 쓰는 것이
    // 정답이므로 상한이 있으면 정상 요청이 실패로 바뀐다.
    const { service, events } = await makeService([withRef]);

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    expect(events.filter((e) => e.startsWith('timeout:'))).toEqual([]);
    expect(events).toContain('lock:trigger-config:trig-l');
  });

  it('binder 성공 — 쓰기가 skip 되면 listener 를 등록하지 않는다', async () => {
    // 삭제 경합으로 헬퍼가 `false` 를 돌려주면 등록도 하지 않아야 한다 — 안 그러면 해제되지
    // 않는 유령 entry 가 in-memory registry 에 남는다. 4라운드에 넣은 게이트인데 **어떤
    // 테스트도 행사하지 않았다**(실측: 게이트를 통째로 지워도 전건 GREEN)
    // (`review/code/2026/09/14/20_49_15` testing WARNING#4).
    //
    // 재읽기 ①(창 1)은 살아 있고 ②(binder)만 사라진 상태를 만든다.
    const { service, listenerRegistry } = await makeService([
      withRef,
      () => undefined as never,
    ]);

    await patchChatChannel(service);

    expect(listenerRegistry.register).not.toHaveBeenCalled();
  });

  /**
   * RP-4 — 그 사이 삭제되면 **이번 요청이 provider 에 등록한 콜백과 쓴 비밀을 되돌린다**
   * (spec 트리거 목록 §3 «쓰지 못했으면 되돌린다»). 삭제 쪽 정리보다 늦게 쓴 것은 아무도 지우지
   * 않는다. teardown 이 비밀을 읽으므로 teardown 이 먼저다.
   */
  it('binder 성공 — 쓰기가 skip 되면 teardown 뒤 그 트리거의 비밀을 지운다', async () => {
    const { service, events } = await makeService([
      withRef,
      () => undefined as never,
    ]);

    await patchChatChannel(service);

    const tail = events.filter(
      (e) => e === 'teardown' || e.startsWith('deleteByPrefix:'),
    );
    expect(tail).toEqual([
      'teardown',
      'deleteByPrefix:secret://triggers/trig-l/',
    ]);
  });

  it('binder degraded — 쓰기가 skip 되면 같은 보상을 한다', async () => {
    const { service, events } = await makeService(
      [withRef, () => undefined as never],
      { setupChannelRejects: true },
    );

    await patchChatChannel(service);

    const tail = events.filter(
      (e) => e === 'teardown' || e.startsWith('deleteByPrefix:'),
    );
    expect(tail).toEqual([
      'teardown',
      'deleteByPrefix:secret://triggers/trig-l/',
    ]);
  });

  it('binder — 쓰기가 성공하면 되돌리지 않는다 (양성·degraded 대조군)', async () => {
    // 위 두 단언이 «언제나 지운다» 로 공허해지는 것을 막는다 — 살아 있는 트리거의 비밀을 지우면
    // 그 트리거의 인입 서명이 전부 깨진다.
    for (const setupChannelRejects of [false, true]) {
      const { service, events } = await makeService([withRef, withRef], {
        setupChannelRejects,
      });

      await patchChatChannel(service);

      expect(
        events.filter(
          (e) => e === 'teardown' || e.startsWith('deleteByPrefix:'),
        ),
      ).toEqual([]);
    }
  });

  it('binder 성공 — 쓰기가 성공하면 listener 를 등록한다 (양성 대조군)', async () => {
    // 위 음성 단언이 «어차피 아무도 안 부른다» 로 공허해지는 것을 막는다.
    const { service, listenerRegistry } = await makeService([withRef, withRef]);

    await patchChatChannel(service);

    expect(listenerRegistry.register).toHaveBeenCalledWith('trig-l', 'slack');
  });

  it('rotateBotToken — 그 사이 삭제되면 404 + 감사 미기록', async () => {
    // 종전엔 헬퍼의 `false`(쓰기 skip)를 무시하고 200 + 감사 row 를 남겼다 — 삭제된
    // 트리거에 대한 **거짓 성공 기록**이고, 같은 조건에서 404 를 내는 창 1 과도 어긋난다
    // (`review/code/2026/09/14/20_17_16` api_contract WARNING#3).
    const { service, audit } = await makeService([() => undefined as never]);

    await expect(
      service.rotateBotToken('trig-l', 'ws-1', '111:newToken', 'u-1'),
    ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });

    const actions = audit.record.mock.calls.map(
      ([arg]) => (arg as { action?: string }).action,
    );
    expect(actions).not.toContain('trigger.chat_channel.bot_token_rotated');
  });

  it('rotateBotToken — 그 사이 삭제되면 404 전에 새 토큰 등록·비밀을 되돌린다', async () => {
    // RP-2. 새 토큰·v2 백업은 락 밖에서 이미 썼고 provider 에는 새 토큰으로 콜백이 등록됐다.
    // 404 만 주고 끝내면 «secret store 에는 새 토큰, DB 에는 행 없음» 이 남는다(트래커 항목 9).
    const { service, events } = await makeService([() => undefined as never]);

    await expect(
      service.rotateBotToken('trig-l', 'ws-1', '111:newToken', 'u-1'),
    ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });

    const lastRotate = events
      .map((e) => e.startsWith('rotate:'))
      .lastIndexOf(true);
    const teardown = events.indexOf('teardown');
    const cleanup = events.indexOf('deleteByPrefix:secret://triggers/trig-l/');
    // 쓴 뒤에 되돌리고, teardown 이 비밀보다 먼저다.
    expect(lastRotate).toBeGreaterThanOrEqual(0);
    expect(teardown).toBeGreaterThan(lastRotate);
    expect(cleanup).toBeGreaterThan(teardown);
  });

  it('remove() 실패는 삼키지 않고 던진다 — 반쯤 삭제된 상태를 드러낸다', async () => {
    // 이 PR 의 설계 목표가 *"조용한 지연 대신 드러나는 오류"* 인데, `throw err` 를
    // `// swallow` 로 바꿔도 전건 GREEN 이었다 — **보증을 아무 테스트도 지키지 않았다**
    // (`review/code/2026/09/14/21_18_21` testing WARNING#1).
    //
    // 공교롭게도 리뷰 도중 다른 리뷰어가 정확히 그 뮤턴트를 워킹트리에 만들었다가 원복했다.
    const { service, audit } = await makeService([withRef], {
      removeRejects: true,
    });

    await expect(service.remove('trig-l', 'ws-1', 'u-1')).rejects.toThrow(
      'lock timeout',
    );

    // 삭제가 실패했으면 «삭제됨» 감사도 남기지 않는다 — 남기면 거짓 기록이다.
    const actions = audit.record.mock.calls.map(
      ([arg]) => (arg as { action?: string }).action,
    );
    expect(actions).not.toContain('trigger.deleted');
  });

  /**
   * **하위 키까지 재읽어야 한다 — 최상위만으로는 부족하다.**
   *
   * `(freshConfig) => ({ ...freshConfig, notification: X })` 에서 `X` 를 락 이전 스냅샷으로
   * 만들면 최상위 키는 지켜지지만 그 **하위**(`notification.url` 등)는 옛 값으로 되돌아간다.
   * 1라운드에 이 함정을 직접 적어 놓고 7라운드에 새로 닫은 자리에서 그대로 반복했고,
   * 뮤테이션 실측상 141건이 전부 GREEN 이었다
   * (`review/code/2026/09/14/22_24_35` database·testing CRITICAL#1).
   */
  const withInteraction = (extra: Record<string, unknown> = {}) =>
    row({
      chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF },
      interaction: { enabled: true, tokenStrategy: 'per_trigger', ...extra },
    });

  it('revokePerTriggerToken — 재읽은 interaction 의 다른 필드가 살아남는다', async () => {
    const { service, repo } = await makeService([
      () => withInteraction({ appearance: 'fresh' }),
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(withInteraction());

    await service.revokePerTriggerToken('trig-l', 'ws-1', 'u-1');

    const patch = repo.update.mock.calls
      .map(
        ([, pt]) =>
          pt as { config?: { interaction?: Record<string, unknown> } },
      )
      .filter((pt) => pt.config?.interaction)
      .pop();
    expect(patch?.config?.interaction?.appearance).toBe('fresh');
    // 이번 요청의 변경도 실려야 한다 — 재읽기가 요청을 덮지 않는다는 반대 방향.
    expect(patch?.config?.interaction?.triggerToken).toMatch(/^itk_/);
  });

  it('migrateLegacyPlaintext — 재읽은 notification 의 url 이 살아남는다', async () => {
    // `update()` 안에서 불리는 사(私)경로다. 락 안 재읽기가 **두 번** 일어난다 —
    // 창 1, 그리고 이 정규화. 두 번째가 본 `notification.url` 이 최종 patch 에 남아야 한다.
    // 스냅샷을 통째로 대입하면 옛 url 로 되돌아간다(같은 SUMMARY database CRITICAL#1).
    const legacy = (url: string) =>
      row({
        chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF },
        notification: {
          url,
          signing: { algorithm: 'hmac-sha256', secret: 'plain-legacy' },
        },
      });
    const { service, repo } = await makeService([
      () => legacy('https://old.example/cb'),
      () => legacy('https://new.example/cb'),
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(
      legacy('https://old.example/cb'),
    );

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    const patch = repo.update.mock.calls
      .map(
        ([, pt]) =>
          pt as { config?: { notification?: Record<string, unknown> } },
      )
      .filter((pt) => pt.config?.notification)
      .pop();
    expect(patch?.config?.notification?.url).toBe('https://new.example/cb');
    // 정규화 자체도 일어났어야 한다 — 평문은 빠지고 ref 가 들어온다(단언이 공허해지는 것 방지).
    const signing = patch?.config?.notification?.signing as Record<
      string,
      unknown
    >;
    expect(signing?.secretRef).toBe(
      'secret://triggers/trig-l/notification-signing',
    );
    expect(signing).not.toHaveProperty('secret');
  });

  it('migrateLegacyPlaintext — 그 사이 삭제되면 락 밖에 쓴 서명 비밀을 지운다', async () => {
    // RP-1 (트래커 항목 8). 종전엔 `false` 를 무시해 `notification-signing` 이 고아로 남았다.
    // chat channel 등록은 이 경로가 만들지 않으므로 teardown 은 없다.
    const legacy = row({
      notification: {
        url: 'https://x.example/cb',
        signing: { algorithm: 'hmac-sha256', secret: 'plain-legacy' },
      },
    });
    // 재읽기 ①(창 1)은 살아 있고 ②(정규화)에서 사라졌다.
    const { service, repo, events } = await makeService([
      () => legacy,
      () => undefined as never,
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(legacy);

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    const write = events.indexOf(
      'rotate:secret://triggers/trig-l/notification-signing',
    );
    const cleanup = events.indexOf('deleteByPrefix:secret://triggers/trig-l/');
    expect(write).toBeGreaterThanOrEqual(0);
    expect(cleanup).toBeGreaterThan(write);
    expect(events).not.toContain('teardown');
  });

  it('migrateLegacyPlaintext — 공백만 있는 옛 평문은 옮기지 않는다', async () => {
    // 시크릿 저장소는 공백만 있는 평문을 거부한다(NERV Task `CLE-T-94Z6A5`). 옮기려 들면 저장은 커밋됐는데
    // 응답만 500 이 된다. 발송 처리기도 이 값을 «시크릿 없음» 으로 본다(`readStoredSigningSecret`).
    const legacy = row({
      notification: {
        url: 'https://x.example/cb',
        signing: { algorithm: 'hmac-sha256', secret: '  ' },
      },
    });
    const { service, repo, events } = await makeService([
      () => legacy,
      () => legacy,
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(legacy);

    await expect(
      service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1'),
    ).resolves.toBeDefined();

    expect(events.filter((e) => e.startsWith('rotate:'))).toEqual([]);
  });

  it('migrateLegacyPlaintext — 쓰기가 성공하면 지우지 않는다 (대조군)', async () => {
    const legacy = row({
      notification: {
        url: 'https://x.example/cb',
        signing: { algorithm: 'hmac-sha256', secret: 'plain-legacy' },
      },
    });
    const { service, repo, events } = await makeService([
      () => legacy,
      () => legacy,
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(legacy);

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    expect(events).toContain(
      'rotate:secret://triggers/trig-l/notification-signing',
    );
    expect(events.filter((e) => e.startsWith('deleteByPrefix:'))).toEqual([]);
  });

  it('mergeIntoFreshSubKey — 재읽은 행에 그 키가 아예 없으면 fallback 으로 쓴다', async () => {
    // `mergeIntoFreshSubKey` 의 `fallback` 분기 — 네 호출부 어느 fixture 도 이 자리를
    // 행사하지 않아, 분기를 지워도 147건이 전부 GREEN 이었다(리뷰가 뮤테이션으로 실측:
    // `review/code/2026/09/15/00_07_52` testing W1). 「판별 못 하는 fixture」의 다섯 번째다.
    //
    // 재읽은 `config` 에 `notification` 키가 **없는** 상태를 만든다 — 그러면 기준은
    // 요청 시작 시점 값(`normalizedNotification`)이어야 하고, 정규화한 `signing` 이 그 위에 실려야 한다.
    //
    // 이 분기는 한때 `revokePerTriggerToken` 으로 행사했다. 지금 그 경로는 잠금 안에서 전략을 다시 확인하고
    // `interaction` 키가 없는 행을 400 으로 거절하므로(아래 두 번째 테스트) 이 분기에 닿지 않는다.
    const legacy = row({
      chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF },
      notification: {
        url: 'https://snapshot.example/cb',
        signing: { algorithm: 'hmac-sha256', secret: 'plain-legacy' },
      },
    });
    const { service, repo } = await makeService([
      () => legacy,
      () =>
        row({ chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF } }),
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(legacy);

    await service.update('trig-l', 'ws-1', { name: '새 이름' } as never, 'u-1');

    const patch = repo.update.mock.calls
      .map(
        ([, pt]) =>
          pt as { config?: { notification?: Record<string, unknown> } },
      )
      .filter((pt) => pt.config?.notification)
      .pop();
    // fallback 이 기준이 됐다 — 스냅샷의 필드가 실렸다.
    expect(patch?.config?.notification?.url).toBe(
      'https://snapshot.example/cb',
    );
    expect(
      (patch?.config?.notification?.signing as Record<string, unknown>)
        .secretRef,
    ).toBe('secret://triggers/trig-l/notification-signing');
  });

  it('revokePerTriggerToken — 재읽은 행에 interaction 이 아예 없으면 400 이고 쓰지 않는다', async () => {
    // 잠금 밖 선조회 뒤 다른 요청이 `interaction` 을 지웠다. 스냅샷으로 되살려 토큰을 써 넣지 않는다.
    const { service, repo } = await makeService([
      () =>
        row({ chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF } }),
    ]);
    (repo.findOne as jest.Mock).mockResolvedValue(
      withInteraction({ appearance: 'from-snapshot' }),
    );

    await expect(
      service.revokePerTriggerToken('trig-l', 'ws-1', 'u-1'),
    ).rejects.toMatchObject({
      response: { code: 'NOT_PER_TRIGGER_STRATEGY' },
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('revokePerTriggerToken — 그 사이 삭제되면 404', async () => {
    // 7라운드에 넣은 게이트인데 지워도 전건 GREEN 이었다 (같은 SUMMARY testing CRITICAL#2).
    const { service, repo } = await makeService([() => undefined as never]);
    (repo.findOne as jest.Mock).mockResolvedValue(withInteraction());

    await expect(
      service.revokePerTriggerToken('trig-l', 'ws-1', 'u-1'),
    ).rejects.toMatchObject({ response: { code: 'RESOURCE_NOT_FOUND' } });
  });

  it('rotateBotToken — 재읽은 chatChannel 의 다른 필드가 살아남는다', async () => {
    // `inboundSigningRef` 축은 닫혔지만 `rateLimitPerMinute`·`uiMapping` 등 사용자가 PATCH 로
    // 바꾸는 필드는 스냅샷 대입에 되돌아갔다 — 같은 클래스의 **네 번째 자리**
    // (`review/code/2026/09/14/23_01_18` concurrency W1).
    // **두 상태가 같은 키를 다른 값으로 가져야 한다.** 종전 fixture 는 스냅샷 쪽에 그 키가
    // 아예 없어서 «새로 생긴 필드» 만 검증했고, 스냅샷을 통째로 대입하는 결함을 못 잡았다
    // (vacuous — `review/code/2026/09/14/23_38_09` C1 이 실측으로 지적).
    const chan = (rate: number, extra: Record<string, unknown> = {}) => ({
      provider: 'slack',
      botTokenRef: BOT_TOKEN_REF,
      inboundSigningRef: SIGNING_REF,
      rateLimitPerMinute: rate,
      ...extra,
    });
    const { service, repo } = await makeService([
      // 락 안 재읽기 — 동시 PATCH 가 99 로 바꿨다.
      () => row({ chatChannel: chan(99), untouchedByThisRequest: 'kept' }),
    ]);
    // 요청 시작 시점 스냅샷 — 30. 이것이 최종값이면 되돌아간 것이다.
    (repo.findOne as jest.Mock).mockResolvedValue(
      row({ chatChannel: chan(30) }),
    );

    await service.rotateBotToken('trig-l', 'ws-1', '111:newToken', 'u-1');

    const patch = repo.update.mock.calls
      .map(
        ([, pt]) =>
          pt as { config?: { chatChannel?: Record<string, unknown> } },
      )
      .filter((pt) => pt.config?.chatChannel)
      .pop();
    expect(patch?.config?.chatChannel?.rateLimitPerMinute).toBe(99);
    // 이번 회전의 산출은 그대로 실려야 한다 — 재읽기가 회전 결과를 덮지 않는다.
    expect(patch?.config?.chatChannel?.botTokenRef).toBe(BOT_TOKEN_REF);
    // 서명 ref 도 반드시 실린다 — 빠지면 인입 검증이 fail-open 으로 돌아간다.
    expect(patch?.config?.chatChannel?.inboundSigningRef).toBe(SIGNING_REF);
  });

  it('promoteRotatedNotificationSecrets — 쓰기가 skip 되면 세지 않는다', async () => {
    // 삭제 경합으로 쓰기를 건너뛰었는데 카운터만 올라가면 cron 로그가 «승격했다» 고 거짓을
    // 말한다 (`review/code/2026/09/14/23_01_18` requirement INFO#1).
    const legacy = {
      ...row({
        chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF },
        notification: {
          url: 'https://x.example/cb',
          signing: { algorithm: 'hmac-sha256', secret: 'old-plain' },
        },
      }),
      notificationSecretV2: 'wsk_new',
      notificationRotatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    } as unknown as Trigger;
    // 락 안 재읽기가 비었다 = 그 사이 삭제됐다.
    const { service, repo } = await makeService([() => undefined as never]);
    (repo.createQueryBuilder as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([legacy]),
    });

    const result = await service.promoteRotatedNotificationSecrets();

    expect(result.promoted).toBe(0);
  });

  it('promoteRotatedNotificationSecrets — 쓰기가 skip 되면 승격용으로 쓴 비밀을 지운다', async () => {
    // RP-3. cron 이라 알릴 상대는 없지만, 위 `rotate` 가 쓴 서명 비밀은 삭제 쪽 정리보다 늦었으면
    // 아무도 지우지 않는다.
    //
    // 승격은 이제 잠금 안에서 행을 다시 읽은 **뒤에** `rotate` 한다(NERV Task `CLE-T-M6PERB`). 그래서 «읽을 때
    // 이미 없음» 은 쓰지 않고 끝난다(위 테스트). 되돌리기가 필요한 것은 «읽은 뒤 쓰기 전에 사라짐» 이다 —
    // advisory lock 은 FK CASCADE 를 막지 못한다. 그 창을 `config` 쓰기 0행으로 흉내 낸다.
    const legacy = {
      ...row({
        notification: {
          url: 'https://x.example/cb',
          signing: { algorithm: 'hmac-sha256', secret: 'old-plain' },
        },
      }),
      notificationSecretV2: 'wsk_new',
      notificationRotatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    } as unknown as Trigger;
    const { service, repo, events } = await makeService([() => legacy]);
    (repo.createQueryBuilder as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([legacy]),
    });
    (repo.update as jest.Mock).mockResolvedValue({ affected: 0 });

    const result = await service.promoteRotatedNotificationSecrets();

    expect(result.promoted).toBe(0);
    const write = events.indexOf(
      'rotate:secret://triggers/trig-l/notification-signing',
    );
    expect(write).toBeGreaterThanOrEqual(0);
    expect(
      events.indexOf('deleteByPrefix:secret://triggers/trig-l/'),
    ).toBeGreaterThan(write);
  });

  it('cleanupRotatedChatChannelTokens — 컬럼만 쓰고 config 는 건드리지 않는다', async () => {
    // 전환은 했는데 **동작 테스트가 0건**이었다 — patch 에 `config` 를 몰래 끼워 넣어도
    // 25 스위트 전건 GREEN 이었다(`review/code/2026/09/14/23_01_18` testing CRITICAL#1).
    // 정적 래칫은 `.save(` 만 세고 `.update(` 의 **내용물**은 보지 않는다.
    const stale = {
      ...row({
        chatChannel: { provider: 'slack', botTokenRef: BOT_TOKEN_REF },
      }),
      chatChannelTokenV2: 'secret://triggers/trig-l/bot-token.v2',
      chatChannelRotatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    } as unknown as Trigger;
    const { service, repo } = await makeService([() => stale]);
    (repo.createQueryBuilder as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([stale]),
    });

    const result = await service.cleanupRotatedChatChannelTokens();

    expect(result.cleaned).toBe(1);
    expect(repo.save).not.toHaveBeenCalled();
    const patches = repo.update.mock.calls.map(([, pt]) => pt as object);
    expect(patches).toHaveLength(1);
    expect(Object.keys(patches[0]).sort()).toEqual([
      'chatChannelRotatedAt',
      'chatChannelTokenV2',
    ]);
  });

  it('rotateBotToken — 손대지 않은 config 키가 살아남는다', async () => {
    const { service, repo } = await makeService([withRef]);

    await service.rotateBotToken('trig-l', 'ws-1', '111:newToken', 'u-1');

    const patch = repo.update.mock.calls
      .map(([, pt]) => pt as { config?: Record<string, unknown> })
      .filter((pt) => pt.config)
      .pop();
    expect(patch?.config?.untouchedByThisRequest).toBe('kept');
  });
});

// NERV Task `CLE-T-M6PERB` — 서버가 만든 EIA 값의 보존 · 첫 알림 서명 시크릿 발급 · SSE 스트림 닫기.
// 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE#patch-본문-계약),
// [EIA 알림 웹훅 「시크릿 교체」](CLE-EIA-NOTIFY#시크릿-교체), [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙),
// [EIA 데이터와 흐름 「트리거 단위 토큰」](CLE-EIA-DATA#트리거-단위-토큰)
describe('TriggersService — 서버가 만든 EIA 값과 첫 알림 서명 시크릿 (CLE-T-M6PERB)', () => {
  const REF = 'secret://triggers/t1/notification-signing';
  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let secrets: {
    rotate: jest.Mock;
    delete: jest.Mock;
    deleteByPrefix: jest.Mock;
  };
  let closer: { closeTriggerTokenStreams: jest.Mock };
  let auditRecord: jest.Mock;
  let locks: string[];

  async function build(txOptions: TransactionMockOptions = {}): Promise<void> {
    locks = [];
    closer = { closeTriggerTokenStreams: jest.fn().mockReturnValue(0) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...createBaseProviders(
          {
            create: jest.fn((x: Partial<Trigger>) => x as Trigger),
            save: jest.fn((x: Trigger) =>
              Promise.resolve({ ...x, updatedAt: new Date() }),
            ),
            findOne: jest.fn(),
            update: jest.fn().mockResolvedValue({ affected: 1 }),
            exists: jest.fn().mockResolvedValue(true),
            createQueryBuilder: jest.fn(),
          },
          { onLock: (key) => locks.push(key), ...txOptions },
        ),
        { provide: INTERACTION_STREAM_CLOSER, useValue: closer },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    secrets = moduleRef.get(SecretResolverService);
    auditRecord = (
      moduleRef.get(AuditLogsService) as unknown as { record: jest.Mock }
    ).record;
  }

  function stored(config: Record<string, unknown>): Trigger {
    return {
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config,
      notificationSecretV2: null,
      notificationRotatedAt: null,
    } as unknown as Trigger;
  }

  function savedConfig(): Record<string, Record<string, unknown>> {
    const calls = (triggerRepo.save as jest.Mock).mock.calls;
    return (calls[calls.length - 1][0] as { config: never }).config;
  }

  function issued(result: unknown): string | undefined {
    return (result as { secrets?: { notificationSigningSecret?: string } })
      .secrets?.notificationSigningSecret;
  }

  /**
   * `SecretResolverService.rotate` 의 네 번째 인자 — 호출자의 트랜잭션 매니저. 모양으로 거른다
   * (대역 매니저는 `query` · `findOne` · `update` 를 가진 객체다).
   */
  const TX_MANAGER = expect.objectContaining({
    query: expect.any(Function),
    update: expect.any(Function),
  });

  /** mock 이 처음 호출된 전역 순번. 서로 다른 mock 의 호출 순서를 견줄 때 쓴다. */
  function callOrder(mock: unknown): number {
    return (mock as jest.Mock).mock.invocationCallOrder[0];
  }

  /** 시크릿 쓰기에 넘긴 매니저가 설정 잠금(`pg_advisory_xact_lock`)을 잡은 바로 그 매니저인가. */
  function rotateManagerHoldsTheLock(callIndex = 0): boolean {
    const manager = secrets.rotate.mock.calls[callIndex][3] as {
      query: jest.Mock;
    };
    return manager.query.mock.calls.some(
      ([sql]) =>
        typeof sql === 'string' && sql.includes('pg_advisory_xact_lock'),
    );
  }

  describe('PATCH 의 interaction — 트리거 단위 토큰', () => {
    beforeEach(() => build());

    it('결과 전략이 per_trigger 면 다시 읽은 행의 토큰을 이어받는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: true,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_old',
          },
        }),
      );
      await service.update(
        't1',
        'ws',
        { interaction: { enabled: true, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(savedConfig().interaction).toEqual({
        enabled: true,
        tokenStrategy: 'per_trigger',
        triggerToken: 'itk_old',
      });
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
    });

    it('전략이 per_trigger 가 아니게 되면 토큰을 지우고 커밋 뒤 그 토큰으로 연 스트림을 닫는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: true,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_old',
          },
        }),
      );
      await service.update(
        't1',
        'ws',
        { interaction: { enabled: true, tokenStrategy: 'per_execution' } },
        'u',
      );
      expect(savedConfig().interaction).toEqual({
        enabled: true,
        tokenStrategy: 'per_execution',
      });
      expect(closer.closeTriggerTokenStreams).toHaveBeenCalledWith(['t1']);
      // 저장(커밋)한 뒤에 닫는다 — `revoke-token` 과 같은 이유다.
      expect(callOrder(triggerRepo.save)).toBeLessThan(
        callOrder(closer.closeTriggerTokenStreams),
      );
    });

    // 인터랙션을 끄면 가드가 `itk_*` 를 거부한다. 토큰은 남기고(다시 켜면 같은 토큰이 통한다) 이미 연 스트림은
    // 커밋 뒤 닫는다(CLE-T-M6PERB 결정 기록, 2026-10-09 사용자 결정).
    it('per_trigger 그대로 인터랙션을 끄면 토큰은 남기고 커밋 뒤 그 토큰으로 연 스트림을 닫는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: true,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_old',
          },
        }),
      );
      await service.update(
        't1',
        'ws',
        { interaction: { enabled: false, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(savedConfig().interaction).toEqual({
        enabled: false,
        tokenStrategy: 'per_trigger',
        triggerToken: 'itk_old',
      });
      expect(closer.closeTriggerTokenStreams).toHaveBeenCalledWith(['t1']);
      expect(callOrder(triggerRepo.save)).toBeLessThan(
        callOrder(closer.closeTriggerTokenStreams),
      );
    });

    it('토큰이 없는 행은 인터랙션을 꺼도 닫을 스트림이 없다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: { enabled: true, tokenStrategy: 'per_trigger' },
        }),
      );
      await service.update(
        't1',
        'ws',
        { interaction: { enabled: false, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
    });

    // `tokenStrategy` 를 생략한 PATCH 도 결과 전략이 `per_trigger` 가 아니다. 스펙은 «결과 전략이 per_trigger 일 때만
    // 이어받는다» 이므로 토큰을 지우고 스트림을 닫는다.
    it('tokenStrategy 를 생략한 PATCH 는 결과 전략이 per_trigger 가 아니라서 토큰을 지운다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: true,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_old',
          },
        }),
      );
      await service.update('t1', 'ws', { interaction: { enabled: true } }, 'u');
      expect(savedConfig().interaction).toEqual({ enabled: true });
      expect(closer.closeTriggerTokenStreams).toHaveBeenCalledWith(['t1']);
    });

    // 인터랙션을 per_trigger 로 처음 켜는데 유효한 토큰이 없으면 서버가 발급한다(NERV Task `CLE-T-EQDYC1`, 2026-10-17 사용자
    // 결정). 다른 전략에서 돌아와도 옛 토큰은 이미 지워졌으므로 새 값이다. 옛 토큰이 되살아나지 않는다.
    it('토큰이 없던 행을 per_trigger 로 켜면 itk_ 를 발급해 저장하고 그 응답에만 평문을 싣는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: { enabled: true, tokenStrategy: 'per_execution' },
        }),
      );
      const result = await service.update(
        't1',
        'ws',
        { interaction: { enabled: true, tokenStrategy: 'per_trigger' } },
        'u',
      );
      const token = (result as { secrets?: { interactionToken?: string } })
        .secrets?.interactionToken;
      expect(token).toMatch(/^itk_[a-f0-9]{64}$/);
      expect(savedConfig().interaction).toEqual({
        enabled: true,
        tokenStrategy: 'per_trigger',
        triggerToken: token,
      });
      expect(result.config.interaction).not.toHaveProperty('triggerToken');
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'trigger.updated',
          details: { type: 'webhook', issuedSecrets: ['interactionToken'] },
        }),
      );
      expect(JSON.stringify(auditRecord.mock.calls)).not.toContain(token);
    });

    it('끈 뒤 다시 켜면 남아 있던 토큰을 이어받고 새로 발급하지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: false,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_kept',
          },
        }),
      );
      const result = await service.update(
        't1',
        'ws',
        { interaction: { enabled: true, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(savedConfig().interaction.triggerToken).toBe('itk_kept');
      expect(result).not.toHaveProperty('secrets');
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'trigger.updated',
          details: { type: 'webhook' },
        }),
      );
    });

    it('per_trigger 라도 인터랙션을 끈 채면 토큰이 없어도 발급하지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      const result = await service.update(
        't1',
        'ws',
        { interaction: { enabled: false, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(savedConfig().interaction).not.toHaveProperty('triggerToken');
      expect(result).not.toHaveProperty('secrets');
    });

    it('발급하는 값은 잠금 안에서 다시 읽은 행을 보고 정한다(그사이 생긴 토큰이 있으면 발급하지 않는다)', async () => {
      await build({
        freshFindOne: () =>
          Promise.resolve(
            stored({
              interaction: {
                enabled: true,
                tokenStrategy: 'per_trigger',
                triggerToken: 'itk_committed_meanwhile',
              },
            }),
          ),
      });
      triggerRepo.findOne.mockResolvedValue(stored({}));
      const result = await service.update(
        't1',
        'ws',
        { interaction: { enabled: true, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(savedConfig().interaction.triggerToken).toBe(
        'itk_committed_meanwhile',
      );
      expect(result).not.toHaveProperty('secrets');
    });

    it('저장이 실패하면 발급한 토큰을 응답하지 않고 그대로 던진다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      (triggerRepo.save as jest.Mock).mockRejectedValueOnce(
        new Error('db down'),
      );
      await expect(
        service.update(
          't1',
          'ws',
          { interaction: { enabled: true, tokenStrategy: 'per_trigger' } },
          'u',
        ),
      ).rejects.toThrow('db down');
      expect(auditRecord).not.toHaveBeenCalled();
    });

    // `interaction: null` 은 블록 해제 계약이다(`nullable: true`). 빈 객체나 null 로 저장하지 않고 `config` 에서 키를 지운다.
    // 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE-API#patch-본문-계약). NERV Task `CLE-T-73W6NQ`.
    it('interaction: null 은 키를 지우고 토큰이 사라졌으니 스트림을 닫는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: true,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_old',
          },
        }),
      );
      await service.update('t1', 'ws', { interaction: null }, 'u');
      expect(savedConfig()).not.toHaveProperty('interaction');
      expect(closer.closeTriggerTokenStreams).toHaveBeenCalledWith(['t1']);
    });

    it('interaction: null 은 다른 타입 키를 건드리지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: { enabled: true, tokenStrategy: 'per_execution' },
          notification: { url: 'https://hooks.example.com/n' },
        }),
      );
      await service.update('t1', 'ws', { interaction: null }, 'u');
      expect(savedConfig()).not.toHaveProperty('interaction');
      expect(savedConfig().notification).toEqual(
        expect.objectContaining({ url: 'https://hooks.example.com/n' }),
      );
    });

    it('interaction: null 이어도 저장된 토큰이 없었으면 스트림을 닫지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: { enabled: true, tokenStrategy: 'per_execution' },
        }),
      );
      await service.update('t1', 'ws', { interaction: null }, 'u');
      expect(savedConfig()).not.toHaveProperty('interaction');
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
    });

    // 이 계약 전에 저장된 `null` 값은 옮기지 않는다. 다른 필드만 바꾸는 PATCH 는 그 값을 그대로 둔다.
    it('저장된 interaction · notification 이 null 인 행에서 이름만 바꾸면 두 값을 그대로 둔다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({ interaction: null, notification: null }),
      );
      const result = await service.update('t1', 'ws', { name: 'renamed' }, 'u');
      expect(savedConfig()).toEqual(
        expect.objectContaining({ interaction: null, notification: null }),
      );
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('secrets');
    });

    it('이어받는 값은 잠금 안에서 다시 읽은 행의 것이다', async () => {
      await build({
        freshFindOne: () =>
          Promise.resolve(
            stored({
              interaction: {
                enabled: true,
                tokenStrategy: 'per_trigger',
                triggerToken: 'itk_committed_meanwhile',
              },
            }),
          ),
      });
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: { enabled: true, tokenStrategy: 'per_trigger' },
        }),
      );
      await service.update(
        't1',
        'ws',
        { interaction: { enabled: true, tokenStrategy: 'per_trigger' } },
        'u',
      );
      expect(savedConfig().interaction.triggerToken).toBe(
        'itk_committed_meanwhile',
      );
    });
  });

  // 원시 `config` 는 저장된 `config` 위에 최상위 키 단위로 병합한다. 타입 키는 받지 않으므로 늘 저장값이 남는다
  // (NERV Task `CLE-T-EA7B5M`, [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE#patch-본문-계약)).
  describe('원시 config PATCH — 최상위 키 병합', () => {
    beforeEach(() => build());
    const STORED = {
      interaction: {
        enabled: true,
        tokenStrategy: 'per_trigger',
        triggerToken: 'itk_old',
      },
      notification: {
        url: 'https://x.example/hook',
        signing: { secretRef: 'secret://trigger/t1/notification-signing' },
      },
      chatChannel: {
        provider: 'slack',
        inboundSigningRef: 'secret://trigger/t1/inbound-signing',
      },
      memo: { a: 1, b: 2 },
      keep: 'stored',
    };

    it('보낸 키만 바꾸고 보내지 않은 키와 타입 키는 저장값을 지킨다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      const result = await service.update(
        't1',
        'ws',
        { config: { memo: { c: 3 }, added: true } },
        'u',
      );
      expect(savedConfig()).toEqual({ ...STORED, memo: { c: 3 }, added: true });
      expect(result).not.toHaveProperty('secrets');
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
      expect(secrets.rotate).not.toHaveBeenCalled();
    });

    it('값이 null 인 키는 지우고 저장값에 없던 null 키는 무시한다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await service.update(
        't1',
        'ws',
        { config: { memo: null, absent: null } },
        'u',
      );
      expect(savedConfig()).not.toHaveProperty('memo');
      expect(savedConfig()).not.toHaveProperty('absent');
      expect(savedConfig().keep).toBe('stored');
      expect(savedConfig().chatChannel).toEqual(STORED.chatChannel);
    });

    it('빈 원시 config 는 저장된 config 를 바꾸지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await service.update('t1', 'ws', { config: {} }, 'u');
      expect(savedConfig()).toEqual(STORED);
    });

    // 수정 DTO 의 `config` 는 `@IsOptional` 이라 null 이 검증을 지난다. 종전처럼 «보내지 않음» 으로 보고 200 이어야 한다.
    it('원시 config 가 null 이면 보내지 않은 것으로 보고 저장된 config 를 바꾸지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await service.update(
        't1',
        'ws',
        { config: null as unknown as Record<string, unknown> },
        'u',
      );
      expect(savedConfig()).toEqual(STORED);
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
      expect(secrets.rotate).not.toHaveBeenCalled();
    });

    it('병합 기준은 잠금 뒤 다시 읽은 행이다', async () => {
      triggerRepo.findOne
        .mockResolvedValueOnce(stored({ keep: 'first-read' }))
        .mockResolvedValue(stored({ keep: 'locked-read', other: 1 }));
      await service.update('t1', 'ws', { config: { added: true } }, 'u');
      expect(savedConfig()).toEqual({
        keep: 'locked-read',
        other: 1,
        added: true,
      });
    });

    it('top-level 타입 필드와 함께 오면 그 키만 타입 필드 규칙으로 바꾼다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await service.update(
        't1',
        'ws',
        {
          config: { added: true },
          interaction: { enabled: false, tokenStrategy: 'per_trigger' },
        },
        'u',
      );
      expect(savedConfig().added).toBe(true);
      expect(savedConfig().interaction).toEqual({
        enabled: false,
        tokenStrategy: 'per_trigger',
        triggerToken: 'itk_old',
      });
      expect(savedConfig().notification).toEqual(STORED.notification);
    });

    it('JSON 의 __proto__ 키는 자기 키로 남고 프로토타입을 바꾸지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({ keep: 'stored' }));
      const config = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
        string,
        unknown
      >;
      await service.update('t1', 'ws', { config }, 'u');
      const saved = savedConfig();
      expect(Object.getPrototypeOf(saved)).toBe(Object.prototype);
      expect(Object.hasOwn(saved, '__proto__')).toBe(true);
      expect((saved as { polluted?: unknown }).polluted).toBeUndefined();
      expect(saved.keep).toBe('stored');
    });

    it.each(['interaction', 'notification', 'chatChannel'])(
      '원시 config 의 %s 는 400 이고 쓰지 않는다',
      async (key) => {
        triggerRepo.findOne.mockResolvedValue(stored(STORED));
        await expect(
          service.update('t1', 'ws', { config: { [key]: {} } }, 'u'),
        ).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: { field: `config.${key}`, code: 'INVALID_FIELD' },
          },
        });
        expect(triggerRepo.save).not.toHaveBeenCalled();
        expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
      },
    );

    it('원시 config 로 triggerToken 을 심으면 내부 필드 경로로 400 이다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await expect(
        service.update(
          't1',
          'ws',
          {
            config: {
              interaction: {
                enabled: true,
                tokenStrategy: 'per_trigger',
                triggerToken: 'itk_planted',
              },
            },
          },
          'u',
        ),
      ).rejects.toMatchObject({
        response: {
          details: { field: 'config.interaction.triggerToken' },
        },
      });
      expect(triggerRepo.save).not.toHaveBeenCalled();
    });

    it('원시 config 의 secret:// 값은 그 경로로 400 이다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await expect(
        service.update(
          't1',
          'ws',
          { config: { custom: { refs: ['ok', 'secret://trigger/t2/x'] } } },
          'u',
        ),
      ).rejects.toMatchObject({
        response: {
          details: { field: 'config.custom.refs[1]', code: 'INVALID_FIELD' },
        },
      });
      expect(triggerRepo.save).not.toHaveBeenCalled();
    });

    it('config 를 싣지 않은 PATCH 는 저장된 config 를 건드리지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored(STORED));
      await service.update('t1', 'ws', { name: 'renamed' }, 'u');
      expect(savedConfig()).toEqual(STORED);
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
    });
  });

  describe('PATCH 의 notification — 알림 서명 시크릿 참조와 첫 발급', () => {
    beforeEach(() => build());
    const NOTIFICATION = {
      url: 'https://customer.example.com/cb',
      events: ['execution.completed'],
    } as NotificationConfigDto;

    it('참조가 있으면 행의 값을 복사하지 않고 트리거 id 로 다시 만들어 싣고 발급하지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          notification: {
            url: 'https://old.example.com',
            signing: {
              secretRef: 'secret://triggers/OTHER/notification-signing',
            },
          },
        }),
      );
      const result = await service.update(
        't1',
        'ws',
        { notification: NOTIFICATION },
        'u',
      );
      expect(savedConfig().notification).toEqual({
        ...NOTIFICATION,
        signing: { secretRef: REF },
      });
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('secrets');
    });

    it('참조도 옛 평문도 없으면 잠금 안에서 wsk_ 를 발급하고 그 응답에만 평문을 싣는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      let lockedAtRotate: string[] = [];
      secrets.rotate.mockImplementation(() => {
        lockedAtRotate = [...locks];
        return Promise.resolve();
      });
      const result = await service.update(
        't1',
        'ws',
        { notification: NOTIFICATION },
        'u',
      );
      const secret = issued(result);
      expect(secret).toMatch(/^wsk_[a-f0-9]{64}$/);
      expect(secrets.rotate).toHaveBeenCalledWith(
        REF,
        'ws',
        secret,
        TX_MANAGER,
      );
      // 판정과 시크릿 저장소 쓰기는 같은 트리거 설정 잠금 안이다.
      expect(lockedAtRotate).toHaveLength(1);
      // 그리고 같은 트랜잭션이다 — 풀 연결을 하나 더 빌리지 않는다.
      expect(rotateManagerHoldsTheLock()).toBe(true);
      expect(savedConfig().notification).toEqual({
        ...NOTIFICATION,
        signing: { secretRef: REF },
      });
      // 응답의 config 에는 참조가 나가지 않는다(시크릿 저장소 규칙 4).
      expect(
        (result.config.notification as { signing?: unknown }).signing,
      ).not.toHaveProperty('secretRef');
    });

    it('참조가 없고 행에 옛 평문이 있으면 발급하지 않고 그 평문을 시크릿 저장소로 옮긴다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          notification: {
            url: 'https://old.example.com',
            signing: { algorithm: 'hmac-sha256', secret: 'legacy-plain' },
          },
        }),
      );
      const result = await service.update(
        't1',
        'ws',
        { notification: NOTIFICATION },
        'u',
      );
      expect(secrets.rotate).toHaveBeenCalledWith(
        REF,
        'ws',
        'legacy-plain',
        TX_MANAGER,
      );
      expect(result).not.toHaveProperty('secrets');
      expect(savedConfig().notification).toEqual({
        ...NOTIFICATION,
        signing: { secretRef: REF },
      });
    });

    it('옛 평문이 빈 문자열이면 없는 것으로 보고 발급한다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({ notification: { signing: { secret: '' } } }),
      );
      const result = await service.update(
        't1',
        'ws',
        { notification: NOTIFICATION },
        'u',
      );
      expect(issued(result)).toMatch(/^wsk_[a-f0-9]{64}$/);
      expect(secrets.rotate).not.toHaveBeenCalledWith(
        REF,
        'ws',
        '',
        expect.anything(),
      );
    });

    // 시크릿 저장소는 공백만 있는 평문을 거부한다(NERV Task `CLE-T-94Z6A5`). 그 값을 옮기려 들면 이 PATCH 가
    // 트랜잭션 롤백으로 500 이 되어 그 트리거의 알림 설정을 바꿀 수 없다.
    it('옛 평문이 공백만 있으면 없는 것으로 보고 발급한다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({ notification: { signing: { secret: ' \t ' } } }),
      );
      secrets.rotate.mockImplementation(
        (_ref: string, _ws: string, plaintext: string) =>
          plaintext.trim() === ''
            ? Promise.reject(new Error('빈 값은 저장하지 않습니다.'))
            : Promise.resolve(),
      );
      const result = await service.update(
        't1',
        'ws',
        { notification: NOTIFICATION },
        'u',
      );
      const secret = issued(result);
      expect(secret).toMatch(/^wsk_[a-f0-9]{64}$/);
      expect(secrets.rotate).toHaveBeenCalledTimes(1);
      expect(secrets.rotate).toHaveBeenCalledWith(
        REF,
        'ws',
        secret,
        TX_MANAGER,
      );
      expect(savedConfig().notification).toEqual({
        ...NOTIFICATION,
        signing: { secretRef: REF },
      });
    });

    it('참조가 secret:// 형식이 아니면 없는 것으로 보고 발급한다(규칙 24)', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({ notification: { signing: { secretRef: 'not-a-ref' } } }),
      );
      const result = await service.update(
        't1',
        'ws',
        { notification: NOTIFICATION },
        'u',
      );
      expect(issued(result)).toMatch(/^wsk_[a-f0-9]{64}$/);
    });

    // `notification: null` 은 블록 해제 계약이다(`nullable: true`). null 로 저장하지 않고 `config` 에서 키를 지운다.
    // `(next ?? {})` 로 껍데기를 만들면 지우려던 설정이 `{ signing }` 으로 남고 시크릿까지 발급된다.
    // 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE-API#patch-본문-계약). NERV Task `CLE-T-73W6NQ`.
    it('notification: null 은 껍데기를 만들지도 시크릿을 발급하지도 않고 키를 지운다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      const result = await service.update(
        't1',
        'ws',
        { notification: null },
        'u',
      );
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(savedConfig()).not.toHaveProperty('notification');
      expect(result).not.toHaveProperty('secrets');
    });

    it('notification: null 은 저장된 알림 설정을 지우고 시크릿을 발급하지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          notification: {
            url: 'https://hooks.example.com/n',
            signing: { secretRef: REF },
          },
        }),
      );
      const result = await service.update(
        't1',
        'ws',
        { notification: null },
        'u',
      );
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(savedConfig()).not.toHaveProperty('notification');
      expect(result).not.toHaveProperty('secrets');
    });

    // 해제한 알림의 서명 시크릿은 남기지 않는다(NERV Task `CLE-T-919WVA`, 2026-11-26 사용자 결정).
    // 교체 대기 값(`notification_secret_v2` · 교체 시각)은 잠금 안에서 함께 비우고 시크릿 저장소 행은 커밋 뒤 지운다.
    // v2 를 남기면 알림을 다시 붙인 뒤 승격 크론이 옛 v2 로 새로 발급한 시크릿을 덮는다.
    describe('notification: null 해제 — 남은 서명 시크릿 정리', () => {
      function storedWithRotation(config: Record<string, unknown>): Trigger {
        return {
          ...stored(config),
          notificationSecretV2: 'wsk_pending_v2',
          notificationRotatedAt: new Date('2026-11-26T00:00:00Z'),
        } as Trigger;
      }

      /** `save` 에 넘긴 부분 객체. 이 요청이 바꾸는 컬럼만 실린다. */
      function savedPatch(): Record<string, unknown> {
        const calls = (triggerRepo.save as jest.Mock).mock.calls;
        return calls[calls.length - 1][0] as Record<string, unknown>;
      }

      /** 커밋 뒤 정리가 다시 읽는 행. 정리는 `config` 만 골라 읽는다. */
      let afterCommitReads = 0;
      function afterCommitRow(config: Record<string, unknown>): void {
        afterCommitReads = 0;
        const locked = triggerRepo.findOne.getMockImplementation();
        triggerRepo.findOne.mockImplementation(((options: {
          select?: { config?: boolean };
        }) => {
          if (options?.select?.config) {
            afterCommitReads += 1;
            return Promise.resolve(stored(config));
          }
          return locked?.(options as never);
        }) as never);
      }

      it('교체 유예 중이면 잠금 안 저장에서 v2 와 교체 시각을 함께 비운다', async () => {
        triggerRepo.findOne.mockResolvedValue(
          storedWithRotation({
            notification: {
              url: 'https://hooks.example.com/n',
              signing: { secretRef: REF },
            },
          }),
        );
        await service.update('t1', 'ws', { notification: null }, 'u');
        expect(savedPatch()).toMatchObject({
          notificationSecretV2: null,
          notificationRotatedAt: null,
        });
        expect(savedConfig()).not.toHaveProperty('notification');
      });

      it('교체 대기 값이 없으면 그 컬럼을 저장 대상에 싣지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(
          stored({
            notification: {
              url: 'https://hooks.example.com/n',
              signing: { secretRef: REF },
            },
          }),
        );
        await service.update('t1', 'ws', { notification: null }, 'u');
        expect(savedPatch()).not.toHaveProperty('notificationSecretV2');
        expect(savedPatch()).not.toHaveProperty('notificationRotatedAt');
      });

      it('커밋 뒤 설정 잠금 안에서 다시 읽고 서명 시크릿 행을 지운다', async () => {
        triggerRepo.findOne.mockResolvedValue(
          stored({
            notification: {
              url: 'https://hooks.example.com/n',
              signing: { secretRef: REF },
            },
          }),
        );
        afterCommitRow({});
        await service.update('t1', 'ws', { notification: null }, 'u');
        expect(secrets.delete).toHaveBeenCalledWith(REF, TX_MANAGER);
        // 저장(커밋) 뒤에 지운다.
        expect(callOrder(triggerRepo.save)).toBeLessThan(
          callOrder(secrets.delete),
        );
        // 지우는 트랜잭션도 같은 트리거의 설정 잠금을 잡는다(저장 · 정리 두 번).
        expect(locks).toHaveLength(2);
        const manager = secrets.delete.mock.calls[0][1] as {
          query: jest.Mock;
        };
        expect(
          manager.query.mock.calls.some(
            ([sql]) =>
              typeof sql === 'string' && sql.includes('pg_advisory_xact_lock'),
          ),
        ).toBe(true);
      });

      // 커밋과 정리 사이에 다른 PATCH 가 알림을 다시 붙이면 같은 참조에 새 시크릿을 발급한다. 그 행을 지우면
      // 사용자가 방금 받은 시크릿이 사라진다.
      it('그 사이 알림을 다시 붙였으면 시크릿 행을 지우지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(
          stored({
            notification: {
              url: 'https://hooks.example.com/n',
              signing: { secretRef: REF },
            },
          }),
        );
        afterCommitRow({
          notification: {
            url: 'https://hooks.example.com/again',
            signing: { secretRef: REF },
          },
        });
        await service.update('t1', 'ws', { notification: null }, 'u');
        // 대역이 실제로 쓰였을 때만 «지우지 않는다» 단언이 의미가 있다(select 모양이 바뀌면 여기서 깨진다).
        expect(afterCommitReads).toBe(1);
        expect(secrets.delete).not.toHaveBeenCalled();
      });

      it('커밋 뒤 삭제가 실패해도 응답은 성공이고 warn 만 남긴다', async () => {
        triggerRepo.findOne.mockResolvedValue(
          stored({
            notification: {
              url: 'https://hooks.example.com/n',
              signing: { secretRef: REF },
            },
          }),
        );
        afterCommitRow({});
        secrets.delete.mockRejectedValueOnce(new Error('secret store down'));
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        let warnings: unknown[];
        try {
          const result = await service.update(
            't1',
            'ws',
            { notification: null },
            'u',
          );
          expect(result.config).not.toHaveProperty('notification');
          warnings = warn.mock.calls.map((call) => call[0]);
        } finally {
          warn.mockRestore();
        }
        expect(warnings).toContainEqual(
          expect.stringContaining('secret store down'),
        );
      });

      it('notification 을 싣지 않은 PATCH 는 시크릿 행을 지우지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(stored({}));
        await service.update('t1', 'ws', { name: 'renamed' }, 'u');
        expect(secrets.delete).not.toHaveBeenCalled();
      });

      // 방어: 이미 해제된 옛 행이나 해제 뒤 교체(`rotate-secret`)가 끼어든 행에는 v2 가 남아 있다. 다시 붙이면서
      // 첫 시크릿을 발급할 때 그 v2 를 비우지 않으면 승격 크론이 새 시크릿을 옛 v2 로 덮는다.
      it('다시 붙이며 첫 시크릿을 발급하면 남은 v2 와 교체 시각을 비운다', async () => {
        triggerRepo.findOne.mockResolvedValue(storedWithRotation({}));
        const result = await service.update(
          't1',
          'ws',
          { notification: NOTIFICATION },
          'u',
        );
        expect(issued(result)).toMatch(/^wsk_[a-f0-9]{64}$/);
        expect(savedPatch()).toMatchObject({
          notificationSecretV2: null,
          notificationRotatedAt: null,
        });
      });

      it('참조가 있는 알림을 바꾸는 PATCH 는 진행 중인 교체를 건드리지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(
          storedWithRotation({
            notification: {
              url: 'https://old.example.com',
              signing: { secretRef: REF },
            },
          }),
        );
        await service.update('t1', 'ws', { notification: NOTIFICATION }, 'u');
        expect(savedPatch()).not.toHaveProperty('notificationSecretV2');
        expect(savedPatch()).not.toHaveProperty('notificationRotatedAt');
        expect(secrets.delete).not.toHaveBeenCalled();
      });
    });

    it('notification 을 싣지 않은 PATCH 는 발급하지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      const result = await service.update('t1', 'ws', { name: 'renamed' }, 'u');
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('secrets');
    });

    // 시크릿 쓰기가 설정 잠금을 쥔 트랜잭션 안이라 저장이 실패하면 함께 롤백된다 — 따로 되돌리는 코드가 없다.
    // 풀에서 연결을 하나 더 빌려 쓰면(매니저를 넘기지 않으면) 이 보장이 사라지고 고아 시크릿이 남는다.
    it('저장이 실패하면 던지고 비밀을 따로 지우지 않는다(같은 트랜잭션이라 롤백된다)', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      (triggerRepo.save as jest.Mock).mockRejectedValueOnce(
        new Error('insert or update on table violates foreign key'),
      );
      await expect(
        service.update('t1', 'ws', { notification: NOTIFICATION }, 'u'),
      ).rejects.toThrow();
      expect(secrets.rotate).toHaveBeenCalledTimes(1);
      expect(rotateManagerHoldsTheLock()).toBe(true);
      expect(secrets.deleteByPrefix).not.toHaveBeenCalled();
    });
  });

  // 근거: [트리거 관리 「동시 쓰기 직렬화」](CLE-TRIG-MANAGE#동시-쓰기-직렬화), [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙),
  // NERV Task `CLE-T-EQDYC1`. 생성은 INSERT · 잠금 · 시크릿 저장소 쓰기 · config 쓰기를 한 트랜잭션에서 한다. 중간에 실패하면
  // 행도 시크릿도 남지 않으므로 커밋 뒤 되돌리는 보상이 없다.
  describe('create — 한 트랜잭션의 INSERT 와 일회성 평문 발급', () => {
    beforeEach(() => build());
    const NOTIFICATION = {
      url: 'https://customer.example.com/cb',
      events: ['execution.completed'],
    } as NotificationConfigDto;
    const PER_TRIGGER_ON = {
      enabled: true,
      tokenStrategy: 'per_trigger',
    } as InteractionConfigDto;

    /** 실제 TypeORM 처럼 INSERT 한 엔티티에 id 를 채워 돌려준다. */
    function insertsWithId(): void {
      (triggerRepo.save as jest.Mock).mockImplementation((x: Trigger) =>
        Promise.resolve({ ...x, id: 't1' }),
      );
    }

    function create(
      extra: Record<string, unknown>,
    ): ReturnType<TriggersService['create']> {
      return service.create(
        'ws',
        { workflowId: 'wf-1', type: 'webhook', name: 'hook', ...extra },
        'u',
      );
    }

    function transactionCount(): number {
      return (
        (triggerRepo.manager as unknown as { transaction: jest.Mock })
          .transaction as jest.Mock
      ).mock.calls.length;
    }

    /** 시크릿 저장소 쓰기에 넘긴 트랜잭션 매니저. INSERT · config 쓰기가 같은 매니저로 갔는지 볼 때 쓴다. */
    function rotateManager(): { save: jest.Mock; update: jest.Mock } {
      return secrets.rotate.mock.calls[0][3] as {
        save: jest.Mock;
        update: jest.Mock;
      };
    }

    function writtenConfig(): Record<string, Record<string, unknown>> {
      const calls = (triggerRepo.update as jest.Mock).mock.calls;
      return (calls[calls.length - 1][1] as { config: never }).config;
    }

    function interactionTokenOf(result: unknown): string | undefined {
      return (result as { secrets?: { interactionToken?: string } }).secrets
        ?.interactionToken;
    }

    it('notification 이 있으면 INSERT · 잠금 · 시크릿 쓰기 · config 쓰기를 한 트랜잭션에서 하고 생성 응답에만 평문을 싣는다', async () => {
      insertsWithId();
      const result = await create({ notification: NOTIFICATION });
      const secret = issued(result);
      expect(secret).toMatch(/^wsk_[a-f0-9]{64}$/);
      expect(secrets.rotate).toHaveBeenCalledWith(
        REF,
        'ws',
        secret,
        TX_MANAGER,
      );
      expect(transactionCount()).toBe(1);
      // INSERT 와 시크릿 쓰기, config 쓰기가 같은 트랜잭션 매니저로 갔다. 그래서 어느 단계가 던져도 함께 롤백된다.
      expect(rotateManager().save).toHaveBeenCalledWith(
        Trigger,
        expect.objectContaining({ name: 'hook' }),
      );
      expect(rotateManager().update).toHaveBeenCalledWith(
        Trigger,
        { id: 't1' },
        expect.objectContaining({
          config: expect.objectContaining({
            notification: expect.objectContaining({
              signing: { secretRef: REF },
            }),
          }),
        }),
      );
      expect(rotateManagerHoldsTheLock()).toBe(true);
      expect(locks).toHaveLength(1);
      expect(callOrder(triggerRepo.save)).toBeLessThan(
        callOrder(secrets.rotate),
      );
      expect(secrets.deleteByPrefix).not.toHaveBeenCalled();
    });

    it('per_trigger 인터랙션을 켜서 만들면 itk_ 를 발급해 저장하고 생성 응답에만 평문을 싣는다', async () => {
      insertsWithId();
      const result = await create({ interaction: PER_TRIGGER_ON });
      const token = interactionTokenOf(result);
      expect(token).toMatch(/^itk_[a-f0-9]{64}$/);
      expect(result.secrets).not.toHaveProperty('notificationSigningSecret');
      expect(writtenConfig().interaction).toEqual({
        enabled: true,
        tokenStrategy: 'per_trigger',
        triggerToken: token,
      });
      expect(transactionCount()).toBe(1);
      expect(locks).toHaveLength(1);
      // 응답의 config 에는 토큰이 나가지 않는다(시크릿 저장소 규칙 4). 평문은 secrets 에만 있다.
      expect(result.config.interaction).not.toHaveProperty('triggerToken');
      expect(secrets.rotate).not.toHaveBeenCalled();
    });

    // 인터랙션은 top-level `interaction` 으로만 받는다(NERV Task `CLE-T-EA7B5M`).
    it('원시 config 의 interaction 은 400 이고 INSERT 하지 않는다', async () => {
      insertsWithId();
      await expect(
        create({
          config: {
            interaction: { enabled: true, tokenStrategy: 'per_trigger' },
          },
        }),
      ).rejects.toMatchObject({
        response: { details: { field: 'config.interaction' } },
      });
      expect(triggerRepo.save).not.toHaveBeenCalled();
      expect(transactionCount()).toBe(0);
    });

    it.each([
      [
        '인터랙션을 끈 per_trigger',
        { enabled: false, tokenStrategy: 'per_trigger' },
      ],
      ['per_execution', { enabled: true, tokenStrategy: 'per_execution' }],
    ])('%s 는 itk_ 를 발급하지 않는다', async (_label, interaction) => {
      insertsWithId();
      const result = await create({ interaction });
      expect(result).not.toHaveProperty('secrets');
      expect(writtenConfig().interaction).not.toHaveProperty('triggerToken');
    });

    it('notification 과 per_trigger 인터랙션을 함께 실으면 두 평문을 함께 싣고 감사에는 종류 이름만 남긴다', async () => {
      insertsWithId();
      const result = await create({
        notification: NOTIFICATION,
        interaction: PER_TRIGGER_ON,
      });
      const secret = issued(result);
      const token = interactionTokenOf(result);
      expect(secret).toMatch(/^wsk_/);
      expect(token).toMatch(/^itk_/);
      expect(transactionCount()).toBe(1);
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'trigger.created',
          resourceId: 't1',
          details: {
            type: 'webhook',
            issuedSecrets: ['notificationSigningSecret', 'interactionToken'],
          },
        }),
      );
      // 평문 값은 감사에 싣지 않는다.
      const audited = JSON.stringify(auditRecord.mock.calls);
      expect(audited).not.toContain(secret);
      expect(audited).not.toContain(token);
      // 감사는 커밋 뒤에 남긴다. 트랜잭션 안의 쓰기보다 앞서면 롤백된 생성이 감사에 남는다.
      expect(callOrder(secrets.rotate)).toBeLessThan(callOrder(auditRecord));
    });

    it('notification · interaction 이 없으면 INSERT 하나로 끝나고 잠금도 config 쓰기도 없으며 감사에 발급 표시가 없다', async () => {
      insertsWithId();
      const result = await create({});
      expect(result).not.toHaveProperty('secrets');
      expect(locks).toHaveLength(0);
      expect(triggerRepo.update).not.toHaveBeenCalled();
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'trigger.created',
          details: { type: 'webhook' },
        }),
      );
    });

    // 실패 주입. 생성 트랜잭션 안의 어느 단계가 실패해도 예외가 그대로 나가 트랜잭션이 롤백된다. INSERT 도 같은
    // 트랜잭션이므로 행이 남지 않는다. 그래서 커밋 뒤 비밀을 지우는 보상이 없고, 생기지 않은 트리거의 감사도 없다.
    it.each([
      [
        '시크릿 저장소 쓰기가 던짐',
        () =>
          secrets.rotate.mockRejectedValueOnce(new Error('secret store down')),
      ],
      [
        'config 쓰기가 던짐',
        () =>
          (triggerRepo.update as jest.Mock).mockRejectedValueOnce(
            new Error('db down'),
          ),
      ],
      [
        'config 쓰기가 0행',
        () =>
          (triggerRepo.update as jest.Mock).mockResolvedValueOnce({
            affected: 0,
          }),
      ],
    ])(
      '%s 이면 생성이 실패하고 행 · 시크릿 · 감사가 남지 않는다',
      async (_label, inject) => {
        insertsWithId();
        inject();
        await expect(
          create({ notification: NOTIFICATION, interaction: PER_TRIGGER_ON }),
        ).rejects.toThrow();
        expect(transactionCount()).toBe(1);
        // INSERT 가 시크릿 쓰기와 같은 트랜잭션 매니저로 갔다. 트랜잭션이 롤백되면 그 행도 사라진다.
        expect(rotateManager().save).toHaveBeenCalledTimes(1);
        expect(rotateManagerHoldsTheLock()).toBe(true);
        expect(secrets.deleteByPrefix).not.toHaveBeenCalled();
        expect(auditRecord).not.toHaveBeenCalled();
      },
    );

    // 옛 평문 `signing.secret` 을 새로 받던 유일한 경로다. 이미 저장된 옛 평문은 PATCH 저장 뒤 정규화가 옮긴다
    // (NERV Task `CLE-T-EA7B5M`).
    it('원시 config 로 옛 평문 notification 을 보내면 400 이고 INSERT · 시크릿 쓰기를 하지 않는다', async () => {
      const rawNotification = {
        url: 'https://customer.example.com/cb',
        signing: { algorithm: 'hmac-sha256', secret: 'caller-plain' },
      };
      (triggerRepo.save as jest.Mock).mockImplementation((x: Trigger) =>
        Promise.resolve({ ...x, id: 't1' }),
      );
      const rejection = service.create(
        'ws',
        {
          workflowId: 'wf-1',
          type: 'webhook',
          name: 'hook',
          config: { notification: rawNotification },
        },
        'u',
      );
      await expect(rejection).rejects.toMatchObject({
        response: {
          details: { field: 'config.notification', code: 'INVALID_FIELD' },
        },
      });
      await expect(rejection).rejects.not.toThrow('caller-plain');
      expect(triggerRepo.save).not.toHaveBeenCalled();
      expect(secrets.rotate).not.toHaveBeenCalled();
    });
  });

  describe('트리거 단위 토큰이 무효가 될 때 SSE 스트림 닫기', () => {
    beforeEach(() => build());

    it('revoke-token 은 쓰기 뒤 그 트리거의 itk 스트림을 닫는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: {
            enabled: true,
            tokenStrategy: 'per_trigger',
            triggerToken: 'itk_old',
          },
        }),
      );
      await service.revokePerTriggerToken('t1', 'ws', 'u');
      expect(closer.closeTriggerTokenStreams).toHaveBeenCalledWith(['t1']);
      // **쓴 뒤에** 닫는다. 토큰이 무효가 되기 전에 닫으면 클라이언트가 곧바로 다시 연결해 옛 토큰으로 통과한다 — 닫기가
      // 쓰기보다 앞서도 호출 여부만 보는 단언은 통과한다.
      expect(callOrder(triggerRepo.update)).toBeLessThan(
        callOrder(closer.closeTriggerTokenStreams),
      );
      // 감사 기록을 기다리지 않고 커밋 직후 닫는다 — 옛 토큰 스트림이 열려 있는 창을 줄인다.
      expect(callOrder(closer.closeTriggerTokenStreams)).toBeLessThan(
        callOrder(auditRecord),
      );
    });

    // 선조회(`findById`)는 잠금 밖이다. 그 뒤 PATCH 가 전략을 바꾸고 토큰을 지웠으면 재발급이 새 토큰을
    // `per_trigger` 가 아닌 설정에 써 넣어, 나중에 `per_trigger` 로 돌아올 때 되살아난다.
    it('revoke-token 은 잠금 안에서 전략이 바뀐 것을 보면 400 이고 쓰지도 닫지도 않는다', async () => {
      const perTrigger = stored({
        interaction: {
          enabled: true,
          tokenStrategy: 'per_trigger',
          triggerToken: 'itk_old',
        },
      });
      await build({
        freshFindOne: () =>
          Promise.resolve(
            stored({
              interaction: { enabled: true, tokenStrategy: 'per_execution' },
            }),
          ),
      });
      triggerRepo.findOne.mockResolvedValue(perTrigger);
      await expect(
        service.revokePerTriggerToken('t1', 'ws', 'u'),
      ).rejects.toMatchObject({
        response: { code: 'NOT_PER_TRIGGER_STRATEGY' },
      });
      expect(triggerRepo.update).not.toHaveBeenCalled();
      expect(closer.closeTriggerTokenStreams).not.toHaveBeenCalled();
    });

    it('revoke-token 은 per_trigger 가 아닌 설정이면 잠금 없이 400 이다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          interaction: { enabled: true, tokenStrategy: 'per_execution' },
        }),
      );
      await expect(
        service.revokePerTriggerToken('t1', 'ws', 'u'),
      ).rejects.toMatchObject({
        response: { code: 'NOT_PER_TRIGGER_STRATEGY' },
      });
      expect(locks).toHaveLength(0);
    });

    it('삭제는 커밋 뒤 그 트리거의 itk 스트림을 닫는다', async () => {
      triggerRepo.findOne.mockResolvedValue(stored({}));
      (triggerRepo as unknown as { remove: jest.Mock }).remove = jest.fn();
      await service.remove('t1', 'ws', 'u');
      expect(closer.closeTriggerTokenStreams).toHaveBeenCalledWith(['t1']);
    });
  });

  describe('시크릿 교체와 승격의 잠금', () => {
    beforeEach(() => build());

    it('rotate-secret 은 트리거 설정 잠금 안에서 v2 컬럼만 쓴다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({ notification: { url: 'https://x.com/cb' } }),
      );
      let lockedAtWrite: string[] = [];
      (triggerRepo.update as jest.Mock).mockImplementation(() => {
        lockedAtWrite = [...locks];
        return Promise.resolve({ affected: 1 });
      });
      const result = await service.rotateNotificationSecret('t1', 'ws', 'u');
      expect(lockedAtWrite).toHaveLength(1);
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: 't1' },
        {
          notificationSecretV2: result.secret,
          notificationRotatedAt: expect.any(Date),
        },
      );
      // 응답의 교체 시각은 저장한 시각과 같은 값이다.
      const written = (triggerRepo.update as jest.Mock).mock.calls[0][1] as {
        notificationRotatedAt: Date;
      };
      expect(result.rotatedAt).toBe(
        written.notificationRotatedAt.toISOString(),
      );
    });

    it('rotate-secret 은 잠금 안에서 행이 사라졌으면 404 다', async () => {
      await build({ freshFindOne: () => Promise.resolve(null) });
      triggerRepo.findOne.mockResolvedValue(
        stored({ notification: { url: 'https://x.com/cb' } }),
      );
      await expect(
        service.rotateNotificationSecret('t1', 'ws', 'u'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(triggerRepo.update).not.toHaveBeenCalled();
    });

    function mockCandidates(candidates: Trigger[]): { select: jest.Mock } {
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(candidates),
      };
      (triggerRepo.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      return qb;
    }

    // 후보 조회는 고를 값(v2)과 id 만 읽는다. 판정에 쓰는 행은 잠금 안에서 다시 읽는다(NERV Task `CLE-T-EQDYC1`).
    it('승격 후보 조회는 id 와 v2 컬럼만 읽는다', async () => {
      const qb = mockCandidates([]);
      await service.promoteRotatedNotificationSecrets();
      expect(qb.select).toHaveBeenCalledWith([
        't.id',
        't.notificationSecretV2',
      ]);
    });

    it('승격은 잠금 안에서 v2 가 고른 값과 같을 때만 정식 참조로 옮긴다', async () => {
      const picked = stored({ notification: { url: 'https://x.com/cb' } });
      picked.notificationSecretV2 = 'wsk_picked';
      picked.notificationRotatedAt = new Date(0);
      mockCandidates([picked]);
      // 고른 뒤 그사이 재교체가 v2 를 덮었다.
      const reRotated = stored({ notification: { url: 'https://x.com/cb' } });
      reRotated.notificationSecretV2 = 'wsk_rerotated';
      triggerRepo.findOne.mockResolvedValue(reRotated);
      const result = await service.promoteRotatedNotificationSecrets();
      expect(result.promoted).toBe(0);
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(triggerRepo.update).not.toHaveBeenCalled();
    });

    it('승격의 정식 참조 쓰기는 잠금 안에서 한다', async () => {
      const picked = stored({ notification: { url: 'https://x.com/cb' } });
      picked.notificationSecretV2 = 'wsk_picked';
      picked.notificationRotatedAt = new Date(0);
      mockCandidates([picked]);
      triggerRepo.findOne.mockResolvedValue(picked);
      let lockedAtRotate: string[] = [];
      secrets.rotate.mockImplementation(() => {
        lockedAtRotate = [...locks];
        return Promise.resolve();
      });
      const result = await service.promoteRotatedNotificationSecrets();
      expect(result.promoted).toBe(1);
      expect(secrets.rotate).toHaveBeenCalledWith(
        REF,
        'ws',
        'wsk_picked',
        TX_MANAGER,
      );
      expect(lockedAtRotate).toHaveLength(1);
      expect(rotateManagerHoldsTheLock()).toBe(true);
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: 't1' },
        expect.objectContaining({
          notificationSecretV2: null,
          notificationRotatedAt: null,
        }),
      );
    });
  });
});

/**
 * 채팅 채널 트리거를 켜고 끌 때(NERV Task `CLE-T-PXTGVQ`).
 *
 * 채팅 채널 REQ-CHAT-003 · 005 · 070, R-CC-29: 켜고 끄는 PATCH 는 `setupChannel()` ·
 * `teardownChannel()` 을 부르지 않고 저장된 설정 · 서명 자료를 그대로 둔다. 켠 PATCH 는 커밋 뒤
 * 트리거 단위 listener 레지스트리(`ChannelListenerRegistry`)에 등록하고, 끈 PATCH 는 해제하지
 * 않는다. 레지스트리는 진짜를 쓴다 — «두 번 켜도 항목이 하나» 는 대역으로 볼 수 없다.
 */
describe('TriggersService — 채팅 채널 트리거를 켜고 끌 때의 listener 레지스트리 (CLE-T-PXTGVQ)', () => {
  const BOT_TOKEN_REF = 'secret://triggers/trig-a/bot-token';
  const SIGNING_REF = 'secret://triggers/trig-a/inbound-signing';

  const chatChannelConfig = () => ({
    chatChannel: {
      provider: 'slack',
      botTokenRef: BOT_TOKEN_REF,
      inboundSigningRef: SIGNING_REF,
    },
  });

  const row = (overrides: Record<string, unknown> = {}) =>
    ({
      id: 'trig-a',
      workspaceId: 'ws-1',
      type: 'webhook',
      endpointPath: 'hook-a',
      isActive: false,
      config: chatChannelConfig(),
      chatChannelHealth: 'healthy',
      chatChannelLastError: null,
      ...overrides,
    }) as unknown as Trigger;

  async function makeService(
    current: Trigger | null,
    opts: { saveRejects?: boolean; setupChannelRejects?: boolean } = {},
  ) {
    const adapter = {
      setupChannel: opts.setupChannelRejects
        ? jest.fn().mockRejectedValue(new Error('provider down'))
        : jest.fn().mockResolvedValue({ configUpdates: {} }),
      teardownChannel: jest.fn().mockResolvedValue(undefined),
    };
    const repoMock = {
      findOne: jest.fn().mockResolvedValue(current),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: opts.saveRejects
        ? jest.fn().mockRejectedValue(new Error('commit failed'))
        : jest.fn((t: Trigger) => Promise.resolve(t)),
      create: jest.fn((t: unknown) => t),
      createQueryBuilder: jest.fn(),
    };
    // 실제 레지스트리를 쓰되 다른 인스턴스와의 통신(Redis)은 흉내 낸다.
    const listenerBus = {
      onChange: jest.fn(),
      publish: jest.fn().mockResolvedValue(undefined),
    } as unknown as ChannelListenerBus;
    const listenerRegistry = new ChannelListenerRegistry(listenerBus);
    jest.spyOn(listenerRegistry, 'register');
    jest.spyOn(listenerRegistry, 'unregister');
    const providers = createBaseProviders(repoMock);
    overrideProvider(providers, ChannelListenerRegistry, listenerRegistry);
    overrideProvider(providers, ChannelAdapterRegistry, {
      has: jest.fn().mockReturnValue(true),
      get: jest.fn().mockReturnValue(adapter),
    });
    const moduleRef = await Test.createTestingModule({ providers }).compile();
    return {
      service: moduleRef.get(TriggersService),
      binder: moduleRef.get(ChatChannelBinderService),
      secrets: moduleRef.get(SecretResolverService) as unknown as Record<
        string,
        jest.Mock
      >,
      repoMock,
      adapter,
      listenerRegistry,
    };
  }

  /** 창 1 이 저장한 `config`. */
  const savedConfig = (repoMock: { save: jest.Mock }) =>
    (repoMock.save.mock.calls.at(-1)?.[0] as { config?: unknown } | undefined)
      ?.config;

  it('켠 PATCH 는 커밋 뒤 레지스트리에 등록한다 — 꺼진 채 재시작을 넘긴 트리거', async () => {
    // 재시작 뒤라 레지스트리가 비어 있다(부팅 때의 일괄 등록은 활성 트리거만 고른다).
    const { service, listenerRegistry } = await makeService(row());
    expect(listenerRegistry.has('trig-a')).toBe(false);

    await service.update('trig-a', 'ws-1', { isActive: true }, 'u-1');

    expect(listenerRegistry.get('trig-a')?.provider).toBe('slack');
  });

  it.each([true, false])(
    '켜고 끄는 PATCH 는 setup · teardown 을 부르지 않고 설정 · 서명 자료를 그대로 둔다 (isActive=%s)',
    async (isActive) => {
      const { service, binder, secrets, repoMock, adapter } = await makeService(
        row({ isActive: !isActive }),
      );
      const setupSpy = jest.spyOn(binder, 'setupChatChannel');
      const teardownSpy = jest.spyOn(binder, 'teardownChatChannel');

      await service.update('trig-a', 'ws-1', { isActive }, 'u-1');

      expect(setupSpy).not.toHaveBeenCalled();
      expect(teardownSpy).not.toHaveBeenCalled();
      expect(adapter.setupChannel).not.toHaveBeenCalled();
      expect(adapter.teardownChannel).not.toHaveBeenCalled();
      expect(savedConfig(repoMock)).toEqual(chatChannelConfig());
      expect(secrets.store).not.toHaveBeenCalled();
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(secrets.delete).not.toHaveBeenCalled();
      expect(secrets.deleteByPrefix).not.toHaveBeenCalled();
    },
  );

  it('끈 PATCH 는 레지스트리가 비어 있어도 등록하지 않는다', async () => {
    const { service, listenerRegistry } = await makeService(
      row({ isActive: true }),
    );

    await service.update('trig-a', 'ws-1', { isActive: false }, 'u-1');

    expect(listenerRegistry.register).not.toHaveBeenCalled();
    expect(listenerRegistry.size()).toBe(0);
  });

  it('끈 PATCH 는 레지스트리 항목을 해제하지 않는다 — 끄기 전에 시작한 실행의 메시지가 나가야 한다', async () => {
    const { service, listenerRegistry } = await makeService(
      row({ isActive: true }),
    );
    await listenerRegistry.register('trig-a', 'slack');

    await service.update('trig-a', 'ws-1', { isActive: false }, 'u-1');

    expect(listenerRegistry.unregister).not.toHaveBeenCalled();
    expect(listenerRegistry.has('trig-a')).toBe(true);
  });

  it('두 번 켜도 항목은 하나다', async () => {
    const { service, listenerRegistry } = await makeService(row());

    await service.update('trig-a', 'ws-1', { isActive: true }, 'u-1');
    await service.update('trig-a', 'ws-1', { isActive: true }, 'u-1');

    expect(listenerRegistry.register).toHaveBeenCalledTimes(2);
    expect(listenerRegistry.size()).toBe(1);
  });

  it('isActive 를 싣지 않은 PATCH 는 등록하지 않는다', async () => {
    const { service, listenerRegistry } = await makeService(
      row({ isActive: true }),
    );

    await service.update('trig-a', 'ws-1', { name: 'renamed' }, 'u-1');

    expect(listenerRegistry.register).not.toHaveBeenCalled();
  });

  it('채팅 채널이 없는 웹훅 트리거는 켜도 등록하지 않는다', async () => {
    const { service, listenerRegistry } = await makeService(
      row({ config: {} }),
    );

    await service.update('trig-a', 'ws-1', { isActive: true }, 'u-1');

    expect(listenerRegistry.register).not.toHaveBeenCalled();
    expect(listenerRegistry.size()).toBe(0);
  });

  it('스케줄 트리거는 켜도 등록하지 않는다', async () => {
    const { service, listenerRegistry } = await makeService(
      row({ type: 'schedule', endpointPath: null, config: {} }),
    );

    await service.update('trig-a', 'ws-1', { isActive: true }, 'u-1');

    expect(listenerRegistry.register).not.toHaveBeenCalled();
  });

  it('저장이 실패하면 등록하지 않는다', async () => {
    const { service, listenerRegistry } = await makeService(row(), {
      saveRejects: true,
    });

    await expect(
      service.update('trig-a', 'ws-1', { isActive: true }, 'u-1'),
    ).rejects.toThrow('commit failed');

    expect(listenerRegistry.register).not.toHaveBeenCalled();
  });

  it('다른 워크스페이스의 트리거라 찾지 못하면 등록하지 않는다', async () => {
    const { service, listenerRegistry } = await makeService(null);

    await expect(
      service.update('trig-a', 'ws-other', { isActive: true }, 'u-1'),
    ).rejects.toThrow();

    expect(listenerRegistry.register).not.toHaveBeenCalled();
  });

  it('chatChannel 과 함께 켰는데 setup 이 실패해도(degraded) 레지스트리에 등록한다', async () => {
    const { service, listenerRegistry, adapter } = await makeService(row(), {
      setupChannelRejects: true,
    });

    await service.update(
      'trig-a',
      'ws-1',
      {
        isActive: true,
        chatChannel: { provider: 'slack', rateLimitPerMinute: 30 },
      } as never,
      'u-1',
    );

    expect(adapter.setupChannel).toHaveBeenCalledTimes(1);
    expect(listenerRegistry.get('trig-a')?.provider).toBe('slack');
  });
});

/**
 * 웹채팅 고객 식별 설정과 시크릿 발급 · 교체(NERV Task `CLE-T-95Q05C`).
 *
 * 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE#patch-본문-계약) REQ-TRIG-064,
 * [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치](CLE-WEBCHAT-IDENTITY-SECRET) REQ-WCIDENT-002 · 003,
 * [웹채팅 고객 식별 「회원 id 출처」](CLE-WEBCHAT-IDENTITY#회원-id-출처) REQ-WCIDENT-035,
 * [감사 로그](CLE-OBS-AUDIT) REQ-AUDIT-033.
 */
describe('TriggersService — 웹채팅 고객 식별 설정과 시크릿 (CLE-T-95Q05C)', () => {
  const BASE_REF = 'secret://triggers/t1/identity-signing';
  const PREV_REF = 'secret://triggers/t1/identity-signing.v2';
  const SOURCE = { service: 'cafe24', integrationId: 'int-1' };
  const ISSUED = {
    mode: 'required',
    memberSource: SOURCE,
    maskedSecret: '***abcd',
    issuedAt: '2026-12-01T00:00:00.000Z',
    previousExpiresAt: null,
  };

  let service: TriggersService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let integrationExists: jest.Mock;
  let secrets: {
    resolve: jest.Mock;
    rotate: jest.Mock;
    delete: jest.Mock;
  };
  let auditRecord: jest.Mock;

  async function build(txOptions: TransactionMockOptions = {}): Promise<void> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...createBaseProviders(
          {
            create: jest.fn((x: Partial<Trigger>) => x as Trigger),
            save: jest.fn((x: Trigger) =>
              // 생성의 INSERT 는 id 를 채워 돌려준다(실제 TypeORM 과 같다).
              Promise.resolve({
                ...x,
                id: x.id ?? 't1',
                updatedAt: new Date(),
              }),
            ),
            findOne: jest.fn(),
            update: jest.fn().mockResolvedValue({ affected: 1 }),
            exists: jest.fn().mockResolvedValue(true),
            createQueryBuilder: jest.fn(),
          },
          txOptions,
        ),
        {
          provide: INTERACTION_STREAM_CLOSER,
          useValue: { closeTriggerTokenStreams: jest.fn().mockReturnValue(0) },
        },
      ],
    }).compile();
    service = moduleRef.get(TriggersService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    integrationExists = (
      moduleRef.get(getRepositoryToken(Integration)) as { exists: jest.Mock }
    ).exists;
    secrets = moduleRef.get(SecretResolverService);
    auditRecord = (
      moduleRef.get(AuditLogsService) as unknown as { record: jest.Mock }
    ).record;
  }

  function stored(interaction: Record<string, unknown> | undefined): Trigger {
    return {
      id: 't1',
      workspaceId: 'ws',
      type: 'webhook',
      name: 'hook',
      config: interaction === undefined ? {} : { interaction },
      notificationSecretV2: null,
      notificationRotatedAt: null,
    } as unknown as Trigger;
  }

  function webChat(identity?: Record<string, unknown>): Trigger {
    return stored({
      enabled: true,
      tokenStrategy: 'per_execution',
      ...(identity ? { identity } : {}),
    });
  }

  function savedInteraction(): Record<string, unknown> | undefined {
    const calls = (triggerRepo.save as jest.Mock).mock.calls;
    return (
      calls[calls.length - 1][0] as {
        config: { interaction?: Record<string, unknown> };
      }
    ).config.interaction;
  }

  function patch(identity: unknown): Promise<unknown> {
    return service.update(
      't1',
      'ws',
      {
        interaction: {
          enabled: true,
          tokenStrategy: 'per_execution',
          ...(identity === undefined ? {} : { identity }),
        } as InteractionConfigDto,
      },
      'u',
    );
  }

  describe('PATCH 병합 (REQ-TRIG-064)', () => {
    beforeEach(() => build());

    it('identity 를 생략하면 저장된 값을 그대로 둔다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await patch(undefined);
      expect(savedInteraction()?.identity).toEqual(ISSUED);
    });

    it('{ mode } 만 보내면 회원 id 출처와 서버 상태 키를 유지한다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await patch({ mode: 'off' });
      expect(savedInteraction()?.identity).toEqual({ ...ISSUED, mode: 'off' });
    });

    it('memberSource: null 은 출처만 지운다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await patch({ memberSource: null });
      const { memberSource: _dropped, ...rest } = ISSUED;
      expect(savedInteraction()?.identity).toEqual(rest);
    });

    it('memberSource 객체는 출처를 바꾸고 나머지는 유지한다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      const next = { service: 'cafe24', integrationId: 'int-2' };
      await patch({ memberSource: next });
      expect(savedInteraction()?.identity).toEqual({
        ...ISSUED,
        memberSource: next,
      });
    });

    it('시크릿이 없는데 optional · required 를 정하면 400 이고 저장하지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat({ mode: 'off' }));
      for (const mode of ['optional', 'required']) {
        await expect(patch({ mode })).rejects.toMatchObject({
          response: {
            code: 'VALIDATION_ERROR',
            details: [
              expect.objectContaining({
                field: 'interaction.identity.mode',
                code: 'INVALID_FIELD',
              }),
            ],
          },
        });
      }
      expect(triggerRepo.save).not.toHaveBeenCalled();
    });

    it('시크릿이 있으면 required 로 바꿀 수 있다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChat({ ...ISSUED, mode: 'off' }),
      );
      await patch({ mode: 'required' });
      expect(savedInteraction()?.identity).toEqual(ISSUED);
    });

    it('mode 를 보내지 않으면 저장된 required 와 시크릿 유무를 다시 따지지 않는다', async () => {
      // 비정상 행(시크릿 없이 required)이어도 출처만 바꾸는 요청은 받는다. 판정은 요청이 정한 mode 만 본다.
      triggerRepo.findOne.mockResolvedValue(webChat({ mode: 'required' }));
      await patch({ memberSource: null });
      expect(savedInteraction()?.identity).toEqual({ mode: 'required' });
    });

    it('잠금 안에서 다시 읽은 행 위에 합친다 — 그사이 발급한 시크릿을 지우지 않는다', async () => {
      await build({ freshFindOne: () => webChat(ISSUED) });
      triggerRepo.findOne.mockResolvedValue(webChat({ mode: 'off' }));
      await patch({ mode: 'required' });
      expect(savedInteraction()?.identity).toEqual(ISSUED);
    });

    it('interaction 의 다른 키는 통째로 바뀌어도 identity 는 남는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        stored({
          enabled: true,
          tokenStrategy: 'per_execution',
          appearance: { title: 'old' },
          identity: ISSUED,
        }),
      );
      await patch(undefined);
      expect(savedInteraction()).not.toHaveProperty('appearance');
      expect(savedInteraction()?.identity).toEqual(ISSUED);
    });
  });

  describe('interaction: null 해제', () => {
    beforeEach(() => build());

    /** 커밋 뒤 정리가 다시 읽는 행. 정리는 `select.config` 만 골라 읽는다(`type` 없이). */
    function afterCommitRow(row: Trigger | null): void {
      const locked = triggerRepo.findOne.getMockImplementation();
      triggerRepo.findOne.mockImplementation(((options: {
        select?: { config?: boolean; type?: boolean };
      }) => {
        if (options?.select?.config && !options.select.type) {
          return Promise.resolve(row);
        }
        return locked?.(options as never);
      }) as never);
    }

    it('시크릿이 있던 행이면 커밋 뒤 두 참조의 값을 지운다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      afterCommitRow(stored(undefined));
      await service.update('t1', 'ws', { interaction: null }, 'u');
      expect(savedInteraction()).toBeUndefined();
      expect(secrets.delete).toHaveBeenCalledWith(BASE_REF, expect.anything());
      expect(secrets.delete).toHaveBeenCalledWith(PREV_REF, expect.anything());
      expect(
        (triggerRepo.save as jest.Mock).mock.invocationCallOrder[0],
      ).toBeLessThan(secrets.delete.mock.invocationCallOrder[0]);
    });

    it('시크릿이 없던 행이면 지우지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat({ mode: 'off' }));
      await service.update('t1', 'ws', { interaction: null }, 'u');
      expect(secrets.delete).not.toHaveBeenCalled();
    });
  });

  describe('회원 id 출처 검사 (REQ-WCIDENT-035)', () => {
    beforeEach(() => build());

    it('수정 — 같은 워크스페이스의 조직 Cafe24 연동인지 묻는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await patch({ memberSource: SOURCE });
      expect(integrationExists).toHaveBeenCalledWith({
        where: {
          id: 'int-1',
          workspaceId: 'ws',
          serviceType: 'cafe24',
          scope: 'organization',
        },
      });
    });

    it('수정 — 범위 밖 연동이면 400 이고 저장하지 않는다(mode off 여도)', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat({ mode: 'off' }));
      integrationExists.mockResolvedValue(false);
      await expect(
        patch({ mode: 'off', memberSource: SOURCE }),
      ).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [
            expect.objectContaining({
              field: 'interaction.identity.memberSource.integrationId',
              code: 'INVALID_FIELD',
            }),
          ],
        },
      });
      expect(triggerRepo.save).not.toHaveBeenCalled();
    });

    it('출처가 없거나 null 이면 묻지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await patch({ mode: 'off' });
      await patch({ memberSource: null });
      expect(integrationExists).not.toHaveBeenCalled();
    });

    it('생성 — 범위 밖 연동이면 400 이다', async () => {
      integrationExists.mockResolvedValue(false);
      await expect(
        service.create(
          'ws',
          {
            workflowId: 'wf-1',
            type: 'webhook',
            name: 'hook',
            interaction: {
              enabled: true,
              identity: { mode: 'off', memberSource: SOURCE },
            } as InteractionConfigDto,
          },
          'u',
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [
            expect.objectContaining({
              field: 'interaction.identity.memberSource.integrationId',
            }),
          ],
        },
      });
      expect(triggerRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('생성', () => {
    beforeEach(() => build());

    function createWith(identity: Record<string, unknown>): Promise<unknown> {
      return service.create(
        'ws',
        {
          workflowId: 'wf-1',
          type: 'webhook',
          name: 'hook',
          interaction: { enabled: true, identity } as InteractionConfigDto,
        },
        'u',
      );
    }

    it('mode · memberSource 를 저장한다', async () => {
      await createWith({ mode: 'off', memberSource: SOURCE });
      const calls = (triggerRepo.update as jest.Mock).mock.calls;
      const written = (
        calls[calls.length - 1][1] as {
          config: { interaction: Record<string, unknown> };
        }
      ).config.interaction;
      expect(written.identity).toEqual({ mode: 'off', memberSource: SOURCE });
    });

    it('시크릿이 없어 optional 로 만들 수 없다(400)', async () => {
      await expect(createWith({ mode: 'optional' })).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [
            expect.objectContaining({ field: 'interaction.identity.mode' }),
          ],
        },
      });
    });
  });

  describe('rotateIdentitySecret', () => {
    beforeEach(() => build());

    it('첫 발급 — 평문은 응답에만 있고 감사에는 firstIssue · revokePrevious 만 남는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat({ mode: 'off' }));
      const result = await service.rotateIdentitySecret('t1', 'ws', 'u', false);

      expect(result.secret).toMatch(/^wci_[0-9a-f]{64}$/);
      expect(result).toEqual({
        secret: result.secret,
        maskedSecret: `***${result.secret.slice(-4)}`,
        issuedAt: expect.any(String),
        previousExpiresAt: null,
      });
      expect(secrets.rotate).toHaveBeenCalledWith(
        BASE_REF,
        'ws',
        result.secret,
        expect.anything(),
      );
      expect(auditRecord).toHaveBeenCalledTimes(1);
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws',
          userId: 'u',
          action: 'trigger.identity_secret_rotated',
          resourceType: 'trigger',
          resourceId: 't1',
          details: { type: 'webhook', firstIssue: true, revokePrevious: false },
        }),
      );
      expect(JSON.stringify(auditRecord.mock.calls)).not.toContain(
        result.secret,
      );
    });

    it('교체 + revokePrevious — 감사에 revokePrevious: true 를 남기고 직전 참조를 지운다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await service.rotateIdentitySecret('t1', 'ws', 'u', true);
      expect(secrets.delete).toHaveBeenCalledWith(PREV_REF, expect.anything());
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          details: {
            type: 'webhook',
            firstIssue: false,
            revokePrevious: true,
          },
        }),
      );
    });

    it('교체 — 감사에 직전 시크릿 평문도 남기지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      secrets.resolve.mockResolvedValue(`wci_${'d'.repeat(64)}`);
      const result = await service.rotateIdentitySecret('t1', 'ws', 'u', false);
      expect(result.previousExpiresAt).not.toBeNull();
      const audit = JSON.stringify(auditRecord.mock.calls);
      expect(audit).not.toContain('wci_');
    });

    it.each([
      ['인터랙션을 켜지 않은 웹훅', stored({ enabled: false })],
      ['인터랙션 설정이 없는 웹훅', stored(undefined)],
      [
        '웹훅이 아닌 트리거',
        { ...webChat(), type: 'schedule' } as unknown as Trigger,
      ],
    ])(
      '웹채팅 인스턴스가 아니면(%s) 400 이고 발급하지 않는다',
      async (_label, row) => {
        triggerRepo.findOne.mockResolvedValue(row);
        await expect(
          service.rotateIdentitySecret('t1', 'ws', 'u', false),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: 'VALIDATION_ERROR' },
        });
        expect(secrets.rotate).not.toHaveBeenCalled();
        expect(auditRecord).not.toHaveBeenCalled();
      },
    );

    it('없는 트리거면 404 다', async () => {
      triggerRepo.findOne.mockResolvedValue(null);
      await expect(
        service.rotateIdentitySecret('t1', 'ws', 'u', false),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'RESOURCE_NOT_FOUND' },
      });
    });

    it('잠금 안에서 다시 읽은 행이 없으면 404 이고 감사 · 평문이 없다', async () => {
      await build({ freshFindOne: () => null });
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      const err: unknown = await service
        .rotateIdentitySecret('t1', 'ws', 'u', false)
        .catch((err_: unknown) => err_);
      expect(err).toMatchObject({
        status: 404,
        response: { code: 'RESOURCE_NOT_FOUND' },
      });
      expect(
        JSON.stringify((err as { response: unknown }).response),
      ).not.toContain('wci_');
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it('쓰기가 0행이면 404 다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      secrets.resolve.mockResolvedValue(`wci_${'d'.repeat(64)}`);
      (triggerRepo.update as jest.Mock).mockResolvedValue({ affected: 0 });
      await expect(
        service.rotateIdentitySecret('t1', 'ws', 'u', false),
      ).rejects.toMatchObject({ status: 404 });
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it('그사이 인터랙션을 껐으면 400 이다', async () => {
      await build({ freshFindOne: () => stored({ enabled: false }) });
      triggerRepo.findOne.mockResolvedValue(webChat(ISSUED));
      await expect(
        service.rotateIdentitySecret('t1', 'ws', 'u', false),
      ).rejects.toMatchObject({ status: 400 });
      expect(secrets.rotate).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
    });
  });
});
