import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 워크플로우 호출 노드의 `identity` 입력 매핑을 저장 때 거부한다(CLE-NODE-SUBWF REQ-SUBWF-033 「고객 식별」,
 * NERV Task `CLE-T-2P8P1M`).
 *
 * 비교 규칙(정확 일치) · 경로 조합은 unit(`workflow.schema.spec.ts` · `workflow-node-save-check.spec.ts` ·
 * `workflows.service.spec.ts` · `nodes.service.spec.ts`)이 덮는다. 여기서는 실제 Postgres 와 HTTP 경로로 본다.
 *
 * - 캔버스 저장 · 노드 생성 · 노드 수정 · 가져오기가 400 `VALIDATION_ERROR` 로 거부하고 아무것도 쓰지 않는가
 * - 이미 저장된 매핑(SQL 로 넣은 옛 데이터)도 다음 저장에서 거부하는가
 * - 복제 · 버전 복원은 검사 없이 복사하고, 그 결과도 다음 저장에서 거부되는가(2026-12-18 결정 ①)
 *
 * 액터는 Owner 한 명이고 팀 워크스페이스 하나를 쓴다. 테스트는 순서대로 돈다(`maxWorkers: 1`). 하위 워크플로우는 실행하지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

const RESERVED_MESSAGE =
  'Parameter name "identity" is reserved. Use a different name.';

type Actor = { accessToken: string };
type Config = Record<string, unknown>;

describe('워크플로우 호출 노드의 identity 입력 매핑 저장 거부 (e2e)', () => {
  let db: Client;
  let owner: Actor;
  let ws: string;
  /** 호출 대상 하위 워크플로우. 실행하지 않는다. */
  let childWf: string;
  /** Start → 하위 호출. 첫 테스트가 저장한다. */
  let parentWf: string;
  const triggerId = randomUUID();
  const callId = randomUUID();

  const api = () => {
    const auth = (req: request.Test) =>
      req
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .set('X-Workspace-Id', ws);
    return {
      get: (url: string) => auth(request(BASE_URL).get(url)),
      post: (url: string, body: object = {}) =>
        auth(request(BASE_URL).post(url)).send(body),
      patch: (url: string, body: object) =>
        auth(request(BASE_URL).patch(url)).send(body),
    };
  };

  const mappingConfig = (...paramNames: string[]): Config => ({
    workflowId: childWf,
    mode: 'sync',
    inputMapping: paramNames.map((paramName) => ({
      paramName,
      expression: `{{ $input.${paramName} }}`,
    })),
  });

  const canvas = (
    config: Config,
    label = '하위 호출',
    ids: { trigger: string; call: string } = {
      trigger: triggerId,
      call: callId,
    },
  ) => ({
    nodes: [
      {
        id: ids.trigger,
        type: 'manual_trigger',
        category: 'trigger',
        label: 'Start',
        positionX: 0,
        positionY: 0,
        config: {},
      },
      {
        id: ids.call,
        type: 'workflow',
        category: 'flow',
        label,
        positionX: 200,
        positionY: 0,
        config,
      },
    ],
    edges: [
      {
        sourceNodeId: ids.trigger,
        sourcePort: 'out',
        targetNodeId: ids.call,
        targetPort: 'in',
      },
    ],
  });

  const createWorkflow = async (name = uniqueName('subwf-id')) => {
    const res = await api().post('/api/workflows', { name });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  };

  const readConfig = async (nodeId: string): Promise<Config> => {
    const r = await db.query<{ config: Config }>(
      'SELECT config FROM node WHERE id = $1',
      [nodeId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0].config;
  };

  /** 옛 데이터: 저장 검사 없이 노드 config 를 바로 쓴다. */
  const writeLegacyConfig = async (nodeId: string, config: Config) => {
    const r = await db.query(
      'UPDATE node SET config = $2::jsonb WHERE id = $1',
      [nodeId, JSON.stringify(config)],
    );
    expect(r.rowCount).toBe(1);
  };

  const callNodeOf = async (workflowId: string): Promise<string> => {
    const r = await db.query<{ id: string }>(
      `SELECT id FROM node WHERE workflow_id = $1 AND type = 'workflow'`,
      [workflowId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0].id;
  };

  const expectRejected = (res: request.Response, field: string) => {
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual([
      { field, message: RESERVED_MESSAGE, code: 'INVALID_FIELD' },
    ]);
  };

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    owner = await registerAndLogin(BASE_URL, uniqueEmail('subwf-id'), db);
    ws = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SUBWF-ID'),
    );
    childWf = await createWorkflow();
    parentWf = await createWorkflow();
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  it('캔버스 저장 — 다른 이름의 매핑은 받고 identity 매핑은 매핑 경로로 거부하며 저장된 값을 바꾸지 않는다', async () => {
    const accepted = await api().post(
      `/api/workflows/${parentWf}/save`,
      canvas(mappingConfig('orderId', 'Identity')),
    );
    expect(accepted.status).toBe(200);

    const rejected = await api().post(
      `/api/workflows/${parentWf}/save`,
      canvas(mappingConfig('orderId', 'identity')),
    );
    expectRejected(rejected, 'nodes[1].config.inputMapping[1].paramName');
    expect(await readConfig(callId)).toEqual(
      mappingConfig('orderId', 'Identity'),
    );
  });

  it('캔버스 저장 — 이미 저장된 identity 매핑은 매핑과 관계없는 수정도 거부한다', async () => {
    await writeLegacyConfig(callId, mappingConfig('identity'));

    const rejected = await api().post(
      `/api/workflows/${parentWf}/save`,
      canvas(mappingConfig('identity'), '하위 호출 (이름만 바꿈)'),
    );
    expectRejected(rejected, 'nodes[1].config.inputMapping[0].paramName');

    // 키 이름을 바꾸면 저장된다.
    const renamed = await api().post(
      `/api/workflows/${parentWf}/save`,
      canvas(mappingConfig('customer')),
    );
    expect(renamed.status).toBe(200);
    expect(await readConfig(callId)).toEqual(mappingConfig('customer'));
  });

  it('노드 생성 · 수정 — config 에 identity 매핑이 있으면 config 부터 시작하는 경로로 거부한다', async () => {
    const scratch = await createWorkflow();
    const create = (config: Config) =>
      api().post(`/api/workflows/${scratch}/nodes`, {
        type: 'workflow',
        category: 'flow',
        label: uniqueName('Call'),
        positionX: 0,
        positionY: 0,
        config,
      });

    expectRejected(
      await create(mappingConfig('orderId', 'identity')),
      'config.inputMapping[1].paramName',
    );
    // 워크플로우를 만들 때 생긴 수동 트리거 노드는 세지 않는다.
    const count = await db.query<{ n: string }>(
      "SELECT COUNT(*)::text AS n FROM node WHERE workflow_id = $1 AND type = 'workflow'",
      [scratch],
    );
    expect(count.rows[0].n).toBe('0');

    const created = await create(mappingConfig('orderId'));
    expect(created.status).toBe(201);
    const nodeId = (created.body.data as { id: string }).id;

    expectRejected(
      await api().patch(`/api/nodes/${nodeId}`, {
        config: mappingConfig('identity'),
      }),
      'config.inputMapping[0].paramName',
    );
    expect(await readConfig(nodeId)).toEqual(mappingConfig('orderId'));

    // 옛 데이터: config 를 보내지 않는 수정은 검사하지 않고, 저장된 매핑을 그대로 다시 보내면 거부한다.
    await writeLegacyConfig(nodeId, mappingConfig('identity'));
    const moved = await api().patch(`/api/nodes/${nodeId}`, {
      positionX: 40,
    });
    expect(moved.status).toBe(200);
    expectRejected(
      await api().patch(`/api/nodes/${nodeId}`, {
        config: mappingConfig('identity'),
      }),
      'config.inputMapping[0].paramName',
    );
  });

  it('가져오기 — identity 매핑이 있으면 400 이고 워크플로우를 만들지 않는다', async () => {
    // 전제: parentWf 의 호출 노드는 `customer` 매핑이다.
    const exported = await api().get(`/api/workflows/${parentWf}/export`);
    expect(exported.status).toBe(200);
    const payload = exported.body.data as {
      name: string;
      nodes: Array<{ type: string; config: Config }>;
    };
    const callIndex = payload.nodes.findIndex((n) => n.type === 'workflow');
    expect(callIndex).toBeGreaterThanOrEqual(0);

    const name = uniqueName('subwf-id-import');
    const bad = {
      ...payload,
      name,
      nodes: payload.nodes.map((n, i) =>
        i === callIndex ? { ...n, config: mappingConfig('identity') } : n,
      ),
    };
    expectRejected(
      await api().post('/api/workflows/import', bad),
      `nodes[${callIndex}].config.inputMapping[0].paramName`,
    );
    const made = await db.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM workflow WHERE workspace_id = $1 AND name = $2',
      [ws, name],
    );
    expect(made.rows[0].n).toBe('0');

    // 대조군: 같은 JSON 을 고치지 않고 가져오면 만든다.
    const good = await api().post('/api/workflows/import', {
      ...payload,
      name,
    });
    expect(good.status).toBe(201);
  });

  it('복제 — identity 매핑을 검사 없이 사본에 복사하고 사본의 다음 저장에서 거부한다', async () => {
    await writeLegacyConfig(callId, mappingConfig('identity'));

    const duplicated = await api().post(`/api/workflows/${parentWf}/duplicate`);
    expect(duplicated.status).toBe(201);
    const copyId = (duplicated.body.data as { id: string }).id;
    const copyCallId = await callNodeOf(copyId);
    expect(await readConfig(copyCallId)).toEqual(mappingConfig('identity'));

    const copyNodes = await db.query<{ id: string; type: string }>(
      'SELECT id, type FROM node WHERE workflow_id = $1',
      [copyId],
    );
    const copyTrigger = copyNodes.rows.find(
      (n) => n.type === 'manual_trigger',
    )!.id;
    const resave = canvas(mappingConfig('identity'), '하위 호출', {
      trigger: copyTrigger,
      call: copyCallId,
    });
    expectRejected(
      await api().post(`/api/workflows/${copyId}/save`, resave),
      'nodes[1].config.inputMapping[0].paramName',
    );

    await writeLegacyConfig(callId, mappingConfig('customer'));
  });

  it('버전 복원 — 스냅샷의 identity 매핑을 거부하지 않고 쓰며 그다음 저장에서 거부한다', async () => {
    const versions = await api().get(`/api/workflows/${parentWf}/versions`);
    expect(versions.status).toBe(200);
    const latest = (
      versions.body.data as Array<{ id: string; version: number }>
    ).reduce((a, b) => (a.version > b.version ? a : b));
    // 옛 버전: 스냅샷의 호출 노드 config 를 identity 매핑으로 바꾼다.
    const updated = await db.query(
      `UPDATE workflow_version
          SET snapshot = jsonb_set(
            snapshot,
            '{nodes}',
            (SELECT jsonb_agg(
                      CASE WHEN n->>'id' = $2
                           THEN jsonb_set(n, '{config}', $3::jsonb)
                           ELSE n END)
               FROM jsonb_array_elements(snapshot->'nodes') AS n))
        WHERE id = $1`,
      [latest.id, callId, JSON.stringify(mappingConfig('identity'))],
    );
    expect(updated.rowCount).toBe(1);

    const restored = await api().post(
      `/api/workflows/${parentWf}/versions/${latest.id}/restore`,
    );
    expect(restored.status).toBe(200);
    expect(await readConfig(callId)).toEqual(mappingConfig('identity'));

    expectRejected(
      await api().post(
        `/api/workflows/${parentWf}/save`,
        canvas(mappingConfig('identity')),
      ),
      'nodes[1].config.inputMapping[0].paramName',
    );
  });
});
