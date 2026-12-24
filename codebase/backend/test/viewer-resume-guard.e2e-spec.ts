import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import type { Socket } from 'socket.io-client';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  createTeamWorkspace,
  inviteAndAccept,
  registerAndLogin,
} from './helpers/auth';
import { interactionToken } from './helpers/interaction-token';
import { connectWs, waitForEvent } from './helpers/ws';

/**
 * 입력 대기 응답의 역할 검사 e2e (REQ-WSPACE-074, [멤버 관리와 역할 「권한 매트릭스」](CLE-ACCT-WS-MEMBER#권한-매트릭스)).
 *
 * 재개에는 역할 검사가 없어서 뷰어가 대기 중인 폼과 확인 카드에 응답할 수 있었다. REST `/continue` 는 가드가, WebSocket 명령은
 * 게이트웨이가 막으므로 실제 HTTP 와 실제 소켓으로 함께 고정한다. 외부 사용자가 EIA 토큰으로 보내는 응답은 그대로여야 한다.
 */
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];
const EDITOR_REQUIRED = {
  code: 'EDITOR_REQUIRED',
  message: 'Editor role or higher is required.',
};

interface FlatAck {
  success: boolean;
  error?: string;
  errorCode?: string;
}

describe('뷰어의 입력 대기 응답 거부 (e2e)', () => {
  let db: Client;
  let ownerToken: string;
  let workspaceId: string;
  let workflowId: string;
  const formNodeId = randomUUID();
  const sockets: Socket[] = [];

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ({ accessToken: ownerToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('resume-role-own'),
      db,
    ));
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('RESUMEROLE'),
    );
    workflowId = await createFormWorkflow();
  }, 60_000);

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    if (db) await db.end();
  });

  const as = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'X-Workspace-Id': workspaceId,
  });

  /** Manual Trigger → Form(text 필드 1개). */
  async function createFormWorkflow(): Promise<string> {
    const created = await request(BASE_URL)
      .post('/api/workflows')
      .set(as(ownerToken))
      .send({ name: uniqueName('resume-role-wf') });
    expect(created.status).toBe(201);
    const id = (created.body.data as { id: string }).id;
    const triggerId = randomUUID();
    const saved = await request(BASE_URL)
      .post(`/api/workflows/${id}/save`)
      .set(as(ownerToken))
      .send({
        nodes: [
          {
            id: triggerId,
            type: 'manual_trigger',
            category: 'trigger',
            label: 'Start',
            positionX: 0,
            positionY: 0,
          },
          {
            id: formNodeId,
            type: 'form',
            category: 'presentation',
            label: 'Approval Form',
            positionX: 240,
            positionY: 0,
            config: {
              title: 'Approval',
              fields: [{ name: 'note', type: 'text', label: 'Note' }],
            },
          },
        ],
        edges: [
          {
            sourceNodeId: triggerId,
            sourcePort: 'out',
            targetNodeId: formNodeId,
            targetPort: 'in',
          },
        ],
      });
    expect(saved.status).toBe(200);
    return id;
  }

  async function pollStatus(
    executionId: string,
    accepted: readonly string[],
  ): Promise<string> {
    const deadline = Date.now() + 15_000;
    let last = '';
    while (Date.now() < deadline) {
      const res = await request(BASE_URL)
        .get(`/api/executions/${executionId}`)
        .set(as(ownerToken));
      if (res.status === 200) {
        last = (res.body.data as { status: string }).status;
        if (accepted.includes(last)) return last;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`status=${last} 에서 시간 초과 (execution=${executionId})`);
  }

  /** 소유자가 실행해 폼에서 멈춘 실행을 만든다. */
  async function parkAtForm(): Promise<string> {
    const executed = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set(as(ownerToken))
      .send({});
    expect(executed.status).toBe(202);
    const executionId = (executed.body.data as { executionId: string })
      .executionId;
    expect(
      await pollStatus(executionId, [
        'waiting_for_input',
        ...TERMINAL_STATUSES,
      ]),
    ).toBe('waiting_for_input');
    return executionId;
  }

  async function submittedNote(executionId: string): Promise<string> {
    const row = await db.query<{ output_data: unknown }>(
      `SELECT output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, formNodeId],
    );
    return JSON.stringify(row.rows[0]?.output_data ?? {});
  }

  /** 초대로 들어온 멤버의 토큰을 이 워크스페이스로 전환하고 소켓을 연다. 소켓의 워크스페이스는 토큰 클레임이 정한다. */
  async function joinAs(
    role: 'viewer' | 'editor',
  ): Promise<{ token: string; email: string; socket: Socket }> {
    const email = uniqueEmail(`resume-role-${role}`);
    const member = await inviteAndAccept(
      BASE_URL,
      ownerToken,
      workspaceId,
      email,
      role,
      db,
    );
    const switched = await request(BASE_URL)
      .post(`/api/auth/workspaces/${workspaceId}/switch`)
      .set('Authorization', `Bearer ${member.accessToken}`)
      .send();
    expect(switched.status).toBe(200);
    const token = (switched.body.data as { accessToken: string }).accessToken;
    const socket = await connectWs(BASE_URL, token);
    sockets.push(socket);
    return { token, email, socket };
  }

  async function send<T>(
    socket: Socket,
    command: string,
    ackEvent: string,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const ack = waitForEvent<T>(socket, ackEvent);
    socket.emit(command, payload);
    return ack;
  }

  it('뷰어는 REST 와 WebSocket 어느 쪽으로도 재개하지 못하고, 조회와 외부 사용자의 응답은 그대로다', async () => {
    const executionId = await parkAtForm();
    const viewer = await joinAs('viewer');

    const rest = await request(BASE_URL)
      .post(`/api/executions/${executionId}/continue`)
      .set(as(viewer.token))
      .send({ formData: { note: 'viewer-rest' } });
    expect(rest.status).toBe(403);
    expect(rest.body.error).toMatchObject(EDITOR_REQUIRED);

    const flatCommands: Array<[string, string, Record<string, unknown>]> = [
      [
        'execution.submit_form',
        'execution.form_submitted',
        { formData: { note: 'viewer-ws' } },
      ],
      [
        'execution.click_button',
        'execution.click_button.ack',
        { nodeId: formNodeId, buttonId: 'any' },
      ],
      [
        'execution.submit_message',
        'execution.submit_message.ack',
        { nodeId: formNodeId, message: 'viewer-ws' },
      ],
      [
        'execution.end_conversation',
        'execution.end_conversation.ack',
        { nodeId: formNodeId },
      ],
    ];
    for (const [command, ackEvent, payload] of flatCommands) {
      expect(
        await send<FlatAck>(viewer.socket, command, ackEvent, {
          executionId,
          ...payload,
        }),
      ).toEqual({
        success: false,
        error: EDITOR_REQUIRED.message,
        errorCode: EDITOR_REQUIRED.code,
      });
    }

    const nodeExecutionId = randomUUID();
    expect(
      await send(
        viewer.socket,
        'execution.retry_last_turn',
        'execution.retry_last_turn.ack',
        { executionId, nodeExecutionId },
      ),
    ).toEqual({
      success: false,
      executionId,
      nodeExecutionId,
      resumed: false,
      error: EDITOR_REQUIRED,
    });

    // 거부된 응답은 실행을 움직이지 않았고, 뷰어는 대기 중인 실행을 계속 볼 수 있다.
    const seen = await request(BASE_URL)
      .get(`/api/executions/${executionId}`)
      .set(as(viewer.token));
    expect(seen.status).toBe(200);
    expect((seen.body.data as { status: string }).status).toBe(
      'waiting_for_input',
    );

    // 외부 사용자는 EIA 토큰으로 응답한다. 워크스페이스 역할을 보지 않는다.
    const external = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({
        command: 'submit_form',
        nodeId: formNodeId,
        data: { note: 'external-user' },
      });
    expect(external.status).toBe(202);
    expect(await pollStatus(executionId, TERMINAL_STATUSES)).toBe('completed');
    const note = await submittedNote(executionId);
    expect(note).toContain('external-user');
    expect(note).not.toContain('viewer-');
  }, 90_000);

  it('편집자는 응답할 수 있고, 연결한 뒤 뷰어로 내려가면 같은 소켓의 응답도 거부된다', async () => {
    const editor = await joinAs('editor');

    const first = await parkAtForm();
    expect(
      await send<FlatAck>(
        editor.socket,
        'execution.submit_form',
        'execution.form_submitted',
        { executionId: first, formData: { note: 'editor-ws' } },
      ),
    ).toMatchObject({ success: true, executionId: first });
    expect(await pollStatus(first, TERMINAL_STATUSES)).toBe('completed');
    expect(await submittedNote(first)).toContain('editor-ws');

    const second = await parkAtForm();
    const row = await db.query<{ id: string }>(
      `SELECT wm.id FROM workspace_member wm JOIN "user" u ON u.id = wm.user_id
         WHERE wm.workspace_id = $1 AND u.email = $2`,
      [workspaceId, editor.email],
    );
    const demoted = await request(BASE_URL)
      .patch(`/api/workspaces/${workspaceId}/members/${row.rows[0].id}`)
      .set(as(ownerToken))
      .send({ role: 'viewer' });
    expect(demoted.status).toBe(200);

    expect(
      await send<FlatAck>(
        editor.socket,
        'execution.submit_form',
        'execution.form_submitted',
        { executionId: second, formData: { note: 'demoted-ws' } },
      ),
    ).toEqual({
      success: false,
      error: EDITOR_REQUIRED.message,
      errorCode: EDITOR_REQUIRED.code,
    });
    expect(await pollStatus(second, ['waiting_for_input'])).toBe(
      'waiting_for_input',
    );
  }, 90_000);
});
