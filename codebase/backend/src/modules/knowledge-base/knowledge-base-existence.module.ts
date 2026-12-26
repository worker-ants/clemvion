import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KnowledgeBase } from './entities/knowledge-base.entity';
import { KnowledgeBaseExistenceQuery } from './knowledge-base-existence.query';

/**
 * 지식 저장소 모듈의 읽기 전용 포트를 내보내는 작은 모듈. `WorkflowsModule` 이 import 한다.
 *
 * `KnowledgeBaseModule` 을 import 하면 `KnowledgeBaseModule` → `WebsocketModule` → `WorkflowsModule` 로 순환이 닫힌다.
 * 그래서 다른 모듈에 기대지 않는 읽기 포트만 따로 둔다.
 */
@Module({
  imports: [TypeOrmModule.forFeature([KnowledgeBase])],
  providers: [KnowledgeBaseExistenceQuery],
  exports: [KnowledgeBaseExistenceQuery],
})
export class KnowledgeBaseExistenceModule {}
