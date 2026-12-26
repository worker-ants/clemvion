import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, type EntityManager, type Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  SopToolLedgerEntry,
  type SopToolCallState,
} from './sop-tool-call.entity';
import { SOP_TOOL_TARGET_LOCK_MS } from './sop-tool.config';

/**
 * 쓰기 호출 기록(`sop_tool_call`)의 시작 · 끝맺기. 정본은 NERV `CLE-SOP-TOOL-CALL` 「보내기 전」 · 「보낸 뒤」 ·
 * 「대상 잠금」이다.
 *
 * 모든 쓰기는 따로 커밋한다(턴 체크포인트와 다른 트랜잭션). 대상 키가 있으면 시작 기록을 넣거나 되돌리는 쓰기와
 * 대상 잠금 확인을 한 트랜잭션에서 잠금 키 단위로 직렬화한다.
 */

export interface LedgerStartInput {
  workspaceId: string;
  executionId: string;
  actionKey: string;
  targetKey: string | null;
  contractId: string;
  service: string;
  operation: string;
  /** 부른 통합. 워크플로우 바인딩이면 null 이다. */
  integrationId: string | null;
  /** 부른 워크플로우. 그 밖의 바인딩이면 null 이다. 두 값 가운데 하나만 있다(`chk_sop_tool_call_target_kind`). */
  calledWorkflowId: string | null;
}

export type LedgerStart =
  /** 기록을 `started` 로 커밋했다. 보내도 된다. */
  | { kind: 'started'; id: string }
  /** 같은 실행 키 기록이 `started` · `unknown` 이거나 넣는 순간 다른 호출이 먼저 넣었다. */
  | { kind: 'already_started' }
  /** 같은 실행 키 기록이 `succeeded` 다. 기록한 출력을 되돌려 준다. */
  | { kind: 'replay'; output: Record<string, unknown> }
  /**
   * 잠금 키가 같고 실행 키가 다른 `started` · `unknown` 기록이 잠금 시간 안에 시작됐거나, 대상 잠금을 대기 상한
   * (`TARGET_LOCK_WAIT_MS`) 안에 얻지 못했다. 기록을 만들지 않았다.
   */
  | { kind: 'target_busy' }
  /** 기록을 읽거나 넣지 못했다. */
  | { kind: 'unavailable' };

const UNIQUE_VIOLATION = '23505';
const LOCK_NOT_AVAILABLE = '55P03';
/**
 * 대상 잠금을 기다리는 최대 시간(ms). 잠금을 쥔 트랜잭션은 짧게 끝나므로 넉넉히 잡는다. 다른 실행 키의 기록이 대상을
 * 막는 시간인 잠금 시간(`lockMs`, `SOP_TOOL_TARGET_LOCK_MS`)과는 다른 값이다.
 */
const TARGET_LOCK_WAIT_MS = 5000;

function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const code = (err.driverError as { code?: unknown } | undefined)?.code;
  return code === UNIQUE_VIOLATION;
}

function isLockNotAvailable(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const code = (err.driverError as { code?: unknown } | undefined)?.code;
  return code === LOCK_NOT_AVAILABLE;
}

@Injectable()
export class SopToolLedger {
  private readonly logger = new Logger(SopToolLedger.name);

  constructor(
    @InjectRepository(SopToolLedgerEntry)
    private readonly repo: Repository<SopToolLedgerEntry>,
    @Inject(SOP_TOOL_TARGET_LOCK_MS) private readonly lockMs: number,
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

    if (existing === null) return this.begin(input, null);
    switch (existing.state) {
      case 'succeeded':
        return { kind: 'replay', output: existing.output ?? {} };
      case 'not_executed':
        return this.begin(input, existing.id);
      default:
        return { kind: 'already_started' };
    }
  }

  /**
   * 시작 기록을 넣거나(`restartId` 가 null) `not_executed` 기록을 `started` 로 되돌린다. 대상 키가 있으면 같은
   * 트랜잭션에서 대상 잠금을 먼저 확인한다. 잠금 대기가 상한을 넘겨 난 55P03 은 `target_busy` 로 바꾼다.
   */
  private async begin(
    input: LedgerStartInput,
    restartId: string | null,
  ): Promise<LedgerStart> {
    const { targetKey } = input;
    try {
      if (targetKey === null) {
        return await this.writeStart(this.repo, input, restartId);
      }
      return await this.repo.manager.transaction(async (manager) => {
        if (await this.targetBusy(manager, input, targetKey)) {
          return { kind: 'target_busy' } as const;
        }
        return this.writeStart(
          manager.getRepository(SopToolLedgerEntry),
          input,
          restartId,
        );
      });
    } catch (err) {
      if (isUniqueViolation(err)) return { kind: 'already_started' };
      if (isLockNotAvailable(err)) return { kind: 'target_busy' };
      this.logLedgerError(restartId === null ? 'insert' : 'restart', err);
      return { kind: 'unavailable' };
    }
  }

  /**
   * 시작 기록을 쓴다. 되돌리기는 조건부 갱신이라 두 호출이 함께 되돌리면 한쪽만 이긴다. 진 쪽은 이긴 쪽이 이미 보냈을
   * 수 있으므로 `already_started` 다. 넣다가 난 유일 제약 위반은 호출자가 `already_started` 로 바꾼다.
   *
   * 시작 시각은 DB 시계로 둔다. 대상 잠금이 잠금 시간을 DB 의 `now()` 로 비교하기 때문이다.
   */
  private async writeStart(
    repo: Repository<SopToolLedgerEntry>,
    input: LedgerStartInput,
    restartId: string | null,
  ): Promise<LedgerStart> {
    if (restartId === null) {
      const inserted = await repo.insert({
        ...input,
        state: 'started',
        output: null,
        errorCode: null,
        finishedAt: null,
      });
      const id = (inserted.identifiers[0] as { id?: string } | undefined)?.id;
      if (!id) throw new Error('insert returned no id');
      return { kind: 'started', id };
    }
    const updated = await repo.update(
      { id: restartId, state: 'not_executed' },
      {
        state: 'started',
        targetKey: input.targetKey,
        contractId: input.contractId,
        service: input.service,
        operation: input.operation,
        integrationId: input.integrationId,
        calledWorkflowId: input.calledWorkflowId,
        output: null,
        errorCode: null,
        startedAt: () => 'now()',
        finishedAt: null,
      },
    );
    return updated.affected === 1
      ? { kind: 'started', id: restartId }
      : { kind: 'already_started' };
  }

  /**
   * 대상 잠금(`CLE-SOP-TOOL-CALL` 「대상 잠금」). 트랜잭션 advisory lock 으로 같은 잠금 키의 확인과 시작 기록 쓰기를
   * 직렬화한다. 잠금 시간이 지난 `started` 기록은 `unknown` 으로 바꾸고, 실행 키가 다른 `started` · `unknown` 기록이
   * 잠금 시간 안에 시작됐으면 막는다. 같은 실행 키 기록은 `start()` 가 이미 가렸다.
   *
   * 대기 상한(`SET LOCAL lock_timeout`)은 이 트랜잭션 안의 모든 잠금 대기에 걸린다. 넘기면 55P03 을 던지고
   * 트랜잭션은 롤백된다.
   *
   * @returns 막아야 하면 true.
   */
  private async targetBusy(
    manager: EntityManager,
    input: LedgerStartInput,
    targetKey: string,
  ): Promise<boolean> {
    // 잠금 대기에 상한을 둔다. 못 얻으면 55P03 이 던져지고 `begin()` 이 `target_busy` 로 바꾼다.
    await manager.query(`SET LOCAL lock_timeout = '${TARGET_LOCK_WAIT_MS}ms'`);
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`sop_tool_target:${input.workspaceId}:${targetKey}`],
    );
    await manager.query(
      `UPDATE sop_tool_call
          SET state = 'unknown'
        WHERE workspace_id = $1
          AND target_key = $2
          AND state = 'started'
          AND started_at <= now() - ($3::bigint * interval '1 millisecond')`,
      [input.workspaceId, targetKey, this.lockMs],
    );
    const busy: unknown[] = await manager.query(
      `SELECT 1
         FROM sop_tool_call
        WHERE workspace_id = $1
          AND target_key = $2
          AND action_key <> $3
          AND state IN ('started', 'unknown')
          AND started_at > now() - ($4::bigint * interval '1 millisecond')
        LIMIT 1`,
      [input.workspaceId, targetKey, input.actionKey, this.lockMs],
    );
    return busy.length > 0;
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
