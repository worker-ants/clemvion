/**
 * 이메일 바인딩의 받는 주소가 조회 응답에서 읽은 값일 때만 메일이 나가는지 대화부터 SMTP 까지 이어서 본다.
 * 턴 처리와 도구 실행기, 실행 층은 진짜이고 loopback 의 가짜 SMTP 서버로 보낸다. LLM · 조회 응답 · 승인 버전 · 호출 기록은 가짜다.
 * 근거: NERV `CLE-SOP-TOOL-SERVICE-MSG` 「받는 주소」, `CLE-SOP-TURN-VALID-ACCESS` 「참조값 확인」.
 */
import { Logger } from '@nestjs/common';
import {
  fakeSmtpCredentials,
  type FakeSmtpServer,
  startFakeSmtpServer,
} from '../../nodes/integration/_ops/__test-utils__/fake-smtp-server';
import { makeEmailIntegration } from '../../nodes/integration/_ops/__test-utils__/message-integrations';
import { IntegrationOps } from '../../nodes/integration/_ops/integration-ops';
import { setEnvForEach } from '../../shared/testing/env';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from '../integrations/__test-utils__/integrations-service.mock';
import type { IntegrationsService } from '../integrations/integrations.service';
import {
  fakePorts,
  type FakePorts,
  type FakeToolHandler,
  sendViaCheckpoint,
  toolOk,
} from './runner/__tests__/sop-fakes';
import { editProcedure, runnerBook } from './runner/__tests__/sop-runner-book';
import type { SopTurnResult } from './runner/sop-run-turn';
import type { SopTurnInput } from './runner/sop-runner.types';
import type { SopGuideSearch } from './tool/sop-guide-search';
import type { SopKnowledgeSearch } from './tool/sop-knowledge-search';
import type { SopToolContracts } from './tool/sop-tool-contracts';
import { SopToolExecutor } from './tool/sop-tool-executor';
import type { SopToolWorkflows } from './tool/sop-tool-workflows';
import type { SopToolLedger } from './tool/sop-tool-ledger';

setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

/** 고객이 대화에 적은 주소 */
const TYPED = 'typed@example.com';
/** 고객이 확인 카드에서 고쳐 넣은 주소 */
const EDITED = 'edited@example.com';
/** 쇼핑몰 조회 응답에 있는 주소 */
const STORED = 'stored@shop.example';

/** 주소처럼 생긴 회원 ID. 형식 검사는 통과하고 출처에서만 갈린다. */
const MEMBER_ID = 'member@shop.example';

const CONTEXT = {
  connections: {
    email: { integrationId: 'mailpin000000001', fromExpression: false },
  },
  principal: { userId: MEMBER_ID, source: null },
};

const FIND = {
  api: 'members.find',
  params: { email: '이메일' },
  path: 'rows',
  select: true,
  pick: 'grade',
};

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  jest.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

/**
 * 안내 메일을 보내는 절차. `needs` 는 필요 값이고 메일의 받는 주소는 필요 값 `이메일` 이다. `to` 로 바꿀 수 있다.
 * 메일 계약은 진짜 실행기로, 조회 계약은 `reads` 의 처리기로 부른다.
 */
async function setup(
  needs: Record<string, unknown>,
  reads: Record<string, FakeToolHandler>,
  to = '이메일',
): Promise<{ ports: FakePorts; server: FakeSmtpServer }> {
  const book = runnerBook((input) => {
    (input.tools as unknown[]).push(
      {
        id: 'members.find',
        type: 'read',
        input: { email: { kind: 'string' } },
        rows: { grade: { kind: 'string' }, email: { kind: 'string' } },
      },
      {
        id: 'members.me',
        type: 'read',
        input: { memberId: { kind: 'string' } },
        output: { email: { kind: 'string' } },
      },
      {
        id: 'notify.customer',
        type: 'create',
        input: { to: { kind: 'string' }, text: { kind: 'string' } },
        output: { id: { kind: 'string' } },
        binding: {
          service: 'email',
          params: { to: ['$input.to'], subject: '안내', text: '$input.text' },
          output: { id: 'messageId' },
        },
      },
    );
    editProcedure(input, 'address', {
      needs: {
        ...needs,
        내용: { type: { kind: 'text' }, acquire: ['extract', 'ask'] },
      },
      action: {
        toolId: 'notify.customer',
        type: 'create',
        params: { to, text: '내용' },
        idempotencyKey: ['내용'],
      },
      outputs: {},
    });
  });
  const server = await startFakeSmtpServer();
  closers.push(() => server.close());
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(makeIntegrationsServiceMock()),
  });
  closers.push(() => Promise.resolve(ops.close()));
  const executor = new SopToolExecutor(
    {
      find: jest.fn().mockResolvedValue(book),
    } as unknown as SopToolContracts,
    ops,
    {
      getForExecution: jest
        .fn()
        .mockResolvedValue(makeEmailIntegration(fakeSmtpCredentials(server))),
    } as unknown as IntegrationsService,
    {
      start: jest.fn().mockResolvedValue({ kind: 'started', id: 'l-1' }),
      finish: jest.fn().mockResolvedValue(undefined),
    } as unknown as SopToolLedger,
    { search: jest.fn() } as unknown as SopGuideSearch,
    { search: jest.fn() } as unknown as SopKnowledgeSearch,
    { check: jest.fn() } as unknown as SopToolWorkflows,
  );

  const ports = fakePorts(book);
  ports.llm.classifyBy.concept = () => ({ primary: 'inq.address', others: [] });
  ports.llm.classifyBy.list_pick = () => ({ primary: '0', others: [] });
  ports.llm.extractPatterns = {
    이메일: /\S+@\S+\.\w+/,
    내용: /내용은 (\S+)/,
  };
  ports.tools.handlers = reads;
  const fake = ports.tools.call.bind(ports.tools);
  jest
    .spyOn(ports.tools, 'call')
    .mockImplementation((call) =>
      call.contractId === 'notify.customer' ? executor.call(call) : fake(call),
    );
  return { ports, server };
}

const say = (
  ports: FakePorts,
  input: string | SopTurnInput,
  prev?: SopTurnResult,
) => sendViaCheckpoint(ports, input, prev?.state, CONTEXT);

/** 확인 카드에 답한다. `changes` 를 주면 고친 뒤 새로 뜬 카드를 확정한다. */
async function confirmCard(
  ports: FakePorts,
  shown: SopTurnResult,
  changes?: Record<string, unknown>,
): Promise<SopTurnResult> {
  const answer = (
    result: SopTurnResult,
    decision: 'confirm' | 'modify',
  ): SopTurnInput => {
    const [{ caseId, actionId, version }] = result.reply.cards;
    return {
      kind: 'confirmation',
      caseId,
      actionId,
      version,
      decision,
      ...(decision === 'modify' ? { changes } : {}),
    };
  };
  const card = changes
    ? await say(ports, answer(shown, 'modify'), shown)
    : shown;
  expect(card.outcome).toBe('awaiting_confirm');
  return say(ports, answer(card, 'confirm'), card);
}

/** RCPT 명령의 주소 */
const recipients = (server: FakeSmtpServer): string[] =>
  server
    .commands()
    .flatMap((line) => /^RCPT TO:<([^>]+)>/i.exec(line)?.[1] ?? []);

/** 실행기가 메일 계약을 받는 주소의 출처 때문에 거절했다. */
function expectRefused(result: SopTurnResult, warn: jest.SpyInstance): void {
  expect(result.trace).toContainEqual(
    expect.objectContaining({
      type: 'tool_call',
      data: expect.objectContaining({
        contractId: 'notify.customer',
        ok: false,
        errorClass: 'invalid_input',
      }) as unknown,
    }),
  );
  expect(JSON.stringify(warn.mock.calls)).toContain('recipient_source');
}

const typedNeeds = {
  이메일: {
    type: { kind: 'string' },
    grounding: 'strict',
    acquire: ['extract', 'ask'],
  },
  등급: { type: { kind: 'string' }, required: false, acquire: [FIND] },
};

/** 로그인한 회원의 주소를 조회 응답에서 읽는다. */
const ownAddress = {
  이메일: {
    type: { kind: 'string' },
    acquire: [
      {
        api: 'members.me',
        params: { memberId: '$principal.userId' },
        path: 'email',
      },
    ],
  },
};

describe('이메일 바인딩의 받는 주소 — 응답에서 읽지 않은 주소', () => {
  it.each([
    ['행이 있을 때', [{ grade: '일반', email: TYPED }]],
    ['빈 목록일 때', []],
  ])(
    '조회 입력으로 쓴 뒤 출처가 api 로 올라가도 보내지 않는다 — %s',
    async (_label, rows) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { ports, server } = await setup(typedNeeds, {
        'members.find': () => toolOk({ rows }),
      });
      const shown = await say(ports, `${TYPED} 로 보내 주세요 내용은 접수`);
      expect(ports.tools.callsTo('members.find')).toHaveLength(1);
      expect(shown.state.cases[0].values['이메일']).toMatchObject({
        value: TYPED,
        source: 'api',
      });

      expectRefused(await confirmCard(ports, shown), warn);
      expect(server.connections()).toBe(0);
    },
  );

  it('표시가 없던 때에 저장된 대화의 주소로는 보내지 않는다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { ports, server } = await setup(ownAddress, {
      'members.me': () => toolOk({ email: STORED }),
    });
    const shown = await say(ports, '안내 메일 주세요 내용은 접수');
    const [item] = shown.state.cases;
    delete item.values['이메일'].readFromResponse;
    delete item.pendingAction!.params['to'].readFromResponse;

    expectRefused(await confirmCard(ports, shown), warn);
    expect(server.connections()).toBe(0);
  });

  it('절차가 넘긴 회원 ID 는 출처가 api 여도 주소로 쓰지 않는다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { ports, server } = await setup({}, {}, '$principal.userId');
    const shown = await say(ports, '안내 메일 주세요 내용은 접수');
    const to = shown.state.cases[0].pendingAction?.params['to'];
    expect(to).toMatchObject({ value: MEMBER_ID, source: 'api' });
    expect(to).not.toHaveProperty('readFromResponse');

    expectRefused(await confirmCard(ports, shown), warn);
    expect(server.connections()).toBe(0);
  });

  it('확인 카드에서 고친 주소로도 보내지 않는다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { ports, server } = await setup({ 이메일: typedNeeds['이메일'] }, {});
    const shown = await say(ports, `${TYPED} 로 보내 주세요 내용은 접수`);

    const result = await confirmCard(ports, shown, { to: EDITED });
    expectRefused(result, warn);
    expect(server.connections()).toBe(0);
  });
});

describe('이메일 바인딩의 받는 주소 — 응답에서 읽은 주소', () => {
  const picked = {
    회원이메일: {
      type: { kind: 'string' },
      acquire: ['extract', 'ask'],
    },
    이메일: {
      type: { kind: 'string' },
      acquire: [{ ...FIND, params: { email: '회원이메일' }, pick: 'email' }],
    },
  };

  it('응답 경로로 읽은 주소로 한 통 보낸다', async () => {
    const { ports, server } = await setup(ownAddress, {
      'members.me': () => toolOk({ email: STORED }),
    });
    const shown = await say(ports, '안내 메일 주세요 내용은 접수');
    const sent = await confirmCard(ports, shown);
    expect(recipients(server)).toEqual([STORED]);
    expect(server.messages()).toHaveLength(1);
    // 표시는 상태와 실행기 인자에만 있다.
    const outside = [
      ports.llm.calls.map((call) => call.request),
      ...[shown, sent].map(({ reply, trace, handoff }) => [
        reply,
        trace,
        handoff,
      ]),
    ];
    expect(JSON.stringify(outside)).not.toContain('readFromResponse');
  });

  it('목록에서 고른 행의 주소로 한 통 보낸다', async () => {
    const { ports, server } = await setup(picked, {
      'members.find': () => toolOk({ rows: [{ grade: 'A', email: STORED }] }),
    });
    ports.llm.extractPatterns['회원이메일'] = /\S+@\S+\.\w+/;
    const shown = await say(ports, `${TYPED} 회원입니다 내용은 접수`);
    await confirmCard(ports, shown);
    expect(recipients(server)).toEqual([STORED]);
  });

  it('카드에서 바꾼 주소는 받지 않고 응답에서 읽은 주소로 보낸다', async () => {
    const { ports, server } = await setup(ownAddress, {
      'members.me': () => toolOk({ email: STORED }),
    });
    const shown = await say(ports, '안내 메일 주세요 내용은 접수');
    await confirmCard(ports, shown, { to: EDITED });
    expect(recipients(server)).toEqual([STORED]);
  });
});
