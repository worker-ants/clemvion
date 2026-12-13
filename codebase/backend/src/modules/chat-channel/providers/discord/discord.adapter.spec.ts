/**
 * DiscordAdapter 단위 테스트 — provider 식별자 + 핵심 함수 wiring + setupChannel + parseUpdate
 * + sendMessage 핵심 분기.
 */
import { DiscordAdapter } from './discord.adapter';
import { DiscordClient } from './discord-client';
import type { SecretResolverService } from '../../../secret-store/secret-resolver.service';
import type { ChatChannelConfig } from '../../types';

function makeSecretsMock(): jest.Mocked<SecretResolverService> {
  return {
    // ref-aware: inbound-signing ref → public key 'pk' (verify_key 와 일치),
    // 그 외(botToken) → 'bot-token-discord'.
    resolve: jest.fn(async (ref: string) =>
      ref.includes('inbound-signing') ? 'pk' : 'bot-token-discord',
    ),
    store: jest.fn(),
    rotate: jest.fn(),
    delete: jest.fn(),
    deleteByPrefix: jest.fn(),
    exists: jest.fn(),
  } as unknown as jest.Mocked<SecretResolverService>;
}

const DISCORD_CONFIG: ChatChannelConfig = {
  provider: 'discord',
  botTokenRef: 'secret://triggers/t1/bot-token',
  inboundSigningRef: 'secret://triggers/t1/inbound-signing',
};

describe('DiscordAdapter', () => {
  it('provider 식별자 = "discord"', () => {
    const adapter = new DiscordAdapter(new DiscordClient(), makeSecretsMock());
    expect(adapter.provider).toBe('discord');
  });

  it('핵심 함수 노출', () => {
    const adapter = new DiscordAdapter(new DiscordClient(), makeSecretsMock());
    expect(typeof adapter.setupChannel).toBe('function');
    expect(typeof adapter.teardownChannel).toBe('function');
    expect(typeof adapter.parseUpdate).toBe('function');
    expect(typeof adapter.renderNode).toBe('function');
    expect(typeof adapter.sendMessage).toBe('function');
    expect(typeof adapter.ackInteraction).toBe('function');
  });

  it('defaultInteractionResponse — 응답 빌더에 위임한다(컴포넌트는 { type: 6 })', () => {
    const adapter = new DiscordAdapter(new DiscordClient(), makeSecretsMock());
    expect(
      adapter.defaultInteractionResponse({ id: 'I1', type: 3 }, DISCORD_CONFIG),
    ).toEqual({ body: { type: 6 } });
    expect(
      adapter.defaultInteractionResponse({ id: 'I1', type: 1 }, DISCORD_CONFIG),
    ).toBeUndefined();
  });

  // 근거: [Discord 인바운드](CLE-CHAT-DISCORD-INBOUND) · Discord 공식 문서(Receiving and Responding) —
  // Interactions Endpoint URL 을 확인하는 PING(type 1)에는 PONG(type 1)으로 답해야 한다. 판별은 어댑터가
  // 하고 HooksService 는 어댑터 훅만 부른다. NERV Task `CLE-T-NMTWSN` · `CLE-T-0JEQRY` 2번.
  it('handshakeResponse — PING 에만 PONG { type: 1 } 으로 답한다', () => {
    const adapter = new DiscordAdapter(new DiscordClient(), makeSecretsMock());
    expect(
      adapter.handshakeResponse({ id: 'I1', type: 1 }, DISCORD_CONFIG),
    ).toEqual({ body: { type: 1 } });
    for (const raw of [
      { type: 2 },
      { type: 3 },
      { type: '1' },
      {},
      null,
      'x',
    ]) {
      expect(adapter.handshakeResponse(raw, DISCORD_CONFIG)).toBeUndefined();
    }
  });

  it('escapeControlText — discord 는 평문 그대로 (renderNode 와 동일, identity)', () => {
    const adapter = new DiscordAdapter(new DiscordClient(), makeSecretsMock());
    expect(adapter.escapeControlText('받을 수 없어요.')).toBe(
      '받을 수 없어요.',
    );
    expect(adapter.escapeControlText('/start - 새 대화')).toBe(
      '/start - 새 대화',
    );
  });

  describe('setupChannel', () => {
    it('정상 — getApplicationMe + putApplicationCommands → botIdentity 캐시 + issuedInboundSigning 비움', async () => {
      const client = new DiscordClient();
      const appSpy = jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        id: 'A123',
        name: 'workflow-bot',
        verify_key: 'pk',
      });
      const cmdSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const result = await adapter.setupChannel(
        DISCORD_CONFIG,
        'https://x/hook',
      );
      expect(appSpy).toHaveBeenCalled();
      expect(cmdSpy).toHaveBeenCalledWith(
        'bot-token-discord',
        'A123',
        expect.any(Array),
      );
      expect(result.configUpdates?.botIdentity?.username).toBe('workflow-bot');
      // §3.1 — verify_key 를 botIdentity.publicKey 로 캐시.
      expect(result.configUpdates?.botIdentity?.publicKey).toBe('pk');
      expect(result.issuedInboundSigning).toBeUndefined();
    });

    // NERV Task `CLE-T-J8M86K` — 빈 slashPrefix 는 「없는 것」 이라 기본 prefix 로 슬래시 명령을 등록한다.
    it('languageHints.slashPrefix 가 빈 문자열이면 기본 prefix 로 슬래시 명령을 등록한다', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        id: 'A123',
        name: 'workflow-bot',
        verify_key: 'pk',
      });
      const cmdSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      await adapter.setupChannel(
        { ...DISCORD_CONFIG, languageHints: { slashPrefix: '' } },
        'https://x/hook',
      );
      const commands = cmdSpy.mock.calls[0][2] as Array<{ name: string }>;
      expect(commands[0].name).toBe('workflow');
    });

    // C-11 §3.1: 응답 verify_key 가 등록된 public key 와 불일치하면 BOT_TOKEN_INVALID.
    // 판별자는 **message 접두가 아니라 `code` 프로퍼티**다 (§1.1.2) — 접두는 호출자의
    // 숫자 판별식에 안 걸려 이 실패를 조용히 502 로 보냈다.
    it('verify_key 불일치 → code BOT_TOKEN_INVALID 로 선언', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        id: 'A123',
        name: 'workflow-bot',
        verify_key: 'different-key',
      });
      const cmdSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      await expect(
        adapter.setupChannel(DISCORD_CONFIG, 'https://x/hook'),
      ).rejects.toMatchObject({
        code: 'BOT_TOKEN_INVALID',
        message: expect.stringContaining('verify_key'),
      });
      // 검증 실패 시 slash command 등록까지 가지 않는다.
      expect(cmdSpy).not.toHaveBeenCalled();
    });

    /**
     * getApplicationMe 인증 실패 — **body 의 `code` 는 못 쓴다.** Discord 는 인증 실패에
     * `{message:'401: Unauthorized', code:0}` 을 주므로 숫자 `code` 로는 자격 증명 거부를
     * 가를 수 없다(§1.1.2 네임스페이스 표). client 가 함께 싣는 HTTP `status` 가 판별자다.
     */
    it.each([401, 403])(
      'getApplicationMe HTTP %i → code BOT_TOKEN_INVALID 부착',
      async (status) => {
        const client = new DiscordClient();
        jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
          ok: false,
          code: 0,
          message: `${status}: Unauthorized`,
          status,
        });
        const adapter = new DiscordAdapter(client, makeSecretsMock());
        await expect(
          adapter.setupChannel(DISCORD_CONFIG, 'https://x/hook'),
        ).rejects.toMatchObject({ code: 'BOT_TOKEN_INVALID' });
      },
    );

    it('getApplicationMe HTTP 404 → code 미부착 (호출자가 502)', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        ok: false,
        code: 10002,
        message: 'Unknown application',
        status: 404,
      });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const caught: unknown = await adapter
        .setupChannel(DISCORD_CONFIG, 'https://x/hook')
        .then(() => null)
        .catch((err: unknown) => err);
      expect(caught).toBeInstanceOf(Error);
      expect((caught as { code?: unknown }).code).toBeUndefined();
    });

    it('§3.1 verify_key 부재 → botIdentity.publicKey undefined', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        id: 'A123',
        name: 'workflow-bot',
        // verify_key 없음
      });
      jest.spyOn(client, 'putApplicationCommands').mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const result = await adapter.setupChannel(
        DISCORD_CONFIG,
        'https://x/hook',
      );
      expect(result.configUpdates?.botIdentity?.publicKey).toBeUndefined();
    });

    it('getApplicationMe ok=false → throw', async () => {
      const client = new DiscordClient();
      jest
        .spyOn(client, 'getApplicationMe')
        .mockResolvedValue({ ok: false, code: 401, message: 'Unauthorized' });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      await expect(
        adapter.setupChannel(DISCORD_CONFIG, 'https://x'),
      ).rejects.toThrow(/Unauthorized/);
    });

    /**
     * 클라이언트가 재시도를 다 쓴 합성 실패에는 Discord 원본 숫자 `code` 가 없다(NERV Task
     * `CLE-T-KX2Q2N`). 판정은 `ok: false` 표지로 한다. 예전에는 `code` 를 보고 판정해서 이
     * 실패가 성공 경로로 흘러 "application 응답에 id 누락" 고정 문구로 원인이 가려졌다.
     */
    it('getApplicationMe 합성 실패(code 없음) → 클라이언트 실패 문장으로 throw · 자격 증명 거부 아님', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        ok: false,
        message: 'Discord GET /applications/@me HTTP 503',
      });
      const cmdSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const caught: unknown = await adapter
        .setupChannel(DISCORD_CONFIG, 'https://x/hook')
        .then(() => null)
        .catch((err: unknown) => err);
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain('HTTP 503');
      expect((caught as { code?: unknown }).code).toBeUndefined();
      expect(cmdSpy).not.toHaveBeenCalled();
    });

    it.each([401, 403])(
      'putApplicationCommands HTTP %i → code BOT_TOKEN_INVALID 로 setupChannel 실패',
      async (status) => {
        const client = new DiscordClient();
        jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
          id: 'A123',
          name: 'workflow-bot',
          verify_key: 'pk',
        });
        jest.spyOn(client, 'putApplicationCommands').mockResolvedValue({
          ok: false,
          code: 0,
          message: `${status}: Unauthorized`,
          status,
        });
        const adapter = new DiscordAdapter(client, makeSecretsMock());
        await expect(
          adapter.setupChannel(DISCORD_CONFIG, 'https://x/hook'),
        ).rejects.toMatchObject({
          code: 'BOT_TOKEN_INVALID',
          message: expect.stringContaining('putApplicationCommands'),
        });
      },
    );

    it.each([
      [
        '4xx 본문',
        {
          ok: false as const,
          code: 50035,
          message: 'Invalid Form Body',
          status: 400,
        },
        'Invalid Form Body',
      ],
      [
        '합성 실패(code 없음)',
        { ok: false as const, message: 'Discord PUT HTTP 502' },
        'HTTP 502',
      ],
    ])(
      'putApplicationCommands %s → setupChannel throw · code 미부착',
      async (_label, failure, expected) => {
        const client = new DiscordClient();
        jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
          id: 'A123',
          name: 'workflow-bot',
          verify_key: 'pk',
        });
        jest.spyOn(client, 'putApplicationCommands').mockResolvedValue(failure);
        const adapter = new DiscordAdapter(client, makeSecretsMock());
        const caught: unknown = await adapter
          .setupChannel(DISCORD_CONFIG, 'https://x/hook')
          .then(() => null)
          .catch((err: unknown) => err);
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toContain(expected);
        expect((caught as { code?: unknown }).code).toBeUndefined();
      },
    );
  });

  /**
   * 저장된 `botIdentity.botId` 는 application id 의 32비트 해시라 Discord id 로 쓸 수 없다.
   * teardown 은 `GET /applications/@me` 로 실제 id 를 다시 읽어 명령을 지운다(NERV Task `CLE-T-Z9J25Z`).
   * 해시만 저장된 기존 행도 같은 방식으로 지운다.
   */
  describe('teardownChannel', () => {
    const REAL_APP_ID = '123456789012345678';
    // setupChannel 이 저장하는 값과 같은 모양(실제 id 의 해시 정수). id 로 쓰면 안 된다.
    const STORED_CONFIG: ChatChannelConfig = {
      ...DISCORD_CONFIG,
      botIdentity: { botId: 987654321, username: 'workflow-bot' },
    };

    function spyWarn(adapter: DiscordAdapter): jest.SpyInstance {
      return jest
        .spyOn(
          (adapter as unknown as { logger: { warn: (m: string) => void } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);
    }

    it('@me 의 실제 application id 로 명령을 지운다(저장된 해시 botId 는 쓰지 않는다)', async () => {
      const client = new DiscordClient();
      const meSpy = jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        id: REAL_APP_ID,
        name: 'workflow-bot',
      });
      const putSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const warn = spyWarn(adapter);

      await expect(
        adapter.teardownChannel(STORED_CONFIG),
      ).resolves.toBeUndefined();

      expect(meSpy).toHaveBeenCalledWith('bot-token-discord');
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect(putSpy).toHaveBeenCalledWith('bot-token-discord', REAL_APP_ID, []);
      expect(putSpy).not.toHaveBeenCalledWith(
        expect.anything(),
        '987654321',
        expect.anything(),
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('getApplicationMe ok=false → 명령 해제를 건너뛰고 경고만 남긴다(best-effort)', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        ok: false,
        status: 401,
        message: 'Discord GET /applications/@me HTTP 401',
      });
      const putSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const warn = spyWarn(adapter);

      await expect(
        adapter.teardownChannel(STORED_CONFIG),
      ).resolves.toBeUndefined();

      expect(putSpy).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('getApplicationMe'),
      );
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 401'));
    });

    it('getApplicationMe 가 reject → 명령 해제를 건너뛰고 경고만 남긴다(best-effort)', async () => {
      const client = new DiscordClient();
      jest
        .spyOn(client, 'getApplicationMe')
        .mockRejectedValue(new Error('socket hang up'));
      const putSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const warn = spyWarn(adapter);

      await expect(
        adapter.teardownChannel(STORED_CONFIG),
      ).resolves.toBeUndefined();

      expect(putSpy).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('socket hang up'),
      );
    });

    it('getApplicationMe 응답에 id 가 없으면 명령 해제를 건너뛰고 경고만 남긴다', async () => {
      const client = new DiscordClient();
      jest
        .spyOn(client, 'getApplicationMe')
        .mockResolvedValue({ id: '', name: 'workflow-bot' });
      const putSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const warn = spyWarn(adapter);

      await expect(
        adapter.teardownChannel(STORED_CONFIG),
      ).resolves.toBeUndefined();

      expect(putSpy).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('id'));
    });

    it('putApplicationCommands ok=false → throw 하지 않고 경고만 남긴다(best-effort)', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'getApplicationMe').mockResolvedValue({
        id: REAL_APP_ID,
        name: 'workflow-bot',
      });
      jest.spyOn(client, 'putApplicationCommands').mockResolvedValue({
        ok: false,
        message: 'Discord PUT HTTP 503',
      });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const warn = spyWarn(adapter);
      await expect(
        adapter.teardownChannel(STORED_CONFIG),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'));
    });

    it('botIdentity 가 없으면(setup 미완료) Discord 를 부르지 않는다', async () => {
      const client = new DiscordClient();
      // 가드가 빠져도 실제 네트워크로 나가지 않게 mock 해 둔다.
      const meSpy = jest
        .spyOn(client, 'getApplicationMe')
        .mockResolvedValue({ id: REAL_APP_ID, name: 'workflow-bot' });
      const putSpy = jest
        .spyOn(client, 'putApplicationCommands')
        .mockResolvedValue([]);
      const adapter = new DiscordAdapter(client, makeSecretsMock());

      await expect(
        adapter.teardownChannel(DISCORD_CONFIG),
      ).resolves.toBeUndefined();

      expect(meSpy).not.toHaveBeenCalled();
      expect(putSpy).not.toHaveBeenCalled();
    });
  });

  describe('parseUpdate — parser 위임', () => {
    it('PING (type=1) → null', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const upd = await adapter.parseUpdate(
        { id: 'I', type: 1, token: 't', version: 1, application_id: 'A' },
        DISCORD_CONFIG,
      );
      expect(upd).toBeNull();
    });

    it('APPLICATION_COMMAND start → start command', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const upd = await adapter.parseUpdate(
        {
          id: 'I001',
          application_id: 'A',
          type: 2,
          token: 't',
          version: 1,
          channel_id: 'C1',
          channel: { id: 'C1', type: 1 },
          user: { id: 'U1' },
          data: { name: 'workflow', options: [{ name: 'start', type: 1 }] },
        },
        DISCORD_CONFIG,
      );
      expect(upd?.command).toEqual({ kind: 'start' });
    });
  });

  describe('sendMessage', () => {
    it('text → postChannelMessage', async () => {
      const client = new DiscordClient();
      const spy = jest
        .spyOn(client, 'postChannelMessage')
        .mockResolvedValue({ id: 'M1', channel_id: 'C1' });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const result = await adapter.sendMessage(
        { conversationKey: 'C1', body: { kind: 'text', text: 'hi' } },
        DISCORD_CONFIG,
      );
      expect(spy).toHaveBeenCalledWith(
        'bot-token-discord',
        'C1',
        expect.objectContaining({ content: 'hi' }),
      );
      expect(result.externalMsgId).toBe('M1');
    });

    it('typing → postChannelTyping (R-D-5 native)', async () => {
      const client = new DiscordClient();
      const spy = jest
        .spyOn(client, 'postChannelTyping')
        .mockResolvedValue({ ok: true });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const result = await adapter.sendMessage(
        { conversationKey: 'C1', body: { kind: 'typing' } },
        DISCORD_CONFIG,
      );
      expect(spy).toHaveBeenCalledWith('bot-token-discord', 'C1');
      expect(result.externalMsgId).toBe('');
    });

    it('buttons → components (ACTION_ROW + BUTTON)', async () => {
      const client = new DiscordClient();
      const spy = jest
        .spyOn(client, 'postChannelMessage')
        .mockResolvedValue({ id: 'M2', channel_id: 'C1' });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'C1',
          body: {
            kind: 'buttons',
            text: '?',
            buttons: [
              { id: 'b1', label: 'OK', type: 'callback', style: 'primary' },
            ],
          },
        },
        DISCORD_CONFIG,
      );
      const call = spy.mock.calls[0][2];
      expect(Array.isArray(call.components)).toBe(true);
    });

    /**
     * 재시도를 다 쓴 합성 실패(`code` 없음)도 발송 실패다(NERV Task `CLE-T-KX2Q2N`). throw 해야
     * 호출자가 건강도를 `degraded` 로 두고 마지막 오류를 남긴다(REQ-CHAT-031 · 032).
     */
    it.each([
      ['text', { kind: 'text' as const, text: 'hi' }],
      [
        'buttons',
        {
          kind: 'buttons' as const,
          text: '?',
          buttons: [
            {
              id: 'b1',
              label: 'OK',
              type: 'callback' as const,
              style: 'primary' as const,
            },
          ],
        },
      ],
    ])(
      '%s — postChannelMessage 합성 실패(code 없음) → throw',
      async (_kind, body) => {
        const client = new DiscordClient();
        jest.spyOn(client, 'postChannelMessage').mockResolvedValue({
          ok: false,
          message: 'Discord POST /channels/C1/messages HTTP 500',
        });
        const adapter = new DiscordAdapter(client, makeSecretsMock());
        await expect(
          adapter.sendMessage({ conversationKey: 'C1', body }, DISCORD_CONFIG),
        ).rejects.toThrow(/postChannelMessage.*HTTP 500/);
      },
    );

    it('text — postChannelMessage 4xx(code 있음) → throw (기존 동작 유지)', async () => {
      const client = new DiscordClient();
      jest.spyOn(client, 'postChannelMessage').mockResolvedValue({
        ok: false,
        code: 50001,
        message: 'Missing Access',
        status: 403,
      });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      await expect(
        adapter.sendMessage(
          { conversationKey: 'C1', body: { kind: 'text', text: 'hi' } },
          DISCORD_CONFIG,
        ),
      ).rejects.toThrow(/Missing Access/);
    });

    it('conversationKey 누락 → throw', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      await expect(
        adapter.sendMessage(
          { conversationKey: '', body: { kind: 'text', text: 'x' } },
          DISCORD_CONFIG,
        ),
      ).rejects.toThrow(/conversationKey/);
    });

    it('form_modal → __open_form__ 버튼 components', async () => {
      const client = new DiscordClient();
      const spy = jest
        .spyOn(client, 'postChannelMessage')
        .mockResolvedValue({ id: 'M3', channel_id: 'C1' });
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      await adapter.sendMessage(
        {
          conversationKey: 'C1',
          body: {
            kind: 'form_modal',
            openLabel: '양식 작성하기',
            formConfig: {},
          },
        },
        DISCORD_CONFIG,
      );
      const call = spy.mock.calls[0][2];
      const row = (call.components as Array<Record<string, unknown>>)[0];
      const btn = (row.components as Array<Record<string, unknown>>)[0];
      expect(btn.custom_id).toBe('__open_form__');
      expect(btn.label).toBe('양식 작성하기');
    });
  });

  describe('§4.1 openFormModal', () => {
    it('type:9 MODAL httpResponse — TEXT_INPUT custom_id = field name (API 미호출)', async () => {
      const client = new DiscordClient();
      const spy = jest.spyOn(client, 'postChannelMessage');
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const result = await adapter.openFormModal({
        config: DISCORD_CONFIG,
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'note', label: 'Note', type: 'textarea' },
        ],
        conversationKey: 'C1',
        nodeId: 'n1',
      });
      expect(spy).not.toHaveBeenCalled();
      const modal = result.httpResponse as {
        type: number;
        data: {
          custom_id: string;
          components: Array<{
            components: Array<{ custom_id: string; style: number }>;
          }>;
        };
      };
      expect(modal.type).toBe(9);
      expect(modal.data.custom_id).toBe('clemvion_form');
      const ids = modal.data.components.map((r) => r.components[0].custom_id);
      expect(ids).toEqual(['name', 'note']);
      // textarea → style 2 (paragraph).
      expect(modal.data.components[1].components[0].style).toBe(2);
    });

    it('§3.3 title 미지정 → 기본 "양식"', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: DISCORD_CONFIG,
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [{ name: 'name', label: 'Name', type: 'text' }],
        conversationKey: 'C1',
        nodeId: 'n1',
      });
      const modal = result.httpResponse as { data: { title: string } };
      expect(modal.data.title).toBe('양식');
    });

    it('§3.3 title 미지정 + languageHints.formModalTitle → hint 사용', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: {
          ...DISCORD_CONFIG,
          languageHints: { formModalTitle: 'Form!' },
        },
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [{ name: 'name', label: 'Name', type: 'text' }],
        conversationKey: 'C1',
        nodeId: 'n1',
      });
      const modal = result.httpResponse as { data: { title: string } };
      expect(modal.data.title).toBe('Form!');
    });

    // NERV Task `CLE-T-J8M86K` — 빈 문자열 덮어쓰기는 「없는 것」 이라 기본 문구로 넘어간다.
    it('§3.3 title 미지정 + languageHints.formModalTitle 이 빈 문자열 → 기본 "양식"', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: {
          ...DISCORD_CONFIG,
          languageHints: { formModalTitle: '' },
        },
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [{ name: 'name', label: 'Name', type: 'text' }],
        conversationKey: 'C1',
        nodeId: 'n1',
      });
      const modal = result.httpResponse as { data: { title: string } };
      expect(modal.data.title).toBe('양식');
    });

    it('§3.3 min/max 4000 초과 → 4000 clamp', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: DISCORD_CONFIG,
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [
          {
            name: 'big',
            label: 'Big',
            type: 'textarea',
            minLength: 5000,
            maxLength: 6000,
          },
        ],
        conversationKey: 'C1',
        nodeId: 'n1',
      });
      const modal = result.httpResponse as {
        data: {
          components: Array<{
            components: Array<{ min_length?: number; max_length?: number }>;
          }>;
        };
      };
      expect(modal.data.components[0].components[0].min_length).toBe(4000);
      expect(modal.data.components[0].components[0].max_length).toBe(4000);
    });

    it('§3.3 title 지정 → modal title 반영 + 45자 truncate', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: DISCORD_CONFIG,
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [{ name: 'name', label: 'Name', type: 'text' }],
        conversationKey: 'C1',
        nodeId: 'n1',
        title: 'A'.repeat(60),
      });
      const modal = result.httpResponse as { data: { title: string } };
      expect(modal.data.title).toBe('A'.repeat(45));
    });

    it('§3.3 TEXT_INPUT 길이 제약 → min_length/max_length 부여', async () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: DISCORD_CONFIG,
        openContext: { interactionId: 'I1', interactionToken: 'tok' },
        fields: [
          {
            name: 'pw',
            label: 'PW',
            type: 'text',
            minLength: 8,
            maxLength: 32,
          },
          { name: 'plain', label: 'Plain', type: 'text' },
        ],
        conversationKey: 'C1',
        nodeId: 'n1',
      });
      const modal = result.httpResponse as {
        data: {
          components: Array<{
            components: Array<{
              min_length?: number;
              max_length?: number;
            }>;
          }>;
        };
      };
      expect(modal.data.components[0].components[0].min_length).toBe(8);
      expect(modal.data.components[0].components[0].max_length).toBe(32);
      // 제약 없는 필드는 미부여.
      expect(modal.data.components[1].components[0].min_length).toBeUndefined();
      expect(modal.data.components[1].components[0].max_length).toBeUndefined();
    });

    // C-11 §5.1(b): modalKind='reply' → clemvion_reply modal, 단일 TEXT_INPUT 'message'.
    it("modalKind='reply' → clemvion_reply modal (단일 TEXT_INPUT message)", async () => {
      const client = new DiscordClient();
      const adapter = new DiscordAdapter(client, makeSecretsMock());
      const result = await adapter.openFormModal({
        config: DISCORD_CONFIG,
        openContext: {
          interactionId: 'I1',
          interactionToken: 'tok',
          modal: 'reply',
        },
        fields: [],
        conversationKey: 'C1',
        nodeId: '',
        modalKind: 'reply',
      });
      const modal = result.httpResponse as {
        type: number;
        data: {
          custom_id: string;
          components: Array<{
            components: Array<{ custom_id: string; style: number }>;
          }>;
        };
      };
      expect(modal.type).toBe(9);
      expect(modal.data.custom_id).toBe('clemvion_reply');
      expect(modal.data.components).toHaveLength(1);
      expect(modal.data.components[0].components[0].custom_id).toBe('message');
    });
  });

  // NERV Task `CLE-T-J8M86K` — reply 모달의 빈 replyModalTitle · replyModalLabel 은 기본 문구로 넘어간다.
  describe('§5.1(b) reply 모달 — languageHints 빈 문자열 덮어쓰기 → 기본 문구', () => {
    async function openReplyModal(languageHints: Record<string, string>) {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const result = await adapter.openFormModal({
        config: { ...DISCORD_CONFIG, languageHints },
        openContext: {
          interactionId: 'I1',
          interactionToken: 'tok',
          modal: 'reply',
        },
        fields: [],
        conversationKey: 'C1',
        nodeId: '',
        modalKind: 'reply',
      });
      return result.httpResponse as {
        data: {
          title: string;
          components: Array<{ components: Array<{ label: string }> }>;
        };
      };
    }

    it('replyModalTitle 이 빈 문자열이면 기본 제목 "답변"', async () => {
      const modal = await openReplyModal({ replyModalTitle: '' });
      expect(modal.data.title).toBe('답변');
    });

    it('replyModalLabel 이 빈 문자열이면 기본 라벨 "메시지"', async () => {
      const modal = await openReplyModal({ replyModalLabel: '' });
      expect(modal.data.components[0].components[0].label).toBe('메시지');
    });
  });

  describe('§4.1 buildFormSubmissionResponse', () => {
    it('성공 → type 4 ephemeral ack', () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const r = adapter.buildFormSubmissionResponse({ config: DISCORD_CONFIG });
      expect(r.httpResponse).toMatchObject({
        type: 4,
        data: { flags: 64 },
      });
    });

    it('validationError → type 4 ephemeral 경고', () => {
      const adapter = new DiscordAdapter(
        new DiscordClient(),
        makeSecretsMock(),
      );
      const r = adapter.buildFormSubmissionResponse({
        config: DISCORD_CONFIG,
        validationError: { message: '오류' },
      });
      const resp = r.httpResponse as {
        type: number;
        data: { content: string };
      };
      expect(resp.type).toBe(4);
      expect(resp.data.content).toContain('오류');
    });

    // 멘션 무력화(NERV Task `CLE-T-FQTQ7K`). 검증 오류 문구에는 사용자가 입력한 값이 들어갈 수 있다.
    it.each([
      ['성공', undefined],
      ['validationError', { message: '@everyone 값이 잘못됐습니다' }],
    ])(
      '%s 응답 data 에 allowed_mentions 가 있다',
      (_label, validationError) => {
        const adapter = new DiscordAdapter(
          new DiscordClient(),
          makeSecretsMock(),
        );
        const r = adapter.buildFormSubmissionResponse({
          config: DISCORD_CONFIG,
          validationError,
        });
        expect(
          (r.httpResponse as { data: Record<string, unknown> }).data
            .allowed_mentions,
        ).toEqual({ parse: [] });
      },
    );
  });

  // CLE-CHAT-DISCORD-API 「SOP 확인 카드와 선택지」 — HTTP 응답({ type: 6 })이 수신 확인이라 SOP 콜백에도
  // 일반 버튼처럼 별도 Discord API 호출이 없다.
  it.each(['sc:c:7:case_1:act_1', 'sp:case_1:proc_refund'])(
    'ackInteraction — SOP 콜백 %s 은 일반 버튼처럼 API 호출 없이 끝난다',
    async (callbackData) => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      try {
        const adapter = new DiscordAdapter(
          new DiscordClient(),
          makeSecretsMock(),
        );
        await expect(
          adapter.ackInteraction(
            {
              conversationKey: 'D1',
              channelUserKey: 'U1',
              command: {
                kind: 'button_callback',
                callbackData,
                callbackQueryId: 'Q1',
              },
              idempotencyKey: 'I1',
              receivedAt: new Date().toISOString(),
            },
            DISCORD_CONFIG,
          ),
        ).resolves.toBeUndefined();
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    },
  );
});
