import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Trigger } from './entities/trigger.entity';
import { WebChatIdentityTriggersQuery } from './webchat-identity-triggers.query';

/**
 * 트리거 모듈의 읽기 전용 포트를 내보내는 작은 모듈. `WorkflowsModule` 이 import 한다.
 *
 * `TriggersModule` 을 import 하면 `TriggersModule` → `ChatChannelModule` → `WebsocketModule` → `WorkflowsModule` 로 순환이
 * 닫힌다. 그래서 다른 모듈에 기대지 않는 읽기 포트만 따로 둔다.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Trigger])],
  providers: [WebChatIdentityTriggersQuery],
  exports: [WebChatIdentityTriggersQuery],
})
export class WebChatIdentityTriggersModule {}
