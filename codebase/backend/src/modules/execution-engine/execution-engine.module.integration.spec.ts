/**
 * `ExecutionEngineModule` 배선 — AI 에이전트의 Cafe24 · MakeShop 도구 브리지.
 *
 * 실행 층(`IntegrationOps`)은 `NodeHandlerDependenciesProvider` 에 @Optional 로 주입된다. 모듈에서 등록이 빠지면
 * 부팅은 되고 브리지 도구만 경고와 함께 사라진다. 그래서 실제 모듈을 컴파일해 `HandlerDependencies` 에 실행 층과
 * 두 API 클라이언트가 들어가고, AI 에이전트의 provider 조립에 두 브리지가 들어가는지 본다.
 *
 * 고객 요청 승인의 결정 신호와 알림 배선도 함께 본다. 승인 모듈이 이 모듈을 가져오고 엔진은 승인의 저장과 알림을 써서
 * 파일이 서로를 부른다. 순서가 어긋나면 부팅할 때 주입할 클래스가 undefined 가 된다.
 *
 * 외부 연결 없이 컴파일한다. DB 는 가짜 DataSource 로, BullMQ 큐는 연결하지 않는 가짜 클래스로 바꾼다.
 * 컴파일만 하고 `init()` 은 부르지 않아서 lifecycle 훅(워커 · 스케줄러)은 돌지 않는다.
 */

// 모듈 파일 사이의 순환 import 를 운영과 같은 순서로 풀려고 AppModule 파일을 먼저 불러온다.
// ExecutionEngineModule 파일을 먼저 부르면 ExecutionsModule 의 imports 에 undefined 가 들어간다.
import '../../app.module';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { HandlerDependencies } from '../../nodes/core/node-component.interface';
import type { WorkflowExecutor } from '../../nodes/core/workflow-executor.interface';
import { buildAiAgentToolProviders } from '../../nodes/ai/ai-agent/ai-agent.component';
import { Cafe24McpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/cafe24-mcp-tool-provider';
import { KbToolProvider } from '../../nodes/ai/ai-agent/tool-providers/kb-tool-provider';
import { MakeshopMcpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/makeshop-mcp-tool-provider';
import { McpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/mcp-tool-provider';
import { RenderToolProvider } from '../../nodes/ai/ai-agent/tool-providers/render-tool-provider';
import { Cafe24ApiClient } from '../../nodes/integration/cafe24/cafe24-api.client';
import { MakeshopApiClient } from '../../nodes/integration/makeshop/makeshop-api.client';
import { IntegrationOps } from '../../nodes/integration/_ops/integration-ops';
import { NotificationsService } from '../notifications/notifications.service';
import { SopApprovalNotifier } from '../sop/approval/sop-approval-notifier';
import { SOP_APPROVAL_NOTIFIER } from '../sop/approval/sop-approval-notifier.port';
import { SopApprovalPortFactory } from '../sop/approval/sop-approval-port';
import { SopApprovalReconcileService } from '../sop/approval/sop-approval-reconcile.service';
import { SopApprovalRequestService } from '../sop/approval/sop-approval-request.service';
import { SopApprovalSignalAdapter } from '../sop/approval/sop-approval-signal.adapter';
import { SOP_APPROVAL_SIGNAL } from '../sop/approval/sop-approval-signal.port';
import { SopApprovalModule } from '../sop/approval/sop-approval.module';
import { SopToolExecutor } from '../sop/tool/sop-tool-executor';
import { AiTurnOrchestrator } from './ai-turn-orchestrator.service';
import { ExecutionEngineModule } from './execution-engine.module';
import { ExecutionEngineService } from './execution-engine.service';
import {
  externalFreeImports,
  integrationOpsOf,
} from './__test-utils__/module-wiring';
import { NodeHandlerDependenciesProvider } from './handlers/node-handler-dependencies.provider';

jest.mock('bullmq', () =>
  jest
    .requireActual<
      typeof import('./__test-utils__/bullmq-without-connections')
    >('./__test-utils__/bullmq-without-connections')
    .bullmqWithoutConnections(),
);

describe('ExecutionEngineModule 배선 — AI 에이전트 통합 도구 브리지', () => {
  let moduleRef: TestingModule;
  let deps: HandlerDependencies;

  // 이 beforeAll 이 실패하면 배선보다 먼저 AppModule import 그래프나 config 로더 · 가짜 DataSource 가 TypeORM 내부 호출과
  // 어긋났는지 의심한다. 모듈 컴파일이 오래 걸릴 수 있어 타임아웃을 명시한다.
  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ...externalFreeImports(),
        ExecutionEngineModule,
        SopApprovalModule,
      ],
    }).compile();
    deps = moduleRef
      .get(NodeHandlerDependenciesProvider)
      .build({} as WorkflowExecutor);
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('HandlerDependencies 에 실행 층과 Cafe24 · MakeShop API 클라이언트가 들어간다', () => {
    expect(deps.integrationOps).toBeInstanceOf(IntegrationOps);
    expect(deps.cafe24ApiClient).toBeInstanceOf(Cafe24ApiClient);
    expect(deps.makeshopApiClient).toBeInstanceOf(MakeshopApiClient);
  });

  it('SOP 도구 실행기와 AI 에이전트 브리지가 같은 실행 층을 쓴다', () => {
    const ops = moduleRef.get(IntegrationOps, { strict: false });
    expect(ops).toBeInstanceOf(IntegrationOps);
    const executorOps = integrationOpsOf(
      moduleRef.get(SopToolExecutor, { strict: false }),
    );
    expect(executorOps).toBeInstanceOf(IntegrationOps);
    expect(executorOps).toBe(ops);
    expect(deps.integrationOps).toBe(ops);
  });

  it('승인 결정의 신호는 같은 실행 엔진으로 가고 새 요청의 알림은 한 인스턴스가 보낸다', () => {
    const get = (token: Parameters<TestingModule['get']>[0]): unknown =>
      moduleRef.get(token, { strict: false });
    const signal = get(SOP_APPROVAL_SIGNAL) as SopApprovalSignalAdapter;
    expect(signal).toBeInstanceOf(SopApprovalSignalAdapter);
    expect(signal['engine']).toBe(get(ExecutionEngineService));

    const notifier = get(SopApprovalNotifier) as SopApprovalNotifier;
    expect(notifier).toBeInstanceOf(SopApprovalNotifier);
    expect(get(SOP_APPROVAL_NOTIFIER)).toBe(notifier);
    expect(notifier['notifications']).toBeInstanceOf(NotificationsService);
    const orchestrator = get(AiTurnOrchestrator) as AiTurnOrchestrator;
    expect(orchestrator['approvalNotifier']).toBe(notifier);

    expect(get(SopApprovalPortFactory)).toBeInstanceOf(SopApprovalPortFactory);
    expect(get(SopApprovalRequestService)).toBeInstanceOf(
      SopApprovalRequestService,
    );
    expect(get(SopApprovalReconcileService)).toBeInstanceOf(
      SopApprovalReconcileService,
    );
  });

  it('AI 에이전트 provider 조립에 두 브리지가 들어가고 조립 중 경고가 없다', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      expect(buildAiAgentToolProviders(deps).map((p) => p.constructor)).toEqual(
        [
          KbToolProvider,
          Cafe24McpToolProvider,
          MakeshopMcpToolProvider,
          McpToolProvider,
          RenderToolProvider,
        ],
      );
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
