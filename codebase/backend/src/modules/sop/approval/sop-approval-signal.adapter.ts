import { Injectable } from '@nestjs/common';
import { ExecutionEngineService } from '../../execution-engine/execution-engine.service';
import type {
  SopApprovalSignal,
  SopApprovalSignalPort,
} from './sop-approval-signal.port';

/** 신호를 실행 엔진의 재개 큐에 넣는다. */
@Injectable()
export class SopApprovalSignalAdapter implements SopApprovalSignalPort {
  constructor(private readonly engine: ExecutionEngineService) {}

  async send(signal: SopApprovalSignal): Promise<boolean> {
    const { queued } = await this.engine.publishSopApprovalSignal(signal);
    return queued;
  }
}
