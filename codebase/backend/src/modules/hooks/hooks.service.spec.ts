import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { HooksService, WebhookInput } from './hooks.service';
import { InteractionTokenService } from '../external-interaction/interaction-token.service';
import { InteractionService } from '../external-interaction/interaction.service';
import { Trigger } from '../triggers/entities/trigger.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { ExecutionEngineService } from '../execution-engine/execution-engine.service';
import { WorkflowNotFoundError } from '../execution-engine/workflow-errors';
import { ExecutionsService } from '../executions/executions.service';
import { ChannelAdapterRegistry } from '../chat-channel/channel-adapter.registry';
import { ChannelConversationService } from '../chat-channel/channel-conversation.service';
import { ChatChannelRateLimiterService } from '../chat-channel/chat-channel-rate-limiter.service';
import { ChatChannelDedupService } from '../chat-channel/chat-channel-dedup.service';
import { ChatChannelAdapter, ChatChannelConfig } from '../chat-channel/types';
import { SURFACE_MISMATCH_DEFAULTS } from '../chat-channel/shared/language-hint-defaults';
import { buildDiscordDefaultInteractionResponse } from '../chat-channel/providers/discord/discord-interaction-response';
import { SlackAdapter } from '../chat-channel/providers/slack/slack.adapter';
import { ChatChannelInboundAuthenticator } from '../chat-channel/chat-channel-inbound-authenticator';
import { AuthConfigsService } from '../auth-configs/auth-configs.service';
import { BusinessMetricsService } from '../metrics/business-metrics.service';
import {
  signWebChatIdentity,
  WebChatIdentityService,
} from './webchat-identity.service';
import { identitySigningSecretRef } from '../triggers/webchat-identity-secret';
import { SecretResolverService } from '../secret-store/secret-resolver.service';
import { Integration } from '../integrations/entities/integration.entity';
import { TriggerParameterErrorDetail } from '../execution-engine/types/trigger-parameter.types';

describe('HooksService', () => {
  let service: HooksService;
  let triggerRepo: jest.Mocked<Repository<Trigger>>;
  let nodeRepo: jest.Mocked<Repository<Node>>;
  let workflowRepo: jest.Mocked<Repository<Workflow>>;
  let engine: jest.Mocked<ExecutionEngineService>;
  let authConfigs: { verifyWebhookRequest: jest.Mock };

  let moduleRef: any;

  beforeEach(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        HooksService,
        {
          provide: getRepositoryToken(Trigger),
          useValue: {
            findOne: jest.fn(),
            save: jest.fn(),
            update: jest.fn().mockResolvedValue({ affected: 1 }),
          },
        },
        {
          provide: getRepositoryToken(Node),
          useValue: { findOne: jest.fn() },
        },
        {
          provide: getRepositoryToken(Workflow),
          // default: 켜진 워크플로우 — 비활성 워크플로우 케이스에서 override (CLE-T-XRWFMJ).
          useValue: {
            findOne: jest.fn().mockResolvedValue({ id: 'wf1', isActive: true }),
          },
        },
        {
          provide: ExecutionEngineService,
          useValue: { execute: jest.fn() },
        },
        {
          provide: InteractionTokenService,
          useValue: {
            issuePerExecution: jest.fn(() =>
              Promise.resolve({
                token: 'iext_test',
                expiresAt: '2099-01-01T00:00:00Z',
                jti: 'jti-test',
              }),
            ),
          },
        },
        {
          provide: ChannelAdapterRegistry,
          useValue: { get: jest.fn(), has: jest.fn() },
        },
        {
          provide: ChannelConversationService,
          useValue: {
            lookup: jest.fn().mockResolvedValue(null),
            upsert: jest.fn().mockResolvedValue(undefined),
            clearExecutionIdIfMatches: jest.fn().mockResolvedValue(true),
            acquireLock: jest.fn().mockResolvedValue(true),
            releaseLock: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: ChatChannelRateLimiterService,
          // default: 한도 이내(true) — rate-limit 케이스 테스트에서 override.
          useValue: { consume: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ChatChannelDedupService,
          // default: 최초 도착(true) — CCH-SE-02 재도착 케이스에서 override.
          useValue: {
            claim: jest.fn().mockResolvedValue(true),
            release: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: InteractionService,
          useValue: { interact: jest.fn() },
        },
        {
          provide: ExecutionsService,
          // getActiveExecutionStatus 는 ExecutionsService.getStatusById 공개 메서드를 호출한다.
          // 기존 테스트는 executionRepository.findOne 으로 활성 execution 상태를 제어하므로,
          // mock getStatusById 를 그 findOne 에 위임시켜 기존 테스트 사이트 변경 없이 동작을 보존한다
          // (private 브래킷 접근을 공개 메서드로 캡슐화한 M-3 의 테스트 측 반영).
          useValue: (() => {
            const executionRepository = {
              findOne: jest.fn().mockResolvedValue(null),
            };
            return {
              stop: jest.fn(),
              executionRepository,
              // SOP 선택지 버튼(sp:)이 지금 대기의 선택지 문구를 찾는다. 기본: 대기 출력 없음.
              getWaitingConversationConfig: jest
                .fn()
                .mockResolvedValue(undefined),
              getStatusById: jest.fn(async (executionId: string) => {
                // 실제 getStatusById 와 동일: executionId 로 조회, 실패는 null 로 흡수(.catch).
                const row = (await executionRepository
                  .findOne({ where: { id: executionId } })
                  .catch(() => null)) as { status?: string } | null;
                return row?.status ?? null;
              }),
            };
          })(),
        },
        {
          provide: ChatChannelInboundAuthenticator,
          useValue: { verify: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: AuthConfigsService,
          useValue: { verifyWebhookRequest: jest.fn() },
        },
        {
          provide: BusinessMetricsService,
          useValue: { recordChatChannelInboundErrorAbsorbed: jest.fn() },
        },
        // 웹채팅 고객 식별 — 진짜 검증 서비스에 시크릿 저장소 · 통합 저장소만 mock 으로 둔다.
        WebChatIdentityService,
        {
          provide: SecretResolverService,
          useValue: { resolve: jest.fn() },
        },
        {
          provide: getRepositoryToken(Integration),
          useValue: { findOne: jest.fn().mockResolvedValue(null) },
        },
      ],
    }).compile();

    service = moduleRef.get(HooksService);
    triggerRepo = moduleRef.get(getRepositoryToken(Trigger));
    nodeRepo = moduleRef.get(getRepositoryToken(Node));
    workflowRepo = moduleRef.get(getRepositoryToken(Workflow));
    engine = moduleRef.get(ExecutionEngineService);
    authConfigs = moduleRef.get(AuthConfigsService);
  });

  const activeTrigger: Trigger = {
    id: 't1',
    workspaceId: 'ws',
    workflowId: 'wf1',
    type: 'webhook',
    name: 'hook',
    isActive: true,
    config: { authType: 'none' },
    endpointPath: 'abc',
    authConfigId: null,
    lastTriggeredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    workspace: undefined as never,
    workflow: undefined as never,
    notificationHealth: 'unknown',
    notificationLastError: null,
    notificationSecretV2: null,
    notificationRotatedAt: null,
    chatChannelHealth: 'unknown',
    chatChannelLastError: null,
    chatChannelSetupAt: null,
    chatChannelTokenV2: null,
    chatChannelRotatedAt: null,
  };

  const input: WebhookInput = {
    body: { orderId: 'o1', amount: '1500' },
    headers: {},
    query: {},
    method: 'POST',
  };

  it('throws 404 when trigger not found', async () => {
    triggerRepo.findOne.mockResolvedValue(null);
    await expect(service.handleWebhook('xxx', input)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  // 근거: [데이터 모델 개요 「참조의 소속」](CLE-PLAT-DATA#참조의-소속)
  // NERV Task `CLE-T-XYR067`. 트리거의 워크플로우가 트리거의 워크스페이스에 없으면 엔진이 거부한다.
  describe('트리거의 워크플로우가 트리거의 워크스페이스에 없을 때', () => {
    it('엔드포인트가 없을 때와 같은 404 본문으로 답하고 마지막 발화 시각을 남기지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValueOnce(null);
      const missing = await service
        .handleWebhook('xxx', input)
        .catch((err_: unknown) => err_);

      triggerRepo.findOne.mockResolvedValue(activeTrigger);
      nodeRepo.findOne.mockResolvedValue(null);
      engine.execute.mockRejectedValue(new WorkflowNotFoundError('wf1'));
      const warnSpy = jest
        .spyOn(
          (
            service as unknown as {
              logger: { warn: (...args: unknown[]) => void };
            }
          ).logger,
          'warn',
        )
        .mockImplementation(() => undefined);
      let crossWorkspace: unknown;
      let warnMessages: string[];
      try {
        crossWorkspace = await service
          .handleWebhook('abc', input)
          .catch((err_: unknown) => err_);
      } finally {
        // mockRestore 는 호출 기록을 지우므로 단언에 쓸 값을 먼저 꺼낸다.
        warnMessages = warnSpy.mock.calls.map((call) => String(call[0]));
        warnSpy.mockRestore();
      }
      // 응답은 같고 서버 로그에만 트리거를 남긴다.
      expect(warnMessages).toEqual([expect.stringContaining('t1')]);

      expect(crossWorkspace).toBeInstanceOf(NotFoundException);
      expect((crossWorkspace as NotFoundException).getResponse()).toEqual(
        (missing as NotFoundException).getResponse(),
      );
      expect(engine.execute).toHaveBeenCalledWith(
        'wf1',
        expect.anything(),
        expect.objectContaining({ workspaceId: 'ws' }),
      );
      expect(triggerRepo.update).not.toHaveBeenCalled();
    });

    it('파라미터 스키마도 트리거의 워크스페이스 안에서만 읽는다', async () => {
      triggerRepo.findOne.mockResolvedValue(activeTrigger);
      nodeRepo.findOne.mockResolvedValue(null);
      engine.execute.mockResolvedValue('exec-1');

      await service.handleWebhook('abc', input);

      expect(nodeRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            workflowId: 'wf1',
            workflow: { workspaceId: 'ws' },
          }),
        }),
      );
    });

    it('다른 실행 에러는 404 로 바꾸지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(activeTrigger);
      nodeRepo.findOne.mockResolvedValue(null);
      const boom = new Error('queue down');
      engine.execute.mockRejectedValue(boom);

      await expect(service.handleWebhook('abc', input)).rejects.toBe(boom);
    });
  });

  it('throws 410 when trigger inactive', async () => {
    triggerRepo.findOne.mockResolvedValue({
      ...activeTrigger,
      isActive: false,
    });
    await expect(service.handleWebhook('abc', input)).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  // 근거: NERV Task `CLE-T-XRWFMJ`. 워크플로우를 끄면 웹훅으로 실행이 생기지 않는다.
  // 꺼진 트리거와 같은 자리(인증 전)에서 410 으로 답하고 코드만 다르다.
  describe('트리거의 워크플로우가 꺼져 있을 때', () => {
    beforeEach(() => {
      workflowRepo.findOne.mockResolvedValue({
        id: 'wf1',
        isActive: false,
      } as Workflow);
    });

    it('410 WORKFLOW_INACTIVE 로 답하고 인증 · 실행 · 마지막 발화 시각 기록을 건너뛴다', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...activeTrigger,
        authConfigId: 'ac-1',
      });

      const err = await service
        .handleWebhook('abc', input)
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(GoneException);
      expect((err as GoneException).getResponse()).toEqual({
        code: 'WORKFLOW_INACTIVE',
        message: expect.any(String),
      });
      expect(authConfigs.verifyWebhookRequest).not.toHaveBeenCalled();
      expect(nodeRepo.findOne).not.toHaveBeenCalled();
      expect(engine.execute).not.toHaveBeenCalled();
      expect(triggerRepo.update).not.toHaveBeenCalled();
    });

    it('워크플로우는 트리거의 워크스페이스 안에서 찾는다', async () => {
      triggerRepo.findOne.mockResolvedValue(activeTrigger);

      await service.handleWebhook('abc', input).catch(() => undefined);

      expect(workflowRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'wf1', workspaceId: 'ws' } }),
      );
    });

    it('트리거도 꺼져 있으면 TRIGGER_INACTIVE 로 답한다', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...activeTrigger,
        isActive: false,
      });

      const err = await service
        .handleWebhook('abc', input)
        .catch((err_: unknown) => err_);

      expect((err as GoneException).getResponse()).toMatchObject({
        code: 'TRIGGER_INACTIVE',
      });
    });
  });

  it('트리거의 워크스페이스에 워크플로우가 없으면 활성 관문을 지나 실행 엔진의 거부에 맡긴다', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    workflowRepo.findOne.mockResolvedValue(null);
    nodeRepo.findOne.mockResolvedValue(null);
    engine.execute.mockRejectedValue(new WorkflowNotFoundError('wf1'));

    await expect(service.handleWebhook('abc', input)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(engine.execute).toHaveBeenCalled();
  });

  /**
   * **인입 hot path 는 `config` 를 다시 쓰지 않는다.**
   *
   * 종전엔 `trigger.lastTriggeredAt = …; save(trigger)` 였다. `save` 는 엔티티를 통째로
   * 저장하므로, 요청 시작 시점에 읽은 `config` 까지 함께 쓴다 — 그 사이 동시 PATCH 가
   * `chatChannel.inboundSigningRef` 를 확립했다면 이 저장이 그것을 **되돌리고** 인입 서명
   * 검증이 fail-open 으로 돌아간다. PATCH 끼리의 경합보다 훨씬 잦다(인입 메시지마다 돈다).
   * (`/ai-review` `review/code/2026/09/14/19_07_43` concurrency WARNING#1.)
   *
   * **부재 단언과 형태 단언을 함께 건다.** `save` 만 안 불렀는지 보면 «아무것도 안 했다» 도
   * 통과하고, `update` 만 보면 그 옆에 `save` 가 남아 있어도 통과한다.
   */
  it('lastTriggeredAt 갱신이 config 를 다시 쓰지 않는다 (handleWebhook)', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: {},
    } as unknown as Node);
    engine.execute.mockResolvedValue('exec-1');

    await service.handleWebhook('abc', input);

    expect(triggerRepo.save).not.toHaveBeenCalled();
    expect(triggerRepo.update).toHaveBeenCalledWith(
      { id: activeTrigger.id },
      { lastTriggeredAt: expect.any(Date) },
    );
    // patch 에 `config` 가 섞이면 같은 결함이 update 형태로 재발한다.
    const patches = triggerRepo.update.mock.calls.map(([, patch]) => patch);
    for (const patch of patches) {
      expect(Object.keys(patch as object)).toEqual(['lastTriggeredAt']);
    }
  });

  it('실행 시작 로그에는 endpointPath 가 아니라 트리거 ID 를 적는다', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    engine.execute.mockResolvedValue('exec-1');
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    try {
      await service.handleWebhook('endpoint-path-1', input);
      const written = JSON.stringify(logSpy.mock.calls);
      expect(written).toContain(
        `Webhook trigger ${activeTrigger.id} started execution exec-1`,
      );
      expect(written).not.toContain('endpoint-path-1');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('extracts parameters from body and calls executor with { parameters, ...input }', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: {
        parameters: [
          { name: 'orderId', type: 'string', required: true },
          { name: 'amount', type: 'number', required: true },
        ],
      },
    } as unknown as Node);
    engine.execute.mockResolvedValue('exec-1');

    const res = await service.handleWebhook('abc', input);
    expect(res).toEqual({ executionId: 'exec-1' });
    const executeMock = engine.execute;
    expect(executeMock).toHaveBeenCalledWith(
      'wf1',
      {
        __triggerSource: 'webhook',
        parameters: { orderId: 'o1', amount: 1500 },
        body: input.body,
        headers: input.headers,
        query: input.query,
        method: 'POST',
      },
      // §A.3 호출 이력 — sourceIp(헤더에 IP 없음 → undefined), responseCode 202(성공).
      {
        triggerId: 't1',
        workspaceId: 'ws',
        triggerType: 'webhook',
        sourceIp: undefined,
        responseCode: '202',
      },
    );
  });

  it('민감 헤더는 execute inputData 에 [REDACTED] 로 마스킹, 비민감 헤더는 보존 (spec 12-webhook §5.3)', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: { parameters: [] },
    } as unknown as Node);
    engine.execute.mockResolvedValue('exec-mask');

    const headers = {
      authorization: 'Bearer secret-xyz',
      cookie: 'session=abc',
      'x-api-key': 'k-123',
      'content-type': 'application/json',
      'x-event-type': 'order.created',
    };
    await service.handleWebhook('abc', { ...input, headers });

    expect(engine.execute).toHaveBeenCalledWith(
      'wf1',
      expect.objectContaining({
        __triggerSource: 'webhook',
        headers: {
          authorization: '[REDACTED]',
          cookie: '[REDACTED]',
          'x-api-key': '[REDACTED]',
          'content-type': 'application/json',
          'x-event-type': 'order.created',
        },
      }),
      expect.anything(),
    );
  });

  it('§A.3 호출 이력 — X-Forwarded-For 소스 IP + 응답코드 202 를 execute options 로 전달', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: { parameters: [] },
    } as unknown as Node);
    engine.execute.mockResolvedValue('exec-ip');

    await service.handleWebhook('abc', {
      ...input,
      headers: { 'x-forwarded-for': '198.51.100.9, 10.0.0.1' },
    });

    expect(engine.execute).toHaveBeenCalledWith(
      'wf1',
      expect.objectContaining({ __triggerSource: 'webhook' }),
      {
        triggerId: 't1',
        workspaceId: 'ws',
        triggerType: 'webhook',
        sourceIp: '198.51.100.9',
        responseCode: '202',
      },
    );
  });

  it('returns 400 when required parameter is missing', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: {
        parameters: [{ name: 'orderId', type: 'string', required: true }],
      },
    } as unknown as Node);

    const err = await service
      .handleWebhook('abc', { ...input, body: {} })
      .catch((err_: unknown) => err_ as BadRequestException);
    expect(err).toBeInstanceOf(BadRequestException);
    const executeMock = engine.execute;
    expect(executeMock).not.toHaveBeenCalled();
    const response = (err as BadRequestException).getResponse() as {
      code: string;
      details: TriggerParameterErrorDetail[];
    };
    expect(response.code).toBe('INVALID_WEBHOOK_PAYLOAD');
    expect(response.details).toEqual([
      {
        field: 'orderId',
        code: 'MISSING_REQUIRED_FIELD',
        message: 'Required parameter is missing',
      },
    ]);
  });

  it('returns 400 with coerce_failed when body value cannot be coerced to declared type', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: {
        parameters: [{ name: 'amount', type: 'number', required: true }],
      },
    } as unknown as Node);

    const err = (await service
      .handleWebhook('abc', { ...input, body: { amount: 'not-a-number' } })
      .catch((err_: unknown) => err_)) as BadRequestException;
    expect(err).toBeInstanceOf(BadRequestException);
    const response = err.getResponse() as {
      code: string;
      details: TriggerParameterErrorDetail[];
    };
    expect(response.code).toBe('INVALID_WEBHOOK_PAYLOAD');
    expect(response.details).toEqual([
      {
        field: 'amount',
        code: 'TYPE_COERCION_FAILED',
        message: 'Value could not be coerced to the declared type',
      },
    ]);
  });

  describe('auth — AuthConfig 위임 (verifyWebhookRequest)', () => {
    const noTriggerParamsNode = {
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: {},
    } as unknown as Node;

    const authConfigId = 'ac-1';
    const authTrigger: Trigger = { ...activeTrigger, authConfigId };

    it('authConfigId 가 null 이면 verifyWebhookRequest 미호출 + 통과 (인증 없음)', async () => {
      triggerRepo.findOne.mockResolvedValue(activeTrigger); // authConfigId: null
      triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
      nodeRepo.findOne.mockResolvedValue(noTriggerParamsNode);
      engine.execute.mockResolvedValue('exec-noauth');

      const res = await service.handleWebhook('abc', input);
      expect(res).toEqual({ executionId: 'exec-noauth' });
      expect(authConfigs.verifyWebhookRequest).not.toHaveBeenCalled();
    });

    it('authConfigId 존재 시 verifyWebhookRequest(authConfigId, workspaceId, ctx) 위임 — clientIp 는 CF-Connecting-IP 에서 추출 (TRUST_CF_CONNECTING_IP=true)', async () => {
      // CLE-ACCT-SESSION REQ-SESSION-019 — CF-Connecting-IP 신뢰는 기본 off 라, CF 추출을 검증하려면 명시 활성화.
      const prevTrustCf = process.env.TRUST_CF_CONNECTING_IP;
      process.env.TRUST_CF_CONNECTING_IP = 'true';
      try {
        triggerRepo.findOne.mockResolvedValue(authTrigger);
        triggerRepo.save.mockImplementation((t) =>
          Promise.resolve(t as Trigger),
        );
        nodeRepo.findOne.mockResolvedValue(noTriggerParamsNode);
        engine.execute.mockResolvedValue('exec-auth');
        authConfigs.verifyWebhookRequest.mockResolvedValue(undefined);
        const rawBody = Buffer.from(JSON.stringify(input.body));
        const headers = {
          authorization: 'Bearer xyz',
          'cf-connecting-ip': '203.0.113.7',
        };

        const res = await service.handleWebhook(
          'abc',
          { ...input, headers },
          rawBody,
        );
        expect(res).toEqual({ executionId: 'exec-auth' });
        expect(authConfigs.verifyWebhookRequest).toHaveBeenCalledWith(
          authConfigId,
          'ws',
          expect.objectContaining({
            headers,
            rawBody,
            clientIp: '203.0.113.7',
          }),
        );
      } finally {
        if (prevTrustCf === undefined)
          delete process.env.TRUST_CF_CONNECTING_IP;
        else process.env.TRUST_CF_CONNECTING_IP = prevTrustCf;
      }
    });

    it('verifyWebhookRequest 가 401 throw 시 handleWebhook 도 전파 + execute 미호출', async () => {
      triggerRepo.findOne.mockResolvedValue(authTrigger);
      nodeRepo.findOne.mockResolvedValue(noTriggerParamsNode);
      authConfigs.verifyWebhookRequest.mockRejectedValue(
        new UnauthorizedException({
          code: 'AUTH_FAILED',
          message: 'Authentication failed',
        }),
      );

      await expect(service.handleWebhook('abc', input)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(engine.execute).not.toHaveBeenCalled();
    });
  });

  it('passes { parameters: {} } when workflow has no trigger parameters schema', async () => {
    triggerRepo.findOne.mockResolvedValue(activeTrigger);
    triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
    nodeRepo.findOne.mockResolvedValue({
      id: 'n',
      workflowId: 'wf1',
      type: 'manual_trigger',
      category: NodeCategory.TRIGGER,
      config: {},
    } as unknown as Node);
    engine.execute.mockResolvedValue('exec-2');

    await service.handleWebhook('abc', input);
    const executeMock = engine.execute;
    expect(executeMock).toHaveBeenCalledWith(
      'wf1',
      expect.objectContaining({ parameters: {} }),
      {
        triggerId: 't1',
        workspaceId: 'ws',
        triggerType: 'webhook',
        sourceIp: undefined,
        responseCode: '202',
      },
    );
  });

  /**
   * [ai-review W6] External Interaction API 의 응답 확장 회귀 — trigger.config.interaction.enabled=true
   * 일 때 webhook 응답에 `status: 'pending'` + `interaction.{token, expiresAt, endpoints}` 동봉.
   *
   * per_execution / per_trigger 두 전략 모두 검증.
   */
  describe('External Interaction API — 응답 확장 (W6)', () => {
    const triggerWithInteraction = (
      tokenStrategy: 'per_execution' | 'per_trigger',
    ): Trigger =>
      ({
        ...activeTrigger,
        config: {
          authType: 'none',
          interaction: { enabled: true, tokenStrategy },
        },
      }) as Trigger;

    beforeEach(() => {
      triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
      nodeRepo.findOne.mockResolvedValue({
        id: 'n',
        workflowId: 'wf1',
        type: 'manual_trigger',
        category: NodeCategory.TRIGGER,
        config: {},
      } as unknown as Node);
      engine.execute.mockResolvedValue('exec-eia-1');
    });

    it('per_execution — interaction.token + expiresAt + endpoints 5종 동봉', async () => {
      triggerRepo.findOne.mockResolvedValue(
        triggerWithInteraction('per_execution'),
      );
      const res = await service.handleWebhook('abc', input);
      expect(res).toMatchObject({
        executionId: 'exec-eia-1',
        status: 'pending',
        interaction: {
          token: 'iext_test',
          expiresAt: '2099-01-01T00:00:00Z',
          endpoints: {
            stream: '/api/external/executions/exec-eia-1/stream',
            submit: '/api/external/executions/exec-eia-1/interact',
            status: '/api/external/executions/exec-eia-1',
            cancel: '/api/external/executions/exec-eia-1/cancel',
            refresh: '/api/external/executions/exec-eia-1/refresh-token',
          },
        },
      });
    });

    it('per_trigger — interaction.endpoints 만 동봉 (token 미동봉, 호출자가 itk_* 보유)', async () => {
      triggerRepo.findOne.mockResolvedValue(
        triggerWithInteraction('per_trigger'),
      );
      const res = await service.handleWebhook('abc', input);
      expect(res).toMatchObject({
        executionId: 'exec-eia-1',
        status: 'pending',
        interaction: expect.objectContaining({
          endpoints: expect.objectContaining({
            stream: '/api/external/executions/exec-eia-1/stream',
          }),
        }),
      });
      const r = res as { interaction?: { token?: string } };
      expect(r.interaction?.token).toBeUndefined();
    });

    it('interaction.enabled=false — 응답에 interaction 미동봉 (하위 호환)', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...activeTrigger,
        config: { authType: 'none', interaction: { enabled: false } },
      } as Trigger);
      const res = await service.handleWebhook('abc', input);
      expect(res).toEqual({ executionId: 'exec-eia-1' });
    });

    it('interaction 자체 미설정 — 응답에 interaction 미동봉', async () => {
      triggerRepo.findOne.mockResolvedValue(activeTrigger);
      const res = await service.handleWebhook('abc', input);
      expect(res).toEqual({ executionId: 'exec-eia-1' });
    });
  });

  /**
   * 웹채팅 시작 요청의 고객 식별 검증(NERV Task `CLE-T-CXB6KY`).
   * [웹채팅 고객 식별 「검증 순서」](CLE-WEBCHAT-IDENTITY#검증-순서) · REQ-WCIDENT-021~025.
   */
  describe('웹채팅 고객 식별 (CLE-T-CXB6KY)', () => {
    const SECRET = `wci_${'0123456789abcdef'.repeat(4)}`;
    const USER_ID = 'member.01';
    let secrets: { resolve: jest.Mock };

    const webChatTrigger = (
      identity: Record<string, unknown> | undefined,
      overrides: Partial<Trigger> = {},
    ): Trigger =>
      ({
        ...activeTrigger,
        config: {
          authType: 'none',
          interaction: {
            enabled: true,
            tokenStrategy: 'per_execution',
            ...(identity ? { identity } : {}),
          },
        },
        ...overrides,
      }) as Trigger;

    const signedIdentity = (
      issuedAt = Math.floor(Date.now() / 1000),
    ): Record<string, unknown> => ({
      userId: USER_ID,
      issuedAt,
      signature: signWebChatIdentity(SECRET, USER_ID, issuedAt),
    });

    const executedInput = (): Record<string, unknown> =>
      engine.execute.mock.calls[0][1] as Record<string, unknown>;

    beforeEach(() => {
      secrets = moduleRef.get(SecretResolverService);
      secrets.resolve.mockImplementation((ref: string) =>
        ref === identitySigningSecretRef('t1')
          ? Promise.resolve(SECRET)
          : Promise.reject(new NotFoundException('no secret')),
      );
      triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
      nodeRepo.findOne.mockResolvedValue({
        id: 'n',
        workflowId: 'wf1',
        type: 'manual_trigger',
        category: NodeCategory.TRIGGER,
        config: {
          parameters: [{ name: 'orderId', type: 'string', required: true }],
        },
      } as unknown as Node);
      engine.execute.mockResolvedValue('exec-wci-1');
    });

    it('off — identity 는 disabled 이고 body.identity 는 지운다. 받은 body 객체는 바꾸지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(webChatTrigger(undefined));
      const body = { orderId: 'o1', identity: signedIdentity() };

      await service.handleWebhook('abc', { ...input, body });

      const executed = executedInput();
      expect(executed.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'disabled',
      });
      expect(executed.body).toEqual({ orderId: 'o1' });
      expect(executed.parameters).toEqual({ orderId: 'o1' });
      expect(body).toHaveProperty('identity');
      expect(secrets.resolve).not.toHaveBeenCalled();
    });

    it('optional · 서명 성공 — 검증한 identity 를 싣고 body.identity 는 지운다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'optional' }),
      );

      const res = await service.handleWebhook('abc', {
        ...input,
        body: { orderId: 'o1', identity: signedIdentity() },
      });

      expect(res).toMatchObject({ executionId: 'exec-wci-1' });
      const executed = executedInput();
      expect(executed.identity).toEqual({
        userId: USER_ID,
        verified: true,
        method: 'hmac',
        source: null,
      });
      expect(executed.body).toEqual({ orderId: 'o1' });
    });

    it('optional · 서명 실패 — 실행은 시작하고 identity.reason 에 사유를 남긴다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'optional' }),
      );
      const forged = { ...signedIdentity(), userId: 'member.02' };

      const res = await service.handleWebhook('abc', {
        ...input,
        body: { orderId: 'o1', identity: forged },
      });

      expect(res).toMatchObject({ executionId: 'exec-wci-1' });
      expect(executedInput().identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'bad_signature',
      });
      expect(executedInput().body).toEqual({ orderId: 'o1' });
    });

    it('optional · identity 없음 — missing 으로 실행을 시작한다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'optional' }),
      );

      await service.handleWebhook('abc', input);

      expect(executedInput().identity).toMatchObject({
        verified: false,
        reason: 'missing',
      });
    });

    it('required · 서명 성공 — 검증한 identity 로 실행을 시작한다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'required' }),
      );

      await service.handleWebhook('abc', {
        ...input,
        body: { orderId: 'o1', identity: signedIdentity() },
      });

      expect(executedInput().identity).toMatchObject({
        userId: USER_ID,
        verified: true,
      });
    });

    it.each([
      ['missing', undefined],
      ['malformed', { userId: USER_ID, issuedAt: 'now', signature: 'x' }],
      ['expired', 'expired'],
    ] as const)(
      'required · %s — 401 WEBCHAT_IDENTITY_INVALID 이고 실행을 만들지 않는다',
      async (reason, identityValue) => {
        triggerRepo.findOne.mockResolvedValue(
          webChatTrigger({ mode: 'required' }),
        );
        const identity =
          identityValue === 'expired'
            ? signedIdentity(Math.floor(Date.now() / 1000) - 86_401)
            : identityValue;
        const body =
          identity === undefined
            ? { orderId: 'o1' }
            : { orderId: 'o1', identity };

        const err = await service
          .handleWebhook('abc', { ...input, body })
          .catch((err_: unknown) => err_);

        expect(err).toBeInstanceOf(UnauthorizedException);
        expect((err as UnauthorizedException).getResponse()).toEqual({
          code: 'WEBCHAT_IDENTITY_INVALID',
          message: 'Web chat customer identity could not be verified',
          details: { reason },
        });
        expect(engine.execute).not.toHaveBeenCalled();
      },
    );

    it('required · 시크릿을 읽지 못하면 401 secret_unavailable', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'required' }),
      );
      secrets.resolve.mockRejectedValue(new Error('Secret decryption failed'));

      const err = await service
        .handleWebhook('abc', {
          ...input,
          body: { orderId: 'o1', identity: signedIdentity() },
        })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect((err as UnauthorizedException).getResponse()).toMatchObject({
        details: { reason: 'secret_unavailable' },
      });
      expect(engine.execute).not.toHaveBeenCalled();
    });

    it('required · 검증 실패가 파라미터 검증보다 먼저다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'required' }),
      );

      const err = await service
        .handleWebhook('abc', { ...input, body: {} })
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(UnauthorizedException);
    });

    it('비활성 트리거는 고객 식별보다 410 이 먼저다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'required' }, { isActive: false }),
      );

      await expect(
        service.handleWebhook('abc', { ...input, body: {} }),
      ).rejects.toBeInstanceOf(GoneException);
    });

    it('웹채팅 인스턴스가 아니면 body.identity 를 그대로 두고 identity 를 싣지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...activeTrigger,
        config: { authType: 'none', interaction: { enabled: false } },
      } as Trigger);
      const callerIdentity = { userId: 'spoofed', verified: true };

      await service.handleWebhook('abc', {
        ...input,
        body: { orderId: 'o1', identity: callerIdentity },
      });

      const executed = executedInput();
      expect(executed).not.toHaveProperty('identity');
      expect(executed.body).toEqual({
        orderId: 'o1',
        identity: callerIdentity,
      });
      expect(secrets.resolve).not.toHaveBeenCalled();
    });

    it('인증 웹훅(authConfigId)이면 interaction 을 켜도 검증하지 않고 identity 를 싣지 않는다', async () => {
      triggerRepo.findOne.mockResolvedValue(
        webChatTrigger({ mode: 'required' }, { authConfigId: 'ac-1' }),
      );
      authConfigs.verifyWebhookRequest.mockResolvedValue(undefined);

      await service.handleWebhook('abc', input);

      expect(executedInput()).not.toHaveProperty('identity');
      expect(secrets.resolve).not.toHaveBeenCalled();
    });
  });

  /**
   * [ai-review W2] Chat Channel 분기 — HooksService.handleChatChannelWebhook 통합 테스트.
   * Spec §3.1 / CCH-AD-04 / 12-webhook.md §7 처리 흐름 Chat Channel 분기.
   */
  describe('Chat Channel 분기', () => {
    const SECRET_TOKEN = 'secret-token-abc';
    const SECRET_TOKEN_REF = 'secret://triggers/t1/inbound-signing';
    /** 헤더에 올바른 inbound-signing 자료 (Telegram secret_token) 을 포함한 입력 */
    const chatInput: WebhookInput = {
      ...input,
      headers: { 'x-telegram-bot-api-secret-token': SECRET_TOKEN },
    };
    const chatChannelTrigger: Trigger = {
      ...activeTrigger,
      config: {
        chatChannel: {
          provider: 'telegram',
          botTokenRef: 'secret://triggers/t1/bot-token',
          inboundSigningRef: SECRET_TOKEN_REF,
        },
      },
    } as unknown as Trigger;

    let authenticator: jest.Mocked<ChatChannelInboundAuthenticator>;

    let adapterRegistry: jest.Mocked<ChannelAdapterRegistry>;
    let conversationService: jest.Mocked<ChannelConversationService>;
    let interactionService: jest.Mocked<{
      interact: jest.MockedFunction<() => Promise<void>>;
    }>;
    let mockAdapter: {
      provider: string;
      parseUpdate: jest.MockedFunction<() => Promise<unknown>>;
      setupChannel: jest.MockedFunction<() => Promise<unknown>>;
      teardownChannel: jest.MockedFunction<() => Promise<void>>;
      renderNode: jest.MockedFunction<() => Promise<unknown[]>>;
      sendMessage: jest.MockedFunction<() => Promise<unknown>>;
      ackInteraction: jest.MockedFunction<() => Promise<void>>;
      escapeControlText: jest.MockedFunction<(t: string) => string>;
    };

    beforeEach(() => {
      adapterRegistry = moduleRef.get(
        ChannelAdapterRegistry,
      ) as jest.Mocked<ChannelAdapterRegistry>;
      conversationService = moduleRef.get(
        ChannelConversationService,
      ) as jest.Mocked<ChannelConversationService>;
      interactionService = moduleRef.get(InteractionService) as jest.Mocked<
        typeof interactionService
      >;
      authenticator = moduleRef.get(
        ChatChannelInboundAuthenticator,
      ) as jest.Mocked<ChatChannelInboundAuthenticator>;
      // default: authenticator.verify resolves (인증 통과). 거부 케이스 테스트에서 override.
      authenticator.verify.mockResolvedValue(undefined);

      mockAdapter = {
        provider: 'telegram',
        parseUpdate: jest.fn(),
        setupChannel: jest.fn(),
        teardownChannel: jest.fn(),
        renderNode: jest.fn(),
        sendMessage: jest.fn().mockResolvedValue({
          externalMsgId: 'msg-1',
          sentAt: new Date().toISOString(),
        }),
        ackInteraction: jest.fn().mockResolvedValue(undefined),
        // control-plane escape — 테스트는 passthrough(평문 그대로) 로 발송 텍스트를 검증한다.
        escapeControlText: jest.fn((t: string) => t),
      };
      adapterRegistry.get.mockReturnValue(
        mockAdapter as unknown as ChatChannelAdapter,
      );
    });

    it('parseUpdate 가 null 반환 시 { executionId: "ignored" } 반환 (CCH-AD-04 무시 경로)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);

      const res = await service.handleWebhook('abc', chatInput);

      expect(res).toMatchObject({ executionId: 'ignored' });
      expect(engine.execute).not.toHaveBeenCalled();
    });

    // 근거: [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙)
    // NERV Task `CLE-T-XYR067`. 저장된 행이 다른 트리거의 참조를 가리켜도 인바운드 서명 검증과
    // 어댑터(파싱 · 응답 발송)는 자기 트리거의 참조만 받는다.
    it('저장된 참조가 다른 트리거를 가리키면 인증기와 어댑터에 자기 트리거의 참조를 넘긴다', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...chatChannelTrigger,
        config: {
          chatChannel: {
            provider: 'telegram',
            botTokenRef: 'secret://triggers/t-victim/bot-token',
            inboundSigningRef: 'secret://triggers/t-victim/inbound-signing',
          },
        },
      } as unknown as Trigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);
      const own = {
        botTokenRef: 'secret://triggers/t1/bot-token',
        inboundSigningRef: 'secret://triggers/t1/inbound-signing',
      };
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      try {
        await service.handleWebhook('abc', chatInput);
      } finally {
        errorSpy.mockRestore();
      }

      expect(authenticator.verify).toHaveBeenCalledWith(
        't1',
        expect.objectContaining(own),
        expect.anything(),
        expect.anything(),
        undefined,
      );
      expect(mockAdapter.parseUpdate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining(own),
      );
    });

    // F-4 — maybeNotifyIgnored 는 sendBestEffortNotice 공유 헬퍼로 리팩터됐다. group chat →
    // groupChatRefusal 안내를 chat.id 를 conversationKey 로 발송하는지 회귀 가드 (CCH-CV-05).
    it('F-4 — parseUpdate null + group chat → groupChatRefusal 안내 발송 (conversationKey=chat.id)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);
      const groupInput = {
        ...chatInput,
        body: {
          message: {
            chat: { id: 4242, type: 'group' },
            from: { is_bot: false },
          },
        },
      };

      await service.handleWebhook('abc', groupInput);

      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationKey: '4242',
          body: expect.objectContaining({ kind: 'text' }),
        }),
        expect.anything(),
      );
    });

    // Slack Events API 의 DM 밖 메시지와 Discord 의 DM 밖 인터랙션은 안내 없이 버린다. 안내를 보내는 것은
    // Telegram 그룹 대화뿐이다. 2026-11-19 사람 결정(NERV 질문 `01a1f2b8-1979-7137-b882-faf2d0563083`),
    // NERV Task `CLE-T-800D2Q` · `CLE-T-T8ZTG8`.
    it.each([
      [
        'Slack 채널 메시지',
        {
          type: 'event_callback',
          event: {
            type: 'message',
            channel: 'C1',
            channel_type: 'channel',
            user: 'U1',
            text: 'hi',
          },
        },
      ],
      [
        'Slack 그룹 DM(mpim) 메시지',
        {
          type: 'event_callback',
          event: {
            type: 'message',
            channel: 'G1',
            channel_type: 'mpim',
            user: 'U1',
            text: 'hi',
          },
        },
      ],
      [
        'Discord 서버 채널의 버튼 클릭',
        { id: 'I1', type: 3, channel: { id: 'C1', type: 0 } },
      ],
    ])(
      'parseUpdate null + %s → 안내를 보내지 않고 ignored',
      async (_label, body) => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', { ...chatInput, body });

        expect(res).toMatchObject({ executionId: 'ignored' });
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      },
    );

    // F-4 — maybeNotifyIgnored 의 발송 실패도 sendBestEffortNotice 가 swallow(warn) 한다.
    it('F-4 — maybeNotifyIgnored sendMessage 실패는 삼킴 — webhook 정상 종료', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);
      mockAdapter.sendMessage.mockRejectedValueOnce(new Error('network'));
      const groupInput = {
        ...chatInput,
        body: {
          message: {
            chat: { id: 4242, type: 'supergroup' },
            from: { is_bot: false },
          },
        },
      };

      await expect(
        service.handleWebhook('abc', groupInput),
      ).resolves.toBeDefined();
    });

    // F-4 — 비-group(private) unsupported 메시지 → unsupportedMessageKind 안내 분기.
    it('F-4 — parseUpdate null + private unsupported → unsupportedMessageKind 안내 발송', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);
      const privateInput = {
        ...chatInput,
        body: {
          message: {
            chat: { id: 777, type: 'private' },
            from: { is_bot: false },
          },
        },
      };

      await service.handleWebhook('abc', privateInput);

      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationKey: '777',
          body: expect.objectContaining({ kind: 'text' }),
        }),
        expect.anything(),
      );
    });

    // F-4 — 봇 자기 메시지(from.is_bot=true)는 silent skip — 봇↔봇 루프 방지. 발송 없음.
    it('F-4 — parseUpdate null + from.is_bot=true → 안내 미발송 (silent skip)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);
      const botInput = {
        ...chatInput,
        body: {
          message: {
            chat: { id: 888, type: 'private' },
            from: { is_bot: true },
          },
        },
      };

      await service.handleWebhook('abc', botInput);

      expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
    });

    // C-2: 비활성 chatChannel 트리거는 410 Gone 이 아니라 202 + { executionId: 'ignored' }.
    // isActive 검사가 chatChannel 판정보다 먼저 실행되던 결함의 회귀 가드
    // (spec R-CC-12 / §5.5 비활성 trigger 행 / WH-EP-07 chatChannel 예외).
    it('비활성 chatChannel 트리거 → Gone 대신 { executionId: "ignored" } (R-CC-12)', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...chatChannelTrigger,
        isActive: false,
      } as Trigger);

      const res = await service.handleWebhook('abc', chatInput);

      expect(res).toMatchObject({ executionId: 'ignored' });
      // inbound 서명 검증은 수행하되(W1), adapter/parseUpdate·execute 까지는 가지 않음.
      expect(authenticator.verify).toHaveBeenCalled();
      expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
      expect(engine.execute).not.toHaveBeenCalled();
    });

    // W1 (ai-review SUMMARY#W1 / R-CC-12(d)): 비활성 chatChannel 트리거도 inbound 서명
    // 검증을 먼저 수행한다 — 검증 실패는 비활성 여부와 무관하게 전파(401)되어, 미인증
    // 요청이 'ignored' 단락으로 trigger 활성 상태를 탐지·우회하지 못한다.
    it('비활성 chatChannel + 서명 검증 실패 → 전파 (ignored 로 우회 불가, W1)', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...chatChannelTrigger,
        isActive: false,
      } as Trigger);
      authenticator.verify.mockRejectedValueOnce(
        new Error('signature invalid'),
      );

      await expect(service.handleWebhook('abc', chatInput)).rejects.toThrow(
        'signature invalid',
      );
      expect(engine.execute).not.toHaveBeenCalled();
    });

    // 꺼진 트리거는 핸드셰이크에도 답하지 않는다. 핸드셰이크는 트리거 활성 검사 뒤다(R-CC-12).
    it('비활성 chatChannel 트리거는 핸드셰이크 훅을 부르지 않고 ignored 로 답한다', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...chatChannelTrigger,
        isActive: false,
      } as Trigger);
      const handshakeResponse = jest
        .fn()
        .mockReturnValue({ body: { challenge: 'ch-1' } });
      Object.assign(mockAdapter, { handshakeResponse });

      const res = await service.handleWebhook('abc', chatInput);

      expect(res).toEqual({ executionId: 'ignored' });
      expect(handshakeResponse).not.toHaveBeenCalled();
    });

    // 근거: NERV Task `CLE-T-XRWFMJ`. 비활성 워크플로우는 채팅 채널로 실행되지 않는다. 응답은 꺼진
    // 트리거와 같은 202 ignored 다. 프로바이더의 URL 등록 handshake 에는 답한다(사용자 결정
    // 2026-10-10). 워크플로우를 꺼 둔 채 채널을 연결해도 등록이 실패하지 않게 하려는 것이다.
    describe('트리거의 워크플로우가 꺼져 있을 때', () => {
      const providerTrigger = (provider: string): Trigger =>
        ({
          ...chatChannelTrigger,
          config: {
            chatChannel: {
              ...(
                chatChannelTrigger.config as {
                  chatChannel: Record<string, unknown>;
                }
              ).chatChannel,
              provider,
            },
          },
        }) as unknown as Trigger;

      beforeEach(() => {
        workflowRepo.findOne.mockResolvedValue({
          id: 'wf1',
          isActive: false,
        } as Workflow);
      });

      const updateOf = (
        command: unknown,
        idempotencyKey = '3001',
      ): Record<string, unknown> => ({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command,
        idempotencyKey,
        receivedAt: new Date().toISOString(),
      });
      const activeState = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-10-10T00:00:00.000Z',
        lastUpdateAt: '2026-10-10T00:00:00.000Z',
      };
      const executionsOf = () =>
        moduleRef.get(ExecutionsService) as {
          stop: jest.Mock;
          executionRepository: { findOne: jest.Mock };
        };

      it('활성 실행이 없을 때의 첫 메시지는 서명 검증 뒤 { executionId: "ignored" } 로 답하고 실행하지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({ kind: 'text_message', text: 'hi' }),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(authenticator.verify).toHaveBeenCalled();
        expect(workflowRepo.findOne).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: 'wf1', workspaceId: 'ws' } }),
        );
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expect(triggerRepo.update).not.toHaveBeenCalled();
      });

      it('활성 실행이 없을 때의 /start 도 ignored 로 답하고 실행하지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(updateOf({ kind: 'start' }));

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
      });

      // 막는 것은 새 실행 시작뿐이다. 이미 진행 중인 실행은 끝까지 진행되므로 그 실행이 기다리는
      // 입력은 워크플로우가 꺼져 있어도 전달한다(사용자 가이드 triggers 의 약속).
      it('활성 실행이 입력을 기다리면 일반 메시지를 그 실행에 전달하고 새 실행은 시작하지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({ kind: 'text_message', text: 'my answer' }),
        );
        conversationService.lookup.mockResolvedValue(activeState);
        executionsOf().executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });

        const res = await service.handleWebhook('abc', chatInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.objectContaining({
            executionId: 'exec-active',
            scope: 'in_process_trusted',
          }),
          expect.objectContaining({
            command: 'submit_message',
            message: 'my answer',
          }),
        );
        expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-active' });
      });

      it('활성 실행이 입력을 기다리면 버튼 콜백도 그 실행에 전달한다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({
            kind: 'button_callback',
            callbackData: 'btn-1',
            callbackQueryId: 'cbq-1',
          }),
        );
        conversationService.lookup.mockResolvedValue(activeState);
        executionsOf().executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });

        await service.handleWebhook('abc', chatInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.objectContaining({ executionId: 'exec-active' }),
          expect.objectContaining({ command: 'click_button' }),
        );
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('활성 실행이 있는 대화의 /start 는 기존 실행을 취소하지 않고 ignored 로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(updateOf({ kind: 'start' }));
        conversationService.lookup.mockResolvedValue(activeState);
        const executions = executionsOf();
        executions.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(executions.stop).not.toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
      });

      it('/cancel 은 동작한다 — 활성 실행을 취소하고 대화가 아직 그 실행을 가리킬 때만 매핑을 비운다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(updateOf({ kind: 'cancel' }));
        conversationService.lookup.mockResolvedValue(activeState);
        const executions = executionsOf();
        executions.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });

        const res = await service.handleWebhook('abc', chatInput);

        expect(executions.stop).toHaveBeenCalledWith('exec-active');
        expect(
          conversationService.clearExecutionIdIfMatches,
        ).toHaveBeenCalledWith('t1', 'chat-123', 'exec-active');
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-active' });
      });

      it('/help 는 안내를 보낸다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({ kind: 'text_message', text: '/help' }),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(mockAdapter.sendMessage).toHaveBeenCalled();
        expect(workflowRepo.findOne).not.toHaveBeenCalled();
      });

      it('서명 검증이 실패하면 ignored 로 우회하지 않고 전파한다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        authenticator.verify.mockRejectedValueOnce(
          new Error('signature invalid'),
        );

        await expect(service.handleWebhook('abc', chatInput)).rejects.toThrow(
          'signature invalid',
        );
        expect(workflowRepo.findOne).not.toHaveBeenCalled();
      });

      // 핸드셰이크 판별은 어댑터의 `handshakeResponse` 가 한다(NERV Task `CLE-T-NMTWSN`). 여기서는 그 응답을
      // update 처리 없이 그대로 돌려주는지 본다. 판별 자체는 각 어댑터 spec 이 본다.
      it.each([
        [
          'slack',
          { type: 'url_verification', challenge: 'ch-1' },
          { challenge: 'ch-1' },
        ],
        ['discord', { type: 1 }, { type: 1 }],
      ])(
        '%s 핸드셰이크에는 어댑터가 고른 응답으로 답한다',
        async (provider, body, reply) => {
          triggerRepo.findOne.mockResolvedValue(providerTrigger(provider));
          const handshakeResponse = jest.fn().mockReturnValue({ body: reply });
          Object.assign(mockAdapter, { handshakeResponse });

          const res = await service.handleWebhook('abc', {
            ...chatInput,
            body,
          });

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: { body: reply },
          });
          expect(handshakeResponse).toHaveBeenCalledWith(
            body,
            expect.objectContaining({ provider }),
          );
          expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
        },
      );

      it('handshake 가 아닌 Slack · Discord 요청은 ignored 로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({ kind: 'text_message', text: 'hi' }),
        );
        for (const provider of ['slack', 'discord']) {
          triggerRepo.findOne.mockResolvedValue(providerTrigger(provider));

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'ignored' });
        }
        expect(engine.execute).not.toHaveBeenCalled();
      });
    });

    /**
     * **대칭 자리 — chat-channel 인입도 `config` 를 다시 쓰지 않는다.**
     *
     * `handleWebhook` 쪽에는 같은 단언이 있었는데 **여기엔 없었다.** 리뷰가 뮤테이션으로
     * 실측했다: 이 call site 만 종전 `save(trigger)` 로 되돌려도 `hooks.service.spec.ts`
     * 전건이 GREEN (`review/code/2026/09/14/19_44_08` testing CRITICAL#2).
     *
     * 더 나쁜 것은, PR #1334 본문에 처음 *"뮤턴트 두 방향 모두 RED 를 확인했다"* 고
     * 적었다는 점이다. 내 뮤턴트 스크립트는 **두 자리 중 하나만** 건드렸다 — 측정 범위가
     * 문장보다 좁았다. 그리고 하필 빠진 쪽이 주석 자신이 *"PATCH 경합보다 훨씬 잦다"* 고
     * 적은 **더 위험한 경로**다.
     */
    it('lastTriggeredAt 갱신이 config 를 다시 쓰지 않는다 (chat-channel 인입)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-cfg',
        channelUserKey: 'user-cfg',
        command: { kind: 'text_message', text: 'hello' },
        idempotencyKey: '2001',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      conversationService.lookup.mockResolvedValue(null);
      engine.execute.mockResolvedValue('exec-cc-cfg');

      await service.handleWebhook('abc', chatInput);

      expect(triggerRepo.save).not.toHaveBeenCalled();
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: chatChannelTrigger.id },
        { lastTriggeredAt: expect.any(Date) },
      );
      // patch 에 `config` 가 섞이면 같은 결함이 update 형태로 재발한다.
      const patches = triggerRepo.update.mock.calls.map(([, patch]) => patch);
      for (const patch of patches) {
        expect(Object.keys(patch as object)).toEqual(['lastTriggeredAt']);
      }
    });

    it('parseUpdate 성공 + conversation 없음 → 새 execution 시작 (CCH-CV-03 신규 경로)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'hello' },
        idempotencyKey: '1001',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      conversationService.lookup.mockResolvedValue(null);
      engine.execute.mockResolvedValue('exec-cc-1');

      const res = await service.handleWebhook('abc', chatInput);

      expect(engine.execute).toHaveBeenCalledWith(
        chatChannelTrigger.workflowId,
        expect.objectContaining({
          __triggerSource: 'webhook',
          chatChannel: expect.objectContaining({
            provider: 'telegram',
            conversationKey: 'chat-123',
          }),
        }),
        // §A.3 — chat-channel inbound 도 호출 이력에 응답코드 202 영속 (헤더에 IP 없음 → undefined).
        {
          triggerId: chatChannelTrigger.id,
          workspaceId: chatChannelTrigger.workspaceId,
          triggerType: 'webhook',
          sourceIp: undefined,
          responseCode: '202',
        },
      );
      expect(conversationService.upsert).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        'chat-123',
        expect.objectContaining({ executionId: 'exec-cc-1' }),
      );
      expect(res).toMatchObject({ executionId: 'exec-cc-1' });
    });

    // 근거: [채팅 채널 「인바운드 HTTP 응답 계약」](CLE-CHAT-CORE) · [Discord 「인바운드 응답」](CLE-CHAT-DISCORD) ·
    // [Slack 「인바운드 응답」](CLE-CHAT-SLACK) — 프로바이더가 3초 안 200 을 요구하는 인터랙션(Discord 컴포넌트 ·
    // 모달 제출 · 슬래시 명령, Slack Interactivity)은 어느 경로로 끝나도, 트리거가 꺼져 있어도 어댑터의 기본
    // 응답으로 답한다. 경로가 따로 정한 응답(모달 열기 type 9 · 폼 제출 결과)이 앞선다. 2026-11-12 사람 결정.
    // NERV Task `CLE-T-7XWVC5` · `CLE-T-TSEP9G` · `CLE-T-FCBG91`.
    describe('인터랙션 기본 응답 (defaultInteractionResponse)', () => {
      const DEFERRED_UPDATE = { type: 6 };
      const COMMAND_RECEIVED = {
        type: 4,
        data: { content: '요청을 받았습니다.', flags: 64 },
      };
      const discordTrigger = (provider = 'discord'): Trigger =>
        ({
          ...chatChannelTrigger,
          config: {
            chatChannel: {
              ...(
                chatChannelTrigger.config as {
                  chatChannel: Record<string, unknown>;
                }
              ).chatChannel,
              provider,
            },
          },
        }) as unknown as Trigger;
      const interactionInput = (type: number): WebhookInput => ({
        ...chatInput,
        body: { id: 'I100', type, token: 'tok', application_id: 'A' },
      });
      const updateOf = (command: unknown): Record<string, unknown> => ({
        conversationKey: 'dm-1',
        channelUserKey: 'user-1',
        command,
        idempotencyKey: 'I100',
        receivedAt: new Date().toISOString(),
      });
      const waitingState = (extra: Record<string, unknown> = {}) => ({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-1',
        startedAt: '2026-11-12T00:00:00.000Z',
        lastUpdateAt: '2026-11-12T00:00:00.000Z',
        ...extra,
      });
      const markExecutionStatus = (status: string) =>
        (
          moduleRef.get(ExecutionsService) as {
            executionRepository: { findOne: jest.Mock };
          }
        ).executionRepository.findOne.mockResolvedValue({ status });
      const buttonCallback = {
        kind: 'button_callback',
        callbackData: 'btn:1',
        callbackQueryId: '',
      };
      let defaultInteractionResponse: jest.Mock;

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(discordTrigger());
        defaultInteractionResponse = jest
          .fn()
          .mockReturnValue({ body: DEFERRED_UPDATE });
        Object.assign(mockAdapter, {
          provider: 'discord',
          defaultInteractionResponse,
        });
      });

      it('버튼 클릭이 새 실행을 시작하면 기본 응답을 싣고 호출 이력 응답 코드는 200 이다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        engine.execute.mockResolvedValue('exec-new');
        const input = interactionInput(3);

        const res = await service.handleWebhook('abc', input);

        expect(res).toEqual({
          executionId: 'exec-new',
          status: 'pending',
          providerResponse: { body: DEFERRED_UPDATE },
        });
        expect(defaultInteractionResponse).toHaveBeenCalledWith(
          input.body,
          expect.objectContaining({ provider: 'discord' }),
        );
        expect(engine.execute).toHaveBeenCalledWith(
          'wf1',
          expect.anything(),
          expect.objectContaining({ responseCode: '200' }),
        );
      });

      it('입력을 기다리는 실행에 버튼 클릭을 전달해도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        conversationService.lookup.mockResolvedValue(waitingState());
        markExecutionStatus('waiting_for_input');

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(interactionService.interact).toHaveBeenCalled();
        expect(res).toEqual({
          executionId: 'exec-active',
          providerResponse: { body: DEFERRED_UPDATE },
        });
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('Reply 모달 제출(type 5)을 기다리는 실행에 전달해도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({ kind: 'text_message', text: 'my answer' }),
        );
        conversationService.lookup.mockResolvedValue(waitingState());
        markExecutionStatus('waiting_for_input');

        const res = await service.handleWebhook('abc', interactionInput(5));

        expect(res).toEqual({
          executionId: 'exec-active',
          providerResponse: { body: DEFERRED_UPDATE },
        });
      });

      it('실행이 입력 대기가 아니라 버린 클릭도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        conversationService.lookup.mockResolvedValue(waitingState());
        markExecutionStatus('running');

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
        expect(interactionService.interact).not.toHaveBeenCalled();
      });

      it('파싱하지 않는 컴포넌트(길드 채널 등)도 ignored 와 함께 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
      });

      it('재도착(CCH-SE-02)으로 무시한 클릭도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        (
          moduleRef.get(ChatChannelDedupService) as { claim: jest.Mock }
        ).claim.mockResolvedValue(false);

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
      });

      it('대화별 분당 한도(CCH-NF-03)를 넘긴 클릭도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        (
          moduleRef.get(ChatChannelRateLimiterService) as { consume: jest.Mock }
        ).consume.mockResolvedValue(false);

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('워크플로우가 꺼져 있어 새 실행을 막은 클릭도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        workflowRepo.findOne.mockResolvedValue({
          id: 'wf1',
          isActive: false,
        } as Workflow);

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('워크플로우가 트리거의 워크스페이스에 없어 버린 클릭도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        engine.execute.mockRejectedValue(new WorkflowNotFoundError('wf1'));

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
      });

      it('모달 열기 응답(type 9)은 기본 응답으로 덮지 않는다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({
            kind: 'open_form_modal',
            openContext: { interactionId: 'I100', interactionToken: 'tok' },
          }),
        );
        const modal = { type: 9, data: { custom_id: 'clemvion_form' } };
        Object.assign(mockAdapter, {
          supportsNativeForm: true,
          openFormModal: jest.fn().mockResolvedValue({ httpResponse: modal }),
          buildFormSubmissionResponse: jest.fn().mockReturnValue({}),
        });
        conversationService.lookup.mockResolvedValue(
          waitingState({
            pendingFormModal: {
              nodeId: 'node-form',
              fields: [{ name: 'email', label: 'Email', type: 'email' }],
            },
          }),
        );

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'exec-active',
          providerResponse: { body: modal },
        });
      });

      it('폼 제출 결과 응답(type 4)은 기본 응답으로 덮지 않는다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({
            kind: 'form_submission',
            fields: { email: 'a@example.com' },
          }),
        );
        const submitted = { type: 4, data: { content: 'ok', flags: 64 } };
        Object.assign(mockAdapter, {
          supportsNativeForm: true,
          openFormModal: jest.fn(),
          buildFormSubmissionResponse: jest
            .fn()
            .mockReturnValue({ httpResponse: submitted }),
        });
        conversationService.lookup.mockResolvedValue(
          waitingState({
            pendingFormModal: {
              nodeId: 'node-form',
              fields: [{ name: 'email', label: 'Email', type: 'email' }],
            },
          }),
        );
        markExecutionStatus('waiting_for_input');

        const res = await service.handleWebhook('abc', interactionInput(5));

        expect(res).toEqual({
          executionId: 'exec-active',
          providerResponse: { body: submitted },
        });
      });

      it('슬래시 명령(type 2)은 수신 응답(type 4)을 싣고 호출 이력 응답 코드는 200 이다', async () => {
        defaultInteractionResponse.mockReturnValue({ body: COMMAND_RECEIVED });
        mockAdapter.parseUpdate.mockResolvedValue(updateOf({ kind: 'start' }));
        engine.execute.mockResolvedValue('exec-cmd');

        const res = await service.handleWebhook('abc', interactionInput(2));

        expect(res).toEqual({
          executionId: 'exec-cmd',
          status: 'pending',
          providerResponse: { body: COMMAND_RECEIVED },
        });
        expect(engine.execute).toHaveBeenCalledWith(
          'wf1',
          expect.anything(),
          expect.objectContaining({ responseCode: '200' }),
        );
      });

      it('슬래시 명령 cancel 도 취소한 뒤 수신 응답으로 답한다', async () => {
        defaultInteractionResponse.mockReturnValue({ body: COMMAND_RECEIVED });
        mockAdapter.parseUpdate.mockResolvedValue(updateOf({ kind: 'cancel' }));
        conversationService.lookup.mockResolvedValue(waitingState());
        markExecutionStatus('waiting_for_input');

        const res = await service.handleWebhook('abc', interactionInput(2));

        expect(res).toEqual({
          executionId: 'exec-active',
          providerResponse: { body: COMMAND_RECEIVED },
        });
        expect(mockAdapter.ackInteraction).toHaveBeenCalled();
      });

      // 진행 중인 실행이 없는데 슬래시 `/cancel` 이 오면 즉시 응답 내용을 수신 문구 대신
      // `noActiveExecution` 안내로 채운다. 채널에 따로 보내지 않는다. 2026-11-19 사람 결정(NERV 질문
      // `01a1f2b8-1ad7-7778-b15d-36c208d2accf`), NERV Task `CLE-T-A78V0M`. 실제 Discord 기본 응답 함수를 붙인다.
      describe('진행 중인 실행이 없는 슬래시 명령 cancel', () => {
        const NO_ACTIVE = (content: string) => ({
          body: {
            type: 4,
            data: { content, flags: 64, allowed_mentions: { parse: [] } },
          },
        });
        const slashCancel = (): WebhookInput => ({
          ...chatInput,
          body: {
            id: 'I100',
            type: 2,
            token: 'tok',
            application_id: 'A',
            channel: { id: 'D1', type: 1 },
            data: { name: 'workflow', options: [{ name: 'cancel', type: 1 }] },
          },
        });
        let executions: { stop: jest.Mock };

        beforeEach(() => {
          defaultInteractionResponse.mockImplementation(
            buildDiscordDefaultInteractionResponse,
          );
          mockAdapter.parseUpdate.mockResolvedValue(
            updateOf({ kind: 'cancel' }),
          );
          executions = moduleRef.get(ExecutionsService);
        });

        it('대화 상태가 없으면 즉시 응답이 안내 문구이고 메시지를 따로 보내지 않는다', async () => {
          conversationService.lookup.mockResolvedValue(null);

          const res = await service.handleWebhook('abc', slashCancel());

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: NO_ACTIVE('진행 중인 대화가 없습니다.'),
          });
          expect(executions.stop).not.toHaveBeenCalled();
          expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
          expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        });

        it('대화가 가리키는 실행이 이미 끝났으면 같은 안내다', async () => {
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('completed');

          const res = await service.handleWebhook('abc', slashCancel());

          expect(res).toEqual({
            executionId: 'exec-active',
            providerResponse: NO_ACTIVE('진행 중인 대화가 없습니다.'),
          });
          expect(executions.stop).not.toHaveBeenCalled();
          expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
        });

        it('취소하는 사이 실행이 끝나 INVALID_STATE 로 거부되면 같은 안내이고 매핑은 비운다', async () => {
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('waiting_for_input');
          executions.stop.mockRejectedValue(
            new BadRequestException({
              code: 'INVALID_STATE',
              message: "Cannot stop execution with status 'completed'",
            }),
          );

          const res = await service.handleWebhook('abc', slashCancel());

          expect(res).toEqual({
            executionId: 'exec-active',
            providerResponse: NO_ACTIVE('진행 중인 대화가 없습니다.'),
          });
          expect(
            conversationService.clearExecutionIdIfMatches,
          ).toHaveBeenCalledWith('t1', 'dm-1', 'exec-active');
        });

        it('languageHints.noActiveExecution 이 있으면 그 문구이고 비어 있으면 locale 기본 문구다', async () => {
          conversationService.lookup.mockResolvedValue(null);
          const withHints = (chatChannel: Record<string, unknown>): Trigger =>
            ({
              ...discordTrigger(),
              config: {
                chatChannel: {
                  ...(
                    discordTrigger().config as {
                      chatChannel: Record<string, unknown>;
                    }
                  ).chatChannel,
                  ...chatChannel,
                },
              },
            }) as unknown as Trigger;

          triggerRepo.findOne.mockResolvedValue(
            withHints({
              languageHints: { noActiveExecution: '취소할 대화 없음' },
            }),
          );
          expect(
            (await service.handleWebhook('abc', slashCancel()))
              .providerResponse,
          ).toEqual(NO_ACTIVE('취소할 대화 없음'));

          triggerRepo.findOne.mockResolvedValue(
            withHints({
              languageLocale: 'en',
              languageHints: { noActiveExecution: '' },
            }),
          );
          expect(
            (await service.handleWebhook('abc', slashCancel()))
              .providerResponse,
          ).toEqual(NO_ACTIVE('There is no active conversation.'));
        });

        it('실제로 취소했으면 그대로 수신 문구다', async () => {
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('waiting_for_input');

          const res = await service.handleWebhook('abc', slashCancel());

          expect(res.providerResponse).toEqual(NO_ACTIVE('요청을 받았습니다.'));
        });
      });

      // `/start` 가 새 실행을 시작하면 즉시 응답 내용을 수신 문구 대신 시작 · 재시작 안내로 채운다. 채널에 따로
      // 보내지 않는다. 실행을 시작하지 않은 경로는 그대로 수신 문구다. 2026-11-20 사람 결정(NERV 질문
      // `01a1f7b4-2295-754e-8aaf-685d64148fb9` · `01a1f7b4-2468-7172-8504-4918e82d8396`), NERV Task `CLE-T-0400J6`.
      describe('새 실행을 시작한 슬래시 명령 start', () => {
        const NOTICE = (content: string) => ({
          body: {
            type: 4,
            data: { content, flags: 64, allowed_mentions: { parse: [] } },
          },
        });
        const slashStart = (): WebhookInput => ({
          ...chatInput,
          body: {
            id: 'I100',
            type: 2,
            token: 'tok',
            application_id: 'A',
            channel: { id: 'D1', type: 1 },
            data: { name: 'workflow', options: [{ name: 'start', type: 1 }] },
          },
        });

        beforeEach(() => {
          defaultInteractionResponse.mockImplementation(
            buildDiscordDefaultInteractionResponse,
          );
          mockAdapter.parseUpdate.mockResolvedValue(
            updateOf({ kind: 'start' }),
          );
          engine.execute.mockResolvedValue('exec-new');
        });

        it('활성 실행이 없으면 즉시 응답이 시작 안내이고 메시지를 따로 보내지 않는다', async () => {
          conversationService.lookup.mockResolvedValue(null);

          const res = await service.handleWebhook('abc', slashStart());

          expect(res).toEqual({
            executionId: 'exec-new',
            status: 'pending',
            providerResponse: NOTICE('워크플로우를 시작합니다.'),
          });
          expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
          expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        });

        it('활성 실행을 취소하고 다시 시작하면 즉시 응답이 재시작 안내다', async () => {
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('waiting_for_input');

          const res = await service.handleWebhook('abc', slashStart());

          expect(moduleRef.get(ExecutionsService).stop).toHaveBeenCalledWith(
            'exec-active',
          );
          expect(res.providerResponse).toEqual(
            NOTICE('기존 대화를 종료하고 새로 시작합니다.'),
          );
          expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
        });

        it('languageHints 덮어쓰기와 locale 기본 문구를 따른다', async () => {
          conversationService.lookup.mockResolvedValue(null);
          triggerRepo.findOne.mockResolvedValue({
            ...discordTrigger(),
            config: {
              chatChannel: {
                ...(
                  discordTrigger().config as {
                    chatChannel: Record<string, unknown>;
                  }
                ).chatChannel,
                languageLocale: 'en',
                languageHints: { executionStarted: '시작!' },
              },
            },
          } as unknown as Trigger);
          expect(
            (await service.handleWebhook('abc', slashStart())).providerResponse,
          ).toEqual(NOTICE('시작!'));

          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('waiting_for_input');
          expect(
            (await service.handleWebhook('abc', slashStart())).providerResponse,
          ).toEqual(
            NOTICE('Ended the previous conversation and started a new one.'),
          );
        });

        it('워크플로우가 비활성이라 실행을 시작하지 않으면 그대로 수신 문구다', async () => {
          conversationService.lookup.mockResolvedValue(null);
          workflowRepo.findOne.mockResolvedValue({
            id: 'wf1',
            isActive: false,
          } as Workflow);

          const res = await service.handleWebhook('abc', slashStart());

          expect(engine.execute).not.toHaveBeenCalled();
          expect(res.providerResponse).toEqual(NOTICE('요청을 받았습니다.'));
        });

        it('시작 잠금을 잡지 못해 버리면 그대로 수신 문구다', async () => {
          conversationService.lookup.mockResolvedValue(null);
          conversationService.acquireLock.mockResolvedValue(false);

          const res = await service.handleWebhook('abc', slashStart());

          expect(engine.execute).not.toHaveBeenCalled();
          expect(res.providerResponse).toEqual(NOTICE('요청을 받았습니다.'));
        });
      });

      // NERV Task `CLE-T-G2JRMF`: Slack 슬래시 명령은 채널에서도 받으므로 채널 구성원이 남의 실행을
      // 취소하거나 이어받을 수 있었다. 소유자가 아니면 실행을 건드리지 않고 기본 응답으로만 답한다.
      it.each(['start', 'cancel'])(
        '실행 소유자가 아닌 사람의 슬래시 명령 %s 는 실행을 건드리지 않고 수신 응답으로만 답한다',
        async (kind) => {
          defaultInteractionResponse.mockReturnValue({
            body: COMMAND_RECEIVED,
          });
          mockAdapter.parseUpdate.mockResolvedValue({
            ...updateOf({ kind }),
            channelUserKey: 'member-2',
          });
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('waiting_for_input');
          const executions = moduleRef.get(ExecutionsService) as {
            stop: jest.Mock;
          };

          const res = await service.handleWebhook('abc', interactionInput(2));

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: { body: COMMAND_RECEIVED },
          });
          expect(executions.stop).not.toHaveBeenCalled();
          expect(engine.execute).not.toHaveBeenCalled();
        },
      );

      // REQ-DISCORD-036(R-D-12): `help` 밖의 슬래시 명령은 어느 경로로 끝나도 수신 응답(type 4)으로 답한다.
      // 위 type 3 · 5 테스트와 같은 경로를 type 2 로 지난다(NERV Task `CLE-T-3HYK6R`).
      describe('슬래시 명령(type 2)의 경로별 기본 응답', () => {
        beforeEach(() => {
          defaultInteractionResponse.mockReturnValue({
            body: COMMAND_RECEIVED,
          });
        });

        it('/workflow reply 를 입력을 기다리는 실행에 전달해도 수신 응답으로 답한다', async () => {
          mockAdapter.parseUpdate.mockResolvedValue(
            updateOf({ kind: 'text_message', text: 'my answer' }),
          );
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('waiting_for_input');

          const res = await service.handleWebhook('abc', interactionInput(2));

          expect(interactionService.interact).toHaveBeenCalled();
          expect(res).toEqual({
            executionId: 'exec-active',
            providerResponse: { body: COMMAND_RECEIVED },
          });
          expect(engine.execute).not.toHaveBeenCalled();
        });

        it('대화별 분당 한도(CCH-NF-03)를 넘긴 /workflow start 도 수신 응답으로 답한다', async () => {
          mockAdapter.parseUpdate.mockResolvedValue(
            updateOf({ kind: 'start' }),
          );
          (
            moduleRef.get(ChatChannelRateLimiterService) as {
              consume: jest.Mock;
            }
          ).consume.mockResolvedValue(false);

          const res = await service.handleWebhook('abc', interactionInput(2));

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: { body: COMMAND_RECEIVED },
          });
          expect(engine.execute).not.toHaveBeenCalled();
        });

        it('실행이 입력 대기가 아니라 버린 /workflow reply 도 수신 응답으로 답한다', async () => {
          mockAdapter.parseUpdate.mockResolvedValue(
            updateOf({ kind: 'text_message', text: 'too early' }),
          );
          conversationService.lookup.mockResolvedValue(waitingState());
          markExecutionStatus('running');

          const res = await service.handleWebhook('abc', interactionInput(2));

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: { body: COMMAND_RECEIVED },
          });
          expect(interactionService.interact).not.toHaveBeenCalled();
          expect(engine.execute).not.toHaveBeenCalled();
        });

        it('워크플로우가 꺼져 있어 새 실행을 막은 /workflow start 도 수신 응답으로 답한다', async () => {
          mockAdapter.parseUpdate.mockResolvedValue(
            updateOf({ kind: 'start' }),
          );
          workflowRepo.findOne.mockResolvedValue({
            id: 'wf1',
            isActive: false,
          } as Workflow);

          const res = await service.handleWebhook('abc', interactionInput(2));

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: { body: COMMAND_RECEIVED },
          });
          expect(engine.execute).not.toHaveBeenCalled();
        });
      });

      it('기본 응답이 없으면(PING 외 type 등) 지금처럼 202 로 답한다', async () => {
        defaultInteractionResponse.mockReturnValue(undefined);
        mockAdapter.parseUpdate.mockResolvedValue(updateOf({ kind: 'start' }));
        engine.execute.mockResolvedValue('exec-cmd');

        const res = await service.handleWebhook('abc', interactionInput(4));

        expect(res).toEqual({ executionId: 'exec-cmd', status: 'pending' });
        expect(engine.execute).toHaveBeenCalledWith(
          'wf1',
          expect.anything(),
          expect.objectContaining({ responseCode: '202' }),
        );
      });

      it('defaultInteractionResponse 를 구현하지 않은 어댑터는 202 로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue(discordTrigger('telegram'));
        delete (mockAdapter as { defaultInteractionResponse?: unknown })
          .defaultInteractionResponse;
        mockAdapter.provider = 'telegram';
        mockAdapter.parseUpdate.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({ executionId: 'ignored' });
      });

      it('꺼진 트리거도 parse 없이 기본 응답으로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...discordTrigger(),
          isActive: false,
        } as Trigger);
        defaultInteractionResponse.mockReturnValue({ body: COMMAND_RECEIVED });

        const res = await service.handleWebhook('abc', interactionInput(2));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: COMMAND_RECEIVED },
        });
        expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('꺼진 트리거라도 기본 응답이 없는 update 는 202 ignored 다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...discordTrigger(),
          isActive: false,
        } as Trigger);
        defaultInteractionResponse.mockReturnValue(undefined);

        const res = await service.handleWebhook('abc', interactionInput(1));

        expect(res).toEqual({ executionId: 'ignored' });
        expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
      });

      // REQ-DISCORD-036 · 037 이 겹치는 경우: 꺼진 트리거에 DM 밖 슬래시 명령이 오면 수신 문구가 아니라
      // groupChatRefusal 로 답한다. 기본 응답을 활성 여부보다 먼저 만들기 때문이다(NERV Task `CLE-T-BP79PK`).
      // 실제 Discord 기본 응답 함수를 붙여 HooksService 가 그 결과를 그대로 싣는지 본다.
      it('꺼진 트리거에 DM 밖 Discord 슬래시 명령이 오면 groupChatRefusal 로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...discordTrigger(),
          isActive: false,
        } as Trigger);
        defaultInteractionResponse.mockImplementation(
          buildDiscordDefaultInteractionResponse,
        );
        const input: WebhookInput = {
          ...chatInput,
          body: {
            id: 'I100',
            type: 2,
            token: 'tok',
            application_id: 'A',
            channel: { id: 'C1', type: 0 },
            data: { name: 'workflow', options: [{ name: 'start', type: 1 }] },
          },
        };

        const res = await service.handleWebhook('abc', input);

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: {
            body: {
              type: 4,
              data: {
                content: '이 봇은 1:1 대화만 지원합니다.',
                flags: 64,
                allowed_mentions: { parse: [] },
              },
            },
          },
        });
        expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
      });

      // 꺼진 트리거는 update 를 해석하지 않으므로 DM 의 `/<prefix> cancel` 도 수신 문구로 답한다. 진행 중인
      // 실행이 없어도 noActiveExecution 안내가 아니다(REQ-DISCORD-037 · REQ-SLACK-043). 안내는 dispatch 안에서
      // 대화 상태를 읽어야 정해지는데, 비활성 관문이 그보다 앞이라 대화 상태를 읽지 않는다. 이 순서가 바뀌면
      // 이 테스트가 깨진다(NERV Task `CLE-T-V3A7DY` · `CLE-T-D76JFR`).
      describe('꺼진 트리거의 DM 슬래시 명령 cancel', () => {
        beforeEach(() => {
          conversationService.lookup.mockResolvedValue(null);
        });

        it('Discord 는 수신 문구로 답하고 대화 상태를 읽지 않는다', async () => {
          triggerRepo.findOne.mockResolvedValue({
            ...discordTrigger(),
            isActive: false,
          } as Trigger);
          defaultInteractionResponse.mockImplementation(
            buildDiscordDefaultInteractionResponse,
          );
          const input: WebhookInput = {
            ...chatInput,
            body: {
              id: 'I100',
              type: 2,
              token: 'tok',
              application_id: 'A',
              channel: { id: 'D1', type: 1 },
              data: {
                name: 'workflow',
                options: [{ name: 'cancel', type: 1 }],
              },
            },
          };

          const res = await service.handleWebhook('abc', input);

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: {
              body: {
                type: 4,
                data: {
                  content: '요청을 받았습니다.',
                  flags: 64,
                  allowed_mentions: { parse: [] },
                },
              },
            },
          });
          expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
          expect(conversationService.lookup).not.toHaveBeenCalled();
          expect(moduleRef.get(ExecutionsService).stop).not.toHaveBeenCalled();
          expect(engine.execute).not.toHaveBeenCalled();
        });

        it('Slack 은 수신 문구로 답하고 대화 상태를 읽지 않는다', async () => {
          triggerRepo.findOne.mockResolvedValue({
            ...discordTrigger('slack'),
            isActive: false,
          } as Trigger);
          mockAdapter.provider = 'slack';
          // 기본 응답은 pure 라 클라이언트 · 시크릿 없이 실제 Slack 어댑터의 것을 쓴다.
          const slackAdapter = new SlackAdapter({} as never, {} as never);
          defaultInteractionResponse.mockImplementation(
            (raw: unknown, config: ChatChannelConfig) =>
              slackAdapter.defaultInteractionResponse(raw, config),
          );
          const input: WebhookInput = {
            ...chatInput,
            body: {
              command: '/workflow',
              text: 'cancel',
              channel_id: 'D1',
              channel_name: 'directmessage',
              user_id: 'U1',
              team_id: 'T1',
            },
          };

          const res = await service.handleWebhook('abc', input);

          expect(res).toEqual({
            executionId: 'ignored',
            providerResponse: {
              body: { response_type: 'ephemeral', text: '요청을 받았습니다.' },
            },
          });
          expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
          expect(conversationService.lookup).not.toHaveBeenCalled();
          expect(moduleRef.get(ExecutionsService).stop).not.toHaveBeenCalled();
          expect(engine.execute).not.toHaveBeenCalled();
        });
      });

      it('본문 없는 기본 응답(Slack Interactivity)은 본문 없는 providerResponse 로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue(discordTrigger('slack'));
        mockAdapter.provider = 'slack';
        defaultInteractionResponse.mockReturnValue({});
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        engine.execute.mockResolvedValue('exec-slack');

        const res = await service.handleWebhook('abc', {
          ...chatInput,
          body: { payload: '{"type":"block_actions"}' },
        });

        expect(res).toEqual({
          executionId: 'exec-slack',
          status: 'pending',
          providerResponse: {},
        });
        expect(engine.execute).toHaveBeenCalledWith(
          'wf1',
          expect.anything(),
          expect.objectContaining({ responseCode: '200' }),
        );
      });

      it('꺼진 Slack 트리거의 Interactivity 도 200 빈 본문으로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...discordTrigger('slack'),
          isActive: false,
        } as Trigger);
        mockAdapter.provider = 'slack';
        defaultInteractionResponse.mockReturnValue({});

        const res = await service.handleWebhook('abc', {
          ...chatInput,
          body: { payload: '{"type":"view_submission"}' },
        });

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: {},
        });
      });

      it('경로별 응답(Slack response_action)이 빈 본문 기본 응답보다 앞선다', async () => {
        triggerRepo.findOne.mockResolvedValue(discordTrigger('slack'));
        mockAdapter.provider = 'slack';
        defaultInteractionResponse.mockReturnValue({});
        mockAdapter.parseUpdate.mockResolvedValue(
          updateOf({ kind: 'form_submission', fields: {} }),
        );
        const errors = {
          response_action: 'errors',
          errors: { email: '필수' },
        };
        Object.assign(mockAdapter, {
          supportsNativeForm: true,
          openFormModal: jest.fn(),
          buildFormSubmissionResponse: jest
            .fn()
            .mockReturnValue({ httpResponse: errors }),
        });
        conversationService.lookup.mockResolvedValue(
          waitingState({
            pendingFormModal: {
              nodeId: 'node-form',
              fields: [
                {
                  name: 'email',
                  label: 'Email',
                  type: 'email',
                  required: true,
                },
              ],
            },
          }),
        );
        markExecutionStatus('waiting_for_input');

        const res = await service.handleWebhook('abc', {
          ...chatInput,
          body: { payload: '{"type":"view_submission"}' },
        });

        expect(res).toEqual({
          executionId: 'exec-active',
          providerResponse: { body: errors },
        });
      });

      // REQ-CHAT-056 · 080 — 처리 중 예상하지 못한 오류도 5xx 가 아니라 기본 응답으로 답한다.
      it('처리 중 예상하지 못한 오류도 기본 응답으로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(updateOf(buttonCallback));
        engine.execute.mockRejectedValue(new Error('engine down'));

        const res = await service.handleWebhook('abc', interactionInput(3));

        expect(res).toEqual({
          executionId: 'ignored',
          providerResponse: { body: DEFERRED_UPDATE },
        });
      });
    });

    // 근거: CLE-CHAT-TELEGRAM REQ-TGRAM-011 · CLE-CHAT-ADAPTER 「인터랙션 기본 응답과 수신 확인」 — 버린 update 에는
    // 어댑터의 `ackDroppedUpdate` 를 부르고(Telegram `answerCallbackQuery`, 키보드는 남긴다) 실패는 처리를
    // 막지 않는다. 처리한 update 는 `ackInteraction` 이 맡고, 꺼진 트리거는 외부 호출을 하지 않는다.
    // 2026-11-12 사람 결정. NERV Task `CLE-T-K8Z2W0`.
    describe('버린 update 의 수신 확인 (ackDroppedUpdate)', () => {
      const callbackInput: WebhookInput = {
        ...chatInput,
        body: {
          update_id: 9001,
          callback_query: { id: 'cq-1', data: 'btn:1' },
        },
      };
      const callbackUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: {
          kind: 'button_callback',
          callbackData: 'btn:1',
          callbackQueryId: 'cq-1',
          messageId: '42',
        },
        idempotencyKey: '9001',
        receivedAt: new Date().toISOString(),
      };
      const activeState = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-11-12T00:00:00.000Z',
        lastUpdateAt: '2026-11-12T00:00:00.000Z',
      };
      const markExecutionStatus = (status: string) =>
        (
          moduleRef.get(ExecutionsService) as {
            executionRepository: { findOne: jest.Mock };
          }
        ).executionRepository.findOne.mockResolvedValue({ status });
      let ackDroppedUpdate: jest.Mock;

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        ackDroppedUpdate = jest.fn().mockResolvedValue(undefined);
        Object.assign(mockAdapter, { ackDroppedUpdate });
      });

      const expectDroppedAck = () =>
        expect(ackDroppedUpdate).toHaveBeenCalledWith(
          callbackInput.body,
          expect.objectContaining({ provider: 'telegram' }),
        );

      it('파싱하지 않는 update 에 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expectDroppedAck();
      });

      it('재도착(CCH-SE-02)으로 버린 클릭에 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        (
          moduleRef.get(ChatChannelDedupService) as { claim: jest.Mock }
        ).claim.mockResolvedValue(false);

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expectDroppedAck();
        expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
      });

      it('분당 한도(CCH-NF-03)를 넘겨 버린 클릭에 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        (
          moduleRef.get(ChatChannelRateLimiterService) as { consume: jest.Mock }
        ).consume.mockResolvedValue(false);

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expectDroppedAck();
      });

      it('실행이 입력 대기가 아니라 버린 클릭에 안내와 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        conversationService.lookup.mockResolvedValue(activeState);
        markExecutionStatus('running');

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(mockAdapter.sendMessage).toHaveBeenCalled();
        expectDroppedAck();
        expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
      });

      it('워크플로우가 꺼져 버린 클릭에 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        workflowRepo.findOne.mockResolvedValue({
          id: 'wf1',
          isActive: false,
        } as Workflow);

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expectDroppedAck();
      });

      it('워크플로우가 트리거의 워크스페이스에 없어 버린 클릭에 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        engine.execute.mockRejectedValue(new WorkflowNotFoundError('wf1'));

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expectDroppedAck();
      });

      // REQ-CHAT-081 의 「처리 중 예상하지 못한 오류」 경우(NERV Task `CLE-T-B6J3YD` 재검증).
      it('처리 중 예상하지 못한 오류로 버린 클릭에 수신 확인을 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        conversationService.lookup.mockRejectedValueOnce(new Error('db down'));
        const errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        try {
          const res = await service.handleWebhook('abc', callbackInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expectDroppedAck();
          expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
        } finally {
          errorSpy.mockRestore();
        }
      });

      // REQ-CHAT-081 의 「실행 소유자가 아닌 사람의 `/start`·`/cancel`」 경우(NERV Task `CLE-T-B6J3YD` 재검증).
      // 명령 종류 · 실행 상태 조합은 아래 「실행 소유자가 아닌 사람의 /start · /cancel」 describe 가 본다.
      // 여기서는 그 경로도 다른 버린 update 와 같은 수신 확인 함수를 지나는지를 같은 입력으로 본다.
      it.each(['start', 'cancel'] as const)(
        '실행 소유자가 아닌 사람의 /%s 에 수신 확인을 보낸다',
        async (kind) => {
          mockAdapter.parseUpdate.mockResolvedValue({
            ...callbackUpdate,
            channelUserKey: 'member-999',
            command: { kind },
          });
          conversationService.lookup.mockResolvedValue(activeState);
          markExecutionStatus('waiting_for_input');

          const res = await service.handleWebhook('abc', callbackInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expectDroppedAck();
          expect(ackDroppedUpdate).toHaveBeenCalledTimes(1);
          expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
        },
      );

      it('수신 확인이 끝나지 않아도 ignored 로 바로 답한다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        (
          moduleRef.get(ChatChannelRateLimiterService) as { consume: jest.Mock }
        ).consume.mockResolvedValue(false);
        ackDroppedUpdate.mockReturnValue(new Promise<void>(() => undefined));

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expectDroppedAck();
      });

      it('수신 확인이 실패해도 ignored 로 답하고 로그만 남긴다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        (
          moduleRef.get(ChatChannelRateLimiterService) as { consume: jest.Mock }
        ).consume.mockResolvedValue(false);
        ackDroppedUpdate.mockRejectedValue(new Error('telegram down'));
        const warnSpy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation();

        try {
          const res = await service.handleWebhook('abc', callbackInput);
          await new Promise((resolve) => setImmediate(resolve));

          expect(res).toEqual({ executionId: 'ignored' });
          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('telegram down'),
          );
        } finally {
          warnSpy.mockRestore();
        }
      });

      it('처리한 클릭(새 실행 · 대기 실행 전달)에는 부르지 않고 ackInteraction 이 맡는다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        engine.execute.mockResolvedValue('exec-new');

        await service.handleWebhook('abc', callbackInput);

        expect(ackDroppedUpdate).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).toHaveBeenCalledTimes(1);

        mockAdapter.ackInteraction.mockClear();
        conversationService.lookup.mockResolvedValue(activeState);
        markExecutionStatus('waiting_for_input');

        await service.handleWebhook('abc', callbackInput);

        expect(ackDroppedUpdate).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).toHaveBeenCalledTimes(1);
      });

      // ackDroppedUpdate 는 선택 메서드다. HTTP 응답이 수신 확인인 프로바이더(Slack · Discord)는 구현하지
      // 않는다. 그런 어댑터의 버린 경로도 같은 202 ignored 다. NERV Task `CLE-T-0JEQRY` 5번.
      it('ackDroppedUpdate 를 구현하지 않은 어댑터도 버린 update 에 202 ignored 로 답한다', async () => {
        Reflect.deleteProperty(mockAdapter, 'ackDroppedUpdate');
        mockAdapter.parseUpdate.mockResolvedValue(callbackUpdate);
        (
          moduleRef.get(ChatChannelDedupService) as { claim: jest.Mock }
        ).claim.mockResolvedValue(false);
        const warnSpy = jest.spyOn(Logger.prototype, 'warn');

        try {
          const res = await service.handleWebhook('abc', callbackInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expect(ackDroppedUpdate).not.toHaveBeenCalled();
          expect(warnSpy).not.toHaveBeenCalledWith(
            expect.stringContaining('수신 확인 실패'),
          );
        } finally {
          warnSpy.mockRestore();
        }
      });

      it('꺼진 트리거에는 외부 호출을 하지 않으므로 부르지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...chatChannelTrigger,
          isActive: false,
        } as Trigger);

        const res = await service.handleWebhook('abc', callbackInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(ackDroppedUpdate).not.toHaveBeenCalled();
      });
    });

    // 근거: [데이터 모델 개요 「참조의 소속」](CLE-PLAT-DATA#참조의-소속), R-CC-12
    // NERV Task `CLE-T-XYR067`. non-2xx 면 프로바이더가 재전송하거나 사용자에게 실패로 보이므로 202 ignored 로 답한다.
    // CLE-CHAT-ADAPTER 「SOP 확인 카드와 선택지」 — sc: · sp: 콜백을 EIA 명령으로 바꾼다(NERV Task CLE-T-E1J87C).
    describe('SOP 확인 카드 · 선택지 버튼 (button_callback → EIA 명령)', () => {
      const sopInput: WebhookInput = {
        ...chatInput,
        body: { update_id: 9100, callback_query: { id: 'cq-sop', data: 'sc' } },
      };
      const sopUpdate = (callbackData: string) => ({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: {
          kind: 'button_callback',
          callbackData,
          callbackQueryId: 'cq-sop',
          messageId: '42',
        },
        idempotencyKey: '9100',
        receivedAt: new Date().toISOString(),
      });
      const activeState = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-12-13T00:00:00.000Z',
        lastUpdateAt: '2026-12-13T00:00:00.000Z',
      };
      const executions = () =>
        moduleRef.get(ExecutionsService) as unknown as {
          executionRepository: { findOne: jest.Mock };
          getWaitingConversationConfig: jest.Mock;
        };
      let ackDroppedUpdate: jest.Mock;

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        conversationService.lookup.mockResolvedValue(activeState);
        executions().executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
        ackDroppedUpdate = jest.fn().mockResolvedValue(undefined);
        Object.assign(mockAdapter, { ackDroppedUpdate });
      });

      it('sc: 확정 → submit_form(decision · caseId · actionId · version 을 콜백 데이터에서 옮긴다)', async () => {
        executions().getWaitingConversationConfig.mockResolvedValue({
          pendingConfirmations: [
            { caseId: 'case_1', actionId: 'act_1', version: 3 },
          ],
        });
        mockAdapter.parseUpdate.mockResolvedValue(
          sopUpdate('sc:c:3:case_1:act_1'),
        );

        const res = await service.handleWebhook('abc', sopInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.objectContaining({
            executionId: 'exec-active',
            scope: 'in_process_trusted',
          }),
          {
            command: 'submit_form',
            data: {
              decision: 'confirm',
              caseId: 'case_1',
              actionId: 'act_1',
              version: 3,
            },
          },
        );
        expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        expect(ackDroppedUpdate).not.toHaveBeenCalled();
        expect(executions().getWaitingConversationConfig).toHaveBeenCalledWith(
          'exec-active',
        );
        expect(res).toEqual({ executionId: 'exec-active' });
      });

      it('sc: 취소 → submit_form decision cancel', async () => {
        executions().getWaitingConversationConfig.mockResolvedValue({
          pendingConfirmations: [{ caseId: 'c2', actionId: 'a2', version: 12 }],
        });
        mockAdapter.parseUpdate.mockResolvedValue(sopUpdate('sc:x:12:c2:a2'));

        await service.handleWebhook('abc', sopInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.anything(),
          {
            command: 'submit_form',
            data: {
              decision: 'cancel',
              caseId: 'c2',
              actionId: 'a2',
              version: 12,
            },
          },
        );
      });

      it('sc: 대기에 다른 카드만 있어도 키를 대조하지 않고 그대로 submit_form 으로 보낸다', async () => {
        executions().getWaitingConversationConfig.mockResolvedValue({
          pendingConfirmations: [
            { caseId: 'other', actionId: 'other_act', version: 9 },
          ],
        });
        mockAdapter.parseUpdate.mockResolvedValue(
          sopUpdate('sc:c:3:case_1:act_1'),
        );

        const res = await service.handleWebhook('abc', sopInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.anything(),
          {
            command: 'submit_form',
            data: {
              decision: 'confirm',
              caseId: 'case_1',
              actionId: 'act_1',
              version: 3,
            },
          },
        );
        expect(ackDroppedUpdate).not.toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-active' });
      });

      it('sc: 대기 출력에 pendingConfirmations 가 없으면 명령 없이 버린 update 의 수신 확인만 한다', async () => {
        executions().getWaitingConversationConfig.mockResolvedValue({
          pendingChoices: [],
        });
        mockAdapter.parseUpdate.mockResolvedValue(
          sopUpdate('sc:c:3:case_1:act_1'),
        );

        const res = await service.handleWebhook('abc', sopInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(interactionService.interact).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
        expect(ackDroppedUpdate).toHaveBeenCalledWith(
          sopInput.body,
          expect.objectContaining({ provider: 'telegram' }),
        );
      });

      it('sp: → 지금 대기의 pendingChoices 에서 찾은 문구를 submit_message 로 보낸다', async () => {
        executions().getWaitingConversationConfig.mockResolvedValue({
          pendingChoices: [
            {
              caseId: 'c1',
              options: [{ procedureId: 'proc:refund', label: '환불 신청' }],
            },
          ],
        });
        mockAdapter.parseUpdate.mockResolvedValue(
          sopUpdate('sp:c1:proc:refund'),
        );

        const res = await service.handleWebhook('abc', sopInput);

        expect(executions().getWaitingConversationConfig).toHaveBeenCalledWith(
          'exec-active',
        );
        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.objectContaining({ executionId: 'exec-active' }),
          { command: 'submit_message', message: '환불 신청' },
        );
        expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-active' });
      });

      it('sp: 선택지가 지금 대기에 없으면 명령 없이 버린 update 의 수신 확인만 한다', async () => {
        executions().getWaitingConversationConfig.mockResolvedValue({
          pendingChoices: [
            {
              caseId: 'c1',
              options: [{ procedureId: 'other', label: '교환' }],
            },
          ],
        });
        mockAdapter.parseUpdate.mockResolvedValue(sopUpdate('sp:c1:refund'));

        const res = await service.handleWebhook('abc', sopInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(interactionService.interact).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
        expect(ackDroppedUpdate).toHaveBeenCalledWith(
          sopInput.body,
          expect.objectContaining({ provider: 'telegram' }),
        );
      });

      it('풀 수 없는 sc: 콜백은 명령 없이 버린 update 의 수신 확인만 한다(click_button 으로 넘기지 않는다)', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(sopUpdate('sc:y:1:c:a'));

        const res = await service.handleWebhook('abc', sopInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(interactionService.interact).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).not.toHaveBeenCalled();
        expect(ackDroppedUpdate).toHaveBeenCalled();
      });

      it('SOP 접두가 아닌 콜백(Presentation 버튼)은 그대로 click_button 이다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(
          sopUpdate('0b8c5a52-6d0e-4f0e-9c3b-2f5f0b6f8e11'),
        );

        await service.handleWebhook('abc', sopInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.anything(),
          {
            command: 'click_button',
            buttonId: '0b8c5a52-6d0e-4f0e-9c3b-2f5f0b6f8e11',
          },
        );
        expect(
          executions().getWaitingConversationConfig,
        ).not.toHaveBeenCalled();
      });
    });

    describe('트리거의 워크플로우가 트리거의 워크스페이스에 없을 때', () => {
      const startUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'hello' },
        idempotencyKey: '3001',
        receivedAt: new Date().toISOString(),
      };

      it('202 ignored 로 답하고 고정 문구로 degraded 를 남기며 대화 상태를 만들지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate);
        conversationService.lookup.mockResolvedValue(null);
        engine.execute.mockRejectedValue(
          new WorkflowNotFoundError(chatChannelTrigger.workflowId),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(engine.execute).toHaveBeenCalledWith(
          chatChannelTrigger.workflowId,
          expect.anything(),
          expect.objectContaining({
            workspaceId: chatChannelTrigger.workspaceId,
          }),
        );
        expect(triggerRepo.update).toHaveBeenCalledTimes(1);
        expect(triggerRepo.update).toHaveBeenCalledWith(
          { id: chatChannelTrigger.id },
          {
            chatChannelHealth: 'degraded',
            chatChannelLastError: 'Workflow not found for this trigger',
          },
        );
        expect(conversationService.upsert).not.toHaveBeenCalled();
      });

      it('이미 degraded 면 다시 쓰지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...chatChannelTrigger,
          chatChannelHealth: 'degraded',
        } as unknown as Trigger);
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate);
        conversationService.lookup.mockResolvedValue(null);
        engine.execute.mockRejectedValue(
          new WorkflowNotFoundError(chatChannelTrigger.workflowId),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(triggerRepo.update).not.toHaveBeenCalled();
      });

      it('degraded 갱신이 실패해도 202 ignored 로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        triggerRepo.update.mockRejectedValueOnce(new Error('db down'));
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate);
        conversationService.lookup.mockResolvedValue(null);
        engine.execute.mockRejectedValue(
          new WorkflowNotFoundError(chatChannelTrigger.workflowId),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(triggerRepo.update).toHaveBeenCalledTimes(1);
      });

      // REQ-CHAT-056 — 다른 실행 에러는 202 ignored 로 답하되 degraded 원인으로 남기지 않는다.
      it('다른 실행 에러는 202 ignored 로 답하고 건강도를 바꾸지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate);
        conversationService.lookup.mockResolvedValue(null);
        engine.execute.mockRejectedValue(new Error('queue down'));

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(triggerRepo.update).not.toHaveBeenCalled();
      });
    });

    // 근거: [채팅 채널 「인바운드 HTTP 응답 계약」](CLE-CHAT-CORE#인바운드-http-응답-계약) REQ-CHAT-056.
    // 서명을 통과한 update 의 처리 중 예상하지 못한 오류(DB · Redis 장애 등)는 5xx 로 내지 않는다. 5xx 면
    // Telegram 은 같은 update 를 다시 보내고 Slack · Discord 사용자에게는 실패로 보인다. 에러 로그를 남기고 202 ignored 로 답한다. 예외는
    // `/start` 의 기존 실행 취소 실패(REQ-CHAT-064) 하나이고 아래 `/start` describe 가 그 전파를 본다.
    describe('처리 중 예상하지 못한 오류 (REQ-CHAT-056)', () => {
      const textUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'hello' },
        idempotencyKey: '3101',
        receivedAt: new Date().toISOString(),
      };
      let errorSpy: jest.SpyInstance;
      const absorbedMetric = (): jest.Mock =>
        (
          moduleRef.get(BusinessMetricsService) as {
            recordChatChannelInboundErrorAbsorbed: jest.Mock;
          }
        ).recordChatChannelInboundErrorAbsorbed;

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(textUpdate);
        errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
      });

      afterEach(() => {
        errorSpy.mockRestore();
      });

      it.each<[string, () => void]>([
        [
          'parseUpdate',
          () =>
            mockAdapter.parseUpdate.mockRejectedValueOnce(
              new Error('parse boom'),
            ),
        ],
        [
          '중복 제거 선점(Redis)',
          () =>
            (
              moduleRef.get(ChatChannelDedupService) as { claim: jest.Mock }
            ).claim.mockRejectedValueOnce(new Error('redis down')),
        ],
        [
          '대화 단위 분당 한도(Redis)',
          () =>
            (
              moduleRef.get(ChatChannelRateLimiterService) as {
                consume: jest.Mock;
              }
            ).consume.mockRejectedValueOnce(new Error('redis down')),
        ],
        [
          '채널 대화 상태 조회(DB)',
          () =>
            conversationService.lookup.mockRejectedValueOnce(
              new Error('db down'),
            ),
        ],
      ])(
        '%s 가 실패해도 202 ignored 로 답하고 에러 로그를 남긴다',
        async (_label, arrange) => {
          arrange();

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expect(engine.execute).not.toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining('REQ-CHAT-056'),
            expect.anything(),
          );
          // NERV Task `CLE-T-5GVB9N` — 202 로 흡수한 오류를 provider 라벨로 센다.
          expect(absorbedMetric()).toHaveBeenCalledTimes(1);
          expect(absorbedMetric()).toHaveBeenCalledWith('telegram');
        },
      );

      it('오류 없이 처리한 update 는 흡수 지표에 세지 않는다', async () => {
        engine.execute.mockResolvedValue('exec-ok');

        await service.handleWebhook('abc', chatInput);

        expect(absorbedMetric()).not.toHaveBeenCalled();
      });

      // 버리는 단계(수신 확인)가 동기로 던져도 오류가 5xx 로 새지 않는다. catch 안에서 던지면 202 계약이 깨진다.
      // `/start` 취소 실패의 원래 에러 전파는 아래 `/start` describe 의 503 · 400 케이스가 본다.
      it('버리는 단계의 수신 확인이 동기로 던져도 202 ignored 로 답한다', async () => {
        Object.assign(mockAdapter, {
          ackDroppedUpdate: jest.fn(() => {
            throw new Error('ack sync boom');
          }),
        });
        mockAdapter.parseUpdate.mockRejectedValueOnce(new Error('parse boom'));
        const warnSpy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);

        try {
          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('ack sync boom'),
          );
        } finally {
          warnSpy.mockRestore();
          Reflect.deleteProperty(mockAdapter, 'ackDroppedUpdate');
        }
      });
    });

    it('chatChannel 경로도 민감 헤더를 execute inputData 에 [REDACTED] 로 마스킹 (spec 12-webhook §5.3)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-mask',
        channelUserKey: 'user-1',
        command: { kind: 'text_message', text: 'hi' },
        idempotencyKey: '2001',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue(null);
      engine.execute.mockResolvedValue('exec-cc-mask');

      await service.handleWebhook('abc', {
        ...chatInput,
        headers: {
          'x-telegram-bot-api-secret-token': 'super-secret',
          'x-slack-signature': 'v0=abc',
          'x-forwarded-for': '203.0.113.9',
        },
      });

      expect(engine.execute).toHaveBeenCalledWith(
        chatChannelTrigger.workflowId,
        expect.objectContaining({
          __triggerSource: 'webhook',
          headers: {
            'x-telegram-bot-api-secret-token': '[REDACTED]',
            'x-slack-signature': '[REDACTED]',
            // 비민감 헤더는 보존 (sourceIp 추출은 마스킹 전 raw 로 수행).
            'x-forwarded-for': '203.0.113.9',
          },
        }),
        expect.anything(),
      );
    });

    // W-12: chat-channel 경로에서 X-Forwarded-For 헤더가 있을 때 sourceIp 가 전달되는지 단언.
    // webhook 경로(handleWebhook)의 XFF 테스트와 대칭 — chat-channel 도 clientIp 로컬 변수
    // 패턴으로 추출하므로 헤더 유무와 무관하게 일관된 동작을 보장한다 (W-9, W-12).
    it('chat-channel: x-forwarded-for 헤더 있으면 sourceIp 가 execute options 로 전달된다 (W-12)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      triggerRepo.save.mockImplementation((t) => Promise.resolve(t as Trigger));
      const channelUpdate = {
        conversationKey: 'chat-xff',
        channelUserKey: 'user-xff',
        command: { kind: 'text_message', text: 'hello xff' },
        idempotencyKey: '1099',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      conversationService.lookup.mockResolvedValue(null);
      engine.execute.mockResolvedValue('exec-cc-xff');

      // 헤더에 X-Forwarded-For 포함 (첫 번째 IP 가 소스 IP 로 추출됨).
      const xffChatInput: WebhookInput = {
        ...chatInput,
        headers: {
          ...chatInput.headers,
          'x-forwarded-for': '203.0.113.42, 10.0.0.1',
        },
      };

      await service.handleWebhook('abc', xffChatInput);

      expect(engine.execute).toHaveBeenCalledWith(
        chatChannelTrigger.workflowId,
        expect.any(Object),
        expect.objectContaining({
          triggerId: chatChannelTrigger.id,
          sourceIp: '203.0.113.42',
          responseCode: '202',
        }),
      );
    });

    it('parseUpdate 성공 + 활성 execution 있음 → InteractionService.interact() in-process 호출 (CCH-CV-03 forwarding 경로)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'my answer' },
        idempotencyKey: '1002',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      // isActiveExecution — ExecutionsService.executionRepository.findOne 으로 활성 체크.
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });

      await service.handleWebhook('abc', chatInput);

      expect(interactionService.interact).toHaveBeenCalledWith(
        expect.objectContaining({
          executionId: 'exec-active',
          scope: 'in_process_trusted',
        }),
        expect.objectContaining({
          command: 'submit_message',
          message: 'my answer',
        }),
      );
      // F-1 — chat-channel(in_process_trusted)은 nodeId 를 싣지 않는다. 종전 fake
      // `nodeId: 'chat-channel'` placeholder 제거 회귀 가드 (publisher 면제 경로 전제).
      expect(interactionService.interact).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.objectContaining({ nodeId: expect.anything() }),
      );
      expect(engine.execute).not.toHaveBeenCalled();
    });

    // 실행 엔진 §7.5.1 표면 매트릭스 — 본 forwarding 은 대기 노드의 표면을 모른 채
    // text_message → submit_message 로 고정 매핑하므로, form/buttons 대기 중에는
    // publisher 가 409 STATE_MISMATCH 로 거부한다. 그대로 throw 하면 webhook 이 5xx 를
    // 반환해 provider 가 같은 update 를 무한 재시도하므로 삼키되 warn 을 남긴다
    // (§10.9 "silent skip 금지"). 종전엔 이 조합이 빈 폼 제출로 조용히 오처리됐다.
    it('표면 불일치(409 STATE_MISMATCH) forwarding 은 warn 후 삼킴 — webhook 재시도 루프 방지', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: 'form 대기 중 텍스트' },
        idempotencyKey: '1003',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValueOnce(
        new ConflictException({
          error: { code: 'STATE_MISMATCH', message: 'surface mismatch' },
        }),
      );
      const warnSpy = jest
        .spyOn(
          (service as unknown as { logger: { warn: (m: string) => void } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);

      // throw 하지 않는다 (webhook 은 정상 ack).
      await expect(
        service.handleWebhook('abc', chatInput),
      ).resolves.toBeDefined();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('현재 대기 표면과 맞지 않아 거부됨'),
      );
      // 로그가 실제 진단 메시지를 싣는지 — `err.message` 는 body 가 nested 라 항상
      // 'Conflict Exception' 이 되므로 `getResponse().error.message` 를 써야 한다.
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('surface mismatch'),
      );
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Conflict Exception'),
      );
      warnSpy.mockRestore();
    });

    // F-2 (plan eia-command-waiting-surface-guard) — 표면 불일치 삼킴 시 사용자에게 best-effort
    // 안내(languageHints.surfaceMismatch)를 발송한다. 종전엔 로그만 남기고 피드백이 없었다.
    it('표면 불일치(STATE_MISMATCH) 시 surfaceMismatch 안내를 채널로 발송', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: 'form 대기 중 텍스트' },
        idempotencyKey: '1006',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValueOnce(
        new ConflictException({
          error: { code: 'STATE_MISMATCH', message: 'surface mismatch' },
        }),
      );

      await service.handleWebhook('abc', chatInput);

      // 트리거 config 는 languageLocale 미설정 → ko default 안내.
      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationKey: 'chat-123',
          body: { kind: 'text', text: SURFACE_MISMATCH_DEFAULTS.ko },
        }),
        expect.anything(),
      );
    });

    // 근본 fix — control-plane 직접 발송은 반드시 adapter.escapeControlText 를 경유한다.
    // identity mock 을 marker 변환으로 바꿔, 발송 텍스트가 escape 산출물임을 증명(wiring 회귀 가드).
    it('control-plane 발송은 adapter.escapeControlText 를 경유한다 (wiring)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.escapeControlText.mockImplementation(
        (t: string) => `ESC:${t}`,
      );
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: 'form 대기 중 텍스트' },
        idempotencyKey: '1008',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValueOnce(
        new ConflictException({
          error: { code: 'STATE_MISMATCH', message: 'surface mismatch' },
        }),
      );

      await service.handleWebhook('abc', chatInput);

      expect(mockAdapter.escapeControlText).toHaveBeenCalledWith(
        SURFACE_MISMATCH_DEFAULTS.ko,
      );
      // escape 산출물이 실제 발송된다.
      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { kind: 'text', text: `ESC:${SURFACE_MISMATCH_DEFAULTS.ko}` },
        }),
        expect.anything(),
      );
    });

    // /help 경로도 control-plane 직접 발송 — escapeControlText 경유 + 발송 확인.
    it('/help → help 안내를 escapeControlText 경유로 발송 + { ignored }', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: '/help' },
        idempotencyKey: '1009',
        receivedAt: new Date().toISOString(),
      });

      const res = await service.handleWebhook('abc', chatInput);

      expect(res).toMatchObject({ executionId: 'ignored' });
      expect(mockAdapter.escapeControlText).toHaveBeenCalled();
      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationKey: 'chat-123',
          body: expect.objectContaining({ kind: 'text' }),
        }),
        expect.anything(),
      );
    });

    // F-2 — surfaceMismatch 안내 발송 자체가 실패해도 삼킨다(warn). 안내가 webhook
    // 5xx 를 유발해 provider 재시도 루프를 만들면 안 되기 때문. (best-effort)
    it('surfaceMismatch 안내 sendMessage 실패는 삼킴 — webhook 은 정상 종료 + warn', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: 'form 대기 중 텍스트' },
        idempotencyKey: '1007',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValueOnce(
        new ConflictException({
          error: { code: 'STATE_MISMATCH', message: 'surface mismatch' },
        }),
      );
      // 안내 발송 자체가 실패.
      mockAdapter.sendMessage.mockRejectedValueOnce(new Error('network'));
      const warnSpy = jest
        .spyOn(
          (service as unknown as { logger: { warn: (m: string) => void } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);

      // throw 하지 않는다.
      await expect(
        service.handleWebhook('abc', chatInput),
      ).resolves.toBeDefined();
      // 발송 실패 warn 이 남는다.
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('surfaceMismatch 안내 sendMessage 실패'),
      );
      warnSpy.mockRestore();
    });

    // 삼키는 범위는 `STATE_MISMATCH` 코드로 한정 — 다른 409 사유는 전파한다
    // (ConflictException 타입 전체로 판정하면 IDEMPOTENCY_KEY_CONFLICT 도 흡수됨).
    it('STATE_MISMATCH 가 아닌 409 는 삼키지 않고 전파', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: 'dup' },
        idempotencyKey: '1005',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValueOnce(
        new ConflictException({
          error: { code: 'IDEMPOTENCY_KEY_CONFLICT', message: 'dup key' },
        }),
      );

      // STATE_MISMATCH 처럼 표면 불일치 안내를 보내지 않는다. 응답은 REQ-CHAT-056 대로 202 다.
      const res = await service.handleWebhook('abc', chatInput);

      expect(res).toEqual({ executionId: 'ignored' });
      expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
    });

    it('표면 불일치 외의 예외는 안내 없이 202 ignored 로 답한다', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message' as const, text: 'boom' },
        idempotencyKey: '1004',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValueOnce(
        new Error('redis down'),
      );

      const res = await service.handleWebhook('abc', chatInput);

      expect(res).toEqual({ executionId: 'ignored' });
      expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
    });

    it('CCH-SE-02 — 동일 update 재도착은 처리 생략(202 ignored) + rate-limit 쿼터 미소비', async () => {
      // **호출부 테스트다.** 서비스 단위 테스트는 "억제 판정이 옳다" 까지만 보고, 호출부가 그
      // 반환값을 실제로 쓰는지는 증명하지 못한다 — `claim()` 을 부르고 결과를 버리면 서비스
      // 테스트는 그대로 GREEN 이다.
      //
      // 재도착이 rate-limit **앞**에서 끊기는지도 함께 본다: 재도착은 새 트래픽이 아니라 같은
      // 트래픽이라 쿼터를 소비하면 안 된다.
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'retry' },
        idempotencyKey: '3001',
        receivedAt: new Date().toISOString(),
      });
      const dedup = moduleRef.get(ChatChannelDedupService) as {
        claim: jest.Mock;
      };
      dedup.claim.mockResolvedValueOnce(false); // 30초 안 재도착
      const rateLimiter = moduleRef.get(ChatChannelRateLimiterService) as {
        consume: jest.Mock;
      };
      rateLimiter.consume.mockClear();

      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      let result: unknown;
      try {
        result = await service.handleWebhook('abc', chatInput);
        // 억제를 **조용히** 하지 않는다 — 재도착이 늘면 운영이 알아야 한다.
        // 서비스 내부 warn 은 dedup spec 이 보고, 이 자리는 호출부 warn 이다(자매).
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('재도착 무시'),
        );
      } finally {
        warnSpy.mockRestore();
      }

      expect(result).toEqual({ executionId: 'ignored' });
      // provider update id 로 억제했는지 — 인자까지 본다.
      expect(dedup.claim).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        '3001',
        expect.any(String),
      );
      // rate-limit 앞에서 끊겼다.
      expect(rateLimiter.consume).not.toHaveBeenCalled();
      // 중복 dispatch 가 없었다 = 이 억제의 존재 이유.
      expect(interactionService.interact).not.toHaveBeenCalled();
    });

    it('CCH-NF-03 — per-chat 분당 rate-limit 초과 시 처리 생략(202 ignored) + chat_channel_health=degraded, execution 미시작 (R-CC-19)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'flood' },
        idempotencyKey: '2001',
        receivedAt: new Date().toISOString(),
      });
      const rateLimiter = moduleRef.get(ChatChannelRateLimiterService) as {
        consume: jest.Mock;
      };
      rateLimiter.consume.mockResolvedValueOnce(false); // 한도 초과

      const result = await service.handleWebhook('abc', chatInput);

      // forwarding·새 execution 모두 안 함.
      expect(engine.execute).not.toHaveBeenCalled();
      expect(interactionService.interact).not.toHaveBeenCalled();
      // chat_channel_health=degraded 갱신 + lastError 에 한도 명시(외부 입력 미포함).
      expect(triggerRepo.update).toHaveBeenCalledWith(
        { id: chatChannelTrigger.id },
        expect.objectContaining({
          chatChannelHealth: 'degraded',
          chatChannelLastError: expect.stringContaining('60/min'),
        }),
      );
      expect(result).toEqual({ executionId: 'ignored' });
    });

    it('CCH-NF-03 — 이미 degraded 인 trigger 는 rate-limit 초과해도 update 미호출(중복 write 방지)', async () => {
      triggerRepo.findOne.mockResolvedValue({
        ...chatChannelTrigger,
        chatChannelHealth: 'degraded',
      } as unknown as Trigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'flood' },
        idempotencyKey: '2003',
        receivedAt: new Date().toISOString(),
      });
      (
        moduleRef.get(ChatChannelRateLimiterService) as { consume: jest.Mock }
      ).consume.mockResolvedValueOnce(false);

      const result = await service.handleWebhook('abc', chatInput);

      expect(triggerRepo.update).not.toHaveBeenCalled();
      expect(result).toEqual({ executionId: 'ignored' });
    });

    it('CCH-NF-03 — rate-limit 초과 + degraded 갱신 DB 실패해도 throw 없이 ignored 반환', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      triggerRepo.update.mockRejectedValueOnce(new Error('db down'));
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'flood' },
        idempotencyKey: '2004',
        receivedAt: new Date().toISOString(),
      });
      (
        moduleRef.get(ChatChannelRateLimiterService) as { consume: jest.Mock }
      ).consume.mockResolvedValueOnce(false);

      const result = await service.handleWebhook('abc', chatInput);
      expect(result).toEqual({ executionId: 'ignored' });
    });

    it('CCH-NF-03 — rate-limit 이내면 정상 처리 + consume(triggerId, conversationKey, 기본 60) 호출', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      engine.execute.mockResolvedValue('exec-new');
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-789',
        channelUserKey: 'user-1',
        command: { kind: 'text_message', text: 'hi' },
        idempotencyKey: '2002',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue(null); // 새 execution 경로
      const rateLimiter = moduleRef.get(ChatChannelRateLimiterService) as {
        consume: jest.Mock;
      };

      await service.handleWebhook('abc', chatInput);

      expect(rateLimiter.consume).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        'chat-789',
        60,
      );
      expect(engine.execute).toHaveBeenCalled();
    });

    it('parseUpdate 성공 + execution 이 running (waiting_for_input 미도달) → executionStillRunning 안내 발송 + forwarding/새 execution 안 함 (CCH-CV-03 (b), R9)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'while running' },
        idempotencyKey: '1003',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-running',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'running' });

      const result = await service.handleWebhook('abc', chatInput);

      // (b) — 인터랙션 forwarding 도, 새 execution 시작도 하지 않는다.
      expect(interactionService.interact).not.toHaveBeenCalled();
      expect(engine.execute).not.toHaveBeenCalled();
      // executionStillRunning 안내를 채널로 발송.
      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationKey: 'chat-123',
          body: expect.objectContaining({ kind: 'text' }),
        }),
        expect.anything(),
      );
      expect(result).toEqual({ executionId: 'ignored' });
    });

    it('CCH-CV-03 (b) — execution 이 pending 일 때도 running 과 동일 (안내 발송 + ignored)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'while pending' },
        idempotencyKey: '1004',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-pending',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'pending' });

      const result = await service.handleWebhook('abc', chatInput);

      expect(interactionService.interact).not.toHaveBeenCalled();
      expect(engine.execute).not.toHaveBeenCalled();
      expect(mockAdapter.sendMessage).toHaveBeenCalled();
      expect(result).toEqual({ executionId: 'ignored' });
    });

    it('getActiveExecutionStatus — execution status 조회 실패(DB 예외) 시 비활성 처리 → 새 execution 시작', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'after db error' },
        idempotencyKey: '1005',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-stale',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockRejectedValueOnce(new Error('db error'));

      await service.handleWebhook('abc', chatInput);

      // 조회 실패 → null (비활성) → forwarding/안내 없이 새 execution 시작.
      expect(interactionService.interact).not.toHaveBeenCalled();
      expect(engine.execute).toHaveBeenCalled();
    });

    it('sendExecutionStillRunningNotice — sendMessage 실패해도 throw 없이 ignored 반환', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'text_message', text: 'notice fails' },
        idempotencyKey: '1006',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-running',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'running' });
      mockAdapter.sendMessage.mockRejectedValueOnce(new Error('network'));

      const result = await service.handleWebhook('abc', chatInput);
      expect(result).toEqual({ executionId: 'ignored' });
    });

    it('§4.1 open_form_modal → adapter.openFormModal 호출 + providerResponse 반환 (discord-style)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: {
          kind: 'open_form_modal',
          openContext: { interactionId: 'I1', interactionToken: 'tok' },
        },
        idempotencyKey: 'I1',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const openFormModal = jest.fn().mockResolvedValue({
        httpResponse: { type: 9, data: { custom_id: 'clemvion_form' } },
      });
      (mockAdapter as Record<string, unknown>).openFormModal = openFormModal;
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        jest.fn().mockReturnValue({});
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      });

      const res = await service.handleWebhook('abc', chatInput);

      expect(openFormModal).toHaveBeenCalledWith(
        expect.objectContaining({
          openContext: { interactionId: 'I1', interactionToken: 'tok' },
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
          conversationKey: 'chat-123',
        }),
      );
      expect(res).toMatchObject({
        providerResponse: {
          body: {
            type: 9,
            data: { custom_id: 'clemvion_form' },
          },
        },
      });
      expect(engine.execute).not.toHaveBeenCalled();
    });

    // C-11 §5.1(b): open_form_modal + openContext.modal='reply' → reply modal
    // (pendingFormModal 없이도 동작, modalKind='reply' 전달).
    it("§5.1(b) open_form_modal modal='reply' → openFormModal(modalKind=reply) + httpResponse", async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: {
          kind: 'open_form_modal',
          openContext: {
            interactionId: 'I9',
            interactionToken: 'tok9',
            modal: 'reply',
          },
        },
        idempotencyKey: 'I9',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const openFormModal = jest.fn().mockResolvedValue({
        httpResponse: { type: 9, data: { custom_id: 'clemvion_reply' } },
      });
      (mockAdapter as Record<string, unknown>).openFormModal = openFormModal;
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        jest.fn().mockReturnValue({});
      // reply 는 pendingFormModal 없이 동작해야 한다.
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
      });

      const res = await service.handleWebhook('abc', chatInput);

      expect(openFormModal).toHaveBeenCalledWith(
        expect.objectContaining({ modalKind: 'reply', fields: [] }),
      );
      expect(res).toMatchObject({
        providerResponse: {
          body: {
            type: 9,
            data: { custom_id: 'clemvion_reply' },
          },
        },
      });
    });

    it('§4.1 form_submission → interact submit_form (pendingFormModal.nodeId + fields) + pendingFormModal clear', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: {
          kind: 'form_submission',
          fields: { email: 'a@b.io', name: 'Bob' },
        },
        idempotencyKey: 'V1',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const buildFormSubmissionResponse = jest.fn().mockReturnValue({});
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        buildFormSubmissionResponse;
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
      const state = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      };
      conversationService.lookup.mockResolvedValue(state);
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockResolvedValue(undefined);

      const res = await service.handleWebhook('abc', chatInput);

      // Fields are allowlist-filtered to only keys declared in pendingFormModal.fields.
      // 'name' is not in pendingFormModal.fields so it is stripped (security guard).
      expect(interactionService.interact).toHaveBeenCalledWith(
        expect.objectContaining({
          executionId: 'exec-active',
          scope: 'in_process_trusted',
        }),
        expect.objectContaining({
          command: 'submit_form',
          nodeId: 'node-form',
          data: { email: 'a@b.io' },
        }),
      );
      // pendingFormModal clear 후 upsert.
      expect(conversationService.upsert).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        'chat-123',
        expect.objectContaining({ pendingFormModal: undefined }),
      );
      expect(res).toMatchObject({ executionId: 'exec-active' });
    });

    it('§4.1 form_submission → interact reject 시 buildFormSubmissionResponse(validationError) + re-noise sendMessage', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: {
          // client-side 검증은 통과 (valid email) → interact 호출 → server reject 로 catch 경로 진입.
          kind: 'form_submission',
          fields: { email: 'a@b.io' },
        },
        idempotencyKey: 'V2',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const buildFormSubmissionResponse = jest.fn().mockReturnValue({
        httpResponse: {
          type: 4,
          data: { content: '⚠️ 입력값을 다시 확인해 주세요.', flags: 64 },
        },
      });
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        buildFormSubmissionResponse;
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
      const state = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      };
      conversationService.lookup.mockResolvedValue(state);
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockRejectedValue(
        new Error('validation failed'),
      );

      const res = await service.handleWebhook('abc', chatInput);

      // buildFormSubmissionResponse 가 validationError 와 함께 호출돼야 함.
      expect(buildFormSubmissionResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          validationError: { message: '입력값을 다시 확인해 주세요.' },
        }),
      );
      // providerResponse 가 반환돼야 함.
      expect(res).toMatchObject({
        providerResponse: {
          body: {
            type: 4,
            data: { content: '⚠️ 입력값을 다시 확인해 주세요.', flags: 64 },
          },
        },
      });
      // re-noise: sendMessage 로 form_modal 버튼 재발송해야 함.
      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            kind: 'form_modal',
            openLabel: '양식 작성하기',
          }),
        }),
        expect.anything(),
      );
    });

    // 다시 보내는 버튼도 처음 보낸 버튼과 같은 조회(languageHints.formOpenLabel → locale 기본값)로
    // 라벨을 고른다. 전에는 영어 기본값이 따로 하드코딩돼 처음 버튼(«Open form»)과 달랐다.
    it.each([
      ['영어 locale 이면 영어 기본값', { languageLocale: 'en' }, 'Open form'],
      [
        '덮어쓴 라벨이 있으면 그 라벨',
        {
          languageLocale: 'en',
          languageHints: { formOpenLabel: '신청서 쓰기' },
        },
        '신청서 쓰기',
      ],
    ])(
      'form_submission 재안내 버튼 라벨 — %s',
      async (_label, extraConfig, expectedLabel) => {
        triggerRepo.findOne.mockResolvedValue({
          ...chatChannelTrigger,
          config: {
            chatChannel: {
              ...(
                chatChannelTrigger.config as {
                  chatChannel: Record<string, unknown>;
                }
              ).chatChannel,
              ...extraConfig,
            },
          },
        } as unknown as Trigger);
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'form_submission', fields: { email: 'a@b.io' } },
          idempotencyKey: `V3-${expectedLabel}`,
          receivedAt: new Date().toISOString(),
        });
        (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
          jest.fn().mockReturnValue({ httpResponse: { type: 4 } });
        (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
        (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-active',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: new Date().toISOString(),
          lastUpdateAt: new Date().toISOString(),
          pendingFormModal: {
            nodeId: 'node-form',
            fields: [{ name: 'email', label: 'Email', type: 'email' }],
          },
        });
        (
          moduleRef.get(ExecutionsService) as unknown as {
            executionRepository: {
              findOne: jest.Mock;
            };
          }
        ).executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
        interactionService.interact.mockRejectedValue(
          new Error('validation failed'),
        );

        await service.handleWebhook('abc', chatInput);

        expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            body: expect.objectContaining({
              kind: 'form_modal',
              openLabel: expectedLabel,
            }),
          }),
          expect.anything(),
        );
      },
    );

    it('§4.1 form_submission → lock 획득 후 interact + 성공 시 lock 해제 (concurrency guard)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'form_submission', fields: { email: 'a@b.io' } },
        idempotencyKey: 'L1',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        jest.fn().mockReturnValue({});
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
      const state = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      };
      conversationService.lookup.mockResolvedValue(state);
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      interactionService.interact.mockResolvedValue(undefined);

      await service.handleWebhook('abc', chatInput);

      expect(conversationService.acquireLock).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        'chat-123',
        expect.any(String),
      );
      expect(interactionService.interact).toHaveBeenCalledTimes(1);
      // 성공 경로에서도 lock 해제 (finally).
      expect(conversationService.releaseLock).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        'chat-123',
        expect.any(String),
      );
    });

    it('§4.1 form_submission → 동시 중복 제출 (acquireLock=false) 시 interact 호출 없이 반환', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'form_submission', fields: { email: 'a@b.io' } },
        idempotencyKey: 'L2',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        jest.fn().mockReturnValue({});
      const state = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      };
      conversationService.lookup.mockResolvedValue(state);
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });
      // 두 번째 동시 요청 → lock 미획득.
      conversationService.acquireLock.mockResolvedValue(false);

      const res = await service.handleWebhook('abc', chatInput);

      expect(interactionService.interact).not.toHaveBeenCalled();
      expect(res).toMatchObject({ executionId: 'exec-active' });
    });

    it('§4.1 form_submission → client-side 검증 실패 시 interact 미호출 + buildFormSubmissionResponse(validationError) + lock 해제', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'form_submission', fields: { email: 'not-an-email' } },
        idempotencyKey: 'L3',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const buildFormSubmissionResponse = jest.fn().mockReturnValue({
        httpResponse: { type: 4, data: { content: '⚠️ 형식 오류', flags: 64 } },
      });
      (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
        buildFormSubmissionResponse;
      (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
      (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
      const state = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [
            { name: 'email', label: 'Email', type: 'email', required: true },
          ],
        },
      };
      conversationService.lookup.mockResolvedValue(state);
      const execRepo = (
        moduleRef.get(ExecutionsService) as {
          executionRepository: jest.Mocked<{
            findOne: jest.MockedFunction<() => Promise<{ status: string }>>;
          }>;
        }
      ).executionRepository;
      execRepo.findOne.mockResolvedValue({ status: 'waiting_for_input' });

      const res = await service.handleWebhook('abc', chatInput);

      // client-side gate: interact 호출 금지.
      expect(interactionService.interact).not.toHaveBeenCalled();
      // validationError 가 client-side 검증 결과 (email 형식) 로 전달.
      expect(buildFormSubmissionResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          validationError: {
            field: 'email',
            message: '올바른 이메일 형식이 아닙니다.',
          },
        }),
      );
      // re-noise 버튼 재발송 + lock 해제.
      expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({ kind: 'form_modal' }),
        }),
        expect.anything(),
      );
      expect(conversationService.releaseLock).toHaveBeenCalled();
      expect(res).toMatchObject({
        providerResponse: {
          body: {
            type: 4,
            data: { content: '⚠️ 형식 오류', flags: 64 },
          },
        },
      });
    });

    it('§4.1 open_form_modal channelUserKey mismatch → 거부 (executionId ignored)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'attacker-999',
        command: {
          kind: 'open_form_modal',
          openContext: { interactionId: 'I2', interactionToken: 'tok2' },
        },
        idempotencyKey: 'I2',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const openFormModal = jest
        .fn()
        .mockResolvedValue({ httpResponse: { type: 9 } });
      (mockAdapter as Record<string, unknown>).openFormModal = openFormModal;
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      });

      const res = await service.handleWebhook('abc', chatInput);

      // openFormModal 가 호출되면 안 됨.
      expect(openFormModal).not.toHaveBeenCalled();
      expect(res).toMatchObject({ executionId: 'exec-active' });
    });

    it('§4.1 form_submission channelUserKey mismatch → 거부 (executionId ignored)', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      const channelUpdate = {
        conversationKey: 'chat-123',
        channelUserKey: 'attacker-999',
        command: {
          kind: 'form_submission',
          fields: { email: 'a@b.io' },
        },
        idempotencyKey: 'V3',
        receivedAt: new Date().toISOString(),
      };
      mockAdapter.parseUpdate.mockResolvedValue(channelUpdate);
      const state = {
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: new Date().toISOString(),
        lastUpdateAt: new Date().toISOString(),
        pendingFormModal: {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      };
      conversationService.lookup.mockResolvedValue(state);

      const res = await service.handleWebhook('abc', chatInput);

      // interact 가 호출되면 안 됨.
      expect(interactionService.interact).not.toHaveBeenCalled();
      expect(res).toMatchObject({ executionId: 'exec-active' });
    });

    // 근거: NERV Task `CLE-T-G2JRMF`(2026-11-14 사람 결정). 활성 실행이 있는 대화의 `/start` · `/cancel` 은
    // 실행 소유자(대화 상태의 `channelUserKey`)만 쓴다. 소유자가 아니면 실행을 건드리지 않고 버린 update 의
    // 수신 확인만 보낸다(안내 문구 없음). 양식 버튼 · 제출의 소유자 확인과 같은 처리다.
    describe('실행 소유자가 아닌 사람의 /start · /cancel', () => {
      let executions: {
        stop: jest.Mock;
        executionRepository: { findOne: jest.Mock };
      };
      let ackDroppedUpdate: jest.Mock;

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        executions = moduleRef.get(ExecutionsService);
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-owner',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: '2026-11-14T00:00:00.000Z',
          lastUpdateAt: '2026-11-14T00:00:00.000Z',
        });
        ackDroppedUpdate = jest.fn().mockResolvedValue(undefined);
        Object.assign(mockAdapter, { ackDroppedUpdate });
        engine.execute.mockResolvedValue('exec-new');
      });

      const commandFrom = (kind: 'start' | 'cancel', channelUserKey: string) =>
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey,
          command: { kind },
          idempotencyKey: '3001',
          receivedAt: new Date().toISOString(),
        });

      it.each([
        ['start', 'waiting_for_input'],
        ['start', 'running'],
        ['start', 'pending'],
        ['cancel', 'waiting_for_input'],
        ['cancel', 'running'],
        ['cancel', 'pending'],
      ] as const)(
        '/%s (실행 %s) — 취소도 새 실행도 없이 수신 확인만 보낸다',
        async (kind, status) => {
          commandFrom(kind, 'member-999');
          executions.executionRepository.findOne.mockResolvedValue({ status });

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expect(executions.stop).not.toHaveBeenCalled();
          expect(engine.execute).not.toHaveBeenCalled();
          expect(conversationService.upsert).not.toHaveBeenCalled();
          expect(
            conversationService.clearExecutionIdIfMatches,
          ).not.toHaveBeenCalled();
          // 안내 문구(실행 중 안내 포함)를 보내지 않는다.
          expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
          expect(ackDroppedUpdate).toHaveBeenCalledWith(
            chatInput.body,
            expect.objectContaining({ provider: 'telegram' }),
          );
        },
      );

      it.each(['start', 'cancel'] as const)(
        '소유자의 /%s 는 지금처럼 기존 실행을 취소한다',
        async (kind) => {
          commandFrom(kind, 'user-456');
          executions.executionRepository.findOne.mockResolvedValue({
            status: 'waiting_for_input',
          });

          await service.handleWebhook('abc', chatInput);

          expect(executions.stop).toHaveBeenCalledWith('exec-owner');
          expect(ackDroppedUpdate).not.toHaveBeenCalled();
        },
      );

      it('활성 실행이 없으면 누구나 /start 로 새로 시작하고 보낸 사람이 대화의 소유자가 된다', async () => {
        commandFrom('start', 'member-999');
        executions.executionRepository.findOne.mockResolvedValue({
          status: 'completed',
        });

        const res = await service.handleWebhook('abc', chatInput);

        expect(executions.stop).not.toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        expect(conversationService.upsert).toHaveBeenCalledWith(
          't1',
          'chat-123',
          expect.objectContaining({
            executionId: 'exec-new',
            channelUserKey: 'member-999',
          }),
        );
        expect(ackDroppedUpdate).not.toHaveBeenCalled();
      });
    });

    // 근거: NERV Task `CLE-T-V4WVF2`. `/cancel` 은 대화가 읽은 실행을 아직 가리킬 때만 매핑을 비운다.
    // 취소하는 사이 `/start` 가 대화를 새 실행에 이었다면 그 매핑을 지우지 않는다(compare-and-set).
    it('/cancel — 활성 실행을 취소하고 무조건 덮어쓰지 않고 읽은 실행과 일치할 때만 매핑을 비운다', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'cancel' },
        idempotencyKey: '2002',
        receivedAt: new Date().toISOString(),
      });
      conversationService.lookup.mockResolvedValue({
        executionId: 'exec-active',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-10-10T00:00:00.000Z',
        lastUpdateAt: '2026-10-10T00:00:00.000Z',
      });
      const executions = moduleRef.get(ExecutionsService) as {
        stop: jest.Mock;
        executionRepository: { findOne: jest.Mock };
      };
      executions.executionRepository.findOne.mockResolvedValue({
        status: 'running',
      });

      const res = await service.handleWebhook('abc', chatInput);

      expect(executions.stop).toHaveBeenCalledWith('exec-active');
      expect(
        conversationService.clearExecutionIdIfMatches,
      ).toHaveBeenCalledWith('t1', 'chat-123', 'exec-active');
      expect(conversationService.upsert).not.toHaveBeenCalled();
      expect(res).toEqual({ executionId: 'exec-active' });
    });

    // 근거: [채팅 채널 「인바운드 HTTP 응답 계약」](CLE-CHAT-CORE#인바운드-http-응답-계약) ·
    // [「채널 건강도」](CLE-CHAT-CORE#채널-건강도). NERV Task `CLE-T-EQDYC1`.
    // `/cancel` 의 취소를 큐에 넣지 못해도 프로바이더에는 202 로 답하고 채널 건강도로 알린다.
    describe('/cancel 의 취소 결과에 따라', () => {
      let executions: {
        stop: jest.Mock;
        executionRepository: { findOne: jest.Mock };
      };

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'cancel' },
          idempotencyKey: '2003',
          receivedAt: new Date().toISOString(),
        });
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-active',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: '2026-10-10T00:00:00.000Z',
          lastUpdateAt: '2026-10-10T00:00:00.000Z',
        });
        executions = moduleRef.get(ExecutionsService);
        executions.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
      });

      it('취소를 큐에 넣지 못하면(503) 202 로 답하고 고정 문구로 degraded 를 남기며 매핑을 비우지 않는다', async () => {
        executions.stop.mockRejectedValue(
          new ServiceUnavailableException({
            code: 'EXECUTION_ENQUEUE_FAILED',
            message: 'Cancel could not be queued',
          }),
        );
        const warnSpy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation();

        let res: unknown;
        try {
          res = await service.handleWebhook('abc', chatInput);
          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('exec-active'),
          );
        } finally {
          warnSpy.mockRestore();
        }

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).toHaveBeenCalledWith(
          { id: 't1' },
          {
            chatChannelHealth: 'degraded',
            chatChannelLastError: 'Command could not be queued',
          },
        );
        // 실행은 입력 대기에 그대로 있다. 매핑을 비우면 다음 메시지가 새 실행을 시작한다.
        expect(
          conversationService.clearExecutionIdIfMatches,
        ).not.toHaveBeenCalled();
        expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        // 실행이 그대로 있으므로 «진행 중인 대화가 없습니다» 안내를 보내지 않는다.
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });

      it('503 본문이 API 규약의 `{ error: { code } }` 모양이어도 같은 실패로 읽는다', async () => {
        executions.stop.mockRejectedValue(
          new ServiceUnavailableException({
            error: {
              code: 'EXECUTION_ENQUEUE_FAILED',
              message: 'Cancel could not be queued',
            },
          }),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).toHaveBeenCalledWith(
          { id: 't1' },
          {
            chatChannelHealth: 'degraded',
            chatChannelLastError: 'Command could not be queued',
          },
        );
      });

      it('이미 degraded 면 다시 쓰지 않고 202 로 답한다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...chatChannelTrigger,
          chatChannelHealth: 'degraded',
          chatChannelLastError: 'Inbound rate limit exceeded (60/min)',
        } as Trigger);
        executions.stop.mockRejectedValue(
          new ServiceUnavailableException({
            code: 'EXECUTION_ENQUEUE_FAILED',
            message: 'Cancel could not be queued',
          }),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).not.toHaveBeenCalled();
      });

      it.each([
        [
          '그사이 끝나 INVALID_STATE',
          new BadRequestException({
            code: 'INVALID_STATE',
            message: "Cannot stop execution with status 'completed'",
          }),
        ],
        [
          '그사이 끝나 카탈로그대로 422 INVALID_STATE',
          new UnprocessableEntityException({
            code: 'INVALID_STATE',
            message: "Cannot stop execution with status 'completed'",
          }),
        ],
        [
          '그사이 지워져 404',
          new NotFoundException({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Execution not found',
          }),
        ],
      ])(
        '실행이 %s 로 취소를 거부하면 202 로 답하고 건강도를 바꾸지 않는다',
        async (_label, rejection) => {
          executions.stop.mockRejectedValue(rejection);

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'exec-active' });
          expect(triggerRepo.update).not.toHaveBeenCalled();
          // 실행은 이미 끝났다. 읽은 실행을 가리킬 때만 매핑을 비운다.
          expect(
            conversationService.clearExecutionIdIfMatches,
          ).toHaveBeenCalledWith('t1', 'chat-123', 'exec-active');
          // 취소할 실행이 없었으므로 안내를 보낸다(NERV Task `CLE-T-A78V0M`).
          expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
            {
              conversationKey: 'chat-123',
              body: { kind: 'text', text: '진행 중인 대화가 없습니다.' },
            },
            expect.anything(),
          );
        },
      );

      it('취소가 큐에 들어가면 건강도를 바꾸지 않는다', async () => {
        executions.stop.mockResolvedValue({ id: 'exec-active' });

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).not.toHaveBeenCalled();
        expect(
          conversationService.clearExecutionIdIfMatches,
        ).toHaveBeenCalledWith('t1', 'chat-123', 'exec-active');
        // 실제로 취소했으면 안내를 보내지 않는다.
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });

      // 진행 중인 실행이 없는 대화의 `/cancel` 에는 `noActiveExecution` 안내를 대화에 보낸다(Telegram 처럼
      // 즉시 응답이 없는 프로바이더). 2026-11-19 사람 결정(NERV 질문 `01a1f2b8-1ad7-7778-b15d-36c208d2accf`),
      // NERV Task `CLE-T-A78V0M`. 안내는 제어 안내 발송 경로를 거쳐 escape 된다.
      it.each([
        ['대화 상태가 없으면', null, 'waiting_for_input', 'ignored'],
        [
          '대화가 가리키는 실행이 이미 끝났으면',
          {
            executionId: 'exec-active',
            threadId: 'default',
            channelUserKey: 'user-456',
            startedAt: '2026-10-10T00:00:00.000Z',
            lastUpdateAt: '2026-10-10T00:00:00.000Z',
          },
          'completed',
          'exec-active',
        ],
      ])(
        '%s 취소하지 않고 noActiveExecution 안내를 보낸다',
        async (_label, state, status, executionId) => {
          conversationService.lookup.mockResolvedValue(state);
          executions.executionRepository.findOne.mockResolvedValue({ status });
          mockAdapter.escapeControlText.mockImplementation(
            (t: string) => `[esc]${t}`,
          );

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId });
          expect(executions.stop).not.toHaveBeenCalled();
          // 처음부터 활성 실행이 없었으므로 매핑을 건드리지 않는다.
          expect(
            conversationService.clearExecutionIdIfMatches,
          ).not.toHaveBeenCalled();
          expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
            {
              conversationKey: 'chat-123',
              body: { kind: 'text', text: '[esc]진행 중인 대화가 없습니다.' },
            },
            expect.anything(),
          );
          expect(mockAdapter.ackInteraction).toHaveBeenCalled();
        },
      );

      it('en locale 이면 영어 안내다', async () => {
        triggerRepo.findOne.mockResolvedValue({
          ...chatChannelTrigger,
          config: {
            chatChannel: {
              ...(
                chatChannelTrigger.config as {
                  chatChannel: Record<string, unknown>;
                }
              ).chatChannel,
              languageLocale: 'en',
            },
          },
        } as unknown as Trigger);
        conversationService.lookup.mockResolvedValue(null);

        await service.handleWebhook('abc', chatInput);

        expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
          {
            conversationKey: 'chat-123',
            body: { kind: 'text', text: 'There is no active conversation.' },
          },
          expect.anything(),
        );
      });

      it('안내 발송이 실패해도 202 로 답한다', async () => {
        conversationService.lookup.mockResolvedValue(null);
        mockAdapter.sendMessage.mockRejectedValue(new Error('telegram down'));

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
      });

      // REQ-CHAT-056 — `/start` 의 취소 실패(REQ-CHAT-064)와 달리 202 다. 매핑과 건강도는 그대로 둔다.
      it('그 밖의 오류도 202 ignored 로 답하고 매핑 · 건강도를 바꾸지 않는다', async () => {
        executions.stop.mockRejectedValue(
          new BadRequestException({ code: 'VALIDATION_ERROR', message: 'x' }),
        );

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(triggerRepo.update).not.toHaveBeenCalled();
        expect(
          conversationService.clearExecutionIdIfMatches,
        ).not.toHaveBeenCalled();
      });
    });

    // 근거: [채팅 채널 「인바운드 HTTP 응답 계약」](CLE-CHAT-CORE#인바운드-http-응답-계약). NERV Task
    // `CLE-T-EQDYC1`. 내부 신뢰 호출로 보낸 재개 명령은 큐에 넣지 못해도 503 을 받지 않는다.
    // InteractionService 가 `accepted:false` 로 알려 주면 `/cancel` 과 같이 202 와 degraded 로 처리한다.
    describe('대기 실행으로 보낸 재개 명령을 큐에 넣지 못하면', () => {
      const notQueued = {
        executionId: 'exec-active',
        accepted: false,
        currentStatus: 'waiting_for_input',
      } as never;
      const degradedUpdate = [
        { id: 't1' },
        {
          chatChannelHealth: 'degraded',
          chatChannelLastError: 'Command could not be queued',
        },
      ];

      beforeEach(() => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        (
          moduleRef.get(ExecutionsService) as {
            executionRepository: { findOne: jest.Mock };
          }
        ).executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
      });

      it('메시지 전달(submit_message) — 202 로 답하고 degraded 와 경고 로그를 남긴다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'text_message', text: 'my answer' },
          idempotencyKey: '1010',
          receivedAt: new Date().toISOString(),
        });
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-active',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: new Date().toISOString(),
          lastUpdateAt: new Date().toISOString(),
        });
        interactionService.interact.mockResolvedValueOnce(notQueued);
        const warnSpy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation();

        let res: unknown;
        try {
          res = await service.handleWebhook('abc', chatInput);
          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('submit_message'),
          );
        } finally {
          warnSpy.mockRestore();
        }

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).toHaveBeenCalledWith(...degradedUpdate);
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('큐에 넣었으면(accepted:true) 건강도를 바꾸지 않는다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'button_callback', callbackData: 'btn-1' },
          idempotencyKey: '1011',
          receivedAt: new Date().toISOString(),
        });
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-active',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: new Date().toISOString(),
          lastUpdateAt: new Date().toISOString(),
        });
        interactionService.interact.mockResolvedValueOnce({
          executionId: 'exec-active',
          accepted: true,
          currentStatus: 'waiting_for_input',
        } as never);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).not.toHaveBeenCalled();
      });

      // 근거: NERV Task `CLE-T-6ZTPZ8` 2번(2026-11-13 답 A). 입력이 실행에 닿지 않았으므로 모달 대기
      // 상태를 남기고 「양식 작성하기」 버튼을 다시 보내 같은 양식을 다시 낼 수 있게 한다.
      it('양식 제출(submit_form) — 202 로 답하고 degraded 를 남기며, 모달 대기를 지우지 않고 버튼을 다시 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'form_submission', fields: { email: 'a@b.io' } },
          idempotencyKey: '1012',
          receivedAt: new Date().toISOString(),
        });
        // 성공 응답(Discord 의 「제출되었습니다」 같은)을 돌려주면 안 된다는 것을 가리도록 본문을 둔다.
        const buildFormSubmissionResponse = jest
          .fn()
          .mockReturnValue({ httpResponse: { submitted: true } });
        (mockAdapter as Record<string, unknown>).buildFormSubmissionResponse =
          buildFormSubmissionResponse;
        (mockAdapter as Record<string, unknown>).supportsNativeForm = true;
        (mockAdapter as Record<string, unknown>).openFormModal = jest.fn();
        const pendingFormModal = {
          nodeId: 'node-form',
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        };
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-active',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: new Date().toISOString(),
          lastUpdateAt: new Date().toISOString(),
          pendingFormModal,
        });
        interactionService.interact.mockResolvedValueOnce(notQueued);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).toHaveBeenCalledWith(...degradedUpdate);
        expect(buildFormSubmissionResponse).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          expect.objectContaining({ pendingFormModal: undefined }),
        );
        expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationKey: 'chat-123',
            body: expect.objectContaining({
              kind: 'form_modal',
              formConfig: { fields: pendingFormModal.fields },
            }),
          }),
          expect.anything(),
        );
      });

      it('여러 단계 양식의 마지막 제출(submit_form) — 202 로 답하고 degraded 를 남긴다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'text_message', text: 'last answer' },
          idempotencyKey: '1013',
          receivedAt: new Date().toISOString(),
        });
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-active',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: new Date().toISOString(),
          lastUpdateAt: new Date().toISOString(),
          // 이번 응답이 마지막 필드가 되도록 9번째 필드에서 시작한다(handleFormStep 의 10필드 휴리스틱).
          formState: {
            nodeId: 'node-form',
            currentFieldIdx: 9,
            partialFormData: {},
          },
        } as never);
        interactionService.interact.mockResolvedValueOnce(notQueued);

        const res = await service.handleWebhook('abc', chatInput);

        expect(interactionService.interact).toHaveBeenCalledWith(
          expect.objectContaining({ scope: 'in_process_trusted' }),
          expect.objectContaining({ command: 'submit_form' }),
        );
        expect(res).toEqual({ executionId: 'exec-active' });
        expect(triggerRepo.update).toHaveBeenCalledWith(...degradedUpdate);
      });
    });

    // 근거: NERV Task `CLE-T-V4WVF2`. 활성 실행 중에 온 /start 는 명령이 먼저다(CCH-CV-02/03).
    // 기존 실행을 실행 중지 경로(CLE-EXEC-CANCEL)로 취소한 뒤 새 실행을 시작한다.
    describe('활성 실행이 있는 대화에 /start 가 오면', () => {
      let executionsService: {
        stop: jest.Mock;
        executionRepository: { findOne: jest.Mock };
      };

      beforeEach(() => {
        executionsService = moduleRef.get(ExecutionsService);
        mockAdapter.parseUpdate.mockResolvedValue({
          conversationKey: 'chat-123',
          channelUserKey: 'user-456',
          command: { kind: 'start' },
          idempotencyKey: '2001',
          receivedAt: new Date().toISOString(),
        });
        conversationService.lookup.mockResolvedValue({
          executionId: 'exec-old',
          threadId: 'default',
          channelUserKey: 'user-456',
          startedAt: '2026-10-10T00:00:00.000Z',
          lastUpdateAt: '2026-10-10T00:00:00.000Z',
        });
        engine.execute.mockResolvedValue('exec-new');
      });

      it.each(['telegram', 'slack', 'discord'])(
        '%s — 기존 실행을 취소한 뒤 새 실행을 시작하고 대화를 새 실행에 잇는다',
        async (provider) => {
          triggerRepo.findOne.mockResolvedValue({
            ...chatChannelTrigger,
            config: {
              chatChannel: {
                ...(
                  chatChannelTrigger.config as {
                    chatChannel: Record<string, unknown>;
                  }
                ).chatChannel,
                provider,
              },
            },
          } as unknown as Trigger);
          mockAdapter.provider = provider;
          executionsService.executionRepository.findOne.mockResolvedValue({
            status: 'waiting_for_input',
          });

          const res = await service.handleWebhook('abc', chatInput);

          expect(executionsService.stop).toHaveBeenCalledWith('exec-old');
          expect(
            executionsService.stop.mock.invocationCallOrder[0],
          ).toBeLessThan(engine.execute.mock.invocationCallOrder[0]);
          expect(conversationService.upsert).toHaveBeenCalledWith(
            't1',
            'chat-123',
            expect.objectContaining({ executionId: 'exec-new' }),
          );
          expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        },
      );

      it.each(['running', 'pending'])(
        '실행이 %s 여도 취소하고 새로 시작한다',
        async (status) => {
          triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
          executionsService.executionRepository.findOne.mockResolvedValue({
            status,
          });

          const res = await service.handleWebhook('abc', chatInput);

          expect(executionsService.stop).toHaveBeenCalledWith('exec-old');
          // executionStillRunning 안내(CCH-CV-03 (b))는 /start 에 보내지 않는다. 보내는 것은 재시작 안내 하나다
          // (NERV Task `CLE-T-0400J6`).
          expect(mockAdapter.sendMessage).toHaveBeenCalledTimes(1);
          expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
            {
              conversationKey: 'chat-123',
              body: {
                kind: 'text',
                text: '기존 대화를 종료하고 새로 시작합니다.',
              },
            },
            expect.anything(),
          );
          expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        },
      );

      it.each([
        [
          '그사이 끝나 INVALID_STATE',
          new BadRequestException({
            code: 'INVALID_STATE',
            message: "Cannot stop execution with status 'completed'",
          }),
        ],
        [
          // 카탈로그(CLE-API-ERRCODES)는 INVALID_STATE 를 422 로 정한다. 구현이 400 에서 422 로 바뀌어도
          // 같게 판정하는지 본다(NERV Task `CLE-T-B9CRCF`).
          '그사이 끝나 카탈로그대로 422 INVALID_STATE',
          new UnprocessableEntityException({
            code: 'INVALID_STATE',
            message: "Cannot stop execution with status 'completed'",
          }),
        ],
        [
          '그사이 지워져 404',
          new NotFoundException({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Execution not found',
          }),
        ],
      ])(
        '기존 실행이 %s 로 취소를 거부해도 새 실행을 시작한다',
        async (_label, rejection) => {
          triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
          executionsService.executionRepository.findOne.mockResolvedValue({
            status: 'running',
          });
          executionsService.stop.mockRejectedValue(rejection);

          const res = await service.handleWebhook('abc', chatInput);

          expect(engine.execute).toHaveBeenCalled();
          expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        },
      );

      it('다른 INVALID 계열 400 은 삼키지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'running',
        });
        executionsService.stop.mockRejectedValue(
          new BadRequestException({ code: 'VALIDATION_ERROR', message: 'x' }),
        );

        await expect(
          service.handleWebhook('abc', chatInput),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(engine.execute).not.toHaveBeenCalled();
      });

      it('취소를 큐에 넣지 못하면(503) 새 실행을 시작하지 않고 오류를 전파한다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
        executionsService.stop.mockRejectedValue(
          new ServiceUnavailableException({
            code: 'EXECUTION_ENQUEUE_FAILED',
            message: 'Cancel could not be queued',
          }),
        );

        await expect(
          service.handleWebhook('abc', chatInput),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
      });

      // 프로바이더는 non-2xx 를 받으면 같은 update 를 다시 보낸다. 선점이 남아 있으면 재전송이 dedup 에
      // 막혀 `/start` 가 유실된다(재전송은 2001 같은 update id 그대로 온다).
      it('취소가 503 으로 실패하면 update 의 dedup 선점을 풀어 재전송이 다시 처리된다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
        executionsService.stop.mockRejectedValueOnce(
          new ServiceUnavailableException({
            code: 'EXECUTION_ENQUEUE_FAILED',
            message: 'Cancel could not be queued',
          }),
        );
        // 실제 서비스처럼 선점 상태를 기억하는 dedup. 해제는 소유 토큰이 같을 때만 지운다.
        const claimed = new Map<string, string>();
        const dedup = moduleRef.get(ChatChannelDedupService) as {
          claim: jest.Mock;
          release: jest.Mock;
        };
        dedup.claim.mockImplementation(
          (triggerId: string, key: string, token: string) => {
            const id = `${triggerId}:${key}`;
            if (claimed.has(id)) return Promise.resolve(false);
            claimed.set(id, token);
            return Promise.resolve(true);
          },
        );
        dedup.release.mockImplementation(
          (triggerId: string, key: string, token: string) => {
            const id = `${triggerId}:${key}`;
            if (claimed.get(id) === token) claimed.delete(id);
            return Promise.resolve();
          },
        );

        await expect(
          service.handleWebhook('abc', chatInput),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        // 선점할 때 받은 토큰으로 푼다(CLE-T-SKZABF).
        const claimToken = dedup.claim.mock.calls[0][2] as string;
        expect(claimToken).toEqual(expect.any(String));
        expect(dedup.release).toHaveBeenCalledWith('t1', '2001', claimToken);

        // 프로바이더의 재전송 — 이번에는 취소가 통과한다.
        const retry = await service.handleWebhook('abc', chatInput);
        // 재전송은 새 요청이라 소유 토큰도 새로 만든다.
        expect(dedup.claim.mock.calls[1][2]).not.toBe(claimToken);

        expect(executionsService.stop).toHaveBeenCalledTimes(2);
        expect(retry).toEqual({ executionId: 'exec-new', status: 'pending' });
      });

      it('취소 거부가 INVALID_STATE · 404 라 삼킬 때는 선점을 풀지 않는다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'running',
        });
        executionsService.stop.mockRejectedValue(
          new BadRequestException({
            code: 'INVALID_STATE',
            message: "Cannot stop execution with status 'completed'",
          }),
        );
        const dedup = moduleRef.get(ChatChannelDedupService) as {
          release: jest.Mock;
        };

        await service.handleWebhook('abc', chatInput);

        expect(dedup.release).not.toHaveBeenCalled();
      });

      it('기존 실행이 이미 끝났으면 취소하지 않고 새로 시작한다', async () => {
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'completed',
        });

        const res = await service.handleWebhook('abc', chatInput);

        expect(executionsService.stop).not.toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
      });
    });

    // 근거: NERV Task `CLE-T-0400J6`(2026-11-20 사람 결정, NERV 질문 `01a1f7b4-2468-7172-8504-4918e82d8396`).
    // 즉시 응답이 없는 Telegram 은 `/start` 가 새 실행을 시작하면 시작 잠금을 푼 뒤 대화에 제어 안내를 보낸다.
    // 활성 실행이 있었으면 재시작 안내, 없었으면 시작 안내다. 발송이 실패해도 응답은 같다.
    describe('Telegram /start 시작 · 재시작 안내', () => {
      let executionsService: {
        stop: jest.Mock;
        executionRepository: { findOne: jest.Mock };
      };
      const startUpdate = (kind: 'start' | 'text_message' = 'start') => ({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: kind === 'start' ? { kind } : { kind, text: '안녕' },
        idempotencyKey: '3001',
        receivedAt: new Date().toISOString(),
      });
      const activeState = {
        executionId: 'exec-old',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-10-10T00:00:00.000Z',
        lastUpdateAt: '2026-10-10T00:00:00.000Z',
      };
      const sentTexts = () =>
        mockAdapter.sendMessage.mock.calls.map(
          (call) =>
            ((call as unknown[])[0] as { body: { text: string } }).body.text,
        );

      beforeEach(() => {
        executionsService = moduleRef.get(ExecutionsService);
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        engine.execute.mockResolvedValue('exec-new');
      });

      it('활성 실행이 없으면 시작 잠금을 푼 뒤 시작 안내를 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate());
        conversationService.lookup.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        expect(sentTexts()).toEqual(['워크플로우를 시작합니다.']);
        expect(mockAdapter.escapeControlText).toHaveBeenCalledWith(
          '워크플로우를 시작합니다.',
        );
        expect(
          conversationService.releaseLock.mock.invocationCallOrder[0],
        ).toBeLessThan(mockAdapter.sendMessage.mock.invocationCallOrder[0]);
        expect(
          conversationService.upsert.mock.invocationCallOrder[0],
        ).toBeLessThan(mockAdapter.sendMessage.mock.invocationCallOrder[0]);
      });

      it('활성 실행을 취소하고 다시 시작하면 재시작 안내를 보낸다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate());
        conversationService.lookup.mockResolvedValue(activeState);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });

        await service.handleWebhook('abc', chatInput);

        expect(executionsService.stop).toHaveBeenCalledWith('exec-old');
        expect(sentTexts()).toEqual(['기존 대화를 종료하고 새로 시작합니다.']);
      });

      it('기존 실행이 그사이 끝나 취소 없이 시작해도 재시작 안내다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate());
        conversationService.lookup.mockResolvedValue(activeState);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'running',
        });
        executionsService.stop.mockRejectedValue(
          new BadRequestException({
            code: 'INVALID_STATE',
            message: "Cannot stop execution with status 'completed'",
          }),
        );

        await service.handleWebhook('abc', chatInput);

        expect(sentTexts()).toEqual(['기존 대화를 종료하고 새로 시작합니다.']);
      });

      it('languageHints 덮어쓰기를 따른다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate());
        conversationService.lookup.mockResolvedValue(null);
        triggerRepo.findOne.mockResolvedValue({
          ...chatChannelTrigger,
          config: {
            chatChannel: {
              ...(
                chatChannelTrigger.config as {
                  chatChannel: Record<string, unknown>;
                }
              ).chatChannel,
              languageHints: { executionStarted: '시작!' },
            },
          },
        } as unknown as Trigger);

        await service.handleWebhook('abc', chatInput);

        expect(sentTexts()).toEqual(['시작!']);
      });

      it('안내 발송이 실패해도 응답은 같다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate());
        conversationService.lookup.mockResolvedValue(null);
        mockAdapter.sendMessage.mockRejectedValue(new Error('telegram 429'));

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
      });

      it('/start 가 아닌 첫 메시지로 새 실행을 시작하면 안내하지 않는다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate('text_message'));
        conversationService.lookup.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', chatInput);

        expect(engine.execute).toHaveBeenCalled();
        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });

      it('새 실행을 시작하지 못하면(워크플로우 없음) 안내하지 않는다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate());
        conversationService.lookup.mockResolvedValue(null);
        engine.execute.mockRejectedValue(new WorkflowNotFoundError('wf1'));

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toMatchObject({ executionId: 'ignored' });
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });
    });

    // 근거: NERV Task `CLE-T-QZ8RFC`. 같은 대화에 update id 가 다른 `/start` 두 건이 거의 동시에 오면 둘 다 같은
    // 옛 실행을 읽고 새 실행을 각각 만들 수 있었다. 취소 · 새 실행 · 대화 상태 저장을 대화 단위 시작 잠금
    // (`cc:startlock:{triggerId}:{conversationKey}`)으로 직렬화하고, 잠금을 잡지 못한 `/start` 는 버린다.
    describe('같은 대화에 /start 가 겹쳐 오면', () => {
      let executionsService: {
        stop: jest.Mock;
        executionRepository: { findOne: jest.Mock };
      };
      const oldState = {
        executionId: 'exec-old',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-10-10T00:00:00.000Z',
        lastUpdateAt: '2026-10-10T00:00:00.000Z',
      };
      const startUpdate = (idempotencyKey: string) => ({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command: { kind: 'start' as const },
        idempotencyKey,
        receivedAt: new Date().toISOString(),
      });

      beforeEach(() => {
        executionsService = moduleRef.get(ExecutionsService);
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(startUpdate('3001'));
        conversationService.lookup.mockResolvedValue(oldState);
        executionsService.executionRepository.findOne.mockResolvedValue({
          status: 'waiting_for_input',
        });
        engine.execute.mockResolvedValue('exec-new');
      });

      it("시작 잠금을 'start' 용도로 잡고 끝나면 같은 토큰으로 푼다", async () => {
        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        expect(conversationService.acquireLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          expect.any(String),
          30,
          'start',
        );
        const token = conversationService.acquireLock.mock.calls[0][2];
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          token,
          'start',
        );
        // 잠금은 취소 앞에서 잡고 대화 상태 저장 뒤에 푼다.
        expect(
          conversationService.acquireLock.mock.invocationCallOrder[0],
        ).toBeLessThan(executionsService.stop.mock.invocationCallOrder[0]);
        expect(
          conversationService.upsert.mock.invocationCallOrder[0],
        ).toBeLessThan(
          conversationService.releaseLock.mock.invocationCallOrder[0],
        );
      });

      it('활성 실행이 없는 대화의 /start 도 시작 잠금을 잡는다', async () => {
        conversationService.lookup.mockResolvedValue(null);

        await service.handleWebhook('abc', chatInput);

        expect(conversationService.acquireLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          expect.any(String),
          30,
          'start',
        );
        expect(engine.execute).toHaveBeenCalledTimes(1);
      });

      it('시작 잠금을 잡지 못하면 취소 · 새 실행 없이 버린 update 로 답한다', async () => {
        conversationService.acquireLock.mockResolvedValueOnce(false);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(executionsService.stop).not.toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expect(conversationService.releaseLock).not.toHaveBeenCalled();
      });

      it('잠금을 잡은 뒤 다시 읽은 대화 상태가 다른 실행을 가리키면 버리고 잠금을 푼다', async () => {
        // 처음 읽은 뒤 잠금을 잡기 전에 다른 `/start` 가 대화를 exec-other 에 이었다.
        conversationService.lookup
          .mockResolvedValueOnce(oldState)
          .mockResolvedValueOnce({ ...oldState, executionId: 'exec-other' });

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(executionsService.stop).not.toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          conversationService.acquireLock.mock.calls[0][2],
          'start',
        );
      });

      it.each([[null], [undefined]])(
        '다시 읽은 대화 상태의 실행이 그사이 비워졌으면(%p) 그대로 새로 시작한다',
        async (emptied) => {
          // 옛 실행이 끝나 종결 이벤트가 executionId 를 비웠다. 다른 /start 가 낀 것이 아니다.
          conversationService.lookup
            .mockResolvedValueOnce(oldState)
            .mockResolvedValueOnce({
              ...oldState,
              executionId: emptied as unknown as string | null,
            });

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
          expect(engine.execute).toHaveBeenCalledTimes(1);
        },
      );

      it('처음 읽을 때 대화 상태가 없었는데 다시 읽은 상태가 다른 실행을 가리키면 버린다', async () => {
        // 첫 /start 두 개가 겹쳤다. 먼저 잠금을 잡은 쪽이 대화를 exec-other 에 이었다.
        conversationService.lookup
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ ...oldState, executionId: 'exec-other' });

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(executionsService.stop).not.toHaveBeenCalled();
        expect(engine.execute).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          conversationService.acquireLock.mock.calls[0][2],
          'start',
        );
      });

      it('취소가 503 으로 실패해 오류를 전파해도 시작 잠금을 푼다', async () => {
        executionsService.stop.mockRejectedValueOnce(
          new ServiceUnavailableException({
            code: 'EXECUTION_ENQUEUE_FAILED',
            message: 'Cancel could not be queued',
          }),
        );

        await expect(
          service.handleWebhook('abc', chatInput),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          conversationService.acquireLock.mock.calls[0][2],
          'start',
        );
      });

      it('새 실행 시작이 실패해도 시작 잠금을 푼다', async () => {
        engine.execute.mockRejectedValueOnce(new Error('boom'));

        // 예상하지 못한 오류는 상위에서 202 ignored 로 흡수된다(REQ-CHAT-056).
        await expect(service.handleWebhook('abc', chatInput)).resolves.toEqual({
          executionId: 'ignored',
        });
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expect(conversationService.releaseLock).toHaveBeenCalledTimes(1);
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          conversationService.acquireLock.mock.calls[0][2],
          'start',
        );
      });

      it('동시에 온 /start 두 건 중 하나만 새 실행을 만들고 대화는 그 실행을 가리킨다', async () => {
        // 실제 서비스처럼 동작하는 대화 상태 저장소와 SET NX 잠금.
        let stored: typeof oldState | null = { ...oldState };
        const locks = new Map<string, string>();
        conversationService.lookup.mockImplementation(() =>
          Promise.resolve(stored ? { ...stored } : null),
        );
        conversationService.upsert.mockImplementation(
          (_t: string, _c: string, value: typeof oldState) => {
            stored = { ...value };
            return Promise.resolve();
          },
        );
        conversationService.acquireLock.mockImplementation(
          (t: string, c: string, token: string) => {
            const key = `${t}:${c}`;
            if (locks.has(key)) return Promise.resolve(false);
            locks.set(key, token);
            return Promise.resolve(true);
          },
        );
        conversationService.releaseLock.mockImplementation(
          (t: string, c: string, token: string) => {
            const key = `${t}:${c}`;
            if (locks.get(key) === token) locks.delete(key);
            return Promise.resolve();
          },
        );
        // 취소가 끝나기 전에 두 번째 /start 가 들어오도록 취소를 한 틱 늦춘다.
        executionsService.stop.mockImplementation(
          () => new Promise((resolve) => setImmediate(resolve)),
        );
        let seq = 0;
        engine.execute.mockImplementation(() =>
          Promise.resolve(`exec-new-${(seq += 1)}`),
        );
        mockAdapter.parseUpdate
          .mockResolvedValueOnce(startUpdate('3001'))
          .mockResolvedValueOnce(startUpdate('3002'));

        const results = await Promise.all([
          service.handleWebhook('abc', chatInput),
          service.handleWebhook('abc', chatInput),
        ]);

        expect(engine.execute).toHaveBeenCalledTimes(1);
        expect(results).toEqual(
          expect.arrayContaining([
            { executionId: 'exec-new-1', status: 'pending' },
            { executionId: 'ignored' },
          ]),
        );
        expect(stored?.executionId).toBe('exec-new-1');
        expect(locks.size).toBe(0);
      });
    });

    // 근거: NERV Task `CLE-T-8A055H`. 활성 실행이 없는 대화에 일반 입력 두 건이 거의 동시에 오면 둘 다 새 실행을
    // 만들고 대화 상태는 나중에 저장한 실행을 가리켰다. 새 실행을 시작하는 입력은 모두 `/start` 와 같은 시작 잠금을
    // 잡는다. 밀린 일반 입력은 새 실행으로 보내지 않고 `executionStillRunning` 안내 뒤 버린다(2026-11-20 사람 답 (a)).
    describe('같은 대화에 새 실행을 시작하는 일반 입력이 겹쳐 오면', () => {
      const STILL_RUNNING_DEFAULT =
        '워크플로우가 처리 중입니다. 잠시만 기다려 주세요.';
      let dedup: { release: jest.Mock };
      let ackDroppedUpdate: jest.Mock;
      const otherState = {
        executionId: 'exec-other',
        threadId: 'default',
        channelUserKey: 'user-456',
        startedAt: '2026-10-10T00:00:00.000Z',
        lastUpdateAt: '2026-10-10T00:00:00.000Z',
      };
      const inputUpdate = (
        idempotencyKey: string,
        command: Record<string, unknown> = {
          kind: 'text_message',
          text: '안녕하세요',
        },
      ) => ({
        conversationKey: 'chat-123',
        channelUserKey: 'user-456',
        command,
        idempotencyKey,
        receivedAt: new Date().toISOString(),
      });
      const expectStillRunningNotice = () =>
        expect(mockAdapter.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationKey: 'chat-123',
            body: { kind: 'text', text: STILL_RUNNING_DEFAULT },
          }),
          expect.anything(),
        );

      beforeEach(() => {
        dedup = moduleRef.get(ChatChannelDedupService) as unknown as {
          release: jest.Mock;
        };
        ackDroppedUpdate = jest.fn().mockResolvedValue(undefined);
        Object.assign(mockAdapter, { ackDroppedUpdate });
        triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
        mockAdapter.parseUpdate.mockResolvedValue(inputUpdate('4001'));
        conversationService.lookup.mockResolvedValue(null);
        engine.execute.mockResolvedValue('exec-new');
      });

      it("활성 실행이 없는 대화의 일반 텍스트도 시작 잠금을 'start' 용도로 잡고 대화 상태 저장 뒤 푼다", async () => {
        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        expect(conversationService.acquireLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          expect.any(String),
          30,
          'start',
        );
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          conversationService.acquireLock.mock.calls[0][2],
          'start',
        );
        expect(
          conversationService.acquireLock.mock.invocationCallOrder[0],
        ).toBeLessThan(engine.execute.mock.invocationCallOrder[0]);
        expect(
          conversationService.upsert.mock.invocationCallOrder[0],
        ).toBeLessThan(
          conversationService.releaseLock.mock.invocationCallOrder[0],
        );
        // 첫 메시지로 시작한 실행에는 시작 안내도, 처리 중 안내도 보내지 않는다.
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });

      it.each([
        ['text_message', { kind: 'text_message', text: '안녕하세요' }],
        [
          'button_callback',
          {
            kind: 'button_callback',
            callbackData: 'opt-1',
            callbackQueryId: 'cq-1',
          },
        ],
        ['contact_share', { kind: 'contact_share', phone: '+821012345678' }],
        [
          'file_upload',
          { kind: 'file_upload', fileId: 'f1', mimeType: 'image/png' },
        ],
      ])(
        '시작 잠금을 잡지 못한 %s 는 새 실행 없이 executionStillRunning 안내 뒤 버린다',
        async (_kind, command) => {
          mockAdapter.parseUpdate.mockResolvedValue(
            inputUpdate('4002', command),
          );
          conversationService.acquireLock.mockResolvedValueOnce(false);

          const res = await service.handleWebhook('abc', chatInput);

          expect(res).toEqual({ executionId: 'ignored' });
          expect(engine.execute).not.toHaveBeenCalled();
          expect(interactionService.interact).not.toHaveBeenCalled();
          expect(conversationService.upsert).not.toHaveBeenCalled();
          expect(conversationService.releaseLock).not.toHaveBeenCalled();
          expectStillRunningNotice();
          // 버린 update 는 수신 확인을 받는다(Telegram 버튼 로딩 표시를 푼다).
          expect(ackDroppedUpdate).toHaveBeenCalledTimes(1);
          expect(ackDroppedUpdate).toHaveBeenCalledWith(
            chatInput.body,
            expect.objectContaining({ provider: 'telegram' }),
          );
          // 버린 update 와 같이 dedup 선점은 풀지 않는다(재전송을 다시 처리하지 않는다).
          expect(dedup.release).not.toHaveBeenCalled();
        },
      );

      it('잠금을 잡은 뒤 다시 읽은 대화 상태가 다른 실행을 가리키면 그 실행으로 보내지 않고 안내 뒤 버리며 잠금을 푼다', async () => {
        // 처음 읽을 때 대화 상태가 없었다. 먼저 잠금을 잡은 입력이 대화를 exec-other 에 이었다.
        conversationService.lookup
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(otherState);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(engine.execute).not.toHaveBeenCalled();
        // 다시 읽은 실행이 입력 대기여도 전달하지 않는다(기각된 선택지 (c)).
        expect(interactionService.interact).not.toHaveBeenCalled();
        expect(conversationService.upsert).not.toHaveBeenCalled();
        expectStillRunningNotice();
        // 다시 읽기에서 버린 update 도 수신 확인을 받는다.
        expect(ackDroppedUpdate).toHaveBeenCalledTimes(1);
        expect(conversationService.releaseLock).toHaveBeenCalledWith(
          't1',
          'chat-123',
          conversationService.acquireLock.mock.calls[0][2],
          'start',
        );
      });

      it('다시 읽은 대화 상태를 읽지 못하면(Redis 장애로 null) 그대로 새로 시작한다', async () => {
        // fail-open — 잠금 서비스는 Redis 가 없으면 잠금을 잡은 것으로 답하고 lookup 은 null 을 돌려준다.
        conversationService.lookup.mockResolvedValue(null);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'exec-new', status: 'pending' });
        expect(engine.execute).toHaveBeenCalledTimes(1);
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });

      it('잠금을 쥔 일반 입력 사이 온 /start 는 지금처럼 안내 없이 버린다', async () => {
        mockAdapter.parseUpdate.mockResolvedValue(
          inputUpdate('4003', { kind: 'start' }),
        );
        conversationService.acquireLock.mockResolvedValueOnce(false);

        const res = await service.handleWebhook('abc', chatInput);

        expect(res).toEqual({ executionId: 'ignored' });
        expect(engine.execute).not.toHaveBeenCalled();
        expect(mockAdapter.sendMessage).not.toHaveBeenCalled();
      });

      it('동시에 온 일반 텍스트 두 건 중 하나만 새 실행을 만들고 대화는 그 실행을 가리키며 다른 하나는 안내를 받는다', async () => {
        // 실제 서비스처럼 동작하는 대화 상태 저장소와 SET NX 잠금.
        let stored: typeof otherState | null = null;
        const locks = new Map<string, string>();
        conversationService.lookup.mockImplementation(() =>
          Promise.resolve(stored ? { ...stored } : null),
        );
        conversationService.upsert.mockImplementation(
          (_t: string, _c: string, value: typeof otherState) => {
            stored = { ...value };
            return Promise.resolve();
          },
        );
        conversationService.acquireLock.mockImplementation(
          (t: string, c: string, token: string) => {
            const key = `${t}:${c}`;
            if (locks.has(key)) return Promise.resolve(false);
            locks.set(key, token);
            return Promise.resolve(true);
          },
        );
        conversationService.releaseLock.mockImplementation(
          (t: string, c: string, token: string) => {
            const key = `${t}:${c}`;
            if (locks.get(key) === token) locks.delete(key);
            return Promise.resolve();
          },
        );
        // 새 실행 시작이 끝나기 전에 두 번째 입력이 들어오도록 한 틱 늦춘다.
        let seq = 0;
        engine.execute.mockImplementation(
          () =>
            new Promise((resolve) =>
              setImmediate(() => resolve(`exec-new-${(seq += 1)}`)),
            ),
        );
        mockAdapter.parseUpdate
          .mockResolvedValueOnce(inputUpdate('4011'))
          .mockResolvedValueOnce(inputUpdate('4012'));

        const results = await Promise.all([
          service.handleWebhook('abc', chatInput),
          service.handleWebhook('abc', chatInput),
        ]);

        expect(engine.execute).toHaveBeenCalledTimes(1);
        expect(results).toEqual(
          expect.arrayContaining([
            { executionId: 'exec-new-1', status: 'pending' },
            { executionId: 'ignored' },
          ]),
        );
        expect(stored).toMatchObject({ executionId: 'exec-new-1' });
        expect(locks.size).toBe(0);
        expectStillRunningNotice();
        expect(mockAdapter.sendMessage).toHaveBeenCalledTimes(1);
      });
    });

    it('Authenticator 가 401 throw 시 HooksService 도 전파', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      authenticator.verify.mockRejectedValueOnce(
        new UnauthorizedException({
          code: 'AUTH_FAILED',
          message: 'Invalid Telegram secret token',
        }),
      );

      await expect(
        service.handleWebhook('abc', {
          ...input,
          headers: { 'x-telegram-bot-api-secret-token': 'wrong-token' },
        }),
      ).rejects.toMatchObject({ status: 401 });
      // adapter 호출 자체가 차단됨.
      expect(mockAdapter.parseUpdate).not.toHaveBeenCalled();
    });

    it('Authenticator 가 통과시 정상 흐름 진행 — verify 호출 검증', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);
      await service.handleWebhook('abc', chatInput);
      // HooksService 가 authenticator.verify 를 trigger.id, config, headers, rawBody (string) 와 호출.
      // Slack signing 검증을 위해 4번째 param (rawBody string) 추가됨 — Telegram 은 무시.
      expect(authenticator.verify).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        expect.objectContaining({ provider: 'telegram' }),
        chatInput.headers,
        expect.any(String),
        undefined,
      );
    });

    // 근거: NERV Task `CLE-T-A5T8D6` · `CLE-T-CC3GPN`. 서명 실패 한도는 인증기 안에 있다
    // (`chat-channel-inbound-authenticator.spec.ts` 「서명 검증 실패 한도」). 여기서는 한도 키의 IP 로
    // 쓸 `req.ip` 를 인증기까지 넘기는지만 본다.
    it('요청 IP(req.ip)를 인증기의 다섯 번째 인자로 넘긴다', async () => {
      triggerRepo.findOne.mockResolvedValue(chatChannelTrigger);
      mockAdapter.parseUpdate.mockResolvedValue(null);

      await service.handleWebhook(
        'abc',
        chatInput,
        undefined,
        undefined,
        '203.0.113.50',
      );

      expect(authenticator.verify).toHaveBeenCalledWith(
        chatChannelTrigger.id,
        expect.objectContaining({ provider: 'telegram' }),
        chatInput.headers,
        '',
        '203.0.113.50',
      );
    });
  });
});
