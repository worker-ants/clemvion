import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthConfig } from './entities/auth-config.entity';
import { Execution } from '../executions/entities/execution.entity';
import { Trigger } from '../triggers/entities/trigger.entity';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthModule } from '../auth/auth.module';
import { AuthConfigsController } from './auth-configs.controller';
import { AuthConfigsService } from './auth-configs.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([AuthConfig, Execution, Trigger]),
    // AuditLogsModule: CRUD · reveal audit 기록. AuthModule: reveal 의 비밀번호 재확인(`AuthService.verifyPasswordForUser`).
    AuditLogsModule,
    AuthModule,
  ],
  controllers: [AuthConfigsController],
  providers: [AuthConfigsService],
  exports: [AuthConfigsService],
})
export class AuthConfigsModule {}
