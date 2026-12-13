/**
 * TelegramAdapter 단위 테스트.
 *
 * [ai-review W4] TelegramAdapter (setupChannel / teardownChannel / sendMessage / ackInteraction) 미테스트.
 * Spec [providers/telegram.md §3]: Bot API 호출 매핑.
 * CCH-SE-02: inboundSigning 발급 및 저장 검증.
 * Secret store 통합: botTokenRef → SecretResolverService.resolve() 경유 (SUMMARY#25).
 */
import {
  TELEGRAM_ANSWERED_CALLBACK_MAX,
  TELEGRAM_ANSWERED_CALLBACK_TTL_MS,
  TelegramAdapter,
} from './telegram.adapter';
import {
  TelegramClient,
  TelegramApiResponse,
  TelegramGetMeResult,
} from './telegram-client';
import { SecretResolverService } from '../../../secret-store/secret-resolver.service';
import { withMockedFetch } from '../../../../shared/testing/client-fetch';
import { ChatChannelConfig, ChannelUpdate, ChannelMessage } from '../../types';

const makeMockClient = (): jest.Mocked<TelegramClient> =>
  ({
    setWebhook: jest.fn(),
    deleteWebhook: jest.fn(),
    getMe: jest.fn(),
    sendMessage: jest.fn(),
    sendPhoto: jest.fn(),
    sendChatAction: jest.fn(),
    answerCallbackQuery: jest.fn(),
    editMessageReplyMarkup: jest.fn(),
  }) as unknown as jest.Mocked<TelegramClient>;

const BOT_TOKEN_PLAIN = 'test-bot-token-123';
const BOT_TOKEN_REF = 'secret://triggers/t1/bot-token';

/** SecretResolverService mock: BOT_TOKEN_REF → BOT_TOKEN_PLAIN, 그 외 throw. */
const makeSecretsMock = (): jest.Mocked<SecretResolverService> =>
  ({
    resolve: jest.fn(async (ref: string) => {
      if (ref === BOT_TOKEN_REF) return BOT_TOKEN_PLAIN;
      throw new Error(`Unexpected resolve ref: ${ref}`);
    }),
    store: jest.fn().mockResolvedValue(undefined),
    rotate: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    deleteByPrefix: jest.fn().mockResolvedValue(0),
    exists: jest.fn().mockResolvedValue(false),
  }) as unknown as jest.Mocked<SecretResolverService>;

const baseConfig: ChatChannelConfig = {
  provider: 'telegram',
  botTokenRef: BOT_TOKEN_REF,
  botIdentity: undefined,
  uiMapping: undefined,
  rateLimitPerMinute: undefined,
  languageHints: undefined,
};

const okResult = <T>(result: T): TelegramApiResponse<T> => ({
  ok: true,
  result,
});

const failResult = (description: string): TelegramApiResponse<never> => ({
  ok: false,
  description,
  error_code: 400,
});

describe('TelegramAdapter', () => {
  let adapter: TelegramAdapter;
  let client: jest.Mocked<TelegramClient>;
  let secrets: jest.Mocked<SecretResolverService>;

  beforeEach(() => {
    client = makeMockClient();
    secrets = makeSecretsMock();
    adapter = new TelegramAdapter(client, secrets);
  });

  describe('provider', () => {
    it('provider 식별자는 "telegram"', () => {
      expect(adapter.provider).toBe('telegram');
    });
  });

  describe('escapeControlText (control-plane per-provider escape)', () => {
    it('MarkdownV2 예약문자를 backslash escape 한다', () => {
      expect(adapter.escapeControlText('처리 중입니다.')).toBe(
        '처리 중입니다\\.',
      );
      expect(adapter.escapeControlText('/start - 새 대화')).toBe(
        '/start \\- 새 대화',
      );
    });
    it('예약문자 없는 평문은 그대로', () => {
      expect(adapter.escapeControlText('양식이나 버튼을 사용해 주세요')).toBe(
        '양식이나 버튼을 사용해 주세요',
      );
    });
  });

  describe('setupChannel()', () => {
    const callbackUrl = 'https://example.com/hooks/abc';

    beforeEach(() => {
      client.setWebhook.mockResolvedValue(okResult(true));
      client.getMe.mockResolvedValue(
        okResult<TelegramGetMeResult>({
          id: 1001,
          is_bot: true,
          first_name: 'TestBot',
          username: 'test_bot',
        }),
      );
    });

    it('botTokenRef 를 resolve 해 setWebhook 을 callbackUrl 과 함께 호출하고 SetupResult 를 반환한다', async () => {
      const result = await adapter.setupChannel(baseConfig, callbackUrl);

      expect(secrets.resolve).toHaveBeenCalledWith(BOT_TOKEN_REF);
      expect(client.setWebhook).toHaveBeenCalledWith(
        BOT_TOKEN_PLAIN,
        expect.objectContaining({ url: callbackUrl }),
      );
      expect(result.registeredAt).toBeTruthy();
      expect(result.identity).toEqual({ botId: 1001, username: 'test_bot' });
    });

    it('매 setupChannel 마다 새 issuedInboundSigning 을 발급해 setWebhook 에 전달한다 (CCH-SE-02)', async () => {
      const result = await adapter.setupChannel(baseConfig, callbackUrl);

      const [, params] = client.setWebhook.mock.calls[0];
      expect(params.secret_token).toBeTruthy();
      expect(typeof params.secret_token).toBe('string');
      expect(params.secret_token!.length).toBeGreaterThan(0);
      // SetupResult 에 issuedInboundSigning 포함 (caller 가 secret store 에 저장)
      expect(result.issuedInboundSigning).toBe(params.secret_token);
    });

    it('setWebhook 실패 시 Error 를 throw 한다', async () => {
      client.setWebhook.mockResolvedValue(failResult('Forbidden'));

      await expect(
        adapter.setupChannel(baseConfig, callbackUrl),
      ).rejects.toThrow(/setWebhook failed/i);
    });

    it('getMe 실패 시 Error 를 throw 한다', async () => {
      client.getMe.mockResolvedValue(failResult('Unauthorized'));

      await expect(
        adapter.setupChannel(baseConfig, callbackUrl),
      ).rejects.toThrow(/getMe failed/i);
    });

    /**
     * §1.1.2 — Telegram 은 HTTP status 를 응답 **body 의 `error_code`** 에 싣는다
     * (`{"ok":false,"error_code":401,…}`). 위 두 테스트의 fixture 는 `error_code: 400` 이라
     * 자격 증명 거부가 아니다 — 그래서 `code` 가 붙지 않는 것이 정답이다.
     */
    const rejectedWith = async (
      res: TelegramApiResponse<never>,
    ): Promise<unknown> => {
      client.setWebhook.mockResolvedValue(res);
      return adapter
        .setupChannel(baseConfig, callbackUrl)
        .then(() => null)
        .catch((err: unknown) => err);
    };

    it.each([401, 403])(
      'setWebhook error_code=%i → code BOT_TOKEN_INVALID 부착',
      async (error_code) => {
        expect(
          await rejectedWith({
            ok: false,
            description: 'Unauthorized',
            error_code,
          }),
        ).toMatchObject({ code: 'BOT_TOKEN_INVALID' });
      },
    );

    it('error_code 400 / 부재 → code 미부착 (호출자가 502)', async () => {
      for (const res of [
        { ok: false as const, description: 'Bad Request', error_code: 400 },
        { ok: false as const, description: 'fetch failed' },
      ]) {
        const err = await rejectedWith(res as TelegramApiResponse<never>);
        expect(err).toBeInstanceOf(Error);
        expect((err as { code?: unknown }).code).toBeUndefined();
      }
    });

    /**
     * 본문이 JSON 이 아닌 4xx 에는 `error_code` 가 없다. 클라이언트가 함께 싣는 HTTP status 로
     * 판정한다(NERV Task `CLE-T-PDWFV8`). 호출자는 message 를 보지 않으므로 이 배선이 끊기면
     * 401 이 502 가 된다. 그래서 실제 클라이언트에 fetch 만 바꿔 넣는다.
     */
    const thrownForPlainText = async (status: number): Promise<unknown> => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: false,
        status,
        headers: { get: () => null },
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
      });
      const realAdapter = new TelegramAdapter(new TelegramClient(), secrets);
      const { result } = await withMockedFetch(fetchMock, () =>
        realAdapter
          .setupChannel(baseConfig, callbackUrl)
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
          message: 'Telegram setWebhook failed: unknown',
        });
      },
    );

    it('비 JSON 4xx 404 → code 미부착 (호출자가 502)', async () => {
      const err = await thrownForPlainText(404);
      expect(err).toBeInstanceOf(Error);
      expect((err as { code?: unknown }).code).toBeUndefined();
    });

    it('setupChannel 반환값의 configUpdates 에 botIdentity 가 포함된다 (inboundSigning 은 issuedInboundSigning 으로 분리)', async () => {
      const result = await adapter.setupChannel(baseConfig, callbackUrl);
      expect(result.issuedInboundSigning).toBeTruthy();
      expect(result.configUpdates?.botIdentity?.username).toBe('test_bot');
    });

    it('botTokenRef 미설정 시 NotFoundException throw', async () => {
      const configNoRef: ChatChannelConfig = { provider: 'telegram' };
      await expect(
        adapter.setupChannel(configNoRef, callbackUrl),
      ).rejects.toThrow(/botTokenRef 미설정/);
    });
  });

  describe('teardownChannel()', () => {
    it('deleteWebhook 을 botToken 으로 호출한다 (best-effort)', async () => {
      client.deleteWebhook.mockResolvedValue(okResult(true));
      await adapter.teardownChannel(baseConfig);
      expect(client.deleteWebhook).toHaveBeenCalledWith(
        BOT_TOKEN_PLAIN,
        expect.objectContaining({ drop_pending_updates: true }),
      );
    });

    it('deleteWebhook 실패 시에도 예외 없이 완료된다 (best-effort 계약)', async () => {
      client.deleteWebhook.mockResolvedValue(failResult('Webhook not found'));
      await expect(
        adapter.teardownChannel(baseConfig),
      ).resolves.toBeUndefined();
    });

    it('botToken resolve 실패 시 deleteWebhook 미호출 + 예외 없이 완료 (best-effort)', async () => {
      secrets.resolve.mockRejectedValueOnce(new Error('secret not found'));
      await expect(
        adapter.teardownChannel(baseConfig),
      ).resolves.toBeUndefined();
      expect(client.deleteWebhook).not.toHaveBeenCalled();
    });
  });

  describe('parseUpdate()', () => {
    it('유효한 Telegram text message → ChannelUpdate 반환', async () => {
      const raw = {
        update_id: 100,
        message: {
          chat: { id: 9999, type: 'private' },
          from: { id: 888, is_bot: false },
          text: 'hello',
          date: 1700000000,
        },
      };
      const result = await adapter.parseUpdate(raw, baseConfig);
      expect(result).not.toBeNull();
      expect(result?.conversationKey).toBe('9999');
      expect(result?.command.kind).toBe('text_message');
    });

    it('group chat update → null 반환 (side-effect 없음 — sendMessage 미호출)', async () => {
      const raw = {
        update_id: 101,
        message: {
          chat: { id: 1234, type: 'group' },
          from: { id: 888, is_bot: false },
          text: 'hi',
          date: 1700000000,
        },
      };
      const result = await adapter.parseUpdate(raw, baseConfig);
      expect(result).toBeNull();
      // pure 계약 검증 — parseUpdate 는 sendMessage 를 절대 호출하지 않는다 (CCH-AD-04 / convention §1.1)
      expect(client.sendMessage).not.toHaveBeenCalled();
    });

    it('봇 메시지 (from.is_bot=true) → null 반환 (side-effect 없음)', async () => {
      const raw = {
        update_id: 102,
        message: {
          chat: { id: 5678, type: 'private' },
          from: { id: 999, is_bot: true },
          text: 'bot reply',
          date: 1700000000,
        },
      };
      const result = await adapter.parseUpdate(raw, baseConfig);
      expect(result).toBeNull();
      expect(client.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('sendMessage()', () => {
    const mockMsgResult = okResult({
      message_id: 42,
      date: 1700000000,
      chat: { id: 9999 },
    });

    it('text 메시지를 MarkdownV2 로 sendMessage API 에 전달한다', async () => {
      client.sendMessage.mockResolvedValue(mockMsgResult);
      const msg: ChannelMessage = {
        conversationKey: '9999',
        body: { kind: 'text', text: 'hello world' },
      };
      const result = await adapter.sendMessage(msg, baseConfig);
      expect(secrets.resolve).toHaveBeenCalledWith(BOT_TOKEN_REF);
      expect(client.sendMessage).toHaveBeenCalledWith(
        BOT_TOKEN_PLAIN,
        expect.objectContaining({
          chat_id: '9999',
          text: 'hello world',
          parse_mode: 'MarkdownV2',
        }),
      );
      expect(result.externalMsgId).toBe('42');
    });

    it('buttons 메시지 — inline_keyboard 와 함께 sendMessage 호출', async () => {
      client.sendMessage.mockResolvedValue(mockMsgResult);
      const msg: ChannelMessage = {
        conversationKey: '9999',
        body: {
          kind: 'buttons',
          text: '선택해주세요',
          buttons: [
            { id: 'btn-1', label: '옵션 A', type: 'callback' },
            { id: 'btn-2', label: '옵션 B', type: 'callback' },
          ],
        },
      };
      await adapter.sendMessage(msg, baseConfig);
      const [, params] = client.sendMessage.mock.calls[0];
      expect(params.reply_markup).toBeTruthy();
    });

    // 봇 문구는 «~해 주세요» 로 띄어 쓴다(CLE-CHAT-DATA-CONFIG, NERV Task `CLE-T-P650QF`).
    it('form_prompt(file_upload) — force_reply placeholder 를 띄어 쓴 문구로 싣는다', async () => {
      client.sendMessage.mockResolvedValue(mockMsgResult);
      const msg: ChannelMessage = {
        conversationKey: '9999',
        body: {
          kind: 'form_prompt',
          fieldName: 'attachment',
          label: '첨부 파일',
          hint: 'file_upload',
        },
      };
      await adapter.sendMessage(msg, baseConfig);
      const [, params] = client.sendMessage.mock.calls[0];
      expect(params.reply_markup).toEqual({
        force_reply: true,
        input_field_placeholder: '파일을 업로드해 주세요',
      });
    });

    it('sendMessage API 실패 시 Error throw', async () => {
      client.sendMessage.mockResolvedValue(failResult('Bad Request'));
      const msg: ChannelMessage = {
        conversationKey: '9999',
        body: { kind: 'text', text: 'test' },
      };
      await expect(adapter.sendMessage(msg, baseConfig)).rejects.toThrow(
        /sendMessage failed/i,
      );
    });

    it('typing 메시지 → sendChatAction(typing) 호출 + externalMsgId=typing (§5.1)', async () => {
      client.sendChatAction.mockResolvedValue(okResult(true));
      const msg: ChannelMessage = {
        conversationKey: '9999',
        body: { kind: 'typing' },
      };
      const result = await adapter.sendMessage(msg, baseConfig);
      expect(client.sendChatAction).toHaveBeenCalledWith(
        BOT_TOKEN_PLAIN,
        expect.objectContaining({ chat_id: '9999', action: 'typing' }),
      );
      expect(client.sendMessage).not.toHaveBeenCalled();
      expect(result.externalMsgId).toBe('typing');
    });
  });

  describe('ackInteraction()', () => {
    it('button_callback update → answerCallbackQuery 호출', async () => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));
      const update: ChannelUpdate = {
        conversationKey: '9999',
        channelUserKey: '888',
        command: {
          kind: 'button_callback',
          callbackData: 'btn-id-1',
          callbackQueryId: 'cq-abc',
        },
        idempotencyKey: '100',
        receivedAt: new Date().toISOString(),
      };
      await adapter.ackInteraction(update, baseConfig);
      expect(secrets.resolve).toHaveBeenCalledWith(BOT_TOKEN_REF);
      expect(client.answerCallbackQuery).toHaveBeenCalledWith(
        BOT_TOKEN_PLAIN,
        expect.objectContaining({ callback_query_id: 'cq-abc' }),
      );
    });

    // CLE-CHAT-TELEGRAM-OUTBOUND 「SOP 확인 카드와 선택지」 — SOP 콜백도 일반 버튼과 같은 ack 경로다.
    it.each(['sc:c:7:case_1:act_1', 'sp:case_1:proc_refund'])(
      'SOP 콜백 %s → answerCallbackQuery 로 답하고 키보드를 제거한다',
      async (callbackData) => {
        client.answerCallbackQuery.mockResolvedValue(okResult(true));
        client.editMessageReplyMarkup.mockResolvedValue(
          okResult({ message_id: 4242, date: 0, chat: { id: 9999 } }),
        );
        const update: ChannelUpdate = {
          conversationKey: '9999',
          channelUserKey: '888',
          command: {
            kind: 'button_callback',
            callbackData,
            callbackQueryId: 'cq-sop',
            messageId: '4242',
          },
          idempotencyKey: '110',
          receivedAt: new Date().toISOString(),
        };
        await adapter.ackInteraction(update, baseConfig);
        expect(client.answerCallbackQuery).toHaveBeenCalledWith(
          BOT_TOKEN_PLAIN,
          expect.objectContaining({ callback_query_id: 'cq-sop' }),
        );
        expect(client.editMessageReplyMarkup).toHaveBeenCalledWith(
          BOT_TOKEN_PLAIN,
          expect.objectContaining({
            chat_id: '9999',
            message_id: 4242,
            reply_markup: { inline_keyboard: [] },
          }),
        );
      },
    );

    it('text_message update → answerCallbackQuery 미호출 (noop)', async () => {
      const update: ChannelUpdate = {
        conversationKey: '9999',
        channelUserKey: '888',
        command: { kind: 'text_message', text: 'hello' },
        idempotencyKey: '101',
        receivedAt: new Date().toISOString(),
      };
      await adapter.ackInteraction(update, baseConfig);
      expect(client.answerCallbackQuery).not.toHaveBeenCalled();
    });

    it('messageId 있으면 ack 후 editMessageReplyMarkup 으로 키보드 제거 (§5.2(3))', async () => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));
      client.editMessageReplyMarkup.mockResolvedValue(
        okResult({ message_id: 4242, date: 0, chat: { id: 9999 } }),
      );
      const update: ChannelUpdate = {
        conversationKey: '9999',
        channelUserKey: '888',
        command: {
          kind: 'button_callback',
          callbackData: 'btn-id-1',
          callbackQueryId: 'cq-abc',
          messageId: '4242',
        },
        idempotencyKey: '102',
        receivedAt: new Date().toISOString(),
      };
      await adapter.ackInteraction(update, baseConfig);
      expect(client.editMessageReplyMarkup).toHaveBeenCalledWith(
        BOT_TOKEN_PLAIN,
        expect.objectContaining({
          chat_id: '9999',
          message_id: 4242,
          reply_markup: { inline_keyboard: [] },
        }),
      );
    });

    it('messageId 없으면 editMessageReplyMarkup 미호출 (기존 동작 보존)', async () => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));
      const update: ChannelUpdate = {
        conversationKey: '9999',
        channelUserKey: '888',
        command: {
          kind: 'button_callback',
          callbackData: 'btn-id-1',
          callbackQueryId: 'cq-abc',
        },
        idempotencyKey: '103',
        receivedAt: new Date().toISOString(),
      };
      await adapter.ackInteraction(update, baseConfig);
      expect(client.editMessageReplyMarkup).not.toHaveBeenCalled();
    });

    it('messageId 가 비-숫자/0/음수면 editMessageReplyMarkup 미호출 (무효 id 보호)', async () => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));
      for (const bad of ['abc', '0', '-5', 'NaN']) {
        client.editMessageReplyMarkup.mockClear();
        const update: ChannelUpdate = {
          conversationKey: '9999',
          channelUserKey: '888',
          command: {
            kind: 'button_callback',
            callbackData: 'btn-id-1',
            callbackQueryId: 'cq-abc',
            messageId: bad,
          },
          idempotencyKey: `bad-${bad}`,
          receivedAt: new Date().toISOString(),
        };
        await adapter.ackInteraction(update, baseConfig);
        expect(client.editMessageReplyMarkup).not.toHaveBeenCalled();
      }
    });

    it('editMessageReplyMarkup 실패는 삼켜져 ack 흐름을 막지 않는다 (best-effort)', async () => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));
      client.editMessageReplyMarkup.mockRejectedValue(
        new Error('message too old'),
      );
      const update: ChannelUpdate = {
        conversationKey: '9999',
        channelUserKey: '888',
        command: {
          kind: 'button_callback',
          callbackData: 'btn-id-1',
          callbackQueryId: 'cq-abc',
          messageId: '4242',
        },
        idempotencyKey: '104',
        receivedAt: new Date().toISOString(),
      };
      await expect(
        adapter.ackInteraction(update, baseConfig),
      ).resolves.toBeUndefined();
    });
  });

  // 근거: CLE-CHAT-TELEGRAM REQ-TGRAM-011 · Telegram Bot API(answerCallbackQuery) — 버튼 클릭에 답하지
  // 않으면 클라이언트의 진행 표시가 남는다. 버린 클릭은 키보드를 남긴다(2026-11-12 사람 결정).
  // NERV Task `CLE-T-K8Z2W0`.
  describe('ackDroppedUpdate()', () => {
    const callbackUpdate = (id: unknown): Record<string, unknown> => ({
      update_id: 501,
      callback_query: {
        id,
        data: 'btn-id-1',
        from: { id: 888 },
        message: { message_id: 4242, chat: { id: 777 } },
      },
    });

    it('callback_query 면 answerCallbackQuery 만 보내고 키보드는 남긴다', async () => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));

      await adapter.ackDroppedUpdate(callbackUpdate('cq-dropped'), baseConfig);

      expect(secrets.resolve).toHaveBeenCalledWith(BOT_TOKEN_REF);
      expect(client.answerCallbackQuery).toHaveBeenCalledWith(BOT_TOKEN_PLAIN, {
        callback_query_id: 'cq-dropped',
      });
      expect(client.editMessageReplyMarkup).not.toHaveBeenCalled();
    });

    it.each([
      ['텍스트 메시지', { update_id: 502, message: { text: 'hi' } }],
      ['빈 callback_query id', callbackUpdate('')],
      ['숫자 callback_query id', callbackUpdate(123)],
      [
        'callback_query 가 객체가 아님',
        { update_id: 503, callback_query: 'x' },
      ],
      ['null', null],
    ])('%s 는 아무것도 보내지 않는다', async (_label, raw) => {
      await adapter.ackDroppedUpdate(raw, baseConfig);

      expect(secrets.resolve).not.toHaveBeenCalled();
      expect(client.answerCallbackQuery).not.toHaveBeenCalled();
    });

    it('answerCallbackQuery 가 ok:false 여도 던지지 않는다', async () => {
      client.answerCallbackQuery.mockResolvedValue(
        failResult('query is too old'),
      );

      await expect(
        adapter.ackDroppedUpdate(callbackUpdate('cq-old'), baseConfig),
      ).resolves.toBeUndefined();
    });

    it('botTokenRef 가 없으면 reject 한다(호출자가 로그만 남긴다)', async () => {
      await expect(
        adapter.ackDroppedUpdate(callbackUpdate('cq-x'), {
          ...baseConfig,
          botTokenRef: undefined,
        }),
      ).rejects.toThrow('botTokenRef');
      expect(client.answerCallbackQuery).not.toHaveBeenCalled();
    });
  });

  // 근거: NERV Task `CLE-T-0JEQRY` 1번 · CLE-CHAT-TELEGRAM REQ-TGRAM-011 — 버린 클릭에도 답하되, 같은 클릭이
  // 다시 와도(재전송 · 중복 · 처리한 클릭의 재도착) answerCallbackQuery 를 한 번만 부른다. 다른 클릭에는 각각
  // 답한다(2026-11-12 사람 결정을 뒤집지 않는다). 봇 토큰 조회도 그만큼 줄어든다.
  describe('같은 클릭에는 한 번만 답한다', () => {
    const callbackUpdate = (id: string): Record<string, unknown> => ({
      update_id: 601,
      callback_query: {
        id,
        data: 'btn-id-1',
        from: { id: 888 },
        message: { message_id: 4242, chat: { id: 777 } },
      },
    });
    const buttonUpdate = (id: string): ChannelUpdate => ({
      conversationKey: '9999',
      channelUserKey: '888',
      command: {
        kind: 'button_callback',
        callbackData: 'btn-id-1',
        callbackQueryId: id,
      },
      idempotencyKey: '601',
      receivedAt: new Date().toISOString(),
    });

    beforeEach(() => {
      client.answerCallbackQuery.mockResolvedValue(okResult(true));
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('같은 클릭을 두 번 버리면 answerCallbackQuery 와 토큰 조회는 한 번이다', async () => {
      await adapter.ackDroppedUpdate(callbackUpdate('cq-dup'), baseConfig);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-dup'), baseConfig);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(secrets.resolve).toHaveBeenCalledTimes(1);
    });

    it('처리하며 답한 클릭이 다시 와서 버려지면 다시 답하지 않는다', async () => {
      await adapter.ackInteraction(buttonUpdate('cq-done'), baseConfig);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-done'), baseConfig);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
    });

    it('이미 답한 클릭을 처리할 때는 답하지 않고 키보드만 지운다', async () => {
      client.editMessageReplyMarkup.mockResolvedValue(
        okResult({ message_id: 4242, date: 0, chat: { id: 9999 } }),
      );
      await adapter.ackDroppedUpdate(callbackUpdate('cq-late'), baseConfig);
      await adapter.ackInteraction(
        {
          ...buttonUpdate('cq-late'),
          command: {
            kind: 'button_callback',
            callbackData: 'btn-id-1',
            callbackQueryId: 'cq-late',
            messageId: '4242',
          },
        },
        baseConfig,
      );

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(client.editMessageReplyMarkup).toHaveBeenCalledTimes(1);
    });

    it('다른 클릭에는 각각 답한다', async () => {
      await adapter.ackDroppedUpdate(callbackUpdate('cq-a'), baseConfig);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-b'), baseConfig);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(2);
    });

    it('기억 시간이 지나면 같은 클릭에도 다시 답한다', async () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-old'), baseConfig);
      now.mockReturnValue(1_000_000 + TELEGRAM_ANSWERED_CALLBACK_TTL_MS - 1);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-old'), baseConfig);
      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_000_000 + TELEGRAM_ANSWERED_CALLBACK_TTL_MS);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-old'), baseConfig);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(2);
    });

    it('기억하는 클릭 수가 상한을 넘으면 가장 오래된 클릭부터 잊는다', async () => {
      for (let i = 0; i <= TELEGRAM_ANSWERED_CALLBACK_MAX; i += 1) {
        await adapter.ackDroppedUpdate(callbackUpdate(`cq-${i}`), baseConfig);
      }
      client.answerCallbackQuery.mockClear();

      await adapter.ackDroppedUpdate(callbackUpdate('cq-1'), baseConfig);
      await adapter.ackDroppedUpdate(callbackUpdate('cq-0'), baseConfig);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(client.answerCallbackQuery).toHaveBeenCalledWith(BOT_TOKEN_PLAIN, {
        callback_query_id: 'cq-0',
      });
    });

    it('같은 클릭이 동시에 와도 answerCallbackQuery 와 토큰 조회는 한 번이다', async () => {
      await Promise.all([
        adapter.ackDroppedUpdate(callbackUpdate('cq-race'), baseConfig),
        adapter.ackDroppedUpdate(callbackUpdate('cq-race'), baseConfig),
      ]);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(secrets.resolve).toHaveBeenCalledTimes(1);
    });

    // 알려진 한계: 기억은 답하기 전에 하므로 첫 호출이 실패해 forget 하기 전에 온 동시 호출은 이미 건너뛴다.
    // 그 클릭은 이번 시도에서 답을 받지 못하고, 같은 클릭이 다시 와야 답을 시도한다. 이 동작을 고정해 둔다.
    // 한계로 받아들인 곳: NERV Task `CLE-T-CC3GPN` 리뷰 발견(동시 호출 시나리오). 고칠 Task 는 따로 없다.
    it('동시에 온 첫 호출이 실패하면 둘째는 건너뛰어 답이 가지 않는다(한계)', async () => {
      secrets.resolve.mockRejectedValueOnce(new Error('secret store down'));

      const results = await Promise.allSettled([
        adapter.ackDroppedUpdate(callbackUpdate('cq-race-fail'), baseConfig),
        adapter.ackDroppedUpdate(callbackUpdate('cq-race-fail'), baseConfig),
      ]);

      expect(results[0].status).toBe('rejected');
      expect(results[1].status).toBe('fulfilled');
      expect(client.answerCallbackQuery).not.toHaveBeenCalled();

      // 실패한 클릭은 잊었으므로 다시 오면 답을 시도한다.
      await adapter.ackDroppedUpdate(
        callbackUpdate('cq-race-fail'),
        baseConfig,
      );
      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
    });

    it('토큰 조회가 실패한 클릭은 기억하지 않아 다시 오면 답을 시도한다', async () => {
      secrets.resolve.mockRejectedValueOnce(new Error('secret store down'));
      await expect(
        adapter.ackDroppedUpdate(callbackUpdate('cq-retry'), baseConfig),
      ).rejects.toThrow('secret store down');

      await adapter.ackDroppedUpdate(callbackUpdate('cq-retry'), baseConfig);

      expect(client.answerCallbackQuery).toHaveBeenCalledTimes(1);
    });
  });

  // Telegram 에는 엔드포인트 확인 핸드셰이크가 없다. NERV Task `CLE-T-NMTWSN`.
  it('handshakeResponse 를 두지 않는다', () => {
    expect(
      (adapter as { handshakeResponse?: unknown }).handshakeResponse,
    ).toBeUndefined();
  });

  // SUMMARY#9 — Telegram exhaustiveness guard + supportsNativeForm assertion.
  describe('native form modal guard (SUMMARY#9)', () => {
    it('supportsNativeForm === false', () => {
      expect(adapter.supportsNativeForm).toBe(false);
    });

    it('form_modal 메시지 sendMessage 시 throw', async () => {
      const msg = {
        conversationKey: '9999',
        body: {
          kind: 'form_modal' as const,
          openLabel: 'Fill',
          formConfig: { fields: [] },
        },
      };
      await expect(adapter.sendMessage(msg, baseConfig)).rejects.toThrow(
        /native form modal 미지원|supportsNativeForm/i,
      );
    });
  });
});
