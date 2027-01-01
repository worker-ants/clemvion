import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { interactionToken } from './helpers/interaction-token';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import { ModelConfigDto } from '../src/modules/model-config/dto/responses/model-config-response.dto';

/**
 * e2e: spec/5-system/4-execution-engine.md §4.x(park = 세그먼트 종료) · §7.5
 * (rehydration) — Phase B (PR-B1) park 즉시 해제 + slow-path 일원화 회귀 가드.
 *
 * 핵심 불변식(plan/in-progress/exec-park-durable-resume.md §Phase B):
 *   "park → worker kill → 무손실 재개". PR-B1 에서 form/button 단발 park 는
 *   `runExecution` 코루틴을 즉시 해제하므로(park=세그먼트 종료, bounded 메모리)
 *   **재개에 쓸 in-process resolver/context 가 존재하지 않는다**. 따라서 본 e2e
 *   에서 form 노드 park 후의 재개는 정의상 §7.5 rehydration(cold slow-path) —
 *   durable 영속된 `execution`(status=waiting_for_input) + `node_execution`
 *   (output_data) 행에서 context 를 재구성해 구동된다. 이는 "워커 프로세스가
 *   죽어 메모리가 소실된 뒤 다른 워커가 큐에서 재개" 시나리오와 동형이다 —
 *   in-memory 코루틴이 park 시점에 이미 해제됐으므로 단일 백엔드에서도 cold
 *   rehydration 경로가 그대로 실행된다.
 *
 * 검증: (1) park 시 execution/node_execution 이 durable WAITING 으로 영속,
 *       (2) REST `POST /executions/:id/continue` 재개가 cold rehydration 으로
 *           terminal(completed) 도달, (3) 재개된 form 노드 output 에 제출 데이터가
 *           무손실 반영(node_execution.output_data).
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

describe('Execution park → cold rehydration resume (e2e, PR-B1)', () => {
  let db: Client;
  let ownerToken: string;
  let workspaceId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('parkresume'),
      db,
    );
    ownerToken = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('PARKRESUME'),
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
      .send({ name: uniqueName('parkresume-wf') });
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
    timeoutMs = 15_000,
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

  it('form park 는 durable WAITING 으로 영속되고, cold rehydration 재개가 무손실로 completed 한다', async () => {
    // 1. Manual Trigger → Form(text 필드 1개) 워크플로우.
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const form: CanvasNode = {
      id: randomUUID(),
      type: 'form',
      category: 'presentation',
      label: 'Approval Form',
      positionX: 240,
      positionY: 0,
      config: {
        title: 'Approval',
        fields: [{ name: 'note', type: 'text', label: 'Note' }],
      },
    };
    await saveCanvas(
      workflowId,
      [trigger, form],
      [
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: form.id,
          targetPort: 'in',
        },
      ],
    );

    // 2. 실행 → form 노드에서 park (waiting_for_input).
    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;
    expect(executionId).toBeDefined();

    const parkedStatus = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(parkedStatus).toBe('waiting_for_input');

    // 3. Durable 영속 확인 — park 시 코루틴이 해제됐으므로(bounded 메모리), 재개의
    //    유일한 출처는 아래 DB 행이다 (worker kill 후 cold rehydration 과 동형).
    const execRow = await db.query(
      `SELECT status, finished_at FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(execRow.rows[0]?.status).toBe('waiting_for_input');
    expect(execRow.rows[0]?.finished_at).toBeNull();

    const waitingNode = await db.query(
      `SELECT id, status, output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, form.id],
    );
    expect(waitingNode.rows[0]?.status).toBe('waiting_for_input');

    // 4. 재개 — REST continue. park-release 모델에서 이 재개는 §7.5 rehydration
    //    (cold slow-path)으로만 구동된다 (in-process resolver 부재).
    const continueRes = await request(BASE_URL)
      .post(`/api/executions/${executionId}/continue`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ formData: { note: 'hello-from-e2e' } });
    expect([200, 202]).toContain(continueRes.status);

    // 5. cold rehydration 으로 terminal 도달.
    const finalStatus = await poll(executionId, (s) =>
      TERMINAL_STATUSES.includes(s as never),
    );
    expect(finalStatus).toBe('completed');

    // 6. 무손실 — 재개된 form 노드가 completed + 제출 데이터가 output 에 반영.
    const completedNode = await db.query(
      `SELECT status, output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, form.id],
    );
    expect(completedNode.rows[0]?.status).toBe('completed');
    expect(JSON.stringify(completedNode.rows[0]?.output_data ?? {})).toContain(
      'hello-from-e2e',
    );
  }, 60_000);

  // 실행 엔진 §7.5.1 — 대기 표면 ↔ 명령 매트릭스 (publisher 사전 검증).
  //
  // 회귀 가드: 종전엔 표면 검사가 없어 EIA `end_conversation` 이 form 대기 노드로
  // publish 됐고, resume 처리기는 도착 payload 의 type 이 아니라 노드 표면으로만
  // 선택되므로(`dispatchResumeTurn`) `{type:'ai_end_conversation'}` 이 sentinel
  // 불일치 폴백으로 formData 취급돼 **빈 폼이 제출된 것처럼 execution 이 완료**됐다.
  // 이제 409 STATE_MISMATCH 로 거부되고 execution 은 waiting_for_input 을 유지하며,
  // 뒤이은 정상 submit_form 이 무손실로 재개한다.
  it('form 대기 중 EIA end_conversation → 409 STATE_MISMATCH, execution 은 waiting 유지 후 정상 재개', async () => {
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const form: CanvasNode = {
      id: randomUUID(),
      type: 'form',
      category: 'presentation',
      label: 'Approval Form',
      positionX: 240,
      positionY: 0,
      config: {
        title: 'Approval',
        fields: [{ name: 'note', type: 'text', label: 'Note' }],
      },
    };
    await saveCanvas(
      workflowId,
      [trigger, form],
      [
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: form.id,
          targetPort: 'in',
        },
      ],
    );

    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;

    expect(
      await poll(
        executionId,
        (s) =>
          s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
      ),
    ).toBe('waiting_for_input');

    // form 대기 노드에 AI 대화 종료 명령 — publisher 가 동기 거부해야 한다.
    const rejected = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({ command: 'end_conversation', nodeId: form.id });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('STATE_MISMATCH');
    // 내부 상세(대기 nodeId·표면)는 serverDetail 전용 — client 응답에 미노출.
    expect(JSON.stringify(rejected.body)).not.toContain(form.id);

    // 거부 후에도 execution 은 대기 유지 — 빈 폼 제출로 오처리되지 않았다.
    const stillWaiting = await db.query(
      `SELECT status FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(stillWaiting.rows[0]?.status).toBe('waiting_for_input');
    const nodeStillWaiting = await db.query(
      `SELECT status FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, form.id],
    );
    expect(nodeStillWaiting.rows[0]?.status).toBe('waiting_for_input');

    // 정상 명령(submit_form)은 그대로 통과해 무손실 완료.
    const continueRes = await request(BASE_URL)
      .post(`/api/executions/${executionId}/continue`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ formData: { note: 'after-rejected-end' } });
    expect([200, 202]).toContain(continueRes.status);
    expect(
      await poll(executionId, (s) => TERMINAL_STATUSES.includes(s as never)),
    ).toBe('completed');
    const completedNode = await db.query(
      `SELECT output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, form.id],
    );
    expect(JSON.stringify(completedNode.rows[0]?.output_data ?? {})).toContain(
      'after-rejected-end',
    );
  }, 60_000);

  // 표면 매트릭스의 두 번째 축 — buttons 대기.
  //
  // form 표면은 정적 handler metadata 로 판정되지만, buttons 표면은 **영속된
  // `node_execution.output_data` 의 `meta.interactionType`** 을 실제 Postgres JSONB 에서
  // 되읽어야 판정된다 (publisher 가 JSONB path 로 투영). 따라서 이 축은 mock unit 으로
  // 검증할 수 없다.
  //
  // 회귀 가드: 종전엔 buttons 대기 중 비-`button_click` 명령이 `resolveButtonInteraction`
  // 의 (d) fallback 을 타 **엉뚱한 'continue' 포트로 그래프가 분기**됐다 (form 처럼 데이터가
  // 오염되진 않지만 실행 경로가 조용히 바뀌는 동형 무결성 결함).
  it('buttons 대기 중 EIA end_conversation → 409 STATE_MISMATCH, 엉뚱한 continue 포트 분기 없음', async () => {
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const approveBtnId = 'approve';
    const tmpl: CanvasNode = {
      id: randomUUID(),
      type: 'template',
      category: 'presentation',
      label: 'Approve?',
      positionX: 240,
      positionY: 0,
      config: {
        template: '승인하시겠습니까?',
        buttons: [{ id: approveBtnId, label: '승인', type: 'port' }],
      },
    };
    await saveCanvas(
      workflowId,
      [trigger, tmpl],
      [
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: tmpl.id,
          targetPort: 'in',
        },
      ],
    );

    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;

    expect(
      await poll(
        executionId,
        (s) =>
          s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
      ),
    ).toBe('waiting_for_input');

    // 영속된 표면이 실제로 buttons 인지 확인 (publisher 가 이 값을 JSONB path 로 읽는다).
    const parked = await db.query(
      `SELECT output_data -> 'meta' ->> 'interactionType' AS itype
         FROM node_execution
        WHERE execution_id = $1 AND node_id = $2
        ORDER BY started_at DESC LIMIT 1`,
      [executionId, tmpl.id],
    );
    expect(parked.rows[0]?.itype).toBe('buttons');

    const rejected = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({ command: 'end_conversation', nodeId: tmpl.id });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('STATE_MISMATCH');

    // 거부 후에도 대기 유지 — 'continue' 포트로 조용히 분기하지 않았다.
    const stillWaiting = await db.query(
      `SELECT status FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(stillWaiting.rows[0]?.status).toBe('waiting_for_input');

    // 정상 명령(click_button)은 통과해 선택 포트로 재개된다.
    const accepted = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({
        command: 'click_button',
        nodeId: tmpl.id,
        buttonId: approveBtnId,
      });
    expect(accepted.status).toBe(202);
    expect(
      await poll(executionId, (s) => TERMINAL_STATUSES.includes(s as never)),
    ).toBe('completed');
    const resumed = await db.query(
      `SELECT output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, tmpl.id],
    );
    // 선택된 포트가 'continue' 가 아니라 실제 클릭한 버튼 포트여야 한다.
    expect(JSON.stringify(resumed.rows[0]?.output_data ?? {})).toContain(
      approveBtnId,
    );
  }, 60_000);

  // CLE-EXEC-RECOVERY-REHYDRATE — 동시 재개(2건 병렬 continue)에도 재개 진입 원자 claim 이
  // 이중 실행을 차단한다. form 노드 row 는 정확히 1회만 completed 로 전이하고
  // (running 잔류 없음) Execution 은 completed 로 정합 종료. (단일 인스턴스·
  // concurrency=1 e2e 라 실 DB row-level 레이스는 조건부 UPDATE+affected 로 설계
  // 보장 — 본 테스트는 동시 재개 진입점의 end-to-end 이중 실행 0 을 가드한다.)
  it('동시 재개(2 continue 병렬) → form 노드 1회만 실행·completed, 이중 실행 0', async () => {
    const workflowId = await createWorkflow();
    const trigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Start',
      positionX: 0,
      positionY: 0,
    };
    const form: CanvasNode = {
      id: randomUUID(),
      type: 'form',
      category: 'presentation',
      label: 'Approval Form',
      positionX: 240,
      positionY: 0,
      config: {
        title: 'Approval',
        fields: [{ name: 'note', type: 'text', label: 'Note' }],
      },
    };
    await saveCanvas(
      workflowId,
      [trigger, form],
      [
        {
          sourceNodeId: trigger.id,
          sourcePort: 'out',
          targetNodeId: form.id,
          targetPort: 'in',
        },
      ],
    );

    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;

    const parked = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(parked).toBe('waiting_for_input');

    // 동일 waiting 노드에 2건의 continue 를 병렬 발행 — 각각 continuation job 을
    // enqueue 하거나(둘 다 waiting 관측 시) 한쪽이 publisher 사전검증(§7.5.1)에서
    // INVALID_STATE 로 거부된다. 어느 경우든 turn 은 정확히 1회만 실행돼야 한다.
    const mkContinue = (note: string) =>
      request(BASE_URL)
        .post(`/api/executions/${executionId}/continue`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-Workspace-Id', workspaceId)
        .send({ formData: { note } });
    const [r1, r2] = await Promise.all([mkContinue('a'), mkContinue('b')]);
    // 최소 한쪽은 수락(200/202). 나머지는 수락 또는 사전검증 거부(422 INVALID_STATE).
    const statuses = [r1.status, r2.status];
    expect(statuses.some((s) => s === 200 || s === 202)).toBe(true);
    expect(statuses.every((s) => s === 200 || s === 202 || s === 422)).toBe(
      true,
    );

    const finalStatus = await poll(executionId, (s) =>
      TERMINAL_STATUSES.includes(s as never),
    );
    expect(finalStatus).toBe('completed');

    // 이중 실행 0 — form 노드 row 는 정확히 1개, completed, running 잔류 없음.
    const nodeRows = await db.query(
      `SELECT status FROM node_execution
         WHERE execution_id = $1 AND node_id = $2`,
      [executionId, form.id],
    );
    expect(nodeRows.rows.length).toBe(1);
    expect(nodeRows.rows[0]?.status).toBe('completed');
    expect(nodeRows.rows.every((r) => r.status !== 'running')).toBe(true);
  }, 60_000);

  // exec-park D6 (PR-B2b) — 중첩 sub-workflow(executeInline) 안의 blocking 노드
  // park → cold rehydration 재개 무손실. 핵심 불변식: 중첩 park 시
  // `Execution.resume_call_stack`(V087) 이 호출 체인을 durable 영속하고,
  // 재개는 `driveCallStackResume` 가 frame-by-frame 재진입(executeInline 우회)으로
  // 구동한다. park-release 모델이라 코루틴은 park 즉시 해제됐으므로(bounded 메모리)
  // 이 재개는 정의상 cold slow-path = "worker kill 후 다른 worker 가 큐에서 재개"와
  // 동형이다.
  it('중첩 sub-workflow form park 는 resume_call_stack 으로 durable 영속되고, cold rehydration(driveCallStackResume) 재개가 무손실 completed 한다', async () => {
    // 1. 하위 워크플로: Manual Trigger → Form(note 필드).
    const subWorkflowId = await createWorkflow();
    const subTrigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Sub Start',
      positionX: 0,
      positionY: 0,
    };
    const subForm: CanvasNode = {
      id: randomUUID(),
      type: 'form',
      category: 'presentation',
      label: 'Nested Approval',
      positionX: 240,
      positionY: 0,
      config: {
        title: 'Nested Approval',
        fields: [{ name: 'note', type: 'text', label: 'Note' }],
      },
    };
    await saveCanvas(
      subWorkflowId,
      [subTrigger, subForm],
      [
        {
          sourceNodeId: subTrigger.id,
          sourcePort: 'out',
          targetNodeId: subForm.id,
          targetPort: 'in',
        },
      ],
    );

    // 2. 상위 워크플로: Manual Trigger → Workflow(sync, → subWorkflowId).
    const parentWorkflowId = await createWorkflow();
    const parentTrigger: CanvasNode = {
      id: randomUUID(),
      type: MANUAL_TRIGGER_TYPE,
      category: 'trigger',
      label: 'Parent Start',
      positionX: 0,
      positionY: 0,
    };
    const workflowNode: CanvasNode = {
      id: randomUUID(),
      type: 'workflow',
      category: 'flow',
      label: 'Call Sub',
      positionX: 240,
      positionY: 0,
      config: { workflowId: subWorkflowId, mode: 'sync' },
    };
    await saveCanvas(
      parentWorkflowId,
      [parentTrigger, workflowNode],
      [
        {
          sourceNodeId: parentTrigger.id,
          sourcePort: 'out',
          targetNodeId: workflowNode.id,
          targetPort: 'in',
        },
      ],
    );

    // 3. 상위 실행 → 중첩 form 노드에서 park.
    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${parentWorkflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;
    expect(executionId).toBeDefined();

    const parkedStatus = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(parkedStatus).toBe('waiting_for_input');

    // 4. ★D6 핵심: resume_call_stack 이 호출 체인을 durable 영속했는지 확인.
    //    중첩 깊이>0 이므로 NULL 이 아니어야 하며, frames 에 invoker(Workflow 노드)
    //    id 가 들어있어야 한다. (top-level park 였다면 NULL.)
    const execRow = await db.query(
      `SELECT status, resume_call_stack FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(execRow.rows[0]?.status).toBe('waiting_for_input');
    const callStack = execRow.rows[0]?.resume_call_stack as {
      version: number;
      frames: Array<{ workflowId: string; invokerNodeId: string }>;
    } | null;
    expect(callStack).not.toBeNull();
    expect(callStack?.version).toBe(1);
    expect(callStack?.frames?.length).toBeGreaterThanOrEqual(1);
    expect(callStack?.frames?.[0]?.workflowId).toBe(subWorkflowId);
    expect(callStack?.frames?.[0]?.invokerNodeId).toBe(workflowNode.id);

    // 중첩 waiting node(서브워크플로의 form)는 같은 executionId 타임라인에 있다.
    const waitingNode = await db.query(
      `SELECT status FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, subForm.id],
    );
    expect(waitingNode.rows[0]?.status).toBe('waiting_for_input');

    // 5. 재개 — REST continue. driveCallStackResume 가 frame-by-frame 재진입.
    const continueRes = await request(BASE_URL)
      .post(`/api/executions/${executionId}/continue`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ formData: { note: 'nested-from-e2e' } });
    expect([200, 202]).toContain(continueRes.status);

    // 6. cold rehydration(driveCallStackResume) 으로 terminal 도달.
    const finalStatus = await poll(executionId, (s) =>
      TERMINAL_STATUSES.includes(s as never),
    );
    expect(finalStatus).toBe('completed');

    // 7. 무손실 — 중첩 form 노드가 completed + 제출 데이터 반영.
    const completedNode = await db.query(
      `SELECT status, output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, subForm.id],
    );
    expect(completedNode.rows[0]?.status).toBe('completed');
    expect(JSON.stringify(completedNode.rows[0]?.output_data ?? {})).toContain(
      'nested-from-e2e',
    );

    // 8. 재개 완료 시 resume_call_stack 은 비워진다(top-level COMPLETED).
    const doneRow = await db.query(
      `SELECT resume_call_stack FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(doneRow.rows[0]?.resume_call_stack ?? null).toBeNull();
  }, 90_000);

  // REQ-SUBWF-012 (CLE-NODE-SUBWF-TIMEOUT) — 동기 호출의 시간 한도는 실제로 돈 시간으로 재고 입력을 기다린 시간은
  // 뺀다. 한도는 5초다. 입력을 5초 넘게 기다려도 끊기지 않고, 두 구간(2초 · 4초)은 각각 한도 안이지만 더하면 넘는다.
  it('동기 호출의 시간 한도는 기다린 시간을 빼고 구간마다 더해서 세며, 넘기면 호출 노드의 에러 포트로 나간다', async () => {
    const TIMEOUT_SEC = 5;
    const node = (
      label: string,
      type: string,
      category: string,
      config?: Record<string, unknown>,
    ): CanvasNode => ({
      id: randomUUID(),
      type,
      category,
      label,
      positionX: 0,
      positionY: 0,
      config,
    });
    const form = (label: string) =>
      node(label, 'form', 'presentation', {
        title: label,
        fields: [{ name: 'note', type: 'text', label: 'Note' }],
      });
    /** `ms` 동안 도는 Code 노드. 중단 신호를 보지 않고 끝까지 돈다. */
    const busy = (label: string, ms: number) =>
      node(label, 'code', 'data', {
        language: 'javascript',
        code: `const end = Date.now() + ${ms}; while (Date.now() < end) {} return { ok: true };`,
        timeout: 20,
      });
    const edge = (
      source: CanvasNode,
      sourcePort: string,
      target: CanvasNode,
    ): CanvasEdge => ({
      sourceNodeId: source.id,
      sourcePort,
      targetNodeId: target.id,
      targetPort: 'in',
    });

    // 하위: 시작 → 폼1 → 2초 → 폼2 → 4초 → 꼬리
    const subWorkflowId = await createWorkflow();
    const subTrigger = node('Sub Start', MANUAL_TRIGGER_TYPE, 'trigger');
    const form1 = form('First Form');
    const work1 = busy('Work One', 2_000);
    const form2 = form('Second Form');
    const work2 = busy('Work Two', 4_000);
    const tail = busy('Tail', 0);
    await saveCanvas(
      subWorkflowId,
      [subTrigger, form1, work1, form2, work2, tail],
      [
        edge(subTrigger, 'out', form1),
        edge(form1, 'out', work1),
        edge(work1, 'success', form2),
        edge(form2, 'out', work2),
        edge(work2, 'success', tail),
      ],
    );
    // 상위: 시작 → 호출 ─out→ 성공 쪽, └error→ 에러 쪽
    const parentWorkflowId = await createWorkflow();
    const parentTrigger = node('Parent Start', MANUAL_TRIGGER_TYPE, 'trigger');
    const call = node('Call Sub', 'workflow', 'flow', {
      workflowId: subWorkflowId,
      mode: 'sync',
      timeout: TIMEOUT_SEC,
    });
    const onSuccess = busy('On Success', 0);
    const onError = busy('On Error', 0);
    await saveCanvas(
      parentWorkflowId,
      [parentTrigger, call, onSuccess, onError],
      [
        edge(parentTrigger, 'out', call),
        edge(call, 'out', onSuccess),
        edge(call, 'error', onError),
      ],
    );

    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${parentWorkflowId}/execute`)
      .set(authHeader())
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;

    const rowsOf = async (target: CanvasNode) =>
      (
        await db.query(
          `SELECT status, output_data FROM node_execution
             WHERE execution_id = $1 AND node_id = $2`,
          [executionId, target.id],
        )
      ).rows as Array<{ status: string; output_data: unknown }>;
    /** `target` 에서 기다릴 때까지 기다렸다가 저장된 호출 프레임을 돌려준다. */
    const parkedFrameAt = async (target: CanvasNode) => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const { rows } = await db.query(
          `SELECT e.resume_call_stack FROM execution e
             JOIN node_execution n ON n.execution_id = e.id
             WHERE e.id = $1 AND n.node_id = $2
               AND e.status = 'waiting_for_input'
               AND n.status = 'waiting_for_input'`,
          [executionId, target.id],
        );
        if (rows.length > 0) {
          const { frames } = rows[0].resume_call_stack as {
            frames: Array<{ timeoutMs: number; activeRunningMs: number }>;
          };
          expect(frames).toHaveLength(1);
          return frames[0];
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(
        `${target.label} 에서 기다리지 않는다 (execution=${executionId})`,
      );
    };
    const submitForm = async (note: string) => {
      const res = await request(BASE_URL)
        .post(`/api/executions/${executionId}/continue`)
        .set(authHeader())
        .set('X-Workspace-Id', workspaceId)
        .send({ formData: { note } });
      expect([200, 202]).toContain(res.status);
    };

    // 1. 첫 대기: 호출 프레임에 한도와 지금까지 돈 시간이 남는다.
    const first = await parkedFrameAt(form1);
    expect(first.timeoutMs).toBe(TIMEOUT_SEC * 1000);
    expect(first.activeRunningMs).toBeGreaterThanOrEqual(0);

    // 2. 한도보다 오래 기다린 뒤 입력한다. 기다린 시간을 셌다면 여기서 끊긴다.
    await new Promise((r) => setTimeout(r, TIMEOUT_SEC * 1000 + 500));
    await submitForm('one');
    const second = await parkedFrameAt(form2);
    expect(second.timeoutMs).toBe(TIMEOUT_SEC * 1000);
    expect(second.activeRunningMs).toBeGreaterThanOrEqual(
      first.activeRunningMs + 2_000,
    );
    expect(second.activeRunningMs).toBeLessThan(TIMEOUT_SEC * 1000);

    // 3. 두 번째 구간에서 더한 시간이 한도를 넘는다.
    await submitForm('two');
    const finalStatus = await poll(
      executionId,
      (s) => TERMINAL_STATUSES.includes(s as never),
      30_000,
    );

    expect(finalStatus).toBe('completed');
    // 받은 입력은 처리했고 도는 노드는 끝까지 돌았다. 그다음 노드 경계에서 끝난다.
    expect((await rowsOf(form2))[0]?.status).toBe('completed');
    expect((await rowsOf(work2))[0]?.status).toBe('completed');
    expect(await rowsOf(tail)).toEqual([]);
    const [callRow] = await rowsOf(call);
    expect(callRow).toMatchObject({
      status: 'failed',
      output_data: {
        port: 'error',
        output: { error: { code: 'SUB_WORKFLOW_TIMEOUT' } },
      },
    });
    expect((await rowsOf(onError))[0]?.status).toBe('completed');
    expect(await rowsOf(onSuccess)).toEqual([]);
  }, 120_000);
});

/**
 * e2e: spec/5-system/4-execution-engine.md §4.x (turn-park) · §7.5 (cold
 * rehydration) — PR-B2a 회귀 가드. **top-level multi-turn AI (`ai_agent`
 * `mode:'multi_turn'`) 의 turn-park → cold rehydration resume**.
 *
 * 핵심 불변식 (plan/in-progress/exec-park-durable-resume.md, PR-B2a):
 *   in-memory long-lived loop 를 폐기하고, AI 노드는 매 turn 마다 park
 *   (`waiting_for_input`, durable) 하면서 **코루틴을 해제**한다. 따라서 후속
 *   user turn 은 항상 §7.5 cold rehydration (`processAiResumeTurn`) 으로 재개
 *   된다 — worker-kill 없이도 매 turn 이 cold rehydration 경로를 그대로 exercise.
 *
 * 결정적 구동:
 *   - LLM 은 `LLM_STUB_MODE=true` (docker-compose.e2e.yml) 의 StubLlmClient 로
 *     intercept — 마지막 user 메시지를 `[stub] received: <msg>` 로 echo 하고
 *     **tool call 을 만들지 않으므로** 핸들러는 응답 emit 후 다시 park 한다.
 *   - turn 구동 entry point: EIA REST `POST /api/external/executions/:id/interact`
 *     (`submit_message` / `end_conversation`). 본 family 는 interaction-token
 *     (`iext_*` HS256 JWT, aud:'interaction', sub:executionId) 인증을 쓴다.
 *     운영에서는 emitAiWaitingForInput 가 토큰을 발급하지만, e2e 에서는 같은
 *     모양의 토큰을 `helpers/interaction-token.ts` 로 직접 만든다. WS `execution.submit_message` 는
 *     아직 e2e 로 옮기지 않아 제외한다(socket.io-client 는 있고 소켓 e2e 의 기준 예제는
 *     `ws-execution-subscribe.e2e-spec.ts`). REST `/continue` 는 form_submitted
 *     sentinel 전용이라 multi-turn 메시지를 구동하지 않으므로 제외.
 *
 * 검증: (1) park 시 execution=waiting_for_input(durable) + node_execution WAITING
 *       + output_data._resumeCheckpoint 영속, (2) 매 user turn 이 cold
 *       rehydration 으로 재개되고 다시 park, (3) execution.conversation_thread
 *       JSONB 가 turn 들을 무손실 누적 (turn N 내용이 turn N+2 시점에도 잔존),
 *       (4) end_conversation 으로 노드·execution 이 terminal completed 도달 +
 *       thread 가 모든 turn 을 순서대로 보존.
 */
describe('Top-level multi-turn AI turn-park → cold rehydration resume (e2e, PR-B2a)', () => {
  let db: Client;
  let ownerToken: string;
  let workspaceId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('aiturnpark'),
      db,
    );
    ownerToken = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('AITURNPARK'),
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
      .send({ name: uniqueName('aiturnpark-wf') });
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

  /** execution.conversation_thread JSONB 를 DB 에서 직접 읽는다. */
  async function readThread(executionId: string): Promise<{
    turns: Array<{ seq: number; source: string; text: string; nodeId: string }>;
  } | null> {
    const row = await db.query(
      `SELECT conversation_thread FROM execution WHERE id = $1`,
      [executionId],
    );
    return (row.rows[0]?.conversation_thread ?? null) as {
      turns: Array<{
        seq: number;
        source: string;
        text: string;
        nodeId: string;
      }>;
    } | null;
  }

  /**
   * ai-review WARNING #9 (2026-07-26, 3차 라운드 — testing/maintainability) —
   * `node_execution.status` 가 non-RUNNING(terminal) 으로 전이할 때까지 DB 를
   * 직접 poll 한다. 고정 `setTimeout` 대신 이 헬퍼를 써서 turn-finalize 완료
   * 대기 단계도 `poll()`(위, execution REST 조회) 과 동일한 컨벤션(고정 sleep
   * 금지)을 따르게 한다 — CI 부하로 지연(1200ms)+큐 처리시간이 고정 상수를
   * 넘으면 결함과 무관하게 flake 하던 것을 닫는다.
   */
  async function pollNodeExecutionTerminal(
    executionId: string,
    nodeId: string,
    timeoutMs = 20_000,
    intervalMs = 200,
  ): Promise<string> {
    const start = Date.now();
    let last = '';
    while (Date.now() - start < timeoutMs) {
      const row = await db.query(
        `SELECT status FROM node_execution
           WHERE execution_id = $1 AND node_id = $2
           ORDER BY started_at DESC LIMIT 1`,
        [executionId, nodeId],
      );
      last = (row.rows[0]?.status as string) ?? '';
      if (last && last !== 'running') return last;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(
      `pollNodeExecutionTerminal timed out at status=${last} ` +
        `(execution=${executionId}, node=${nodeId})`,
    );
  }

  /** EIA submit_message — cold rehydration 으로 한 turn 을 구동. */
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
    // TransformInterceptor 가 `{ data: InteractAckDto }` 로 wrap.
    expect((res.body as { data?: { accepted?: boolean } }).data?.accepted).toBe(
      true,
    );
  }

  /**
   * submit_message 는 비동기 dispatch — execution 은 resume 처리 동안 잠시 running
   * 으로 갔다가 다시 waiting_for_input 으로 re-park 한다. 그러나 submit 직후엔
   * 아직 이전 park 의 waiting 상태가 남아 status 만으로는 turn 처리 완료를 판별할
   * 수 없다. 따라서 durable `conversation_thread` 에 해당 user 메시지 turn 이
   * 나타날 때까지 polling 해 turn 처리(= cold rehydration 1회) 완료를 확정한다.
   */
  async function waitForUserTurn(
    executionId: string,
    expectedUserText: string,
    timeoutMs = 20_000,
    intervalMs = 200,
  ): Promise<void> {
    const start = Date.now();
    let seen: string[] = [];
    while (Date.now() - start < timeoutMs) {
      const thread = await readThread(executionId);
      const userTexts = (thread?.turns ?? [])
        .filter((t) => t.source === 'ai_user')
        .map((t) => t.text);
      seen = userTexts;
      if (userTexts.includes(expectedUserText)) return;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(
      `waitForUserTurn timed out — expected ai_user turn "${expectedUserText}" not found. seen=${JSON.stringify(seen)} (execution=${executionId})`,
    );
  }

  it('multi-turn AI 는 매 turn park(durable)·cold-rehydration 재개하며 thread 를 무손실 누적하고 end_conversation 으로 completed 한다', async () => {
    // 1. Chat ModelConfig 준비 — 통합 `POST /api/model-configs` (kind=chat) 경로로 생성한다.
    //    api_key 는 `crypto.util.encrypt`(AES-256, ENCRYPTION_KEY=64-hex=32B)로
    //    암호화 저장된다(docker-compose.e2e.yml 에서 64-hex 로 세팅 — PR-B2a
    //    follow-up). LLM_STUB_MODE=true 에서는 `LlmService.createClient` 가
    //    복호화 이전에 StubLlmClient 를 반환하므로 apiKey 값 자체는 호출에
    //    쓰이지 않으나, 본 테스트는 생성 API(암호화 경로)까지 e2e 로 커버한다.
    const llmCreateRes = await request(BASE_URL)
      .post('/api/model-configs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        kind: 'chat',
        provider: 'openai',
        name: uniqueName('aiturnpark-llm'),
        apiKey: 'stub-not-used',
        defaultModel: 'stub-model',
        defaultParams: {},
        isDefault: false,
      });
    expect(llmCreateRes.status).toBe(201);
    const llmConfigId = (llmCreateRes.body.data as { id: string }).id;
    expect(llmConfigId).toBeDefined();
    assertMatchesContract(
      llmCreateRes.body.data,
      await contractForDto(ModelConfigDto),
    );

    // 2. manual_trigger → ai_agent(multi_turn) 워크플로우.
    const workflowId = await createWorkflow();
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
      workflowId,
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

    // 3. 실행 → AI 노드가 첫 user 메시지를 기다리며 park.
    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;
    expect(executionId).toBeDefined();

    const parkedStatus = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(parkedStatus).toBe('waiting_for_input');

    // 4. Durable 영속 확인 — execution WAITING + node_execution WAITING +
    //    output_data._resumeCheckpoint 존재 (turn-park 가 checkpoint 영속).
    const execRow = await db.query(
      `SELECT status, finished_at FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(execRow.rows[0]?.status).toBe('waiting_for_input');
    expect(execRow.rows[0]?.finished_at).toBeNull();

    const waitingNode = await db.query(
      `SELECT status, output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, aiNode.id],
    );
    expect(waitingNode.rows[0]?.status).toBe('waiting_for_input');
    const initialOutput = (waitingNode.rows[0]?.output_data ?? {}) as Record<
      string,
      unknown
    >;
    expect(initialOutput._resumeCheckpoint).toBeDefined();
    expect(typeof initialOutput._resumeCheckpoint).toBe('object');

    // 5. Turn 1 — submit_message via EIA (cold rehydration). stub 이 echo 응답
    //    후 핸들러는 다시 park (다음 turn 입력 대기). turn 처리 완료는 durable
    //    thread 에 user turn 이 나타나는 것으로 확정한다 (status-only poll 은
    //    이전 park 의 waiting 을 stale 하게 볼 수 있음).
    await submitMessage(executionId, aiNode.id, 'turn-one-question');
    await waitForUserTurn(executionId, 'turn-one-question');

    // turn-park 재park 도 durable WAITING 이어야 한다 (다음 cold rehydration 대비).
    const afterTurn1 = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(afterTurn1).toBe('waiting_for_input');
    const reparkRow1 = await db.query(
      `SELECT status, finished_at FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(reparkRow1.rows[0]?.status).toBe('waiting_for_input');
    expect(reparkRow1.rows[0]?.finished_at).toBeNull();
    // re-park 후에도 node_execution 이 WAITING + checkpoint 영속 (다음 cold
    // rehydration 의 유일한 재구성 출처).
    const reparkNode1 = await db.query(
      `SELECT status, output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, aiNode.id],
    );
    expect(reparkNode1.rows[0]?.status).toBe('waiting_for_input');
    expect(
      (reparkNode1.rows[0]?.output_data as Record<string, unknown>)
        ._resumeCheckpoint,
    ).toBeDefined();

    // thread 무손실 — turn 1 의 user 메시지 + assistant(stub echo) 가 누적.
    const thread1 = await readThread(executionId);
    expect(thread1).not.toBeNull();
    const turns1 = thread1!.turns;
    const userTexts1 = turns1
      .filter((t) => t.source === 'ai_user')
      .map((t) => t.text);
    const asstTexts1 = turns1
      .filter((t) => t.source === 'ai_assistant')
      .map((t) => t.text);
    expect(userTexts1).toContain('turn-one-question');
    expect(asstTexts1).toContain('[stub] received: turn-one-question');

    // 6. Turn 2 — 다시 cold rehydration. turn 1 내용이 잔존해야 무손실 (durable
    //    thread across cold rehydrations).
    await submitMessage(executionId, aiNode.id, 'turn-two-followup');
    await waitForUserTurn(executionId, 'turn-two-followup');
    const afterTurn2 = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(afterTurn2).toBe('waiting_for_input');

    const thread2 = await readThread(executionId);
    expect(thread2).not.toBeNull();
    const turns2 = thread2!.turns;
    const userTexts2 = turns2
      .filter((t) => t.source === 'ai_user')
      .map((t) => t.text);
    const asstTexts2 = turns2
      .filter((t) => t.source === 'ai_assistant')
      .map((t) => t.text);
    // turn 1 (N) 내용이 turn 2 (N+1) park 시점에도 잔존 → cold rehydration 무손실.
    expect(userTexts2).toContain('turn-one-question');
    expect(asstTexts2).toContain('[stub] received: turn-one-question');
    // turn 2 신규 내용 누적.
    expect(userTexts2).toContain('turn-two-followup');
    expect(asstTexts2).toContain('[stub] received: turn-two-followup');
    // 누적이지 덮어쓰기가 아님 — 두 user turn 모두 존재.
    expect(userTexts2.length).toBeGreaterThanOrEqual(2);

    // seq 단조 증가(시간순) — turn 들이 순서대로 누적됐는지.
    const seqs = turns2.map((t) => t.seq);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
    }

    // 7. end_conversation → 노드·execution terminal completed.
    const endRes = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({ command: 'end_conversation', nodeId: aiNode.id });
    expect(endRes.status).toBe(202);

    const finalStatus = await poll(executionId, (s) =>
      TERMINAL_STATUSES.includes(s as never),
    );
    expect(finalStatus).toBe('completed');

    const finalNode = await db.query(
      `SELECT status FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, aiNode.id],
    );
    expect(finalNode.rows[0]?.status).toBe('completed');

    // 8. 최종 thread — 모든 turn 이 순서대로 무손실 보존.
    const finalThread = await readThread(executionId);
    expect(finalThread).not.toBeNull();
    const finalUserTexts = finalThread!.turns
      .filter((t) => t.source === 'ai_user')
      .map((t) => t.text);
    const finalAsstTexts = finalThread!.turns
      .filter((t) => t.source === 'ai_assistant')
      .map((t) => t.text);
    expect(finalUserTexts).toEqual(['turn-one-question', 'turn-two-followup']);
    expect(finalAsstTexts).toEqual([
      '[stub] received: turn-one-question',
      '[stub] received: turn-two-followup',
    ]);
  }, 90_000);

  /**
   * ai-review CRITICAL #1 + WARNING #6 (2026-07-26) — 실 Postgres/실 HTTP
   * `POST /stop` 으로, 턴 진행 중(LLM 호출 도중) Stop 이 눌려도 대화 자연 종료
   * (`finalizeAiNode` 의 `savedExecution.status===RUNNING` 분기)가 그 취소를
   * 무시하고 CANCELLED 를 되살리지 않는지 실증한다.
   *
   * `maxTurns: 1` 로 최초 user turn 이 LLM 응답을 받자마자 `max_turns` 사유로
   * 자연 종료하도록 만든다 — 이 종료 경로가 정확히 CRITICAL #1 이 고친 그 분기
   * (else 분기 "RUNNING 재claim" 이 아니라 "이미 RUNNING" 무가드 분기)를 탄다.
   *
   * 고정 sleep 으로 타이밍을 맞추지 않는다(컨벤션, `node-cancellation-propagation
   * .e2e-spec.ts` 선례) — `StubLlmClient` 의 `__e2e_delay_ms:<n>` 마커(WARNING #6)로
   * 실제 관측 가능한 RUNNING 윈도우를 만들고, `running` 을 poll 로 확인한 뒤에만
   * `/stop` 을 발사한다.
   */
  it('턴 진행 중(LLM 호출 도중) 실 HTTP POST /stop → 대화 자연 종료 후에도 CANCELLED 가 되살아나지 않는다 (ai-review CRITICAL #1)', async () => {
    const llmCreateRes = await request(BASE_URL)
      .post('/api/model-configs')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        kind: 'chat',
        provider: 'openai',
        name: uniqueName('aiturnpark-stop-race-llm'),
        apiKey: 'stub-not-used',
        defaultModel: 'stub-model',
        defaultParams: {},
        isDefault: false,
      });
    expect(llmCreateRes.status).toBe(201);
    const llmConfigId = (llmCreateRes.body.data as { id: string }).id;

    const workflowId = await createWorkflow();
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
        // 최초(유일) turn 이 곧바로 max_turns 자연 종료 → finalizeAiNode 의
        // "이미 RUNNING" 분기(CRITICAL #1)로 직행.
        maxTurns: 1,
      },
    };
    await saveCanvas(
      workflowId,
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

    const execRes = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(execRes.status).toBe(202);
    const executionId = (execRes.body.data as { executionId: string })
      .executionId;
    expect(executionId).toBeDefined();

    const parkedStatus = await poll(
      executionId,
      (s) =>
        s === 'waiting_for_input' || TERMINAL_STATUSES.includes(s as never),
    );
    expect(parkedStatus).toBe('waiting_for_input');

    // 유일한 user turn — 응답을 1200ms 지연시켜 "LLM 호출 도중" 을 관측 가능한
    // 윈도우로 만든다.
    await submitMessage(
      executionId,
      aiNode.id,
      '__e2e_delay_ms:1200 stop-mid-turn',
    );

    // (1) 관측 — 고정 sleep 이 아니라 실제로 running 이 될 때까지 poll (claim
    //     완료, LLM 호출이 지연 중인 구간).
    const runningSeen = await poll(
      executionId,
      (s) => s === 'running',
      5_000,
      50,
    );
    expect(runningSeen).toBe('running');

    // (2) 그 윈도우 안에서 실 HTTP POST /stop.
    const stopRes = await request(BASE_URL)
      .post(`/api/executions/${executionId}/stop`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(stopRes.status).toBe(200);
    expect((stopRes.body.data as { status: string }).status).toBe('cancelled');

    const stoppedRow = await db.query(
      `SELECT status, finished_at FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(stoppedRow.rows[0]?.status).toBe('cancelled');
    const finishedAtAfterStop = stoppedRow.rows[0]?.finished_at as Date;
    expect(finishedAtAfterStop).not.toBeNull();

    // (3) 지연된 LLM 응답이 도착해 턴이 종료 처리(finalizeAiNode 의 "이미 RUNNING"
    //     분기)를 마칠 때까지 대기 — ai-review WARNING #9 (2026-07-26, 3차
    //     라운드): 고정 `setTimeout` 대신 `node_execution.status` 가 RUNNING
    //     을 벗어날 때까지 poll 한다(CI 부하로 지연(1200ms)+큐 처리시간이 고정
    //     상수를 넘어도 flake 하지 않도록).
    const nodeExecTerminalStatus = await pollNodeExecutionTerminal(
      executionId,
      aiNode.id,
      10_000,
      100,
    );
    expect(nodeExecTerminalStatus).toBe('cancelled');

    // (4) 핵심 회귀 — CANCELLED 가 되살아나지 않는다. 무가드였다면 이 분기가
    //     NodeExecution 을 COMPLETED 로 저장하고 NODE_COMPLETED/EXECUTION_RESUMED
    //     를 무조건 emit 했을 것이나, Execution 자체는 전이를 타지 않으므로(CRITICAL
    //     #1 진단) 이 assertion 은 "여전히 cancelled·finished_at 불변" 으로 고정한다.
    const finalRow = await db.query(
      `SELECT status, finished_at FROM execution WHERE id = $1`,
      [executionId],
    );
    expect(finalRow.rows[0]?.status).toBe('cancelled');
    expect((finalRow.rows[0]?.finished_at as Date).getTime()).toBe(
      finishedAtAfterStop.getTime(),
    );

    // (5) 짝 NodeExecution 도 CANCELLED 로 terminal 마킹돼야 한다 — 무가드였다면
    //     여기서 'completed' 로 잘못 마감됐을 것(취소된 실행에 대한 사후 오시그널).
    const finalNode = await db.query(
      `SELECT status FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, aiNode.id],
    );
    expect(finalNode.rows[0]?.status).toBe('cancelled');
  }, 30_000);
});
