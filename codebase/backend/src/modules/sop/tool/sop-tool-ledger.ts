import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, type Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  SopToolLedgerEntry,
  type SopToolCallState,
} from './sop-tool-call.entity';

/**
 * 쓰기 호출 기록(`sop_tool_call`)의 시작 · 끝맺기. 정본은 NERV `CLE-SOP-TOOL-CALL` 「보내기 전」 · 「보낸 뒤」다.
 *
 * 모든 쓰기는 따로 커밋한다(턴 체크포인트와 다른 트랜잭션). 대상 잠금(같은 대상의 다른 실행 키 기록 확인)은
 * CLE-T-VXAXDN 이 이 시작 단계에 더한다.
 */

export interface LedgerStartInput {
  workspaceId: string;
  executionId: string;
  actionKey: string;
  targetKey: string | null;
  contractId: string;
  service: string;
  operation: string;
  integrationId: string;
}

export type LedgerStart =
  /** 기록을 `started` 로 커밋했다. 보내도 된다. */
  | { kind: 'started'; id: string }
  /** 같은 실행 키 기록이 `started` · `unknown` 이거나 넣는 순간 다른 호출이 먼저 넣었다. */
  | { kind: 'already_started' }
  /** 같은 실행 키 기록이 `succeeded` 다. 기록한 출력을 되돌려 준다. */
  | { kind: 'replay'; output: Record<string, unknown> }
  /** 기록을 읽거나 넣지 못했다. */
  | { kind: 'unavailable' };

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const code = (err.driverError as { code?: unknown } | undefined)?.code;
  return code === UNIQUE_VIOLATION;
}

@Injectable()
export class SopToolLedger {
  private readonly logger = new Logger(SopToolLedger.name);

  constructor(
    @InjectRepository(SopToolLedgerEntry)
    private readonly repo: Repository<SopToolLedgerEntry>,
  ) {}

  async start(input: LedgerStartInput): Promise<LedgerStart> {
    let existing: SopToolLedgerEntry | null;
    try {
      existing = await this.repo.findOne({
        where: { workspaceId: input.workspaceId, actionKey: input.actionKey },
      });
    } catch (err) {
      this.logLedgerError('read', err);
      return { kind: 'unavailable' };
    }

    if (existing === null) return this.insertStarted(input);
    switch (existing.state) {
      case 'succeeded':
        return { kind: 'replay', output: existing.output ?? {} };
      case 'not_executed':
        return this.restart(existing.id, input);
      default:
        return { kind: 'already_started' };
    }
  }

  private async insertStarted(input: LedgerStartInput): Promise<LedgerStart> {
    try {
      const inserted = await this.repo.insert({
        ...input,
        state: 'started',
        output: null,
        errorCode: null,
        finishedAt: null,
      });
      const id = (inserted.identifiers[0] as { id?: string } | undefined)?.id;
      if (!id) {
        this.logLedgerError('insert', new Error('insert returned no id'));
        return { kind: 'unavailable' };
      }
      return { kind: 'started', id };
    } catch (err) {
      if (isUniqueViolation(err)) return { kind: 'already_started' };
      this.logLedgerError('insert', err);
      return { kind: 'unavailable' };
    }
  }

  /**
   * `not_executed` 기록을 `started` 로 되돌린다. 조건부 갱신이라 두 호출이 함께 되돌리면 한쪽만 이긴다. 진 쪽은 이긴
   * 쪽이 이미 보냈을 수 있으므로 `already_started` 다.
   */
  private async restart(
    id: string,
    input: LedgerStartInput,
  ): Promise<LedgerStart> {
    try {
      const updated = await this.repo.update(
        { id, state: 'not_executed' },
        {
          state: 'started',
          targetKey: input.targetKey,
          contractId: input.contractId,
          service: input.service,
          operation: input.operation,
          integrationId: input.integrationId,
          output: null,
          errorCode: null,
          startedAt: new Date(),
          finishedAt: null,
        },
      );
      return updated.affected === 1
        ? { kind: 'started', id }
        : { kind: 'already_started' };
    } catch (err) {
      this.logLedgerError('restart', err);
      return { kind: 'unavailable' };
    }
  }

  /**
   * 기록을 끝맺는다. 쓰지 못하면 서버 에러 로그만 남긴다(`CLE-SOP-TOOL-CALL` 「보낸 뒤」). 기록은 `started` 로 남아
   * 같은 실행 키로 다시 부르면 `start()` 가 `already_started` 를 돌려주고, 실행기는 `SOP_TOOL_ALREADY_STARTED`(분류
   * `unknown_outcome`)로 답한다.
   */
  async finish(
    id: string,
    state: Exclude<SopToolCallState, 'started'>,
    result: { output?: Record<string, unknown>; errorCode?: string },
  ): Promise<void> {
    try {
      await this.repo.update(
        { id, state: 'started' },
        // JSONB 열이라 `QueryDeepPartialEntity` 가 `Record<string, unknown>` 값을 받지 못한다.
        {
          state,
          output: state === 'succeeded' ? (result.output ?? {}) : null,
          errorCode: result.errorCode ?? null,
          finishedAt: new Date(),
        } as QueryDeepPartialEntity<SopToolLedgerEntry>,
      );
    } catch (err) {
      this.logLedgerError('finish', err);
    }
  }

  private logLedgerError(stage: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error(`sop_tool_call ${stage} failed: ${message}`);
  }
}
