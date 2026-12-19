import { expect } from '@jest/globals';
import { createHmac, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import request from 'supertest';

import { uniqueName } from './db';
import { nextE2eClientIp } from './e2e-client-ip';
import type { WorkspaceApi } from './workspace-api';

const WEBCHAT_INTERACTION = { enabled: true, tokenStrategy: 'per_execution' };

/** 서명한 고객 식별이 쓰는 회원 id. */
export const IDENTITY_USER_ID = 'member.01';

export type IdentityMode = 'off' | 'optional' | 'required';

/**
 * 시작 요청에 넣는 서명한 `identity`. 입력은 `v1.<userId>.<issuedAt>`, 서명은 HMAC-SHA256 hex 다
 * (CLE-WEBCHAT-IDENTITY). 만료 · 미래 시각을 볼 때만 `issuedAt`(초)을 넘긴다.
 */
export function signedIdentity(
  secret: string,
  issuedAt = Math.floor(Date.now() / 1000),
): Record<string, unknown> {
  const signature = createHmac('sha256', secret)
    .update(`v1.${IDENTITY_USER_ID}.${issuedAt}`, 'utf8')
    .digest('hex');
  return { userId: IDENTITY_USER_ID, issuedAt, signature };
}

interface WebhookTriggerOptions {
  workflowId: string;
  namePrefix: string;
  /** 만든 트리거 id 를 넣을 배열. 만든 직후에 넣어서 뒤 단계가 실패해도 `afterAll` 이 지울 수 있다. */
  createdTriggerIds: string[];
}

export interface WebhookTrigger {
  triggerId: string;
  path: string;
}

/** 공개 웹훅 트리거를 만든다. `interaction` 을 주지 않으면 웹채팅이 아닌 웹훅이다. */
export async function createWebhookTrigger(
  api: WorkspaceApi,
  options: WebhookTriggerOptions,
  interaction?: Record<string, unknown>,
): Promise<WebhookTrigger> {
  const path = randomUUID();
  const created = await api.post('/api/triggers', {
    workflowId: options.workflowId,
    type: 'webhook',
    name: uniqueName(options.namePrefix),
    endpointPath: path,
    isActive: true,
    ...(interaction ? { interaction } : {}),
  });
  expect(created.status).toBe(201);
  const triggerId = created.body.data.id as string;
  options.createdTriggerIds.push(triggerId);
  return { triggerId, path };
}

/** 트리거의 고객 식별 시크릿을 발급(이미 있으면 교체)하고 평문을 돌려준다. */
export async function rotateIdentitySecret(
  api: WorkspaceApi,
  triggerId: string,
): Promise<string> {
  const rotated = await api.post(
    `/api/triggers/${triggerId}/identity/rotate-secret`,
  );
  expect(rotated.status).toBe(200);
  return rotated.body.data.secret as string;
}

export interface WebChatTrigger extends WebhookTrigger {
  secret: string;
}

/** 웹채팅 트리거를 만들고 시크릿을 발급한 뒤 고객 식별 모드(와 회원 ID 출처)를 저장한다. */
export async function createWebChatTrigger(
  api: WorkspaceApi,
  options: WebhookTriggerOptions & {
    mode: IdentityMode;
    /** 회원 ID 출처로 쓸 Cafe24 통합. */
    memberSourceIntegrationId?: string;
  },
): Promise<WebChatTrigger> {
  const { mode, memberSourceIntegrationId } = options;
  const trigger = await createWebhookTrigger(api, options, WEBCHAT_INTERACTION);
  const secret = await rotateIdentitySecret(api, trigger.triggerId);
  const patched = await api.patch(`/api/triggers/${trigger.triggerId}`, {
    interaction: {
      ...WEBCHAT_INTERACTION,
      identity: {
        mode,
        ...(memberSourceIntegrationId
          ? {
              memberSource: {
                service: 'cafe24',
                integrationId: memberSourceIntegrationId,
              },
            }
          : {}),
      },
    },
  });
  expect(patched.status).toBe(200);
  return { ...trigger, secret };
}

/** 공개 웹훅 시작 요청. 요청마다 IP 를 바꿔 IP 당 시작 한도에 걸리지 않게 한다. 응답 상태는 호출한 쪽이 본다. */
export function postWebhook(
  baseUrl: string,
  path: string,
  body: object,
): request.Test {
  return request(baseUrl)
    .post(`/api/hooks/${path}`)
    .set('X-Forwarded-For', nextE2eClientIp())
    .send(body);
}

/** 공개 웹훅으로 실행을 시작하고 실행 id 를 돌려준다. */
export async function startByWebhook(
  baseUrl: string,
  path: string,
  body: object,
): Promise<string> {
  const started = await postWebhook(baseUrl, path, body);
  expect(started.status).toBe(202);
  return started.body.data.executionId as string;
}

/** 워크플로우에 고객 식별 `required` 웹채팅 트리거를 붙이고 서명한 identity 로 시작한다. */
export async function startSignedWebChat(
  baseUrl: string,
  api: WorkspaceApi,
  options: WebhookTriggerOptions,
): Promise<string> {
  const chat = await createWebChatTrigger(api, {
    ...options,
    mode: 'required',
  });
  return startByWebhook(baseUrl, chat.path, {
    message: 'hi',
    identity: signedIdentity(chat.secret),
  });
}

/**
 * 테스트가 만든 트리거를 지운다. `secret_store` 행은 남는다. 그 행이 무해한 이유는
 * `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.
 */
export async function deleteTriggers(
  db: Client,
  triggerIds: readonly string[],
): Promise<void> {
  for (const id of triggerIds) {
    await db
      .query('DELETE FROM trigger WHERE id = $1', [id])
      .catch(() => undefined);
  }
}
