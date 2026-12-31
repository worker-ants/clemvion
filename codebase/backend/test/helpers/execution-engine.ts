import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

// 엔진을 src 모듈 중 맨 먼저 불러온다. 이 파일을 쓰는 시험도 다른 src 모듈보다 이 파일을 먼저 불러온다. 까닭은
// `retry-turn-guard-sql.e2e-spec.ts` 의 같은 import 에 적혀 있다.
import { ExecutionEngineService } from '../../src/modules/execution-engine/execution-engine.service';

import { Edge } from '../../src/modules/edges/entities/edge.entity';
import { AiTurnOrchestrator } from '../../src/modules/execution-engine/ai-turn-orchestrator.service';
import { ButtonInteractionService } from '../../src/modules/execution-engine/button-interaction.service';
import { ForEachExecutor } from '../../src/modules/execution-engine/containers/foreach-executor';
import { LoopExecutor } from '../../src/modules/execution-engine/containers/loop-executor';
import { ParallelExecutor } from '../../src/modules/execution-engine/containers/parallel-executor';
import { ExecutionContextService } from '../../src/modules/execution-engine/context/execution-context.service';
import { ContinuationBusService } from '../../src/modules/execution-engine/continuation/continuation-bus.service';
import { ConversationThreadService } from '../../src/modules/execution-engine/conversation-thread/conversation-thread.service';
import { ENGINE_DRIVER } from '../../src/modules/execution-engine/engine-driver.interface';
import { ExecutionNodeLog } from '../../src/modules/execution-engine/entities/execution-node-log.entity';
import { ErrorPolicyHandler } from '../../src/modules/execution-engine/error/error-policy.handler';
import { ExecutionEventEmitter } from '../../src/modules/execution-engine/events/execution-event-emitter.service';
import { ExpressionResolverService } from '../../src/modules/execution-engine/expression/expression-resolver.service';
import { FormInteractionService } from '../../src/modules/execution-engine/form-interaction.service';
import { GraphTraversalService } from '../../src/modules/execution-engine/graph/graph-traversal.service';
import { BACKGROUND_EXECUTION_QUEUE } from '../../src/modules/execution-engine/queues/background-execution.queue';
import { EXECUTION_RUN_QUEUE } from '../../src/modules/execution-engine/queues/execution-run.queue';
import { StuckExecutionRecoveryService } from '../../src/modules/execution-engine/recovery/stuck-execution-recovery.service';
import { ShutdownStateService } from '../../src/modules/execution-engine/shutdown/shutdown-state.service';
import { Execution } from '../../src/modules/executions/entities/execution.entity';
import { LlmService } from '../../src/modules/llm/llm.service';
import { BusinessMetricsService } from '../../src/modules/metrics/business-metrics.service';
import { NodeExecution } from '../../src/modules/node-executions/entities/node-execution.entity';
import { Node } from '../../src/modules/nodes/entities/node.entity';
import { SOP_APPROVAL_NOTIFIER } from '../../src/modules/sop/approval/sop-approval-notifier.port';
import { WebsocketService } from '../../src/modules/websocket/websocket.service';
import { Workflow } from '../../src/modules/workflows/entities/workflow.entity';
import { NodeHandlerRegistry } from '../../src/nodes/core/node-handler.registry';

/** 엔진이 화면으로 보낸 실행 이벤트 한 건. */
export interface SentExecutionEvent {
  executionId: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface E2eEngine {
  engine: ExecutionEngineService;
  handlers: NodeHandlerRegistry;
  /** 보낸 순서대로 쌓인다. */
  events: SentExecutionEvent[];
  close(): Promise<void>;
}

/**
 * 시험이 쓰지 않기로 한 큐. Nest 가 값의 속성을 읽어서 `unusedDependency`(`sop-tool-executor.ts`)는 넣지 못한다.
 */
const unusedQueue = (name: string) => ({
  add: () => {
    throw new Error(`${name} 큐에 작업을 넣었다. e2e 엔진에는 큐가 없다.`);
  },
});

/**
 * 실제 Postgres 에 붙는 실행 엔진을 러너 프로세스 안에서 조립한다. 노드 핸들러는 시험이 등록한다.
 *
 * 실행 행 · 노드 행 · 이벤트 조립 · 그래프 진행은 실제 코드다. 화면 전송과 Redis(분산 락 · 큐)만 대역이다. 락은 늘 잡힌
 * 것으로 두고 큐는 쓰면 이름을 적어 던진다. `init()` 을 부르지 않으므로 부팅 스캔 같은 생명주기 훅은 돌지 않는다.
 */
export async function buildE2eEngine(ds: DataSource): Promise<E2eEngine> {
  const events: SentExecutionEvent[] = [];
  const entities = [
    Execution,
    NodeExecution,
    Node,
    Edge,
    Workflow,
    ExecutionNodeLog,
  ];
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      ExecutionEngineService,
      { provide: ENGINE_DRIVER, useExisting: ExecutionEngineService },
      {
        provide: SOP_APPROVAL_NOTIFIER,
        useValue: { notifyCreated: () => Promise.resolve() },
      },
      StuckExecutionRecoveryService,
      AiTurnOrchestrator,
      FormInteractionService,
      ButtonInteractionService,
      BusinessMetricsService,
      ExecutionEventEmitter,
      GraphTraversalService,
      NodeHandlerRegistry,
      ExecutionContextService,
      ErrorPolicyHandler,
      ExpressionResolverService,
      ForEachExecutor,
      LoopExecutor,
      ParallelExecutor,
      ConversationThreadService,
      ...entities.map((entity) => ({
        provide: getRepositoryToken(entity),
        useValue: ds.getRepository(entity),
      })),
      { provide: getDataSourceToken(), useValue: ds },
      {
        provide: WebsocketService,
        useValue: {
          emitExecutionEvent: (
            executionId: string,
            type: string,
            payload: Record<string, unknown>,
          ) => {
            events.push({ executionId, type, payload });
          },
          emitNodeEvent: () => undefined,
          registerExecutionRouting: () => undefined,
          releaseExecutionRouting: () => undefined,
        },
      },
      {
        provide: ConfigService,
        useValue: { get: (_key: string, fallback?: unknown) => fallback },
      },
      {
        provide: LlmService,
        useValue: { hasDefaultLlmConfig: () => Promise.resolve(false) },
      },
      {
        provide: ContinuationBusService,
        useValue: {
          acquireLock: () => Promise.resolve(true),
          releaseLock: () => Promise.resolve(true),
        },
      },
      {
        provide: ShutdownStateService,
        useValue: {
          isShuttingDown: false,
          inFlightCount: 0,
          retryAfterSec: 30,
          registerInFlight: () => undefined,
          unregisterInFlight: () => undefined,
          onInterrupted: () => () => undefined,
        },
      },
      {
        provide: getQueueToken(BACKGROUND_EXECUTION_QUEUE),
        useValue: unusedQueue(BACKGROUND_EXECUTION_QUEUE),
      },
      {
        provide: getQueueToken(EXECUTION_RUN_QUEUE),
        useValue: unusedQueue(EXECUTION_RUN_QUEUE),
      },
    ],
  }).compile();
  return {
    engine: moduleRef.get(ExecutionEngineService),
    handlers: moduleRef.get(NodeHandlerRegistry),
    events,
    close: () => moduleRef.close(),
  };
}
