import { expect } from '@jest/globals';
import type request from 'supertest';

import { uniqueName } from './db';
import type { WorkspaceApi } from './workspace-api';

/** 공유 템플릿 e2e 두 파일이 함께 쓰는 정의와 요청. 근거: NERV `CLE-SOP-TEMPLATE` 「API」. */

const BOOKS_URL = '/api/procedure-books';
export const SHARED_TEMPLATES_URL = '/api/shared-procedure-book-templates';

const WORKFLOW_LABEL = '교환 접수';

/** 승인 검증 오류가 없는 정의. 쇼핑몰 · 워크플로우 · 지식 저장소를 쓰는 계약이 하나씩 있다. */
export const SHARED_TEMPLATE_DEFINITION = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: 'Topic', label: '주제', anchorable: true }],
    instances: [
      {
        id: 'exchange',
        classId: 'Topic',
        label: '교환',
        description: '교환 요청',
      },
    ],
  },
  tools: [
    {
      id: 'products.get',
      type: 'read',
      binding: {
        service: 'cafe24',
        operation: 'product_get',
        params: { product_no: '1' },
      },
    },
    {
      id: 'exchange.start',
      type: 'create',
      binding: { service: 'workflow', operation: WORKFLOW_LABEL },
    },
    {
      id: 'guide.search',
      type: 'read',
      returns: 'guides',
      source: 'knowledge_base',
    },
  ],
  procedures: [
    {
      id: 'exchange_start',
      label: '교환 접수',
      entry: true,
      semanticCondition: '고객이 교환을 원한다',
      terminal: true,
    },
  ],
  guides: [
    { id: 'exchange_policy', title: '교환 정책', body: '7일 이내에 받는다' },
  ],
};

/** {@link SHARED_TEMPLATE_DEFINITION} 에서 목록에 실리는 값 */
export const SHARED_TEMPLATE_USES = {
  services: ['cafe24'],
  workflowLabels: [WORKFLOW_LABEL],
  usesKnowledgeBase: true,
};

/** 응답의 상태와 에러 코드. 성공이면 상태만 있다. */
export const answerOf = (res: request.Response): string =>
  `${res.status} ${res.body?.error?.code ?? ''}`.trim();

/** 승인에 쓰는 워크스페이스 기본 임베딩 설정. 스텁 모드라 키는 쓰이지 않는다. */
export async function createDefaultEmbedding(api: WorkspaceApi): Promise<void> {
  const res = await api.post('/api/model-configs', {
    kind: 'embedding',
    provider: 'openai',
    name: uniqueName('shared-embed'),
    apiKey: 'stub-not-used',
    defaultModel: 'text-embedding-3-small',
    dimension: 3,
    isDefault: true,
  });
  expect(answerOf(res)).toBe('201');
}

/** 초안을 바꾼다. 안내 문서 본문만 다르다. 저장한 뒤의 revision 을 돌려준다. */
export async function saveGuide(
  api: WorkspaceApi,
  bookId: string,
  expectedRevision: number,
  body: string,
): Promise<number> {
  const [guide] = SHARED_TEMPLATE_DEFINITION.guides;
  const res = await api.patch(`${BOOKS_URL}/${bookId}`, {
    definition: { ...SHARED_TEMPLATE_DEFINITION, guides: [{ ...guide, body }] },
    expectedRevision,
  });
  expect(answerOf(res)).toBe('200');
  return res.body.data.draft.revision as number;
}

export const approve = (
  api: WorkspaceApi,
  bookId: string,
  expectedRevision: number,
): request.Test =>
  api.post(`${BOOKS_URL}/${bookId}/approve`, { expectedRevision });

/** 승인 버전 1 이 있는 절차집을 만든다. */
export async function createApprovedSource(
  api: WorkspaceApi,
): Promise<{ bookId: string; revision: number }> {
  const created = await api.post(BOOKS_URL, {
    name: uniqueName('shared-source').slice(0, 100),
  });
  expect(answerOf(created)).toBe('201');
  const bookId = created.body.data.id as string;
  const revision = await saveGuide(
    api,
    bookId,
    created.body.data.draft.revision as number,
    SHARED_TEMPLATE_DEFINITION.guides[0].body,
  );
  expect(answerOf(await approve(api, bookId, revision))).toBe('201');
  return { bookId, revision };
}

/** 게시 요청. 적지 않은 값은 승인 버전 1 을 처음 게시하는 값이다. */
export const publish = (
  api: WorkspaceApi,
  bookId: string,
  over: Record<string, unknown> = {},
): request.Test =>
  api.post(`${BOOKS_URL}/${bookId}/publish`, {
    approvedVersion: 1,
    expectedPublishVersion: null,
    name: '본점 CS',
    reviewed: true,
    ...over,
  });

/** 처음 게시하고 템플릿 ID 를 돌려준다. */
export async function publishNew(
  api: WorkspaceApi,
  bookId: string,
  addWorkspaceIds: string[] = [],
): Promise<string> {
  const res = await publish(api, bookId, { addWorkspaceIds });
  expect(answerOf(res)).toBe('201');
  return res.body.data.id as string;
}

/** 공유 템플릿으로 절차집을 만드는 요청. */
export const createFromShared = (
  api: WorkspaceApi,
  sharedTemplateId: string,
  name = uniqueName('from-shared').slice(0, 100),
): request.Test => api.post(BOOKS_URL, { name, sharedTemplateId });
