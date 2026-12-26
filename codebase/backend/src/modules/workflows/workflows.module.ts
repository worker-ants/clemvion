import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Workflow } from './entities/workflow.entity';
import { Node } from '../nodes/entities/node.entity';
import { Edge } from '../edges/entities/edge.entity';
import { Execution } from '../executions/entities/execution.entity';
import { Integration } from '../integrations/entities/integration.entity';
import { Folder } from '../folders/entities/folder.entity';
import { WorkflowsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';
import { ExecutionEngineModule } from '../execution-engine/execution-engine.module';
import { WorkflowVersionsModule } from '../workflow-versions/workflow-versions.module';
import { ModelConfigModule } from '../model-config/model-config.module';
import { WorkflowChannelAuthorizer } from './workflow-channel-authorizer';
import { IntegrationsModule } from '../integrations/integrations.module';
import { KnowledgeBaseExistenceModule } from '../knowledge-base/knowledge-base-existence.module';
import { ProcedureBooksModule } from '../sop/procedure-books/procedure-books.module';
import { WebChatIdentityTriggersModule } from '../triggers/webchat-identity-triggers.module';
import { AiAgentToolBudgetWarningEvaluator } from './ai-agent-tool-budget-warning.evaluator';
import {
  BACKEND_GRAPH_WARNING_EVALUATORS,
  type BackendGraphWarningEvaluator,
} from './backend-graph-warning-evaluator';
import { CallableWorkflowModule } from './callable-workflow.module';
import { SopAgentGraphWarningEvaluator } from './sop-agent-graph-warning.evaluator';

@Module({
  imports: [
    // Integration 은 읽기 전용이다. AI 에이전트 도구 예산 경고 평가기가 통합의 정적 도구 카탈로그를 다시 만들려고
    // 자격 증명(scopes)과 상태를 조회한다.
    TypeOrmModule.forFeature([
      Workflow,
      Node,
      Edge,
      Execution,
      Integration,
      Folder,
    ]),
    // AuditLogsModule: workflow.* CRUD 감사 기록 (1-auth §4.1).
    AuditLogsModule,
    // #570(M-6 WS IDOR)이 WebsocketModule → WorkflowsModule 엣지를 추가하면서
    // WorkflowsModule → ExecutionEngineModule → WebsocketModule → WorkflowsModule
    // 순환이 닫혔다. plain import 는 부팅 시 undefined 로 평가되므로 forwardRef 로 감싼다.
    forwardRef(() => ExecutionEngineModule),
    WorkflowVersionsModule,
    ModelConfigModule,
    // SOP 에이전트 노드 그래프 경고가 쓰는 읽기 포트의 제공처. 모두 이 모듈로 돌아오는 import 가 없다. 트리거와
    // 지식 저장소, 부를 워크플로우는 순환을 피하려고 읽기 포트만 담은 모듈을 쓴다(`webchat-identity-triggers.module.ts` ·
    // `knowledge-base-existence.module.ts` · `callable-workflow.module.ts`).
    IntegrationsModule,
    ProcedureBooksModule,
    WebChatIdentityTriggersModule,
    KnowledgeBaseExistenceModule,
    CallableWorkflowModule,
  ],
  controllers: [WorkflowsController],
  providers: [
    WorkflowsService,
    // CLE-API-WS-MSG 「구독 인가」 — `workflow:` 채널 authorizer 를 본 모듈이 소유. 클래스를 export →
    // WS 모듈의 CHANNEL_AUTHORIZER 집계 factory 가 주입(gateway→WorkflowsService 역참조 제거).
    WorkflowChannelAuthorizer,
    AiAgentToolBudgetWarningEvaluator,
    SopAgentGraphWarningEvaluator,
    // 백엔드 전용 그래프 경고 평가기의 등록부. `inject` 순서가 경고를 덧붙이는 순서다(CLE-WF-WARN). NestJS 에는 Angular 식
    // `multi: true` 가 없어 useFactory 로 모은다. 규칙 묶음을 더할 때는 위에 평가기를, 아래 `inject` 에 한 줄을 더한다.
    {
      provide: BACKEND_GRAPH_WARNING_EVALUATORS,
      useFactory: (
        ...evaluators: BackendGraphWarningEvaluator[]
      ): BackendGraphWarningEvaluator[] => evaluators,
      inject: [
        AiAgentToolBudgetWarningEvaluator,
        SopAgentGraphWarningEvaluator,
      ],
    },
  ],
  exports: [WorkflowsService, WorkflowChannelAuthorizer],
})
export class WorkflowsModule {}
