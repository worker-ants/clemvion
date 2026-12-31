/**
 * 시나리오 실행과 작성 실행을 시작할 때 같은 부분. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」, `CLE-SOP-AUTHOR` 「작성 실행」.
 *
 * 큐에 넣고 실패하면 행을 지우는 흐름은 서비스마다 따로 둔다. 까닭은 각 서비스의 `enqueue` 에 적었다.
 */
import type { JobsOptions } from 'bullmq';
import {
  isPostgresUniqueViolation,
  pgErrorConstraint,
} from '../../../common/db/pg-error';

/** Redis 에 넣거나 지우기를 기다리는 시간. Redis 에 닿지 않으면 `add` 가 끝나지 않는다. */
export const SOP_RUN_ENQUEUE_TIMEOUT_MS = 5_000;
/** 막고 있던 실행이 바로 끝났을 때 다시 만들어 보는 횟수 */
const CREATE_ATTEMPTS = 3;

export interface CreateSopRunOptions<T> {
  /** 끝나지 않은 실행을 하나로 막는 부분 유니크 인덱스 */
  activeIndex: string;
  /** 트랜잭션 하나에서 행을 만든다. */
  insert: () => Promise<T>;
  /** 막고 있는 실행을 알리는 409. 그 사이 끝났으면 null */
  conflict: () => Promise<Error | null>;
}

/** 행을 만든다. 끝나지 않은 실행이 있으면 부분 유니크 인덱스가 막고 `conflict` 의 에러를 던진다. */
export async function createSopRun<T>({
  activeIndex,
  insert,
  conflict,
}: CreateSopRunOptions<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await insert();
    } catch (err) {
      if (
        !isPostgresUniqueViolation(err) ||
        pgErrorConstraint(err) !== activeIndex
      ) {
        throw err;
      }
      const active = await conflict();
      if (active) throw active;
      if (attempt >= CREATE_ATTEMPTS) throw err;
    }
  }
}

/** 실행 하나를 큐에 넣는 옵션. 재시도하지 않는다. */
export const sopRunJobOptions = (runId: string): JobsOptions => ({
  jobId: runId,
  attempts: 1,
  removeOnComplete: true,
  // 워커는 실패를 행에 남기고 작업은 늘 성공으로 끝낸다. DB 에러로 작업이 실패했을 때만 남는다.
  removeOnFail: 100,
});
