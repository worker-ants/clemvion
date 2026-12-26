import { expect } from '@jest/globals';
import type { Client } from 'pg';

import type { WorkspaceApi } from './workspace-api';

const POLL_INTERVAL_MS = 200;
/** 실행이 대기에 들어가거나 끝날 때까지 기다리는 시간. */
const EXECUTION_STATUS_TIMEOUT_MS = 20_000;
/** 비동기 호출이 자식 실행 행을 만들 때까지 기다리는 시간. */
const CHILD_EXECUTION_TIMEOUT_MS = 15_000;
/** 시작 응답(202) 뒤 실행 입력이 저장될 때까지 기다리는 시간. */
const INPUT_DATA_TIMEOUT_MS = 3_000;

const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];

const isTerminal = (status: string): boolean =>
  TERMINAL_STATUSES.includes(status);

/** `probe` 가 값을 돌려줄 때까지 되풀이한다. 제한 시간을 넘기면 `describeTimeout` 의 문구로 실패한다. */
export async function pollUntil<T>(
  probe: () => Promise<T | undefined>,
  timeoutMs: number,
  describeTimeout: () => string,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = await probe();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(describeTimeout());
}

/** 실행 상태가 `done` 을 만족할 때까지 조회 API 로 기다리고 그 상태를 돌려준다. */
async function pollExecutionStatus(
  api: WorkspaceApi,
  executionId: string,
  done: (status: string) => boolean,
): Promise<string> {
  let last = '';
  let lastHttpStatus: number | undefined;
  return pollUntil(
    async () => {
      const res = await api.get(`/api/executions/${executionId}`);
      lastHttpStatus = res.status;
      if (res.status !== 200) return undefined;
      last = (res.body.data as { status: string }).status;
      return done(last) ? last : undefined;
    },
    EXECUTION_STATUS_TIMEOUT_MS,
    () =>
      `poll timed out at status=${last}, last response ${lastHttpStatus} (${executionId})`,
  );
}

/** 실행이 끝날 때까지 기다리고 끝난 상태를 돌려준다. */
export function waitForTerminal(
  api: WorkspaceApi,
  executionId: string,
): Promise<string> {
  return pollExecutionStatus(api, executionId, isTerminal);
}

/** 실행이 입력 대기에 들어갈 때까지 기다린다. 대기 없이 끝나면 그 상태를 보이며 바로 실패한다. */
export async function waitForInput(
  api: WorkspaceApi,
  executionId: string,
): Promise<void> {
  expect(
    await pollExecutionStatus(
      api,
      executionId,
      (s) => s === 'waiting_for_input' || isTerminal(s),
    ),
  ).toBe('waiting_for_input');
}

/** 부모 실행이 비동기 호출로 만든 자식 실행의 id. 자식이 둘 이상이면 실패한다. */
export function childExecutionOf(
  db: Client,
  parentExecutionId: string,
): Promise<string> {
  return pollUntil(
    async () => {
      const r = await db.query<{ id: string }>(
        'SELECT id FROM execution WHERE parent_execution_id = $1',
        [parentExecutionId],
      );
      if (r.rows.length === 0) return undefined;
      expect(r.rows).toHaveLength(1);
      return r.rows[0].id;
    },
    CHILD_EXECUTION_TIMEOUT_MS,
    () => `child execution not found for ${parentExecutionId}`,
  );
}

/** 실행의 SOP 추적에 `type` 이벤트가 `count` 건 쌓일 때까지 기다리고 넣은 순서로 id 를 돌려준다. */
export function sopTraceIdsOf(
  db: Client,
  executionId: string,
  type: string,
  count: number,
): Promise<number[]> {
  return pollUntil(
    async () => {
      const r = await db.query<{ id: string }>(
        `SELECT id::text FROM sop_trace_event WHERE execution_id = $1 AND type = $2 ORDER BY id`,
        [executionId, type],
      );
      return r.rows.length >= count
        ? r.rows.map((row) => Number(row.id))
        : undefined;
    },
    EXECUTION_STATUS_TIMEOUT_MS,
    () => `${type} 추적이 ${count}건 쌓이지 않았다 (${executionId})`,
  );
}

/** 저장된 실행 입력(`execution.input_data`). 시작 응답 직후에도 부를 수 있게 짧게 기다린다. */
export function executionInputOf(
  db: Client,
  executionId: string,
): Promise<Record<string, unknown>> {
  return pollUntil(
    async () => {
      const r = await db.query<{ input_data: Record<string, unknown> | null }>(
        'SELECT input_data FROM execution WHERE id = $1',
        [executionId],
      );
      return r.rows[0]?.input_data ?? undefined;
    },
    INPUT_DATA_TIMEOUT_MS,
    () => `execution ${executionId} 의 input_data 가 없다`,
  );
}
