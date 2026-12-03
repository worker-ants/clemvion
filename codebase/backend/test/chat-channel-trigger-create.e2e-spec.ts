// **`error.details.code` 단언은 이 파일에서 규약의 wire 증거다.**
//
// `2-api-convention.md` §5.3 이 *「`details` 항목이 `field` 를 실으면 `code` 도 싣는다 —
// 형태 무관」* 을 규약화했고(2026-09-11), unit 테스트는 `getResponse()` 를 보지만 **여기만
// 실제 HTTP round-trip 을 본다**. spec `15-chat-channel.md` §5.4.1 이 *"실제 HTTP round-trip
// 은 아직 e2e 로 확인하지 않았다"* 고 적었던 축이 바로 이 자리다.
//
// 서비스 가드의 단일 object 는 `toEqual` 로 **정확 일치**를 본다. `code` 가 빠지면 RED 가 된다.
// 전역 파이프의 배열은 `message` 를 unit 테스트가 고정하므로 `field` · `code` 만 본다.
// `inboundSigningPlaintext` 축으로 «배열/객체 × POST/PATCH» 네 칸을 모두 덮는다(CLE-T-AJKC48 (h)).
//   - 객체 × POST: slack 「plaintext 누락」 · 「잘못된 hex32」, discord 두 케이스
//   - 배열 × POST: slack 「너무 짧은 plaintext」
//   - 배열 · 객체 × PATCH: 「slack — PATCH 의 inboundSigningPlaintext 거부」
// 참조 필드(`botTokenRef` · `inboundSigningRef`)의 같은 네 칸은 `chat-channel-blocked-ref-fields.e2e-spec.ts` 가 본다.

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import crypto from 'node:crypto';
import request from 'supertest';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import { TriggerDto } from '../src/modules/triggers/dto/responses/trigger-response.dto';
import { InteractionRevokeTokenDto } from '../src/modules/triggers/dto/responses/trigger-secret-issue-response.dto';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 트리거 생성 multi-provider 진입 — POST /api/triggers 의 chat-channel 분기.
 *
 * SoT:
 *   - spec/4-nodes/7-trigger/providers/_overview.md §1 (v1 supported: telegram/slack/discord)
 *   - spec/conventions/secret-store.md §5.5 (b) provider-issued plaintext 흐름
 *   - spec/4-nodes/7-trigger/providers/{slack,discord}.md §6
 *   - codebase/backend/src/modules/triggers/dto/create-trigger.dto.ts line 121
 *     (chatChannel 은 top-level — config 안에 nested 면 setupChatChannel 자동 호출 skip)
 *   - plan/in-progress/trigger-create-multi-provider-ui.md Commit 5
 *
 * 본 e2e 는 POST /api/triggers 의 DTO 진입 가드 + service 의 provider 분기 검증.
 * 외부 API (auth.test / GET /applications/@me / Telegram setWebhook) 는 e2e mock 이
 * 없으므로 호출 시 chatChannelHealth=degraded 로 떨어지지만 trigger 생성 자체는
 * 성공 (CCH-SE-01 — 자동 비활성화 X). 본 e2e 의 관심사는 진입 가드의 status code +
 * 응답 sanitize.
 *
 * inbound HTTP 흐름 검증은 chat-channel-{slack,discord}.e2e-spec.ts 별 e2e 가 담당.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

const SLACK_SIGNING_SECRET_HEX32 = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
const DISCORD_PUBLIC_KEY_HEX64 =
  'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

describe('POST /api/triggers — chat-channel multi-provider (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;
  let workflowId: string;
  const createdTriggerIds: string[] = [];

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('chat-mp'), db);
    token = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('CHATMP'),
    );

    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('chat-mp-wf') });
    workflowId = wf.body.data.id;
  }, 60_000);

  // 이 파일도 `secret_store` row 를 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다.
  // **그 고아 row 가 무해한 이유(세션 간 `down -v` · 세션 안 접두 스코프)와 `secret-store.md
  // §R4` 와의 관계는 `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 註가 정본**이다 —
  // 같은 서술을 두 벌 두면 한쪽만 낡는다.
  afterAll(async () => {
    for (const id of createdTriggerIds) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [id])
        .catch(() => undefined);
    }
    await db.end();
  });

  function postTrigger(body: Record<string, unknown>) {
    return request(BASE_URL)
      .post('/api/triggers')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send(body);
  }

  // endpoint_path 는 서버가 v4 UUID 형식을 강제한다(W1) — 디버그용 label 은 더 이상
  // path 에 실을 수 없어 무시하고 랜덤 v4 UUID 를 발급한다(call-site 호환 위해 인자는 유지).
  function uniqueEndpoint(_label: string): string {
    return crypto.randomUUID();
  }

  /**
   * **열린 map 안의 비밀은 계약 대조가 못 본다.**
   *
   * `TriggerDto.config` 는 `additionalProperties: true` 라 `assertMatchesContract` 가 그
   * 안으로 내려가지 않는다 — `config.interaction` 의 스트립은 계약 검증자·정적 가드
   * **양쪽의 사각지대**다 (`review/code/2026/09/05/22_48_39` W1). `chatChannel` 축이 이미
   * 쓰는 수기 `not.toHaveProperty` 패턴을 여기에도 적용한다.
   *
   * 아울러 `GET /api/triggers/:id` 는 트리거 네 경로 중 유일하게 계약 대조가 없던 자리다
   * (W2) — 여기서 함께 문다.
   *
   * > **`notification.signing.secret` 축은 여기서 못 만든다** — `NotificationSigningDto` 에
   * > 선언된 필드가 아니라 `forbidNonWhitelisted` 가 400 을 낸다(공개 API 로 도달 불가,
   * > 레거시 config 마이그레이션 경로 전용). 그 축은 `triggers.service.spec.ts` 의 unit 이
   * > fixture 로 만들어 덮고, 뮤턴트로 RED 를 확인해 뒀다.
   */
  it('단건 조회에서 config.interaction 의 발급 토큰이 제거된다', async () => {
    const created = await postTrigger({
      workflowId,
      type: 'webhook',
      name: uniqueName('cfg-secrets'),
      endpointPath: uniqueEndpoint('cfg'),
      interaction: { enabled: true, tokenStrategy: 'per_trigger' },
    });
    expect(created.status).toBe(201);
    const triggerId = created.body.data.id as string;
    createdTriggerIds.push(triggerId);

    // **토큰을 실제로 발급시킨다** — 발급하지 않으면 아래 부재 단언이 vacuous 하다.
    const issued = await request(BASE_URL)
      .post(`/api/triggers/${triggerId}/interaction/revoke-token`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(issued.status).toBe(200);
    // 1회성 평문은 **이 응답에만** 실린다 (`secret-store.md §1` 근거 (c)).
    expect(typeof issued.body.data.token).toBe('string');
    assertMatchesContract(
      issued.body.data,
      await contractForDto(InteractionRevokeTokenDto),
    );

    const detail = await request(BASE_URL)
      .get(`/api/triggers/${triggerId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(detail.status).toBe(200);
    assertMatchesContract(detail.body.data, await contractForDto(TriggerDto));

    const cfg = detail.body.data.config as {
      interaction?: Record<string, unknown>;
    };
    // `secret-store.md §1.1` 이 이름으로 금지한 필드.
    expect(cfg.interaction ?? {}).not.toHaveProperty('triggerToken');
    // 같은 블록의 비-비밀 필드는 살아 있어야 한다 — 통째로 지우는 구현으로 퇴행해도 잡힌다.
    expect(cfg.interaction?.tokenStrategy).toBe('per_trigger');
  });

  describe('telegram — server-issued inboundSigning (회귀)', () => {
    it('telegram trigger 생성 → 201 + hasBotToken=true + plaintext strip', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-tg'),
        endpointPath: uniqueEndpoint('tg'),
        chatChannel: {
          provider: 'telegram',
          botToken: '111:e2eTelegramBotToken',
        },
      });
      expect(res.status).toBe(201);
      const trigger = res.body.data as {
        id: string;
        config: { chatChannel: Record<string, unknown> };
      };
      createdTriggerIds.push(trigger.id);

      const chatChannel = trigger.config.chatChannel;
      expect(chatChannel.provider).toBe('telegram');
      assertMatchesContract(trigger, await contractForDto(TriggerDto));
      expect(chatChannel.hasBotToken).toBe(true);
      // plaintext / ref 는 응답에 절대 없어야 함 (sanitizeForResponse).
      expect(chatChannel).not.toHaveProperty('botToken');
      expect(chatChannel).not.toHaveProperty('botTokenRef');
      expect(chatChannel).not.toHaveProperty('inboundSigningRef');
      expect(chatChannel).not.toHaveProperty('inboundSigning');
      expect(chatChannel).not.toHaveProperty('inboundSigningPlaintext');
    });

    it('telegram + inboundSigningPlaintext 입력 → 400 (server-issued 만)', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-tg-bad'),
        endpointPath: uniqueEndpoint('tg-bad'),
        chatChannel: {
          provider: 'telegram',
          botToken: '111:bad',
          inboundSigningPlaintext: SLACK_SIGNING_SECRET_HEX32,
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // `details.code` 는 wire 증거다 — 파일 상단 주석 참조.
      expect(res.body.error.details).toEqual({
        field: 'inboundSigningPlaintext',
        code: 'INVALID_FIELD',
      });
    });
  });

  describe('slack — provider-issued signing secret hex32', () => {
    it('valid plaintext → 201 + hasBotToken=true + plaintext strip', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-sl'),
        endpointPath: uniqueEndpoint('sl'),
        chatChannel: {
          provider: 'slack',
          botToken: 'xoxb-e2e-slack-token',
          inboundSigningPlaintext: SLACK_SIGNING_SECRET_HEX32,
        },
      });
      // 외부 API (auth.test) mock 없으므로 setupChannel 실패 → degraded health.
      // 그러나 trigger 자체는 생성됨 (CCH-SE-01). 응답 201.
      expect(res.status).toBe(201);
      const trigger = res.body.data as {
        id: string;
        config: { chatChannel: Record<string, unknown> };
      };
      createdTriggerIds.push(trigger.id);

      expect(trigger.config.chatChannel.provider).toBe('slack');
      expect(trigger.config.chatChannel.hasBotToken).toBe(true);
      expect(trigger.config.chatChannel).not.toHaveProperty(
        'inboundSigningPlaintext',
      );
      expect(trigger.config.chatChannel).not.toHaveProperty(
        'inboundSigningRef',
      );
    });

    it('plaintext 누락 → 400', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-sl-miss'),
        endpointPath: uniqueEndpoint('sl-miss'),
        chatChannel: {
          provider: 'slack',
          botToken: 'xoxb-e2e-slack-token',
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // `details.code` 는 wire 증거다 — 파일 상단 주석 참조.
      expect(res.body.error.details).toEqual({
        field: 'inboundSigningPlaintext',
        code: 'INVALID_FIELD',
      });
    });

    it('잘못된 hex32 형식 (32 chars 충족 but non-hex) → 400 service regex', async () => {
      // 길이는 32 이상으로 DTO @MinLength(32) 통과시키고 service 단 hex regex 만 발동시킴.
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-sl-bad'),
        endpointPath: uniqueEndpoint('sl-bad'),
        chatChannel: {
          provider: 'slack',
          botToken: 'xoxb-e2e-slack-token',
          inboundSigningPlaintext: 'ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ', // 32 chars, non-hex
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // `details.code` 는 wire 증거다 — 파일 상단 주석 참조.
      expect(res.body.error.details).toEqual({
        field: 'inboundSigningPlaintext',
        code: 'INVALID_FIELD',
      });
    });

    it('너무 짧은 plaintext (DTO @MinLength 발동) → 400 DTO envelope', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-sl-short'),
        endpointPath: uniqueEndpoint('sl-short'),
        chatChannel: {
          provider: 'slack',
          botToken: 'xoxb-e2e-slack-token',
          inboundSigningPlaintext: 'too-short', // 9 chars
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // DTO CustomValidationPipe 는 details 를 array 로 반환 (service 단 single object 와 다름).
      // 배열 원소도 `field` 를 실으므로 `code` 를 싣는다 — 배열 × POST 칸의 wire 증거다.
      expect(Array.isArray(res.body.error.details)).toBe(true);
      expect(res.body.error.details[0]).toMatchObject({
        field: 'chatChannel.inboundSigningPlaintext',
        code: 'INVALID_FIELD',
      });
    });
  });

  /**
   * **PATCH 경로의 `details.code` wire 증거 — 배열 · 객체 두 갈래.**
   *
   * PATCH 는 `inboundSigningPlaintext` 를 받지 않는다(바꾸려면 트리거를 지우고 다시 만든다).
   * 거부하는 층은 보낸 값으로 갈린다. 비어 있지 않은 값은 `@IsEmpty()` 에 걸려 전역 파이프가
   * 중첩 경로의 배열로 막고, `''` 는 `@IsEmpty()` 를 통과해 서비스 가드가 평평한 경로의 단일
   * object 로 막는다. 두 갈래 모두 `code: 'INVALID_FIELD'` 를 싣는지 HTTP 왕복으로 본다.
   */
  describe('slack — PATCH 의 inboundSigningPlaintext 거부', () => {
    let slackTriggerId: string;

    beforeAll(async () => {
      const created = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-sl-patch'),
        endpointPath: uniqueEndpoint('sl-patch'),
        chatChannel: {
          provider: 'slack',
          botToken: 'xoxb-e2e-slack-token',
          inboundSigningPlaintext: SLACK_SIGNING_SECRET_HEX32,
        },
      });
      // 외부 API mock 이 없어 degraded 로 앉지만 생성은 201 이다(위 slack 생성 케이스와 같다).
      expect(created.status).toBe(201);
      slackTriggerId = created.body.data.id as string;
      createdTriggerIds.push(slackTriggerId);
    }, 60_000);

    it.each([
      {
        label: '비어 있지 않은 값 → 전역 파이프의 배열',
        value: SLACK_SIGNING_SECRET_HEX32,
        expectedDetails: [
          expect.objectContaining({
            field: 'chatChannel.inboundSigningPlaintext',
            code: 'INVALID_FIELD',
          }),
        ],
      },
      {
        label: "'' → 서비스 가드의 단일 object",
        value: '',
        expectedDetails: {
          field: 'inboundSigningPlaintext',
          code: 'INVALID_FIELD',
        },
      },
    ])('$label', async ({ value, expectedDetails }) => {
      const res = await request(BASE_URL)
        .patch(`/api/triggers/${slackTriggerId}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId)
        .send({
          chatChannel: { provider: 'slack', inboundSigningPlaintext: value },
        });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details).toEqual(expectedDetails);
    });
  });

  describe('discord — provider-issued ed25519 public key hex64', () => {
    it('valid plaintext → 201 + hasBotToken=true', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-dc'),
        endpointPath: uniqueEndpoint('dc'),
        chatChannel: {
          provider: 'discord',
          botToken: 'discord-e2e-bot-token',
          inboundSigningPlaintext: DISCORD_PUBLIC_KEY_HEX64,
        },
      });
      expect(res.status).toBe(201);
      const trigger = res.body.data as {
        id: string;
        config: { chatChannel: Record<string, unknown> };
      };
      createdTriggerIds.push(trigger.id);

      expect(trigger.config.chatChannel.provider).toBe('discord');
      expect(trigger.config.chatChannel.hasBotToken).toBe(true);
      expect(trigger.config.chatChannel).not.toHaveProperty(
        'inboundSigningPlaintext',
      );
      expect(trigger.config.chatChannel).not.toHaveProperty(
        'inboundSigningRef',
      );
    });

    it('잘못된 hex64 형식 (32만 입력) → 400', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-dc-bad'),
        endpointPath: uniqueEndpoint('dc-bad'),
        chatChannel: {
          provider: 'discord',
          botToken: 'discord-e2e-bot-token',
          inboundSigningPlaintext: SLACK_SIGNING_SECRET_HEX32, // 32 chars only
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // `details.code` 는 wire 증거다 — 파일 상단 주석 참조.
      expect(res.body.error.details).toEqual({
        field: 'inboundSigningPlaintext',
        code: 'INVALID_FIELD',
      });
    });

    it('plaintext 누락 → 400 (slack 과 대칭 coverage)', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-dc-miss'),
        endpointPath: uniqueEndpoint('dc-miss'),
        chatChannel: {
          provider: 'discord',
          botToken: 'discord-e2e-bot-token',
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // `details.code` 는 wire 증거다 — 파일 상단 주석 참조.
      expect(res.body.error.details).toEqual({
        field: 'inboundSigningPlaintext',
        code: 'INVALID_FIELD',
      });
    });
  });

  describe('DTO enum 가드', () => {
    it('미등록 provider (e.g. whatsapp) → 400', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-bad-provider'),
        endpointPath: uniqueEndpoint('bad'),
        chatChannel: {
          provider: 'whatsapp',
          botToken: 'fake',
        },
      });
      expect(res.status).toBe(400);
    });
  });

  describe('CCH-ERR-* — languageLocale + languageHints placeholder validator (R-CC-15 (c))', () => {
    it('languageLocale=en + CCH-ERR-* override (valid {statusCode}) → 201', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-cch-err-ok'),
        endpointPath: uniqueEndpoint('cch-err-ok'),
        chatChannel: {
          provider: 'telegram',
          botToken: '111:e2eToken',
          languageLocale: 'en',
          languageHints: {
            executionFailedThirdParty4xx: 'Rejected ({statusCode}).',
            executionFailedInternal: 'Service issue.',
          },
        },
      });
      expect(res.status).toBe(201);
      const trigger = res.body.data as {
        id: string;
        config: { chatChannel: Record<string, unknown> };
      };
      createdTriggerIds.push(trigger.id);
      expect(trigger.config.chatChannel.languageLocale).toBe('en');
      expect(trigger.config.chatChannel.languageHints).toMatchObject({
        executionFailedThirdParty4xx: 'Rejected ({statusCode}).',
        executionFailedInternal: 'Service issue.',
      });
    });

    it('languageLocale=fr (unknown) → 400 VALIDATION_ERROR', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-cch-locale-bad'),
        endpointPath: uniqueEndpoint('cch-locale-bad'),
        chatChannel: {
          provider: 'telegram',
          botToken: '111:bad',
          languageLocale: 'fr',
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('CCH-ERR-* override 에 unknown placeholder ({nodeId}) → 400 UNKNOWN_PLACEHOLDER', async () => {
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-cch-ph-bad'),
        endpointPath: uniqueEndpoint('cch-ph-bad'),
        chatChannel: {
          provider: 'telegram',
          botToken: '111:bad',
          languageHints: {
            executionFailedInternal: '오류 in {nodeId}',
          },
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      // ValidationPipe 의 exceptionFactory 는 message 안에 UNKNOWN_PLACEHOLDER:<field>:<placeholder>
      // 포맷을 그대로 흘려 보낸다 — error.message 또는 details 안에서 검출.
      const serialized = JSON.stringify(res.body.error);
      expect(serialized).toContain('UNKNOWN_PLACEHOLDER');
      expect(serialized).toContain('executionFailedInternal');
    });

    it('기존 키 (executionCompleted) 의 {nodeId} 는 검증 면제 → 201', async () => {
      // 본 PR 의 validator 는 CCH-ERR-* 6 키만 검증 — 기존 키는 면제 (기존 운영 데이터 보호)
      const res = await postTrigger({
        workflowId,
        type: 'webhook',
        name: uniqueName('hook-cch-legacy-ok'),
        endpointPath: uniqueEndpoint('cch-legacy-ok'),
        chatChannel: {
          provider: 'telegram',
          botToken: '111:e2eToken',
          languageHints: {
            executionCompleted: '완료 ({nodeId})', // 기존 키 — 면제
          },
        },
      });
      expect(res.status).toBe(201);
      createdTriggerIds.push(res.body.data.id);
    });
  });
});
