import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import { ORPHAN_NODE_PARENT_CHAIN_MAX_DEPTH } from '../src/modules/execution-engine/recovery/orphan-running-node-executions.sql';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { interactionToken } from './helpers/interaction-token';

/**
 * e2e: spec/5-system/4-execution-engine.md §7.1 / §7.2 point 3 / §7.5 case B (PR3,
 * 2026-07-04) — 크래시/재시작 RUNNING 세그먼트 제어된 re-drive.
 *
 * 시나리오: 워커가 노드 dispatch 중간에 죽어 Execution 이 stale RUNNING 으로 남은
 * 상태를 재현한다 — 정상 실행으로 완료 prefix(trigger·codeA)를 실제로 만든 뒤,
 * frontier(codeB) 노드를 삭제하고 Execution 을 `running` + `started_at`=31분 전으로
 * 되감아 "codeA 완료 후 codeB 직전 크래시" 를 합성한다. 그 다음 부팅 recovery 를
 * on-demand 트리거(§NODE_ENV=test 게이팅)하면 `recoverStuckExecutions` 가 stale
 * RUNNING 을 원자 re-claim(§7.5 case B) 후 rehydration 으로 재구동한다.
 *
 * 검증: (1) 재구동이 frontier(codeB)를 실행해 무손실 completed 도달,
 *       (2) 완료 노드(trigger·codeA)는 **재실행되지 않음**(node_execution row 수 불변,
 *           §7.2c/§7.3 exactly-once), (3) FAILED(WORKER_HEARTBEAT_TIMEOUT)로 마킹되지
 *           않고 재구동됨(옛 fail-only 회귀 가드).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const MANUAL_TRIGGER_TYPE = 'manual_trigger';
const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'] as const;

interface CanvasNode {
  id: string;
  type: string;
  category: string;
  label: string;
  positionX: number;
  positionY: number;
  config?: Record<string, unknown>;
}
interface CanvasEdge {
  sourceNodeId: string;
  sourcePort?: string;
  targetNodeId: string;
  targetPort?: string;
}

describe('Crash/restart RUNNING 세그먼트 제어된 re-drive (e2e, PR3 §7.5 case B)', () => {
  let db: Client;
  let ownerToken: string;
  let workspaceId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('redrive'), db);
    ownerToken = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('REDRIVE'),
    );
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  const authHeader = () => ({ Authorization: `Bearer ${ownerToken}` });

  async function createWorkflow(): Promise<string> {
    const res = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('redrive-wf') });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }

  async function saveCanvas(
    id: string,
    nodes: CanvasNode[],
    edges: CanvasEdge[],
  ): Promise<void> {
    const res = await request(BASE_URL)
      .post(`/api/workflows/${id}/save`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ nodes, edges });
    expect(res.status).toBe(200);
  }

  async function poll(
    executionId: string,
    predicate: (status: string) => boolean,
    timeoutMs = 20_000,
    intervalMs = 200,
  ): Promise<string> {
    const start = Date.now();
    let last = '';
    while (Date.now() - start < timeoutMs) {
      const res = await request(BASE_URL)
        .get(`/api/executions/${executionId}`)
        .set(authHeader())
        .set('X-Workspace-Id', workspaceId);
      if (res.status === 200) {
        last = (res.body.data as { status: string }).status;
        if (predicate(last)) return last;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(
      `poll timed out at status=${last} (execution=${executionId})`,
    );
  }

  /** EIA submit_message — 멀티턴 AI 의 한 턴을 cold rehydration 으로 구동한다. */
  async function submitMessage(
    executionId: string,
    nodeId: string,
    message: string,
  ): Promise<void> {
    const res = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({ command: 'submit_message', nodeId, message });
    expect(res.status).toBe(202);
  }

  /** durable thread 에 그 사용자 메시지가 나타날 때까지(= 턴 처리 완료) 기다린다. */
  async function waitForUserTurn(
    executionId: string,
    expectedUserText: string,
    timeoutMs = 20_000,
  ): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const row = await db.query(
        `SELECT conversation_thread FROM execution WHERE id = $1`,
        [executionId],
      );
      const turns =
        (
          row.rows[0]?.conversation_thread as {
            turns?: Array<{ source: string; text: string }>;
          } | null
        )?.turns ?? [];
      if (
        turns.some((t) => t.source === 'ai_user' && t.text === expectedUserText)
      ) {
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(
      `waitForUserTurn timed out — "${expectedUserText}" (execution=${executionId})`,
    );
  }

  async function nodeExecRowCount(
    executionId: string,
    nodeId: string,
  ): Promise<number> {
    const r = await db.query(
      `SELECT COUNT(*)::int AS c FROM node_execution
         WHERE execution_id = $1 AND node_id = $2`,
      [executionId, nodeId],
    );
    return (r.rows[0]?.c as number) ?? 0;
  }

  it('stale RUNNING(codeA 완료 후 codeB 직전 크래시)을 re-claim → 재구동해 무손실 completed 하고 완료 노드는 재실행하지 않는다', async () => {
    // 1. trigger → codeA → codeB (둘 다 non-blocking code 노드, 항상 완료).
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const codeA: CanvasNode = {
      id: randomUUID(),
      type: 'code',
      category: 'data',
      label: 'Prefix',
      positionX: 240,
      positionY: 0,
      config: {
        language: 'javascript',
        code: 'return { stage: "A" };',
        timeout: 5,
      },
    };
    const code: CanvasNode = {
      id: randomUUID(),
      type: 'code',
      category: 'data',
      label: 'Frontier',
      positionX: 480,
      positionY: 0,
      config: {
        language: 'javascript',
        code: 'return { redriven: true };',
        timeout: 5,
      },
    };
    await saveCanvas(
      workflowId,
      [trigger, codeA, code],
      [
        // manual_trigger 는 'out', code 노드는 성공 시 'success' 포트로 출력한다.
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: codeA.id,
          targetPort: 'in',
        },
        {
          sourceNodeId: codeA.id,
          sourcePort: 'success',
          targetNodeId: code.id,
          targetPort: 'in',
        },
      ],
    );

    // 2. 정상 실행 → trigger·codeA·codeB 전부 completed. 이로써 실제 완료 row +
    //    execution_node_log 가 생긴다 (code 노드는 park 없이 즉시 완료).
    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;

    const doneStatus = await poll(executionId, (s) =>
      TERMINAL_STATUSES.includes(s as never),
    );
    expect(doneStatus).toBe('completed');

    // 완료 prefix row 수 스냅샷(재실행 검증 기준선).
    const triggerCountBefore = await nodeExecRowCount(executionId, trigger.id);
    const codeACountBefore = await nodeExecRowCount(executionId, codeA.id);
    expect(codeACountBefore).toBeGreaterThanOrEqual(1);
    // 전제 확인 — 원 실행에서 frontier(codeB)가 실제로 실행됐다.
    expect(await nodeExecRowCount(executionId, code.id)).toBeGreaterThanOrEqual(
      1,
    );

    // 3. 크래시 합성 — "codeA 완료 후 codeB dispatch 직전 워커 사망" 상태로 되감는다:
    //    frontier(codeB) 실행 흔적 삭제 + Execution 을 stale RUNNING 으로.
    await db.query(
      `DELETE FROM node_execution WHERE execution_id = $1 AND node_id = $2`,
      [executionId, code.id],
    );
    await db.query(
      `DELETE FROM execution_node_log WHERE execution_id = $1 AND node_id = $2`,
      [executionId, code.id],
    );
    await db.query(
      `UPDATE execution
         SET status = 'running',
             finished_at = NULL,
             output_data = NULL,
             started_at = NOW() - INTERVAL '31 minutes'
       WHERE id = $1`,
      [executionId],
    );

    // rewind 가 커밋됐는지 확인(recover 가 running 대상을 봐야 함).
    const afterRewind = await db.query(
      `SELECT status FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(afterRewind.rows[0]?.status).toBe('running');

    // 4. 부팅 recovery on-demand 트리거(§NODE_ENV=test 게이팅). recoverStuckExecutions
    //    가 stale RUNNING 을 started_at 원자 re-claim 후 §7.5 case B 로 재구동한다.
    const recoverRes = await request(BASE_URL)
      .post(`/api/executions/_test/recover-stuck-executions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(recoverRes.status).toBe(202);

    // 5. 재구동으로 frontier(codeB)가 실행돼 **새** completed row 가 생기는 것을
    //    직접 폴링한다. Execution status='completed' 는 원 실행·재구동 양쪽에서
    //    나타나 모호하므로(재구동은 fire-and-forget) 판정 신호로 쓰지 않는다 —
    //    codeB 는 step 3 에서 삭제됐으니 완료 row 의 출현이 곧 재구동의 무손실
    //    dispatch 증거다.
    let codeRow: { status?: string; output_data?: unknown } | undefined;
    const redriveStart = Date.now();
    while (Date.now() - redriveStart < 20_000) {
      const r = await db.query(
        `SELECT status, output_data FROM node_execution
           WHERE execution_id = $1 AND node_id = $2
           ORDER BY started_at DESC LIMIT 1`,
        [executionId, code.id],
      );
      if (r.rows[0]?.status === 'completed') {
        codeRow = r.rows[0] as { status?: string; output_data?: unknown };
        break;
      }
      await new Promise((res) => setTimeout(res, 200));
    }
    // 6. frontier(codeB)가 재구동에서 실행돼 completed + 제출/출력 무손실.
    expect(codeRow?.status).toBe('completed');
    expect(JSON.stringify(codeRow?.output_data ?? {})).toContain('redriven');

    // 재구동 종결 후 Execution 도 completed 로 마감.
    const finalStatus = await poll(executionId, (s) =>
      TERMINAL_STATUSES.includes(s as never),
    );
    expect(finalStatus).toBe('completed');

    // 7. §7.2c/§7.3 exactly-once — 완료 노드(trigger·codeA)는 재실행되지 않았다
    //    (row 수 불변).
    expect(await nodeExecRowCount(executionId, trigger.id)).toBe(
      triggerCountBefore,
    );
    expect(await nodeExecRowCount(executionId, codeA.id)).toBe(
      codeACountBefore,
    );

    // 8. 옛 fail-only 회귀 가드 — re-claim 대상이 FAILED 로 마킹되지 않았다.
    const execRow = await db.query(
      `SELECT status, error FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(execRow.rows[0]?.status).toBe('completed');
    expect(JSON.stringify(execRow.rows[0]?.error ?? {})).not.toContain(
      'WORKER_HEARTBEAT_TIMEOUT',
    );
  }, 90_000);

  /** 4196DR · K9RZQV — 크래시를 만드는 재개 턴(2턴)의 사용자 메시지. 응답을 5초 늦춘다. */
  const CRASH_TURN_TEXT = '__e2e_delay_ms:5000 turn-two-crash';

  type AiCrashRow = {
    id: string;
    status: string;
    error: { message?: string } | null;
    output_data: Record<string, unknown> | null;
    finished_at: Date | null;
  };

  /** 4196DR — 실행 · AI 노드 행 · thread 를 한 번에 읽는다. */
  async function readAiCrashState(executionId: string, aiNodeId: string) {
    const exec = await db.query(
      `SELECT status, error, finished_at, conversation_thread
         FROM execution WHERE id = $1`,
      [executionId],
    );
    const rows = await db.query(
      `SELECT id, status, error, output_data, finished_at
         FROM node_execution
        WHERE execution_id = $1 AND node_id = $2
        ORDER BY started_at ASC`,
      [executionId, aiNodeId],
    );
    return { exec: exec.rows[0], aiRows: rows.rows };
  }

  /**
   * 4196DR · K9RZQV — 멀티턴 AI 노드가 재개 턴(2턴)의 LLM 호출 도중 크래시한 상태를
   * 만든다. 1턴은 정상으로 마치고, 2턴 LLM 응답을 늦춰 그 사이 행이 `running` + 재개
   * 스냅샷이 되는 순간을 DB 에서 잡은 뒤, 턴이 끝나 다시 park 하면 그 순간으로 되감는다.
   * `nested` 면 상위 워크플로의 Workflow(sync) 노드가 부른 하위 워크플로 안의 AI 노드다.
   * `checkpointSchemaVersion` 을 주면 되감을 때 스냅샷의 `_resumeCheckpoint` 버전을 바꾼다.
   */
  async function setupCrashedAiTurn(opts: {
    nested: boolean;
    checkpointSchemaVersion?: number;
  }) {
    const llmCreateRes = await request(BASE_URL)
      .post('/api/model-configs')
      .set(authHeader())
      .set('X-Workspace-Id', workspaceId)
      .send({
        kind: 'chat',
        provider: 'openai',
        name: uniqueName('redrive-ai-llm'),
        apiKey: 'stub-not-used',
        defaultModel: 'stub-model',
        defaultParams: {},
        isDefault: false,
      });
    expect(llmCreateRes.status).toBe(201);
    const llmConfigId = (llmCreateRes.body.data as { id: string }).id;

    // trigger → ai_agent(multi_turn). 중첩이면 이것이 하위 워크플로다.
    const aiWorkflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const aiNode: CanvasNode = {
      id: randomUUID(),
      type: 'ai_agent',
      category: 'ai',
      label: 'Conversation',
      positionX: 240,
      positionY: 0,
      config: {
        mode: 'multi_turn',
        llmConfigId,
        systemPrompt: 'You are a helpful assistant.',
        maxTurns: 10,
      },
    };
    await saveCanvas(
      aiWorkflowId,
      [trigger, aiNode],
      [
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: aiNode.id,
          targetPort: 'in',
        },
      ],
    );

    let runWorkflowId = aiWorkflowId;
    let invokerNodeId: string | undefined;
    if (opts.nested) {
      runWorkflowId = await createWorkflow();
      const parentTrigger: CanvasNode = {
        id: randomUUID(),
        type: MANUAL_TRIGGER_TYPE,
        category: 'trigger',
        label: 'Parent Start',
        positionX: 0,
        positionY: 0,
      };
      const invoker: CanvasNode = {
        id: randomUUID(),
        type: 'workflow',
        category: 'flow',
        label: 'Call Sub',
        positionX: 240,
        positionY: 0,
        config: { workflowId: aiWorkflowId, mode: 'sync' },
      };
      invokerNodeId = invoker.id;
      await saveCanvas(
        runWorkflowId,
        [parentTrigger, invoker],
        [
          {
            sourceNodeId: parentTrigger.id,
            sourcePort: 'out',
            targetNodeId: invoker.id,
            targetPort: 'in',
          },
        ],
      );
    }

    // 실행 → 첫 사용자 메시지 대기로 park.
    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${runWorkflowId}/execute`)
      .set(authHeader())
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;
    const waitPark = async () =>
      expect(
        await poll(
          executionId,
          (s) =>
            s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
          20_000,
        ),
      ).toBe('waiting_for_input');
    await waitPark();

    // 1턴은 정상으로 마친다(대화 기록이 있는 상태에서 크래시를 만든다).
    await submitMessage(executionId, aiNode.id, 'turn-one');
    await waitForUserTurn(executionId, 'turn-one');
    await waitPark();
    const triggerCountBefore = await nodeExecRowCount(executionId, trigger.id);

    // 2턴 — LLM 응답을 늦춰 두고 그 사이 행이 `running` + 재개 스냅샷이 되는 순간을
    // DB 에서 잡는다. 이 값이 크래시 시점의 영속 상태다.
    await submitMessage(executionId, aiNode.id, CRASH_TURN_TEXT);
    let crashRow:
      | {
          id: string;
          output_data: Record<string, unknown>;
          parent_node_execution_id: string | null;
        }
      | undefined;
    let crashThread: unknown;
    const captureStart = Date.now();
    while (Date.now() - captureStart < 10_000) {
      const r = await db.query(
        `SELECT ne.id, ne.output_data, ne.parent_node_execution_id,
                e.conversation_thread
           FROM node_execution ne JOIN execution e ON e.id = ne.execution_id
          WHERE ne.execution_id = $1 AND ne.node_id = $2
            AND ne.status = 'running'
            AND ne.output_data->>'status' = 'resumed'
          ORDER BY ne.started_at DESC LIMIT 1`,
        [executionId, aiNode.id],
      );
      if (r.rows[0]) {
        crashRow = {
          id: r.rows[0].id as string,
          output_data: r.rows[0].output_data as Record<string, unknown>,
          parent_node_execution_id: r.rows[0].parent_node_execution_id as
            string | null,
        };
        crashThread = r.rows[0].conversation_thread;
        break;
      }
      await new Promise((res) => setTimeout(res, 50));
    }
    expect(crashRow).toBeDefined();
    expect(
      (crashRow!.output_data.meta as Record<string, unknown> | undefined)
        ?.interactionType,
    ).toBe('ai_conversation');
    expect(crashRow!.output_data._resumeCheckpoint).toBeDefined();

    // 지연된 턴이 끝나 다시 park 할 때까지 기다린다(실제 워커가 일을 마친 뒤에
    // 크래시 상태로 되감아야 재구동만 관측된다).
    await waitForUserTurn(executionId, CRASH_TURN_TEXT);
    await waitPark();
    const aiRowCountBefore = await nodeExecRowCount(executionId, aiNode.id);

    // 크래시 합성 — 2턴 LLM 호출 도중 서버가 죽은 상태로 되감는다. AI 노드 행은 잡아
    // 둔 재개 스냅샷 + `running`, 실행은 30분 넘게 멈춘 `running`, thread 는 크래시
    // 시점 값이다. 중첩 호출 노드 행은 park 중에도 `running` 이라 그대로 둔다.
    const crashOutput = { ...crashRow!.output_data };
    if (opts.checkpointSchemaVersion !== undefined) {
      crashOutput._resumeCheckpoint = {
        ...(crashOutput._resumeCheckpoint as Record<string, unknown>),
        schemaVersion: opts.checkpointSchemaVersion,
      };
    }
    await db.query(
      `UPDATE node_execution
          SET status = 'running', output_data = $2::jsonb,
              finished_at = NULL, error = NULL
        WHERE id = $1`,
      [crashRow!.id, JSON.stringify(crashOutput)],
    );
    await db.query(
      `UPDATE execution
          SET status = 'running', finished_at = NULL, output_data = NULL,
              conversation_thread = $2::jsonb,
              started_at = NOW() - INTERVAL '31 minutes'
        WHERE id = $1`,
      [executionId, JSON.stringify(crashThread ?? null)],
    );

    // 부팅 복구를 on-demand 로 돌린다.
    const recoverRes = await request(BASE_URL)
      .post(`/api/executions/_test/recover-stuck-executions`)
      .set(authHeader())
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(recoverRes.status).toBe(202);

    // 재구동은 fire-and-forget 이라 상태가 바뀔 때까지 본다. 재생 턴도 같은 지연을 다시
    // 거치므로 넉넉히 기다린다.
    const settled = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
      30_000,
    );
    expect(settled).toBe('waiting_for_input');

    const state = await readAiCrashState(executionId, aiNode.id);
    expect(state.exec?.status).toBe('waiting_for_input');
    expect(state.exec?.finished_at).toBeNull();
    // 완료 노드(trigger)는 다시 실행하지 않는다.
    expect(await nodeExecRowCount(executionId, trigger.id)).toBe(
      triggerCountBefore,
    );

    // 크래시 때의 행은 `failed` 로 마감되고 다시 실행은 새 행이다.
    const aiRows = state.aiRows as AiCrashRow[];
    expect(aiRows).toHaveLength(aiRowCountBefore + 1);
    const oldRow = aiRows.find((r) => r.id === crashRow!.id);
    expect(oldRow?.status).toBe('failed');
    expect(oldRow?.error?.message).toContain('crash re-drive');
    expect(oldRow?.finished_at).not.toBeNull();
    // 재개 스냅샷이 노드의 최종 출력으로 남지 않는다. 끝나지 않은 행은 새 행 하나이고
    // 그 출력은 대기 출력이다(CLE-EXEC-STATE 「AI 대화 재개 턴」).
    const openRows = aiRows.filter(
      (r) => !['completed', 'failed', 'cancelled'].includes(r.status),
    );
    expect(openRows).toHaveLength(1);
    expect(openRows[0].id).not.toBe(crashRow!.id);
    expect(openRows[0].status).toBe('waiting_for_input');
    expect(openRows[0].output_data?.status).toBe('waiting_for_input');

    const userTurns = (
      (
        state.exec?.conversation_thread as {
          turns?: Array<{ source: string; text: string }>;
        } | null
      )?.turns ?? []
    ).filter((t) => t.source === 'ai_user');

    return {
      executionId,
      aiNode,
      invokerNodeId,
      crashRow: crashRow!,
      newRow: openRows[0],
      userTurns,
    };
  }

  /** 새 행 대기 출력의 대화 messages. */
  function outputMessages(
    row: AiCrashRow,
  ): Array<{ role: string; content: unknown }> {
    const output = row.output_data?.output as
      | { result?: { messages?: Array<{ role: string; content: unknown }> } }
      | undefined;
    return output?.result?.messages ?? [];
  }

  /** 다시 들어간 대기가 진짜 대기다. 새 메시지를 받아 한 턴을 돌고 다시 park 한다. */
  async function expectNextTurnWorks(executionId: string, aiNodeId: string) {
    await submitMessage(executionId, aiNodeId, 'turn-after-recovery');
    await waitForUserTurn(executionId, 'turn-after-recovery');
    expect(
      await poll(
        executionId,
        (s) =>
          s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
      ),
    ).toBe('waiting_for_input');
  }

  it('AI 재개 턴 LLM 호출 중 크래시를 부팅 재구동이 거두면 처리 중이던 턴을 새 행으로 다시 돌린다 (CLE-T-4196DR · CLE-T-K9RZQV)', async () => {
    const r = await setupCrashedAiTurn({ nested: false });

    // 새 행이 처리 중이던 메시지로 그 턴을 다시 돌았다. 1턴 이력을 이어 받았고 사용자
    // 메시지는 한 번만 들어 있다.
    const messages = outputMessages(r.newRow);
    const userContents = messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
    expect(userContents).toEqual(['turn-one', CRASH_TURN_TEXT]);
    expect(String(messages[messages.length - 1]?.content)).toContain(
      'turn-two-crash',
    );
    expect(messages[messages.length - 1]?.role).toBe('assistant');
    // 대화 기록(thread)에도 그 턴이 한 번만 남는다.
    expect(r.userTurns.map((t) => t.text)).toEqual([
      'turn-one',
      CRASH_TURN_TEXT,
    ]);

    await expectNextTurnWorks(r.executionId, r.aiNode.id);
  }, 150_000);

  it('스냅샷의 _resumeCheckpoint 가 미래 버전이면 실패로 끝내지 않고 그 노드를 처음부터 다시 실행한다 (CLE-T-K9RZQV)', async () => {
    const r = await setupCrashedAiTurn({
      nested: false,
      checkpointSchemaVersion: 999,
    });

    // 처음부터 다시 실행한 새 행은 첫 메시지를 기다린다. 처리 중이던 턴은 돌지 않는다.
    expect(JSON.stringify(r.newRow.output_data)).not.toContain(
      'turn-two-crash',
    );
    // rehydrate 가 대화 기록(thread)을 되살린다.
    expect(r.userTurns.map((t) => t.text)).toContain('turn-one');

    await expectNextTurnWorks(r.executionId, r.aiNode.id);
  }, 150_000);

  it('하위 워크플로 안의 AI 노드도 처리 중이던 턴을 같은 호출 노드 행 아래 새 행으로 다시 돌린다 (CLE-T-K9RZQV)', async () => {
    const r = await setupCrashedAiTurn({ nested: true });

    // 새 행은 옛 행과 같은 부모(호출 노드 행) 아래에 있고, 호출 노드 행은 park 중과
    // 같이 `running` 으로 남는다.
    expect(r.crashRow.parent_node_execution_id).not.toBeNull();
    const newRowParent = await db.query(
      `SELECT parent_node_execution_id FROM node_execution WHERE id = $1`,
      [r.newRow.id],
    );
    expect(newRowParent.rows[0]?.parent_node_execution_id).toBe(
      r.crashRow.parent_node_execution_id,
    );
    const invokerRow = await db.query(
      `SELECT node_id, status FROM node_execution WHERE id = $1`,
      [r.crashRow.parent_node_execution_id],
    );
    expect(invokerRow.rows[0]?.node_id).toBe(r.invokerNodeId);
    expect(invokerRow.rows[0]?.status).toBe('running');

    const messages = outputMessages(r.newRow);
    expect(
      messages.filter((m) => m.role === 'user').map((m) => m.content),
    ).toEqual(['turn-one', CRASH_TURN_TEXT]);
    expect(messages[messages.length - 1]?.role).toBe('assistant');
    expect(r.userTurns.map((t) => t.text)).toEqual([
      'turn-one',
      CRASH_TURN_TEXT,
    ]);

    // 중첩 호출 체인이 남아 있어 다음 턴도 하위 워크플로 안에서 이어진다.
    const stack = await db.query(
      `SELECT resume_call_stack FROM execution WHERE id = $1`,
      [r.executionId],
    );
    expect(
      (
        stack.rows[0]?.resume_call_stack as {
          frames?: Array<{ invokerNodeId: string }>;
        } | null
      )?.frames?.[0]?.invokerNodeId,
    ).toBe(r.invokerNodeId);

    await expectNextTurnWorks(r.executionId, r.aiNode.id);
  }, 150_000);

  /** CLE-T-CCEQEC — 크래시가 남긴 모양의 노드 실행 행을 직접 넣는다. */
  async function insertNodeRow(row: {
    executionId: string;
    nodeId: string;
    status: string;
    startedAgo: string;
    parentId?: string | null;
    inputData?: Record<string, unknown>;
  }): Promise<string> {
    const id = randomUUID();
    await db.query(
      `INSERT INTO node_execution
         (id, execution_id, node_id, status, started_at, input_data, parent_node_execution_id)
       VALUES ($1, $2, $3, $4, NOW() - $5::interval, $6::jsonb, $7)`,
      [
        id,
        row.executionId,
        row.nodeId,
        row.status,
        row.startedAgo,
        JSON.stringify(row.inputData ?? {}),
        row.parentId ?? null,
      ],
    );
    return id;
  }

  /**
   * CLE-T-EC9VFJ — `completed` 행 `length` 개를 부모 체인으로 잇는다. 첫 행의 부모는
   * `topParentId`(없으면 최상위 행)이고 마지막 행의 id 를 돌려준다.
   */
  async function insertChain(row: {
    executionId: string;
    nodeId: string;
    topParentId: string | null;
    length: number;
  }): Promise<string> {
    let parentId = row.topParentId;
    for (let i = 0; i < row.length; i += 1) {
      parentId = await insertNodeRow({
        executionId: row.executionId,
        nodeId: row.nodeId,
        status: 'completed',
        startedAgo: '40 minutes',
        parentId,
      });
    }
    if (parentId === null) throw new Error('insertChain: length must be > 0');
    return parentId;
  }

  it('종결된 실행 아래 30분 넘게 running 으로 남은 노드 실행 행을 부팅 스캔이 failed 로 닫고, 살아 있을 수 있는 행은 그대로 둔다 (CLE-T-CCEQEC · CLE-T-EC9VFJ)', async () => {
    // 1. trigger → Background(main → codeMain, background → codeBody). 실제 Background
    //    노드 행을 부모 체인의 조상으로 쓰려고 한 번씩 정상 실행한다.
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const bg: CanvasNode = {
      id: randomUUID(),
      type: 'background',
      category: 'logic',
      label: 'Bg',
      positionX: 240,
      positionY: 0,
    };
    const codeMain: CanvasNode = {
      id: randomUUID(),
      type: 'code',
      category: 'data',
      label: 'Main',
      positionX: 480,
      positionY: 0,
      config: { language: 'javascript', code: 'return { m: 1 };', timeout: 5 },
    };
    const codeBody: CanvasNode = {
      id: randomUUID(),
      type: 'code',
      category: 'data',
      label: 'Body',
      positionX: 480,
      positionY: 160,
      config: { language: 'javascript', code: 'return { b: 1 };', timeout: 5 },
    };
    await saveCanvas(
      workflowId,
      [trigger, bg, codeMain, codeBody],
      [
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: bg.id,
          targetPort: 'in',
        },
        {
          sourceNodeId: bg.id,
          sourcePort: 'main',
          targetNodeId: codeMain.id,
          targetPort: 'in',
        },
        {
          sourceNodeId: bg.id,
          sourcePort: 'background',
          targetNodeId: codeBody.id,
          targetPort: 'in',
        },
      ],
    );

    async function runToEnd(): Promise<string> {
      const res = await request(BASE_URL)
        .post(`/api/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-Workspace-Id', workspaceId)
        .send({});
      expect(res.status).toBe(202);
      const id = (res.body.data as { executionId: string }).executionId;
      expect(
        await poll(id, (s) => TERMINAL_STATUSES.includes(s as never)),
      ).toBe('completed');
      // Background 본문은 실행이 끝난 뒤에도 돈다. 본문 행이 끝날 때까지 기다려 아래
      // 합성과 섞이지 않게 한다.
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const r = await db.query(
          `SELECT status FROM node_execution WHERE execution_id = $1 AND node_id = $2`,
          [id, codeBody.id],
        );
        if (r.rows[0]?.status === 'completed') return id;
        await new Promise((res2) => setTimeout(res2, 200));
      }
      throw new Error(`background body did not complete (execution=${id})`);
    }

    const failedExecId = await runToEnd();
    const cancelledExecId = await runToEnd();
    const waitingExecId = await runToEnd();

    const bgRow = await db.query(
      `SELECT id FROM node_execution WHERE execution_id = $1 AND node_id = $2`,
      [failedExecId, bg.id],
    );
    const bgRowId = bgRow.rows[0]?.id as string;
    expect(bgRowId).toBeDefined();

    // 2. 크래시가 남긴 상태를 합성한다.
    //    실행 상태: retry_last_turn 출처는 failed, 취소 출처는 cancelled. 비교군 하나는
    //    입력 대기(종결 아님)로 둔다.
    await db.query(`UPDATE execution SET status = 'failed' WHERE id = $1`, [
      failedExecId,
    ]);
    await db.query(`UPDATE execution SET status = 'cancelled' WHERE id = $1`, [
      cancelledExecId,
    ]);
    await db.query(
      `UPDATE execution SET status = 'waiting_for_input', finished_at = NULL WHERE id = $1`,
      [waitingExecId],
    );

    // 닫혀야 하는 행
    // 출처 1 · 2: retry_last_turn 2차 claim 이 _retryState 를 지운 뒤 버려졌거나
    // try 진입 전에 죽은 새 행.
    const retryClaimedRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
    });
    // 재진입 작업을 잃어 _retryState 가 남은 새 행. 입력 내용과 관계없이 닫힌다.
    const retryUnclaimedRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
      inputData: { _retryState: { turnCount: 1 } },
    });
    // 출처 3: 실행이 cancelled 로 커밋된 뒤 markNodeCancelled 전에 죽은 행.
    const cancelWindowRow = await insertNodeRow({
      executionId: cancelledExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
    });
    // Background 가 아닌 부모(서브 워크플로우 · 컨테이너 자리) 아래 행도 닫힌다.
    const plainParent = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'completed',
      startedAgo: '40 minutes',
    });
    const plainChildRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: plainParent,
    });
    // CLE-T-EC9VFJ: 조상이 깊이 한도와 같은 `ORPHAN_NODE_PARENT_CHAIN_MAX_DEPTH` 개이고 맨 위가 최상위 행이면 닫힌다.
    // 한도 경계에서 최상위 도달을 확인할 수 있다.
    const deepRootedRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: await insertChain({
        executionId: failedExecId,
        nodeId: codeMain.id,
        topParentId: null,
        length: ORPHAN_NODE_PARENT_CHAIN_MAX_DEPTH,
      }),
    });

    // 그대로 둬야 하는 행
    // 30분이 안 된 행: 재시도 재진입 턴 · 취소 커밋 직후의 창.
    const freshRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '5 minutes',
    });
    // Background 본문 행: 부모가 Background 노드 행이다.
    const bodyRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeBody.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: bgRowId,
    });
    // 본문 안 컨테이너 · 서브 워크플로우 아래 행: Background 가 두 단계 위에 있다.
    const bodyMid = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeBody.id,
      status: 'completed',
      startedAgo: '40 minutes',
      parentId: bgRowId,
    });
    const nestedBodyRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeBody.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: bodyMid,
    });
    // CLE-T-EC9VFJ: Background 가 깊이 한도 바깥(65번째 조상)에 있는 본문 행. 한도 안에서
    // 최상위 행에 닿지 못한 후보는 Background 여부를 확인할 수 없으므로 닫지 않는다.
    const beyondDepthBodyRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeBody.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: await insertChain({
        executionId: failedExecId,
        nodeId: codeBody.id,
        topParentId: bgRowId,
        length: ORPHAN_NODE_PARENT_CHAIN_MAX_DEPTH,
      }),
    });
    // CLE-T-EC9VFJ: 조상이 한도보다 1개 많고(65) 맨 위가 최상위 행이며 Background 는 없다.
    // 한도 안에서 최상위에 닿지 못하므로 닫지 않는다. Background 제외와 따로 확인한다.
    const beyondDepthRootedRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: await insertChain({
        executionId: failedExecId,
        nodeId: codeMain.id,
        topParentId: null,
        length: ORPHAN_NODE_PARENT_CHAIN_MAX_DEPTH + 1,
      }),
    });
    // CLE-T-EC9VFJ: 부모 체인이 순환하는 후보는 최상위 행에 닿지 못하므로 닫지 않는다.
    // 부모 FK 때문에 두 행을 만든 뒤 UPDATE 로 서로를 가리키게 한다.
    const cycleTop = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'completed',
      startedAgo: '40 minutes',
    });
    const cycleRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
      parentId: cycleTop,
    });
    await db.query(
      `UPDATE node_execution SET parent_node_execution_id = $1 WHERE id = $2`,
      [cycleRow, cycleTop],
    );
    // running 이 아닌 행.
    const waitingNodeRow = await insertNodeRow({
      executionId: failedExecId,
      nodeId: codeMain.id,
      status: 'waiting_for_input',
      startedAgo: '31 minutes',
    });
    // 종결되지 않은 실행 아래 행.
    const liveExecRow = await insertNodeRow({
      executionId: waitingExecId,
      nodeId: codeMain.id,
      status: 'running',
      startedAgo: '31 minutes',
    });

    // 3. 부팅 스캔(on-demand, NODE_ENV=test 게이팅). 엔드포인트가 스캔을 기다린 뒤 답한다.
    const recoverRes = await request(BASE_URL)
      .post(`/api/executions/_test/recover-stuck-executions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(recoverRes.status).toBe(202);

    const rows = await db.query(
      `SELECT id, status, error, finished_at FROM node_execution WHERE id = ANY($1::uuid[])`,
      [
        [
          retryClaimedRow,
          retryUnclaimedRow,
          cancelWindowRow,
          plainChildRow,
          deepRootedRow,
          freshRow,
          bodyRow,
          nestedBodyRow,
          beyondDepthBodyRow,
          beyondDepthRootedRow,
          cycleRow,
          waitingNodeRow,
          liveExecRow,
        ],
      ],
    );
    const byId = new Map(
      (
        rows.rows as Array<{
          id: string;
          status: string;
          error: { message?: string } | null;
          finished_at: Date | null;
        }>
      ).map((r) => [r.id, r]),
    );

    for (const closedId of [
      retryClaimedRow,
      retryUnclaimedRow,
      cancelWindowRow,
      plainChildRow,
      deepRootedRow,
    ]) {
      const r = byId.get(closedId);
      expect(r?.status).toBe('failed');
      expect(r?.error?.message).toContain('boot recovery scan');
      expect(r?.finished_at).not.toBeNull();
    }
    expect(byId.get(freshRow)?.status).toBe('running');
    expect(byId.get(bodyRow)?.status).toBe('running');
    expect(byId.get(nestedBodyRow)?.status).toBe('running');
    expect(byId.get(beyondDepthBodyRow)?.status).toBe('running');
    expect(byId.get(beyondDepthRootedRow)?.status).toBe('running');
    expect(byId.get(cycleRow)?.status).toBe('running');
    expect(byId.get(waitingNodeRow)?.status).toBe('waiting_for_input');
    expect(byId.get(liveExecRow)?.status).toBe('running');

    // 실행 상태는 바꾸지 않는다.
    const execs = await db.query(
      `SELECT id, status FROM execution WHERE id = ANY($1::uuid[])`,
      [[failedExecId, cancelledExecId, waitingExecId]],
    );
    const execStatus = new Map(
      (execs.rows as Array<{ id: string; status: string }>).map((r) => [
        r.id,
        r.status,
      ]),
    );
    expect(execStatus.get(failedExecId)).toBe('failed');
    expect(execStatus.get(cancelledExecId)).toBe('cancelled');
    expect(execStatus.get(waitingExecId)).toBe('waiting_for_input');

    // 입력 대기로 꾸민 실행은 끝내 둔다. 행이 없는 입력 대기 실행을 남기지 않는다.
    await db.query(`UPDATE execution SET status = 'cancelled' WHERE id = $1`, [
      waitingExecId,
    ]);
  }, 120_000);

  // 재시도 턴은 실행을 failed 로 둔 채 종료 시각 · 에러 · 걸린 시간을 비우고 시작한다. 서버가 멈추면 그 모양이 남는다.
  it('재시도 턴이 도는 중에 서버가 멈춘 실행을 부팅 스캔이 닫고, 턴이 돌고 있을 수 있는 실행은 그대로 둔다', async () => {
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    await saveCanvas(workflowId, [trigger], []);

    async function insertExecution(row: {
      status: string;
      finishedAgo?: string;
      error?: Record<string, unknown>;
    }): Promise<string> {
      const id = randomUUID();
      await db.query(
        `INSERT INTO execution (id, workflow_id, status, started_at, finished_at, error)
         VALUES ($1, $2, $3, NOW() - INTERVAL '2 hours', NOW() - $4::interval, $5::jsonb)`,
        [
          id,
          workflowId,
          row.status,
          row.finishedAgo ?? null,
          row.error ? JSON.stringify(row.error) : null,
        ],
      );
      return id;
    }
    const nodeOf = (executionId: string, status: string, startedAgo: string) =>
      insertNodeRow({ executionId, nodeId: trigger.id, status, startedAgo });

    // 닫혀야 하는 실행: 재시도가 만든 새 행이 31분째 running 이다.
    const interrupted = await insertExecution({ status: 'failed' });
    await nodeOf(interrupted, 'failed', '90 minutes');
    const interruptedRow = await nodeOf(interrupted, 'running', '31 minutes');

    // 다른 인스턴스에서 턴이 돌고 있을 수 있는 실행: 새 행이 5분 됐다.
    const maybeLive = await insertExecution({ status: 'failed' });
    await nodeOf(maybeLive, 'failed', '90 minutes');
    const maybeLiveRow = await nodeOf(maybeLive, 'running', '5 minutes');
    // 정상으로 끝난 실행.
    const originalError = { code: 'LLM_CALL_FAILED', message: 'original' };
    const ended = await insertExecution({
      status: 'failed',
      finishedAgo: '60 minutes',
      error: originalError,
    });
    await nodeOf(ended, 'failed', '90 minutes');
    // 입력을 기다리는 실행. 종료 시각이 없지만 failed 가 아니다.
    const waiting = await insertExecution({ status: 'waiting_for_input' });
    await nodeOf(waiting, 'waiting_for_input', '90 minutes');

    const recoverRes = await request(BASE_URL)
      .post(`/api/executions/_test/recover-stuck-executions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(recoverRes.status).toBe(202);

    const res = await db.query(
      `SELECT id, status, error, finished_at, duration_ms FROM execution WHERE id = ANY($1::uuid[])`,
      [[interrupted, maybeLive, ended, waiting]],
    );
    const byId = new Map(
      (
        res.rows as Array<{
          id: string;
          status: string;
          error: Record<string, unknown> | null;
          finished_at: Date | null;
          duration_ms: number | null;
        }>
      ).map((r) => [r.id, r]),
    );

    const closed = byId.get(interrupted);
    expect(closed).toMatchObject({
      status: 'failed',
      error: {
        code: 'SERVER_INTERRUPTED',
        message: 'Server stopped while the last turn was being retried',
      },
    });
    expect(closed?.finished_at).not.toBeNull();
    // 시작이 2시간 전이다.
    expect(closed?.duration_ms).toBeGreaterThanOrEqual(2 * 60 * 60 * 1000);

    expect(byId.get(maybeLive)).toMatchObject({
      status: 'failed',
      error: null,
      finished_at: null,
      duration_ms: null,
    });
    expect(byId.get(ended)).toMatchObject({
      status: 'failed',
      error: originalError,
    });
    expect(byId.get(waiting)).toMatchObject({
      status: 'waiting_for_input',
      finished_at: null,
      error: null,
    });

    // 앞 단계가 노드 행을 먼저 닫아 닫힌 실행 아래 running 행이 남지 않는다.
    const nodes = await db.query(
      `SELECT id, status FROM node_execution WHERE id = ANY($1::uuid[])`,
      [[interruptedRow, maybeLiveRow]],
    );
    const nodeStatus = new Map(
      (nodes.rows as Array<{ id: string; status: string }>).map((r) => [
        r.id,
        r.status,
      ]),
    );
    expect(nodeStatus.get(interruptedRow)).toBe('failed');
    expect(nodeStatus.get(maybeLiveRow)).toBe('running');

    // 꾸민 실행을 끝내 둔다. 뒤 테스트의 부팅 스캔이 보지 않게 한다.
    await db.query(
      `UPDATE execution SET status = 'cancelled', finished_at = NOW() WHERE id = ANY($1::uuid[])`,
      [[maybeLive, waiting]],
    );
  }, 60_000);
});
