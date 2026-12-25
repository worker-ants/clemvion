import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';

import { uniqueName } from './db';
import type { WorkspaceApi } from './workspace-api';

/**
 * 고객 개념 하나만 있는 컴파일 결과. 메시지가 오면 runner 가 개념 분류(판단 LLM 호출)를 한 번 한다.
 * 절차 · 도구 · 안내 문서는 없다.
 */
export const ROUTABLE_COMPILED = {
  formatVersion: 1,
  ontology: { classes: [], instances: [], relations: [], edges: [] },
  concepts: [{ id: 'order', label: '주문 조회', guides: [], system: false }],
  procedures: [],
  tools: [],
  guides: [],
  adjacency: {},
  entryProcedureIds: [],
};

/** 절차집 이름의 최대 글자 수. 접두가 길어도 생성 API 가 받게 자른다. */
const BOOK_NAME_MAX_LENGTH = 100;

/** e2e 의 LLM 스텁을 가리키는 모델 설정. 실제 모델은 부르지 않는다. */
export async function createStubLlm(
  api: WorkspaceApi,
  namePrefix: string,
): Promise<string> {
  const llm = await api.post('/api/model-configs', {
    kind: 'chat',
    provider: 'openai',
    name: uniqueName(namePrefix),
    apiKey: 'stub-not-used',
    defaultModel: 'stub-model',
    defaultParams: {},
    isDefault: false,
  });
  expect(llm.status).toBe(201);
  return llm.body.data.id as string;
}

/** 승인 버전이 없는 절차집을 만든다. */
export async function createBook(
  api: WorkspaceApi,
  namePrefix: string,
): Promise<string> {
  const res = await api.post('/api/procedure-books', {
    name: uniqueName(namePrefix).slice(0, BOOK_NAME_MAX_LENGTH),
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

/**
 * 절차집에 승인 버전 1 을 넣는다. 승인 API 는 임베딩 호출이 필요해 행을 직접 넣는다. 승인 API 는
 * `procedure-book-approve.e2e-spec.ts` 가 따로 본다.
 */
export async function insertApprovedVersion(
  db: Client,
  version: { bookId: string; approvedBy: string; compiled: object },
): Promise<void> {
  await db.query(
    `INSERT INTO procedure_book_version
       (id, procedure_book_id, version, definition, compiled, services, warnings,
        embedding_config_id, embedding_model, concept_embeddings, procedure_embeddings, guide_embeddings,
        source_revision, approved_by)
     VALUES ($1, $2, 1, '{"formatVersion":1}', $5, '{}', '[]',
             $3, 'text-embedding-3-small', '{}', '{}', '{}', 1, $4)`,
    [
      randomUUID(),
      version.bookId,
      randomUUID(),
      version.approvedBy,
      JSON.stringify(version.compiled),
    ],
  );
}

/** `ROUTABLE_COMPILED` 로 승인된 절차집을 만든다. */
export async function createApprovedBook(
  api: WorkspaceApi,
  db: Client,
  book: { namePrefix: string; approvedBy: string },
): Promise<string> {
  const bookId = await createBook(api, book.namePrefix);
  await insertApprovedVersion(db, {
    bookId,
    approvedBy: book.approvedBy,
    compiled: ROUTABLE_COMPILED,
  });
  return bookId;
}

/** 저장 API 에 넣는 노드. 위치는 `saveChain` 이 정한다. */
export interface ChainNode {
  id: string;
  type: string;
  category: string;
  label: string;
  config: Record<string, unknown>;
}

export const manualTriggerNode = (): ChainNode => ({
  id: randomUUID(),
  type: 'manual_trigger',
  category: 'trigger',
  label: 'Start',
  config: {},
});

const sopAgentNode = (
  procedureBookId: string,
  llmConfigId: string,
): ChainNode => ({
  id: randomUUID(),
  type: 'sop_agent',
  category: 'ai',
  label: 'Support',
  config: { procedureBookId, llmConfigId },
});

const NODE_GAP_X = 240;

interface SaveChainOptions {
  /** i 번째 노드에서 나가는 포트. 적지 않은 노드는 `out` 이다. */
  ports?: Record<number, string>;
  /** 웹훅으로 시작하려면 활성이어야 한다. 수동 실행은 비활성이어도 된다. */
  isActive?: boolean;
  /** 일렬 연결에 더하는 연결선. `from` · `to` 는 노드 순번이다. 앞 노드로 되돌아가는 연결선을 만든다. */
  extraEdges?: { from: number; port?: string; to: number }[];
}

/** 노드를 일렬로 잇는 워크플로우를 만들고 id 를 돌려준다. */
export async function saveChain(
  api: WorkspaceApi,
  namePrefix: string,
  nodes: readonly ChainNode[],
  { ports = {}, isActive = true, extraEdges = [] }: SaveChainOptions = {},
): Promise<string> {
  const wf = await api.post('/api/workflows', {
    name: uniqueName(namePrefix),
    isActive,
  });
  expect(wf.status).toBe(201);
  const workflowId = wf.body.data.id as string;
  const saved = await api.post(`/api/workflows/${workflowId}/save`, {
    nodes: nodes.map((n, i) => ({
      ...n,
      positionX: i * NODE_GAP_X,
      positionY: 0,
    })),
    edges: [
      ...nodes.slice(1).map((_, i) => ({ from: i, port: ports[i], to: i + 1 })),
      ...extraEdges,
    ].map(({ from, port = 'out', to }) => ({
      sourceNodeId: nodes[from].id,
      sourcePort: port,
      targetNodeId: nodes[to].id,
      targetPort: 'in',
    })),
  });
  expect(saved.status).toBe(200);
  return workflowId;
}

export interface SopWorkflow {
  workflowId: string;
  triggerNodeId: string;
  sopId: string;
}

/** manual_trigger → sop_agent 워크플로우를 만든다. */
export async function createSopWorkflow(
  api: WorkspaceApi,
  workflow: {
    namePrefix: string;
    procedureBookId: string;
    llmConfigId: string;
    isActive?: boolean;
  },
): Promise<SopWorkflow> {
  const trigger = manualTriggerNode();
  const sop = sopAgentNode(workflow.procedureBookId, workflow.llmConfigId);
  const workflowId = await saveChain(api, workflow.namePrefix, [trigger, sop], {
    isActive: workflow.isActive,
  });
  return { workflowId, triggerNodeId: trigger.id, sopId: sop.id };
}

/** 워크플로우를 수동으로 실행하고 실행 id 를 돌려준다. */
export async function startManually(
  api: WorkspaceApi,
  workflowId: string,
): Promise<string> {
  const exec = await api.post(`/api/workflows/${workflowId}/execute`, {});
  expect(exec.status).toBe(202);
  return exec.body.data.executionId as string;
}
