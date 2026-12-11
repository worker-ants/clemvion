import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Execution } from './entities/execution.entity';
import { NodeExecution } from '../node-executions/entities/node-execution.entity';
import { ExecutionNodeLog } from '../execution-engine/entities/execution-node-log.entity';
import { Node } from '../nodes/entities/node.entity';
import { ExecutionsController } from './executions.controller';
import { ExecutionsService } from './executions.service';
import { BackgroundRunsController } from './background-runs/background-runs.controller';
import { BackgroundRunsService } from './background-runs/background-runs.service';
import { SopTraceController } from './sop-trace/sop-trace.controller';
import { SopTraceService } from './sop-trace/sop-trace.service';
import { SopTraceEventEntry } from '../sop/trace';
import { ExecutionEngineModule } from '../execution-engine/execution-engine.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ExecutionChannelAuthorizer } from './execution-channel-authorizer';
import { BackgroundRunChannelAuthorizer } from './background-runs/background-run-channel-authorizer';

@Module({
  imports: [
    // ExecutionNodeLog 는 ExecutionEngineModule 에도 등록되어 있다. 본
    // 모듈은 ExecutionsService 가 Repository 를 직접 주입받아 findById 의
    // executionPath 를 채우는 데 사용하므로 별도 forFeature 등록이 필요.
    // (TypeOrmModule.forFeature 는 모듈 단위 Repository token 을 만들어
    //  주므로 이중 등록은 단순 token 공유 — 데이터 정합성 영향 없음).
    // Node 는 re-run 의 inputOverride 검증(loadTriggerParameterSchema)용.
    // SopTraceEventEntry 는 SOP 절차 추적 조회(읽기 전용)용. 저장은 실행기가 트랜잭션 manager 로 한다.
    TypeOrmModule.forFeature([
      Execution,
      NodeExecution,
      ExecutionNodeLog,
      Node,
      SopTraceEventEntry,
    ]),
    ExecutionEngineModule,
    // BackgroundRunsService 가 NotificationsService.findByBackgroundRun() 에
    // 위임 — Notification Repository 를 본 모듈에서 직접 forFeature 등록
    // 하지 않는다 (단일 ownership 유지).
    NotificationsModule,
    // execution.re_run 감사 로그 기록 (spec §11) — AuditLogsService 주입.
    AuditLogsModule,
  ],
  controllers: [
    ExecutionsController,
    BackgroundRunsController,
    SopTraceController,
  ],
  providers: [
    ExecutionsService,
    BackgroundRunsService,
    SopTraceService,
    // CLE-API-WS-MSG 「구독 인가」 — `execution:`·`background:run:` 채널 authorizer 를 본 모듈이 소유.
    // gateway 가 forwardRef 로 서비스를 역참조하던 구조를 제거하고, authorizer 클래스를
    // export → WS 모듈의 CHANNEL_AUTHORIZER 집계 factory 가 주입한다(역전).
    ExecutionChannelAuthorizer,
    BackgroundRunChannelAuthorizer,
  ],
  // CLE-API-WS-MSG 「구독 인가」 — authorizer 클래스를 export(WS 모듈 factory 가 inject). 채널 가드가
  // 도메인 모듈 소유로 이동하며 gateway→ExecutionsService 직접 의존(채널 인가 목적)은 제거.
  exports: [
    ExecutionsService,
    BackgroundRunsService,
    ExecutionChannelAuthorizer,
    BackgroundRunChannelAuthorizer,
  ],
})
export class ExecutionsModule {}
