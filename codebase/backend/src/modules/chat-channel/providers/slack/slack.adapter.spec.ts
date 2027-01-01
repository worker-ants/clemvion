/**
 * SlackAdapter 단위 테스트 (Phase 2).
 * provider 식별자 + 핵심 함수 wiring + setupChannel + parseUpdate (parser 위임 검증).
 * Phase 3 의 renderNode / sendMessage 는 후속 turn 의 별 spec.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { SlackAdapter, replaceSopActionsBlocks } from './slack.adapter';
import { SlackClient } from './slack-client';
import {
  expectNoSecretInCalls,
  withMockedFetch,
} from '../../../../shared/testing/client-fetch';
import type { SecretResolverService } from '../../../secret-store/secret-resolver.service';
import type { ChatChannelConfig } from '../../types';

function makeSecretsMock(
  resolveImpl: () => Promise<string> = async () => 'xoxb-test-token',
): jest.Mocked<SecretResolverService> {
  return {
    resolve: jest.fn(resolveImpl),
    store: jest.fn(),
    rotate: jest.fn(),
    delete: jest.fn(),
    deleteByPrefix: jest.fn(),
    exists: jest.fn(),
  } as unknown as jest.Mocked<SecretResolverService>;
}

function makeClient(): SlackClient {
  return new SlackClient();
}

const SLACK_CONFIG: ChatChannelConfig = {
  provider: 'slack',
  botTokenRef: 'secret://triggers/t1/bot-token',
  inboundSigningRef: 'secret://triggers/t1/inbound-signing',
};

describe('SlackAdapter', () => {
  describe('식별자 + interface wiring', () => {
    it('provider 식별자 = "slack"', () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      expect(adapter.provider).toBe('slack');
    });

    it('ChatChannelAdapter 핵심 함수 노출', () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      expect(typeof adapter.setupChannel).toBe('function');
      expect(typeof adapter.teardownChannel).toBe('function');
      expect(typeof adapter.parseUpdate).toBe('function');
      expect(typeof adapter.renderNode).toBe('function');
      expect(typeof adapter.sendMessage).toBe('function');
      expect(typeof adapter.ackInteraction).toBe('function');
    });

    it('escapeControlText — slack mrkdwn <>& 만 escape, 마침표는 그대로', () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      expect(adapter.escapeControlText('a & b <c>')).toBe(
        'a &amp; b &lt;c&gt;',
      );
      expect(adapter.escapeControlText('받을 수 없어요.')).toBe(
        '받을 수 없어요.',
      );
    });

    it('teardownChannel — no-op (R-S-2)', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await expect(
        adapter.teardownChannel(SLACK_CONFIG),
      ).resolves.toBeUndefined();
    });

    it('ackInteraction — response_url 이 없으면 no-op (3초 ack 는 defaultInteractionResponse 책임)', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await expect(
        adapter.ackInteraction(
          {
            conversationKey: 'C1',
            channelUserKey: 'U1',
            command: {
              kind: 'button_callback',
              callbackData: 'b',
              callbackQueryId: '',
            },
            idempotencyKey: 'k',
            receivedAt: '2026-05-24T00:00:00Z',
          },
          SLACK_CONFIG,
        ),
      ).resolves.toBeUndefined();
    });
  });

  // 근거: CLE-CHAT-SLACK 「인바운드 응답」 · Slack 공식 문서(Handling user interaction) — Interactivity 는
  // 3초 안 HTTP 200 을 받아야 하고 빈 본문으로 충분하다. NERV Task `CLE-T-FCBG91`.
  describe('defaultInteractionResponse (Interactivity 3초 ack)', () => {
    const adapter = new SlackAdapter(makeClient(), makeSecretsMock());

    it.each([
      ['block_actions', { type: 'block_actions' }],
      ['view_submission', { type: 'view_submission' }],
    ])('Interactivity(%s) 는 200 빈 본문이다', (_label, payload) => {
      expect(
        adapter.defaultInteractionResponse(
          { payload: JSON.stringify(payload) },
          SLACK_CONFIG,
        ),
      ).toEqual({});
    });

    it.each([
      ['Events API', { type: 'event_callback', event: { type: 'message' } }],
      ['url_verification', { type: 'url_verification', challenge: 'c' }],
      [
        'command 가 있는 Events API',
        { type: 'event_callback', command: '/workflow', text: 'start' },
      ],
      ['text 가 없는 슬래시 명령', { command: '/workflow' }],
      ['payload 가 문자열이 아님', { payload: { type: 'block_actions' } }],
      ['null', null],
      ['문자열 본문', 'payload=x'],
    ])('%s 에는 기본 응답이 없다', (_label, raw) => {
      expect(
        adapter.defaultInteractionResponse(raw, SLACK_CONFIG),
      ).toBeUndefined();
    });
  });

  // 근거: [Slack 어댑터](CLE-CHAT-SLACK) · Slack 공식 문서(url_verification) — Request URL 을 등록할 때 온
  // challenge 를 그대로 돌려줘야 한다. 판별은 어댑터가 하고 HooksService 는 어댑터 훅만 부른다.
  // NERV Task `CLE-T-NMTWSN` · `CLE-T-0JEQRY` 2번.
  describe('handshakeResponse (url_verification)', () => {
    const adapter = new SlackAdapter(makeClient(), makeSecretsMock());

    it('url_verification 에는 challenge 를 그대로 돌려준다', () => {
      expect(
        adapter.handshakeResponse(
          { type: 'url_verification', challenge: 'ch-1' },
          SLACK_CONFIG,
        ),
      ).toEqual({ body: { challenge: 'ch-1' } });
    });

    it.each([
      ['challenge 가 빈 문자열', { type: 'url_verification', challenge: '' }],
      [
        'challenge 가 문자열이 아님',
        { type: 'url_verification', challenge: 1 },
      ],
      ['challenge 가 없음', { type: 'url_verification' }],
      ['Events API', { type: 'event_callback', challenge: 'c' }],
      ['Interactivity', { payload: JSON.stringify({ type: 'block_actions' }) }],
      ['null', null],
    ])('%s 는 핸드셰이크가 아니다', (_label, raw) => {
      expect(adapter.handshakeResponse(raw, SLACK_CONFIG)).toBeUndefined();
    });
  });

  // 근거: [Slack 어댑터 「인바운드 응답」](CLE-CHAT-SLACK) · Slack 공식 문서(Slash commands) — 슬래시
  // 명령은 3초 안에 HTTP 200 을 받아야 사용자에게 오류가 보이지 않는다. 응답 모양은 Discord 슬래시 명령
  // 선례(2026-11-12, NERV Task `CLE-T-TSEP9G`)를 따른다. 본인에게만 보이는 메시지로 help 는 도움말,
  // 나머지는 공통 수신 문구다. NERV Task `CLE-T-MGZRRP`.
  describe('defaultInteractionResponse (슬래시 명령 3초 응답)', () => {
    const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
    const slash = (
      text: string,
      command = '/workflow',
    ): Record<string, unknown> => ({
      command,
      text,
      user_id: 'U1',
      channel_id: 'D1',
      team_id: 'T1',
      trigger_id: 'trg.001',
    });
    const ephemeral = (text: string) => ({
      body: { response_type: 'ephemeral', text },
    });
    const DEFAULT_HELP_KO = [
      '/workflow start - 새 대화 시작',
      '/workflow cancel - 진행 중인 대화 취소',
      '/workflow reply - 진행 중인 대화에 답장',
      '/workflow help - 도움말',
    ].join('\n');

    it.each(['help', '  help  ', 'help me'])(
      '"%s" 는 본인에게만 보이는 기본 도움말이다',
      (text) => {
        expect(
          adapter.defaultInteractionResponse(slash(text), SLACK_CONFIG),
        ).toEqual(ephemeral(DEFAULT_HELP_KO));
      },
    );

    it('기본 도움말은 요청에 담긴 명령 이름과 en locale 을 따른다', () => {
      expect(
        adapter.defaultInteractionResponse(slash('help', '/bot'), {
          ...SLACK_CONFIG,
          languageLocale: 'en',
        }),
      ).toEqual(
        ephemeral(
          [
            '/bot start - Start a new conversation',
            '/bot cancel - Cancel the active conversation',
            '/bot reply - Reply to the active conversation',
            '/bot help - Show help',
          ].join('\n'),
        ),
      );
    });

    it('languageHints.help 가 있으면 그 문구다', () => {
      expect(
        adapter.defaultInteractionResponse(slash('help'), {
          ...SLACK_CONFIG,
          languageHints: { help: '도움말 문구' },
        }),
      ).toEqual(ephemeral('도움말 문구'));
    });

    it('빈 languageHints.help 는 무시하고 기본 도움말을 쓴다', () => {
      expect(
        adapter.defaultInteractionResponse(slash('help'), {
          ...SLACK_CONFIG,
          languageHints: { help: '' },
        }),
      ).toEqual(ephemeral(DEFAULT_HELP_KO));
    });

    it('문구의 mrkdwn 제어 문자(& < >)는 escape 한다', () => {
      expect(
        adapter.defaultInteractionResponse(slash('help'), {
          ...SLACK_CONFIG,
          languageHints: { help: 'a & <b>' },
        }),
      ).toEqual(ephemeral('a &amp; &lt;b&gt;'));
    });

    it.each(['', 'start', 'cancel', 'reply hello', 'hi there', 'Help'])(
      '"%s" 는 본인에게만 보이는 수신 문구다',
      (text) => {
        expect(
          adapter.defaultInteractionResponse(slash(text), SLACK_CONFIG),
        ).toEqual(ephemeral('요청을 받았습니다.'));
      },
    );

    it('languageHints.commandReceived 와 en locale 을 따른다', () => {
      expect(
        adapter.defaultInteractionResponse(slash('start'), {
          ...SLACK_CONFIG,
          languageHints: { commandReceived: '접수했어요' },
        }),
      ).toEqual(ephemeral('접수했어요'));
      expect(
        adapter.defaultInteractionResponse(slash('cancel'), {
          ...SLACK_CONFIG,
          languageLocale: 'en',
        }),
      ).toEqual(ephemeral('Request received.'));
    });

    // HooksService.notifyNoActiveExecution 은 commandReceived 자리를 noActiveExecution 안내로 바꿔 이 메서드를
    // 다시 부른다. cancel 응답이 그 키를 읽고 escape 한다는 계약을 여기서 고정한다(NERV Task `CLE-T-A78V0M`).
    it('cancel 응답은 바꾼 commandReceived 를 mrkdwn escape 해서 싣는다', () => {
      expect(
        adapter.defaultInteractionResponse(slash('cancel'), {
          ...SLACK_CONFIG,
          languageHints: { commandReceived: '진행 중인 대화가 없습니다 <&>' },
        }),
      ).toEqual(ephemeral('진행 중인 대화가 없습니다 &lt;&amp;&gt;'));
    });

    // NERV Task CLE-T-JK3ERX — 슬래시 명령도 DM 에서만 받는다(R-S-4). DM 밖에서 친 명령은 하위 명령과
    // 상관없이 본인에게만 보이는 groupChatRefusal 안내로 답한다.
    describe('DM 밖 채널', () => {
      const inChannel = (
        text: string,
        channel: Record<string, unknown>,
      ): Record<string, unknown> => ({ ...slash(text), ...channel });
      const CHANNELS: Array<[string, Record<string, unknown>]> = [
        ['공개 채널', { channel_id: 'C1', channel_name: 'general' }],
        ['비공개 채널', { channel_id: 'G1', channel_name: 'privategroup' }],
        ['그룹 DM(mpim)', { channel_id: 'G2', channel_name: 'mpdm-a--b-1' }],
      ];

      it.each(
        CHANNELS.flatMap(([label, channel]) =>
          ['', 'start', 'cancel', 'reply hi', 'help'].map(
            (text) => [label, text, channel] as const,
          ),
        ),
      )('%s 의 "%s" → 기본 groupChatRefusal 안내', (_label, text, channel) => {
        expect(
          adapter.defaultInteractionResponse(
            inChannel(text, channel),
            SLACK_CONFIG,
          ),
        ).toEqual(ephemeral('이 봇은 1:1 대화만 지원합니다.'));
      });

      it('languageHints.groupChatRefusal 이 있으면 그 문구를 escape 해서 쓴다', () => {
        expect(
          adapter.defaultInteractionResponse(
            inChannel('start', { channel_id: 'C1', channel_name: 'general' }),
            {
              ...SLACK_CONFIG,
              languageHints: { groupChatRefusal: 'DM <만> & 돼요' },
            },
          ),
        ).toEqual(ephemeral('DM &lt;만&gt; &amp; 돼요'));
      });

      it('빈 languageHints.groupChatRefusal 은 무시한다', () => {
        expect(
          adapter.defaultInteractionResponse(
            inChannel('start', { channel_id: 'C1', channel_name: 'general' }),
            { ...SLACK_CONFIG, languageHints: { groupChatRefusal: '' } },
          ),
        ).toEqual(ephemeral('이 봇은 1:1 대화만 지원합니다.'));
      });

      it('DM(channel_name directmessage)은 지금처럼 수신 문구다', () => {
        expect(
          adapter.defaultInteractionResponse(
            inChannel('start', {
              channel_id: 'D9',
              channel_name: 'directmessage',
            }),
            SLACK_CONFIG,
          ),
        ).toEqual(ephemeral('요청을 받았습니다.'));
      });
    });
  });

  describe('setupChannel — auth.test 결과를 botIdentity 로 캐시 (Phase 2)', () => {
    it('정상 — auth.test ok → configUpdates.botIdentity 채움', async () => {
      const client = makeClient();
      jest.spyOn(client, 'authTest').mockResolvedValue({
        ok: true,
        team_id: 'T123',
        user_id: 'U456',
        user: 'workflow_bot',
        bot_id: 'B789',
      });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      const result = await adapter.setupChannel(SLACK_CONFIG, 'https://x/hook');
      expect(result.configUpdates?.botIdentity).toMatchObject({
        username: 'workflow_bot',
        teamId: 'T123',
      });
      expect(typeof result.configUpdates?.botIdentity?.botId).toBe('number');
      // Slack 은 provider-issued — issuedInboundSigning 비움.
      expect(result.issuedInboundSigning).toBeUndefined();
    });

    it('botTokenRef 미설정 → throw', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await expect(
        adapter.setupChannel({ provider: 'slack' }, 'https://x/hook'),
      ).rejects.toThrow(/botTokenRef/);
    });

    it('auth.test ok=false → throw', async () => {
      const client = makeClient();
      jest.spyOn(client, 'authTest').mockResolvedValue({
        ok: false,
        error: 'invalid_auth',
      });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await expect(
        adapter.setupChannel(SLACK_CONFIG, 'https://x/hook'),
      ).rejects.toThrow(/invalid_auth/);
    });

    /**
     * §1.1.2 — 자격 증명 거부만 `code` 를 부착한다.
     *
     * Slack 은 이 거부를 대개 **HTTP 200 + `{ok:false, error}`** 로 알린다. status 로는 가를 수
     * 없어서 `error` 값을 본다.
     */
    const thrownFor = async (error: string): Promise<unknown> => {
      const client = makeClient();
      jest.spyOn(client, 'authTest').mockResolvedValue({ ok: false, error });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      return adapter
        .setupChannel(SLACK_CONFIG, 'https://x/hook')
        .then(() => null)
        .catch((err: unknown) => err);
    };

    it.each([
      'invalid_auth',
      'not_authed',
      'account_inactive',
      'token_revoked',
      'token_expired',
    ])('auth.test error=%s → code BOT_TOKEN_INVALID 부착', async (error) => {
      expect(await thrownFor(error)).toMatchObject({
        code: 'BOT_TOKEN_INVALID',
        message: expect.stringContaining(error),
      });
    });

    it('ratelimited 처럼 자격 증명과 무관한 실패는 code 미부착 (호출자가 502)', async () => {
      const err = await thrownFor('ratelimited');
      expect(err).toBeInstanceOf(Error);
      expect((err as { code?: unknown }).code).toBeUndefined();
    });

    /**
     * 본문이 JSON 이 아닌 4xx. 클라이언트는 `error` 를 `HTTP <status>` 로 합성하고 status 를 함께
     * 싣는다. 어댑터는 그 status 로 판정한다(NERV Task `CLE-T-PDWFV8`). 호출자는 message 를 보지
     * 않으므로 이 배선이 끊기면 401 이 502 가 된다. 그래서 실제 클라이언트에 fetch 만 바꿔 넣는다.
     */
    const thrownForPlainText = async (status: number): Promise<unknown> => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: false,
        status,
        headers: { get: () => null },
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
      });
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      const { result } = await withMockedFetch(fetchMock, () =>
        adapter
          .setupChannel(SLACK_CONFIG, 'https://x/hook')
          .then(() => null)
          .catch((err: unknown) => err),
      );
      return result;
    };

    it.each([401, 403])(
      '비 JSON 4xx %i → code BOT_TOKEN_INVALID 부착',
      async (status) => {
        expect(await thrownForPlainText(status)).toMatchObject({
          code: 'BOT_TOKEN_INVALID',
          message: `Slack auth.test failed: HTTP ${status}`,
        });
      },
    );

    it('비 JSON 4xx 404 → code 미부착 (호출자가 502)', async () => {
      const err = await thrownForPlainText(404);
      expect(err).toBeInstanceOf(Error);
      expect((err as { code?: unknown }).code).toBeUndefined();
    });

    it('user_id / bot_id 모두 없음 → throw', async () => {
      const client = makeClient();
      jest.spyOn(client, 'authTest').mockResolvedValue({ ok: true });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await expect(
        adapter.setupChannel(SLACK_CONFIG, 'https://x/hook'),
      ).rejects.toThrow();
    });
  });

  describe('parseUpdate — parser 위임 + pure 계약', () => {
    it('Events API DM message → text_message', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      const upd = await adapter.parseUpdate(
        {
          type: 'event_callback',
          event_id: 'Ev1',
          event: {
            type: 'message',
            channel: 'D1',
            channel_type: 'im',
            user: 'U1',
            text: 'hi',
          },
        },
        SLACK_CONFIG,
      );
      expect(upd?.command).toEqual({ kind: 'text_message', text: 'hi' });
    });

    it('url_verification → null (caller 가 challenge 응답)', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      const upd = await adapter.parseUpdate(
        { type: 'url_verification', challenge: 'x' },
        SLACK_CONFIG,
      );
      expect(upd).toBeNull();
    });
  });

  describe('renderNode (Phase 3) — renderer 위임', () => {
    it('ai_message → text ChannelMessage', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      const msgs = await adapter.renderNode(
        {
          type: 'execution.ai_message',
          executionId: 'e',
          triggerId: 't',
          workflowId: 'w',
          seq: 1,
          timestamp: '2026-05-24T00:00:00Z',
          message: 'hi',
          turnCount: 1,
        },
        SLACK_CONFIG,
      );
      expect(msgs[0].body).toEqual({ kind: 'text', text: 'hi' });
    });
  });

  describe('sendMessage (Phase 3)', () => {
    it('text → chat.postMessage 호출', async () => {
      const client = makeClient();
      const spy = jest
        .spyOn(client, 'chatPostMessage')
        .mockResolvedValue({ ok: true, channel: 'D1', ts: '123.456' });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      const result = await adapter.sendMessage(
        { conversationKey: 'D1', body: { kind: 'text', text: 'hi' } },
        SLACK_CONFIG,
      );
      expect(spy).toHaveBeenCalledWith(
        'xoxb-test-token',
        expect.objectContaining({ channel: 'D1', text: 'hi' }),
      );
      expect(result.externalMsgId).toBe('123.456');
    });

    it('buttons → Block Kit actions 포함', async () => {
      const client = makeClient();
      const spy = jest
        .spyOn(client, 'chatPostMessage')
        .mockResolvedValue({ ok: true, channel: 'D1', ts: '1.2' });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'D1',
          body: {
            kind: 'buttons',
            text: '선택?',
            buttons: [
              { id: 'b1', label: 'OK', type: 'callback', style: 'primary' },
            ],
          },
        },
        SLACK_CONFIG,
      );
      const call = spy.mock.calls[0][1];
      expect(call.text).toBe('선택?');
      expect(Array.isArray(call.blocks)).toBe(true);
    });

    it('typing → no-op (R-S-5, Slack Web API 미지원)', async () => {
      const client = makeClient();
      const spy = jest.spyOn(client, 'chatPostMessage');
      const adapter = new SlackAdapter(client, makeSecretsMock());
      const result = await adapter.sendMessage(
        { conversationKey: 'D1', body: { kind: 'typing' } },
        SLACK_CONFIG,
      );
      expect(spy).not.toHaveBeenCalled();
      expect(result.externalMsgId).toBe('');
    });

    it('chat.postMessage ok=false → throw', async () => {
      const client = makeClient();
      jest
        .spyOn(client, 'chatPostMessage')
        .mockResolvedValue({ ok: false, error: 'channel_not_found' });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await expect(
        adapter.sendMessage(
          { conversationKey: 'D1', body: { kind: 'text', text: 'hi' } },
          SLACK_CONFIG,
        ),
      ).rejects.toThrow(/channel_not_found/);
    });

    it('conversationKey 누락 → throw', async () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await expect(
        adapter.sendMessage(
          { conversationKey: '', body: { kind: 'text', text: 'hi' } },
          SLACK_CONFIG,
        ),
      ).rejects.toThrow(/conversationKey/);
    });

    it('form_modal → __open_form__ 버튼 actions block', async () => {
      const client = makeClient();
      const spy = jest
        .spyOn(client, 'chatPostMessage')
        .mockResolvedValue({ ok: true, channel: 'D1', ts: '9.9' });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'D1',
          body: {
            kind: 'form_modal',
            openLabel: '양식 작성하기',
            formConfig: {},
          },
        },
        SLACK_CONFIG,
      );
      const call = spy.mock.calls[0][1];
      expect(call.text).toBe('양식 작성하기');
      const block = (call.blocks as Array<Record<string, unknown>>)[0];
      const el = (block.elements as Array<Record<string, unknown>>)[0];
      expect(el.action_id).toBe('__open_form__');
    });
  });

  describe('§4.1 openFormModal', () => {
    it('views.open 호출 — view blocks block_id = field name + private_metadata=conversationKey', async () => {
      const client = makeClient();
      const spy = jest
        .spyOn(client, 'viewsOpen')
        .mockResolvedValue({ ok: true });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      const result = await adapter.openFormModal({
        config: SLACK_CONFIG,
        openContext: { triggerId: 'trg.x' },
        fields: [
          { name: 'email', label: 'Email', type: 'email', required: true },
          {
            name: 'role',
            label: 'Role',
            type: 'select',
            options: [{ label: 'Admin', value: 'admin' }],
          },
        ],
        conversationKey: 'D1',
        nodeId: 'node-1',
      });
      expect(result.httpResponse).toBeUndefined();
      const [token, payload] = spy.mock.calls[0];
      expect(token).toBe('xoxb-test-token');
      expect(payload.trigger_id).toBe('trg.x');
      const view = payload.view as {
        callback_id: string;
        private_metadata: string;
        blocks: Array<{ block_id: string }>;
      };
      expect(view.callback_id).toBe('clemvion_form');
      expect(view.private_metadata).toBe('D1');
      expect(view.blocks.map((b) => b.block_id)).toEqual(['email', 'role']);
    });
  });

  describe('§4.1 buildFormSubmissionResponse', () => {
    it('validationError → response_action errors (block_id 키)', () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      const r = adapter.buildFormSubmissionResponse({
        config: SLACK_CONFIG,
        validationError: { field: 'email', message: '형식 오류' },
      });
      expect(r.httpResponse).toEqual({
        response_action: 'errors',
        errors: { email: '형식 오류' },
      });
    });

    it('성공 (validationError 없음) → 빈 body', () => {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      const r = adapter.buildFormSubmissionResponse({ config: SLACK_CONFIG });
      expect(r.httpResponse).toBeUndefined();
    });
  });

  // C-12 §4.1 / R-S-7: file_shared → files.info 보강.
  describe('enrichInbound (file_upload → files.info)', () => {
    it('file_upload → mimeType/filename/urlPrivate 보강', async () => {
      const client = makeClient();
      jest.spyOn(client, 'filesInfo').mockResolvedValue({
        ok: true,
        file: {
          id: 'F1',
          name: 'photo.png',
          mimetype: 'image/png',
          url_private: 'https://files.slack.com/F1/photo.png',
        },
      });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      const enriched = await adapter.enrichInbound(
        {
          conversationKey: 'C1',
          channelUserKey: 'U1',
          command: {
            kind: 'file_upload',
            fileId: 'F1',
            mimeType: 'application/octet-stream',
          },
          idempotencyKey: 'e1',
          receivedAt: '2026-06-03T00:00:00Z',
        },
        SLACK_CONFIG,
      );
      expect(enriched.command).toEqual({
        kind: 'file_upload',
        fileId: 'F1',
        mimeType: 'image/png',
        filename: 'photo.png',
        urlPrivate: 'https://files.slack.com/F1/photo.png',
      });
    });

    it('file_upload 외 command 는 그대로 반환 (files.info 미호출)', async () => {
      const client = makeClient();
      const spy = jest.spyOn(client, 'filesInfo');
      const adapter = new SlackAdapter(client, makeSecretsMock());
      const update = {
        conversationKey: 'C1',
        channelUserKey: 'U1',
        command: { kind: 'text_message' as const, text: 'hi' },
        idempotencyKey: 'e2',
        receivedAt: '2026-06-03T00:00:00Z',
      };
      const out = await adapter.enrichInbound(update, SLACK_CONFIG);
      expect(out).toBe(update);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  // C-12 §4.2: button_callback + response_url → replace_original POST.
  describe('ackInteraction (response_url 비동기 갱신)', () => {
    it('responseUrl 있으면 replace_original POST', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await adapter.ackInteraction(
        {
          conversationKey: 'C1',
          channelUserKey: 'U1',
          command: {
            kind: 'button_callback',
            callbackData: 'b1',
            callbackQueryId: '',
          },
          idempotencyKey: 'k',
          receivedAt: '2026-06-03T00:00:00Z',
          responseUrl: 'https://hooks.slack.com/actions/resp',
        },
        SLACK_CONFIG,
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://hooks.slack.com/actions/resp',
        expect.objectContaining({ method: 'POST' }),
      );
      const body = JSON.parse(
        (fetchSpy.mock.calls[0][1] as { body: string }).body,
      );
      expect(body.replace_original).toBe(true);
      fetchSpy.mockRestore();
    });

    // NERV Task `CLE-T-J8M86K` — 빈 문자열 덮어쓰기는 「없는 것」 이라 기본 문구로 넘어간다.
    it('selectionDone 이 빈 문자열이면 선택 완료 기본 문구로 갱신한다', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
      try {
        const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
        await adapter.ackInteraction(
          {
            conversationKey: 'C1',
            channelUserKey: 'U1',
            command: {
              kind: 'button_callback',
              callbackData: 'b1',
              callbackQueryId: '',
            },
            idempotencyKey: 'k',
            receivedAt: '2026-06-03T00:00:00Z',
            responseUrl: 'https://hooks.slack.com/actions/resp',
          },
          { ...SLACK_CONFIG, languageHints: { selectionDone: '' } },
        );
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const body = JSON.parse(
          (fetchSpy.mock.calls[0][1] as { body: string }).body,
        ) as { text: string };
        expect(body.text).toBe('선택 완료');
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('responseUrl 없으면 noop (fetch 미호출)', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch');
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await adapter.ackInteraction(
        {
          conversationKey: 'C1',
          channelUserKey: 'U1',
          command: {
            kind: 'button_callback',
            callbackData: 'b1',
            callbackQueryId: '',
          },
          idempotencyKey: 'k',
          receivedAt: '2026-06-03T00:00:00Z',
        },
        SLACK_CONFIG,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });
  });

  // NERV Task `CLE-T-4E7W5Y` — 서명 비밀은 트리거를 만드는 사용자가 정하므로 서명을 통과한 본문의 response_url 도 믿지 않는다.
  describe('ackInteraction 은 response_url 이 Slack 주소일 때만 요청한다', () => {
    const buttonUpdate = (responseUrl: string) => ({
      conversationKey: 'C1',
      channelUserKey: 'U1',
      command: {
        kind: 'button_callback' as const,
        callbackData: 'b1',
        callbackQueryId: '',
      },
      idempotencyKey: 'k',
      receivedAt: '2027-01-01T00:00:00Z',
      responseUrl,
    });

    const ack = (responseUrl: string, fetchMock: jest.Mock) =>
      withMockedFetch(fetchMock, () =>
        new SlackAdapter(makeClient(), makeSecretsMock()).ackInteraction(
          buttonUpdate(responseUrl),
          SLACK_CONFIG,
        ),
      );

    it.each([
      ['사설 주소', 'https://10.0.0.5/actions/resp'],
      ['클라우드 메타데이터 주소', 'https://169.254.169.254/latest/meta-data'],
      ['루프백', 'https://127.0.0.1/actions/resp'],
      ['IPv6 루프백', 'https://[::1]/actions/resp'],
      ['localhost', 'https://localhost/actions/resp'],
      ['http 프로토콜', 'http://hooks.slack.com/actions/resp'],
      ['https 밖 프로토콜', 'ftp://hooks.slack.com/actions/resp'],
      ['다른 호스트', 'https://example.test/actions/resp'],
      ['Slack 의 다른 하위 도메인', 'https://files.slack.com/actions/resp'],
      ['뒤에 이어 붙인 호스트', 'https://hooks.slack.com.example.test/resp'],
      ['앞에 이어 붙인 호스트', 'https://evilhooks.slack.com/resp'],
      ['사용자 정보로 위장한 호스트', 'https://hooks.slack.com@10.0.0.5/resp'],
      ['사용자 정보가 든 주소', 'https://user:pw@hooks.slack.com/resp'],
      ['사용자 이름만 든 주소', 'https://user@hooks.slack.com/resp'],
      ['비밀번호만 든 주소', 'https://:pw@hooks.slack.com/resp'],
      ['다른 포트', 'https://hooks.slack.com:8443/actions/resp'],
      ['주소가 아닌 문자열', 'not a url'],
    ])('거절하고 경고만 남긴다: %s', async (_label, responseUrl) => {
      const fetchMock = jest.fn().mockResolvedValue(new Response('{}'));
      const { warnCalls } = await ack(responseUrl, fetchMock);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(warnCalls).toHaveLength(1);
    });

    it('거절 경고에 프로토콜과 호스트만 남기고 경로 · 쿼리 · 사용자 정보를 싣지 않는다', async () => {
      const { warnCalls } = await ack(
        'https://user-part:pw-part@10.0.0.5/path-part?q=query-part',
        jest.fn(),
      );
      expect(JSON.stringify(warnCalls)).toContain('https://10.0.0.5');
      expectNoSecretInCalls(warnCalls, [
        'user-part',
        'pw-part',
        'path-part',
        'query-part',
      ]);
    });

    it('거절 경고에 싣는 주소를 100자로 자른다', async () => {
      const host = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.test`;
      const { warnCalls } = await ack(`https://${host}/resp`, jest.fn());
      const logged = `https://${host}`;
      expect(JSON.stringify(warnCalls)).toContain(logged.slice(0, 100));
      expect(JSON.stringify(warnCalls)).not.toContain(logged.slice(0, 101));
    });

    it.each([
      'https://hooks.slack.com/actions/T1/1/abc',
      'https://hooks.slack.com:443/actions/T1/1/abc',
      'https://HOOKS.slack.com/actions/T1/1/abc',
    ])('Slack 주소 %s 는 그대로 요청한다', async (responseUrl) => {
      const fetchMock = jest.fn().mockResolvedValue(new Response('{}'));
      const { warnCalls } = await ack(responseUrl, fetchMock);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        responseUrl,
        expect.objectContaining({ method: 'POST' }),
      );
      expect(warnCalls).toHaveLength(0);
    });

    it('Slack 주소가 리다이렉트로 답해도 따라가지 않는다', async () => {
      const hits: string[] = [];
      const server = createServer((req, res) => {
        hits.push(req.url ?? '');
        if (req.url === '/actions/resp') {
          res.writeHead(307, { location: '/internal' }).end();
          return;
        }
        res.writeHead(200).end('{}');
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const { port } = server.address() as AddressInfo;
      const realFetch = global.fetch;
      // 요청 옵션은 그대로 두고 목적지만 로컬 서버로 바꾼다. 외부로 나가는 요청은 없다.
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation((input, init) =>
          realFetch(
            `http://127.0.0.1:${port}${new URL(input as string).pathname}`,
            init,
          ),
        );
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await new SlackAdapter(makeClient(), makeSecretsMock()).ackInteraction(
          buttonUpdate('https://hooks.slack.com/actions/resp'),
          SLACK_CONFIG,
        );
        expect(hits).toEqual(['/actions/resp']);
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
        warnSpy.mockRestore();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  // C-12 §5.4: image → files.uploadV2 (실패 시 text fallback).
  describe('sendMessage(image) → files.uploadV2', () => {
    it('image bytes → filesUploadV2 호출', async () => {
      const client = makeClient();
      const uploadSpy = jest
        .spyOn(client, 'filesUploadV2')
        .mockResolvedValue({ ok: true });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'C1',
          body: {
            kind: 'image',
            bytes: Buffer.from('PNGDATA'),
            caption: 'chart',
            fallbackText: 'chart fallback',
          },
        },
        SLACK_CONFIG,
      );
      expect(uploadSpy).toHaveBeenCalledWith(
        'xoxb-test-token',
        expect.objectContaining({ channel_id: 'C1', initial_comment: 'chart' }),
      );
    });

    it('filesUploadV2 실패 → chat.postMessage text fallback', async () => {
      const client = makeClient();
      jest
        .spyOn(client, 'filesUploadV2')
        .mockResolvedValue({ ok: false, error: 'upload_failed' });
      const postSpy = jest
        .spyOn(client, 'chatPostMessage')
        .mockResolvedValue({ ok: true, channel: 'C1', ts: '1.1' });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'C1',
          body: {
            kind: 'image',
            bytes: Buffer.from('PNGDATA'),
            fallbackText: 'chart fallback',
          },
        },
        SLACK_CONFIG,
      );
      expect(postSpy).toHaveBeenCalledWith(
        'xoxb-test-token',
        expect.objectContaining({ channel: 'C1', text: 'chart fallback' }),
      );
    });
  });
});

// CLE-CHAT-SLACK-OUTBOUND 「SOP 확인 카드와 선택지」(NERV Task CLE-T-E1J87C).
describe('SlackAdapter — SOP 확인 카드 · 선택지', () => {
  const CARD_BLOCKS = [
    { type: 'section', text: { type: 'mrkdwn', text: '주문 취소\n\n요약' } },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: '확정' },
          value: 'sc:c:1:c1:a1',
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: '취소' },
          value: 'sc:x:1:c1:a1',
        },
      ],
    },
  ];

  function sopUpdate(overrides: Record<string, unknown> = {}) {
    return {
      conversationKey: 'C1',
      channelUserKey: 'U1',
      command: {
        kind: 'button_callback' as const,
        callbackData: 'sc:c:1:c1:a1',
        callbackQueryId: '',
      },
      idempotencyKey: 'k',
      receivedAt: '2026-12-13T00:00:00Z',
      responseUrl: 'https://hooks.slack.com/actions/resp',
      messageBlocks: CARD_BLOCKS,
      clickedLabel: '확정',
      ...overrides,
    };
  }

  it('SOP 버튼도 response_url 이 Slack 주소가 아니면 요청하지 않는다', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('{}'));
    const { warnCalls } = await withMockedFetch(fetchMock, () =>
      new SlackAdapter(makeClient(), makeSecretsMock()).ackInteraction(
        sopUpdate({ responseUrl: 'https://10.0.0.5/actions/resp' }),
        SLACK_CONFIG,
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnCalls).toHaveLength(1);
  });

  it('SOP 버튼 클릭 → 카드 문구를 남기고 actions 블록만 «선택: 확정» context 블록으로 바꾼다', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    try {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await adapter.ackInteraction(sopUpdate(), SLACK_CONFIG);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = JSON.parse(
        (fetchSpy.mock.calls[0][1] as { body: string }).body,
      ) as { replace_original: boolean; text: string; blocks: unknown[] };
      expect(body.replace_original).toBe(true);
      expect(body.text).toBe('선택: 확정');
      expect(body.blocks).toEqual([
        CARD_BLOCKS[0],
        {
          type: 'context',
          elements: [{ type: 'plain_text', text: '선택: 확정' }],
        },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('접두는 languageHints.sopSelectedPrefix · languageLocale 을 따른다', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    try {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await adapter.ackInteraction(
        sopUpdate({
          command: {
            kind: 'button_callback',
            callbackData: 'sp:c1:refund',
            callbackQueryId: '',
          },
          clickedLabel: '환불',
        }),
        { ...SLACK_CONFIG, languageLocale: 'en' },
      );
      const body = JSON.parse(
        (fetchSpy.mock.calls[0][1] as { body: string }).body,
      ) as { text: string };
      expect(body.text).toBe('Selected: 환불');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('원본 블록이 없으면 카드 문구를 지우지 않도록 고쳐 쓰지 않는다', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    try {
      const adapter = new SlackAdapter(makeClient(), makeSecretsMock());
      await adapter.ackInteraction(
        sopUpdate({ messageBlocks: undefined }),
        SLACK_CONFIG,
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('replaceSopActionsBlocks — 첫 actions 자리에 context 하나, 나머지 actions 는 뺀다', () => {
    const section = { type: 'section', text: { type: 'mrkdwn', text: 'q' } };
    expect(
      replaceSopActionsBlocks(
        [
          section,
          { type: 'actions', elements: [] },
          { type: 'actions', elements: [] },
        ],
        '선택: A',
      ),
    ).toEqual([
      section,
      { type: 'context', elements: [{ type: 'plain_text', text: '선택: A' }] },
    ]);
  });

  it('SOP 선택지 버튼은 25개마다 actions 블록을 잇고, Presentation 버튼은 25개에서 자른다', async () => {
    const client = makeClient();
    const spy = jest
      .spyOn(client, 'chatPostMessage')
      .mockResolvedValue({ ok: true, channel: 'D1', ts: '1.2' });
    const adapter = new SlackAdapter(client, makeSecretsMock());
    const sopButtons = Array.from({ length: 27 }, (_, i) => ({
      id: `sp:c1:p${i}`,
      label: `절차 ${i}`,
      type: 'callback' as const,
      style: 'none' as const,
    }));
    await adapter.sendMessage(
      {
        conversationKey: 'D1',
        body: { kind: 'buttons', text: '골라 주세요', buttons: sopButtons },
      },
      SLACK_CONFIG,
    );
    const sopBlocks = spy.mock.calls[0][1].blocks as Array<{
      type: string;
      elements?: unknown[];
    }>;
    expect(sopBlocks.map((b) => b.type)).toEqual([
      'section',
      'actions',
      'actions',
    ]);
    expect(sopBlocks[1].elements).toHaveLength(25);
    expect(sopBlocks[2].elements).toHaveLength(2);

    const uuidButtons = sopButtons.map((b, i) => ({
      ...b,
      id: `0b8c5a52-6d0e-4f0e-9c3b-${String(i).padStart(12, '0')}`,
    }));
    await adapter.sendMessage(
      {
        conversationKey: 'D1',
        body: { kind: 'buttons', text: '선택?', buttons: uuidButtons },
      },
      SLACK_CONFIG,
    );
    const presBlocks = spy.mock.calls[1][1].blocks as Array<{
      type: string;
      elements?: unknown[];
    }>;
    expect(presBlocks.map((b) => b.type)).toEqual(['section', 'actions']);
    expect(presBlocks[1].elements).toHaveLength(25);
  });

  describe('buildActionsBlocks 경계', () => {
    type Block = { type: string; elements?: Array<Record<string, unknown>> };
    const sopButton = (i: number) => ({
      id: `sp:c1:p${i}`,
      label: `절차 ${i}`,
      type: 'callback' as const,
      style: 'none' as const,
    });
    const presButton = (i: number) => ({
      id: `0b8c5a52-6d0e-4f0e-9c3b-${String(i).padStart(12, '0')}`,
      label: `버튼 ${i}`,
      type: 'callback' as const,
      style: 'none' as const,
    });
    const linkButton = (i: number) => ({
      id: `link-${i}`,
      label: `링크 ${i}`,
      type: 'link' as const,
      url: `https://example.com/${i}`,
      style: 'none' as const,
    });

    async function blocksOf(
      buttons: Array<ReturnType<typeof sopButton | typeof linkButton>>,
    ): Promise<Block[]> {
      const client = makeClient();
      const spy = jest
        .spyOn(client, 'chatPostMessage')
        .mockResolvedValue({ ok: true, channel: 'D1', ts: '1.2' });
      const adapter = new SlackAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'D1',
          body: { kind: 'buttons', text: '골라 주세요', buttons },
        },
        SLACK_CONFIG,
      );
      return spy.mock.calls[0][1].blocks as Block[];
    }

    it('SOP 버튼 25개는 actions 블록 하나에 담고 26개는 둘로 잇는다', async () => {
      const at25 = await blocksOf(
        Array.from({ length: 25 }, (_, i) => sopButton(i)),
      );
      expect(at25.map((b) => b.type)).toEqual(['section', 'actions']);
      expect(at25[1].elements).toHaveLength(25);

      const at26 = await blocksOf(
        Array.from({ length: 26 }, (_, i) => sopButton(i)),
      );
      expect(at26.map((b) => b.type)).toEqual([
        'section',
        'actions',
        'actions',
      ]);
      expect(at26[1].elements).toHaveLength(25);
      expect(at26[2].elements).toHaveLength(1);
    });

    it('SOP 버튼과 일반 버튼이 섞이면 SOP 로 보지 않고 25개에서 자른다', async () => {
      const blocks = await blocksOf([
        ...Array.from({ length: 20 }, (_, i) => sopButton(i)),
        ...Array.from({ length: 6 }, (_, i) => presButton(i)),
      ]);
      expect(blocks.map((b) => b.type)).toEqual(['section', 'actions']);
      expect(blocks[1].elements).toHaveLength(25);
    });

    it('링크 버튼은 url 요소로 그리고, 링크가 섞이면 SOP 로 보지 않고 25개에서 자른다', async () => {
      const linkOnly = await blocksOf([linkButton(1)]);
      expect(linkOnly[1].elements?.[0]).toEqual({
        type: 'button',
        text: { type: 'plain_text', text: '링크 1' },
        url: 'https://example.com/1',
      });

      const mixed = await blocksOf([
        ...Array.from({ length: 25 }, (_, i) => sopButton(i)),
        linkButton(2),
      ]);
      expect(mixed.map((b) => b.type)).toEqual(['section', 'actions']);
      expect(mixed[1].elements).toHaveLength(25);
    });
  });
});
