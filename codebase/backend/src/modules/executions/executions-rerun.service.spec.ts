import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ExecutionsService } from './executions.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';

/**
 * decision F2 — Re-run 서비스 검증 경로 + happy path 단위 테스트.
 */
describe('ExecutionsService — reRun (decision F2)', () => {
  let service: ExecutionsService;
  let execRepo: {
    createQueryBuilder: jest.Mock;
    query: jest.Mock;
  };
  // C-2 — computeChainDepth 가 재귀 CTE 단일 쿼리(executionRepository.query)로
  // 바뀌어, 옛 getRawOne walk 대신 query 가 [{ depth }] 를 반환한다. 테스트는
  // chainDepth 를 설정해 깊이를 주입한다.
  let chainDepth: number;
  let engine: { execute: jest.Mock };
  let nodeRepo: { findOne: jest.Mock; find: jest.Mock };
  let registry: { getComponent: jest.Mock };
  let audit: { record: jest.Mock };
  let workspaces: { getMemberRole: jest.Mock };

  // createQueryBuilder 는 호출마다 새 chainable qb 를 반환. getOne/getRawOne/
  // getMany 결과는 큐에서 순서대로 소비.
  let getOneQueue: unknown[];
  let getRawOneQueue: unknown[];
  let getManyQueue: unknown[][];

  function makeQb() {
    const qb: Record<string, unknown> = {};
    for (const m of [
      'leftJoinAndSelect',
      'leftJoin',
      'addSelect',
      'select',
      'where',
      'andWhere',
      'orderBy',
    ]) {
      qb[m] = jest.fn(() => qb);
    }
    qb.getOne = jest.fn(() => Promise.resolve(getOneQueue.shift() ?? null));
    qb.getRawOne = jest.fn(() =>
      Promise.resolve(getRawOneQueue.shift() ?? null),
    );
    qb.getMany = jest.fn(() => Promise.resolve(getManyQueue.shift() ?? []));
    return qb;
  }

  const user: JwtPayload = {
    sub: 'user-1',
    email: 'u@e.com',
    workspaceId: 'ws-1',
    role: 'editor',
  };

  beforeEach(() => {
    getOneQueue = [];
    getRawOneQueue = [];
    getManyQueue = [];
    chainDepth = 1;
    execRepo = {
      createQueryBuilder: jest.fn(() => makeQb()),
      // computeChainDepth 재귀 CTE — [{ depth }] 반환 (C-2).
      query: jest.fn(() => Promise.resolve([{ depth: chainDepth }])),
    };
    engine = { execute: jest.fn().mockResolvedValue('new-exec-id') };
    nodeRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      // assertDryRunSupported 가 워크플로 노드를 조회 — 기본은 노드 없음(통과).
      find: jest.fn().mockResolvedValue([]),
    };
    registry = { getComponent: jest.fn() };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    // RR-PL-06 — 대상 워크스페이스 role 조회. 기본은 editor(owner/admin 아님).
    workspaces = { getMemberRole: jest.fn().mockResolvedValue('editor') };
    // getChain 응답 조립(`toExecutionDtos`)이 노드 실행 집계를 한 번 읽는다. 집계 행이
    // 없으면 세 값은 0 이다.
    const nodeCountQb: Record<string, unknown> = {};
    for (const m of ['select', 'addSelect', 'where', 'groupBy']) {
      nodeCountQb[m] = jest.fn(() => nodeCountQb);
    }
    nodeCountQb.getRawMany = jest.fn(() => Promise.resolve([]));
    service = new ExecutionsService(
      execRepo as never,
      { createQueryBuilder: jest.fn(() => nodeCountQb) } as never,
      {} as never,
      nodeRepo as never,
      engine as never,
      registry as never,
      audit as never,
      workspaces as never,
    );
  });

  const dto = { useOriginalInput: true };

  it('throws RERUN_EXECUTION_NOT_FOUND for another workspace', async () => {
    getOneQueue = [
      { id: 'e1', workflow: { workspaceId: 'OTHER' }, executedBy: 'user-1' },
    ];
    await expect(service.reRun('e1', 'ws-1', user, dto)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('throws RERUN_PERMISSION_DENIED for another user execution (non owner/admin)', async () => {
    // 대상 워크스페이스에서 editor 인 사용자는 타인 실행을 re-run 할 수 없다 (IDOR 차단).
    workspaces.getMemberRole.mockResolvedValue('editor');
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'someone-else',
      },
    ];
    await expect(service.reRun('e1', 'ws-1', user, dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    // 권한 판정이 JWT role 이 아니라 대상 워크스페이스(ws-1) 멤버십을 조회했는지 확인.
    expect(workspaces.getMemberRole).toHaveBeenCalledWith('ws-1', 'user-1');
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('allows admin to re-run another user execution (no ForbiddenException)', async () => {
    const admin = { ...user, role: 'admin' };
    // 권한은 JWT role 이 아니라 대상 워크스페이스 멤버십 role 로 판정된다.
    workspaces.getMemberRole.mockResolvedValue('admin');
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'someone-else',
        inputData: {},
        chainId: null,
      },
    ];
    chainDepth = 1; // 조상 없음
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    const res = await service.reRun('e1', 'ws-1', admin, dto);
    expect(engine.execute).toHaveBeenCalledWith(
      'wf-1',
      {},
      {
        executedBy: 'user-1',
        workspaceId: 'ws-1',
        reRunOf: 'e1',
        chainId: 'e1',
        dryRun: false,
      },
    );
    expect(res.reRunOf).toBe('e1');
    expect(res.chainId).toBe('e1');
    expect(res.dryRun).toBe(false);
    // 감사 로그 기록 (spec §11).
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'execution.re_run',
        resourceType: 'execution',
        resourceId: 'new-exec-id',
        details: expect.objectContaining({
          originalExecutionId: 'e1',
          dryRun: false,
          inputModified: false,
        }),
      }),
    );
  });

  it('dry-run pre-flight rejects when an integration node lacks supportsDryRun', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
      },
    ];
    // 워크플로에 integration 노드가 있고 supportsDryRun 미선언 → 거부.
    nodeRepo.find.mockResolvedValue([
      { id: 'n1', type: 'legacy_side_effect', category: 'integration' },
    ]);
    registry.getComponent.mockReturnValue({
      metadata: { supportsDryRun: undefined },
    });
    await expect(
      service.reRun('e1', 'ws-1', user, { dryRun: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('dry-run proceeds when all side-effect nodes support dry-run', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        inputData: {},
        chainId: null,
      },
    ];
    chainDepth = 1;
    nodeRepo.find.mockResolvedValue([
      { id: 'n1', type: 'http_request', category: 'integration' },
    ]);
    registry.getComponent.mockReturnValue({
      metadata: { supportsDryRun: true },
    });
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    const res = await service.reRun('e1', 'ws-1', user, { dryRun: true });
    expect(engine.execute).toHaveBeenCalledWith(
      'wf-1',
      {},
      {
        executedBy: 'user-1',
        workspaceId: 'ws-1',
        reRunOf: 'e1',
        chainId: 'e1',
        dryRun: true,
      },
    );
    expect(res.dryRun).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ dryRun: true }),
      }),
    );
  });

  // CLE-T-Y2F1NG — 서브 워크플로우(동기 · 비동기) 자식도 dry-run 을 이어받으므로 사전
  // 검사가 자식 워크플로우의 노드까지 본다.
  describe('dry-run pre-flight — 서브 워크플로우 재귀', () => {
    const dryRunOriginal = () => ({
      id: 'e1',
      workflowId: 'wf-1',
      workflow: { workspaceId: 'ws-1' },
      executedBy: 'user-1',
      inputData: {},
      chainId: null,
    });
    const subWorkflowNode = (id: string, target: unknown, mode = 'sync') => ({
      id,
      type: 'workflow',
      category: 'flow',
      config: { workflowId: target, mode },
    });
    const supportsDryRun = () =>
      registry.getComponent.mockImplementation((type: string) => ({
        metadata: { supportsDryRun: type !== 'legacy_side_effect' },
      }));
    const proceed = () =>
      jest
        .spyOn(service, 'findById')
        .mockResolvedValue({ id: 'new-exec-id' } as never);

    it.each(['sync', 'async'])(
      '%s 서브 워크플로우 안의 dry-run 미지원 노드도 거부한다',
      async (mode) => {
        getOneQueue = [dryRunOriginal()];
        supportsDryRun();
        nodeRepo.find
          .mockResolvedValueOnce([subWorkflowNode('n1', 'wf-child', mode)])
          .mockResolvedValueOnce([
            { id: 'c1', type: 'legacy_side_effect', category: 'integration' },
          ]);

        await expect(
          service.reRun('e1', 'ws-1', user, { dryRun: true }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(engine.execute).not.toHaveBeenCalled();
        // 두 번째 조회가 자식 워크플로우를 같은 워크스페이스로 좁혀 읽는다.
        expect(nodeRepo.find).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            where: {
              workflowId: expect.objectContaining({ _value: ['wf-child'] }),
              workflow: { workspaceId: 'ws-1' },
            },
          }),
        );
      },
    );

    it('순환 호출(wf-1 → wf-child → wf-1)은 한 번씩만 보고 통과한다', async () => {
      getOneQueue = [dryRunOriginal()];
      chainDepth = 1;
      supportsDryRun();
      proceed();
      nodeRepo.find
        .mockResolvedValueOnce([subWorkflowNode('n1', 'wf-child')])
        .mockResolvedValueOnce([subWorkflowNode('c1', 'wf-1')])
        .mockResolvedValue([]);

      await service.reRun('e1', 'ws-1', user, { dryRun: true });

      expect(nodeRepo.find).toHaveBeenCalledTimes(2);
      expect(engine.execute).toHaveBeenCalled();
    });

    it('대상이 표현식이거나 비었으면 따라가지 않는다', async () => {
      getOneQueue = [dryRunOriginal()];
      chainDepth = 1;
      supportsDryRun();
      proceed();
      nodeRepo.find.mockResolvedValueOnce([
        subWorkflowNode('n1', '{{ $json.target }}'),
        subWorkflowNode('n2', ''),
        subWorkflowNode('n3', undefined),
      ]);

      await service.reRun('e1', 'ws-1', user, { dryRun: true });

      expect(nodeRepo.find).toHaveBeenCalledTimes(1);
      expect(engine.execute).toHaveBeenCalled();
    });

    it('재귀 한도(10)보다 깊은 서브 워크플로우는 보지 않는다', async () => {
      getOneQueue = [dryRunOriginal()];
      chainDepth = 1;
      supportsDryRun();
      proceed();
      // 매 단계가 새 워크플로우를 하나씩 부르는 끝없는 사슬.
      let level = 0;
      nodeRepo.find.mockImplementation(() => {
        level += 1;
        return Promise.resolve([
          subWorkflowNode(`n${level}`, `wf-deep-${level}`),
        ]);
      });

      await service.reRun('e1', 'ws-1', user, { dryRun: true });

      // 루트(깊이 0)부터 깊이 10 까지 11번 읽고 멈춘다.
      expect(nodeRepo.find).toHaveBeenCalledTimes(11);
      expect(engine.execute).toHaveBeenCalled();
    });

    it('dry-run 이 아니면 사전 검사를 하지 않는다', async () => {
      getOneQueue = [dryRunOriginal()];
      chainDepth = 1;
      proceed();

      await service.reRun('e1', 'ws-1', user, { dryRun: false });

      expect(nodeRepo.find).not.toHaveBeenCalled();
    });
  });

  it('rejects when chain depth limit (32) is exceeded', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        chainId: 'root',
      },
    ];
    // computeChainDepth 재귀 CTE 가 depth 32 반환 (한도 32 도달 → 거부).
    chainDepth = 32;
    await expect(service.reRun('e1', 'ws-1', user, dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(engine.execute).not.toHaveBeenCalled();
  });

  /**
   * `computeChainDepth` 의 `.query()` 는 선언 타입이 `Promise<any>` 라 코드의 타입 단언이
   * 런타임을 검증하지 않는다. 배열이 아닌 것이 오면 `rows[0]` 가 undefined → `?? 1` 로
   * **depth 1** 이 되고, `depth >= 32` 검사가 통과해 **RR-PL-05 체인 깊이 제한이 조용히
   * 우회된다**. 자매 3곳 중 유일하게 방향이 열려 있어(다른 둘은 `.length > 0` 이라 false)
   * 여기만 진단이 아니라 정확성 문제다 — ai-review `17_15_21` WARNING 1.
   *
   * 이 테스트가 실제로 가르는지 확인: 가드를 지우면 `reRun` 이 **성공**해 engine.execute 가
   * 불린다(깊이 검사 통과). 즉 GREEN 이 우연이 아니다.
   */
  it('chain depth 쿼리가 배열이 아니면 던진다 — depth 1 로 넘겨 제한을 우회하지 않는다', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        chainId: 'root',
      },
    ];
    execRepo.query = jest.fn(() => Promise.resolve(undefined));
    await expect(service.reRun('e1', 'ws-1', user, dto)).rejects.toThrow(
      /배열이 아님/,
    );
    // 제한 우회의 실제 결과는 "새 실행이 시작된다" 이므로 그것을 직접 막았는지 본다.
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('uses original inputData and computes chainId from original.chainId', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        inputData: { __triggerSource: 'manual', parameters: { a: 1 } },
        chainId: 'root-id',
      },
    ];
    chainDepth = 1;
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    const res = await service.reRun('e1', 'ws-1', user, dto);
    expect(engine.execute).toHaveBeenCalledWith(
      'wf-1',
      { __triggerSource: 'manual', parameters: { a: 1 } },
      {
        executedBy: 'user-1',
        workspaceId: 'ws-1',
        reRunOf: 'e1',
        chainId: 'root-id',
        dryRun: false,
      },
    );
    expect(res.chainId).toBe('root-id');
  });

  // NERV Task CLE-T-NX58QY: 엔진은 실행 행의 `triggerId` 가 있을 때만 입력의 `chatChannel` 로 봇 발송
  // 라우팅을 등록하고 그 `triggerId` 는 `execute()` 옵션에서만 온다. 재실행이 원본 트리거를 넘기면
  // 입력의 `chatChannel` 이 가리키는 대화로 봇 메시지가 나갈 수 있으므로 넘기지 않음을 고정한다.
  it('[회귀] 채팅 채널 실행을 재실행해도 원본 triggerId 를 execute 옵션에 넘기지 않는다', async () => {
    const chatInput = {
      text: 'hi',
      chatChannel: {
        provider: 'telegram',
        conversationKey: 'chat-original',
        channelUserKey: 'user-original',
      },
    };
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: null,
        triggerId: 'trigger-chat',
        inputData: chatInput,
        chainId: null,
      },
    ];
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    await service.reRun('e1', 'ws-1', user, dto);

    expect(engine.execute).toHaveBeenCalledTimes(1);
    const [, input, options] = engine.execute.mock.calls[0] as [
      string,
      unknown,
      Record<string, unknown>,
    ];
    expect(input).toEqual(chatInput);
    expect(options).not.toHaveProperty('triggerId');
  });

  // NERV Task CLE-T-GXGSNX · REQ-RERUN-056: 최상위 `identity` 는 웹채팅 시작 검증의 결과라 새 실행에서 다시 확인할 수
  // 없다. 원본 입력 그대로 재실행해도 이 키는 옮기지 않는다. 옮기면 오래된 고객 principal 로 SOP 노드가 소유자 도구를
  // 다시 부를 수 있다. 근거: CLE-EXEC-RERUN-POLICY 「고객 식별을 이어받지 않는다」.
  describe('[회귀] 원본 입력 그대로 재실행해도 최상위 identity 를 옮기지 않는다 (REQ-RERUN-056)', () => {
    const VERIFIED_IDENTITY = {
      userId: 'member.01',
      verified: true,
      method: 'hmac',
      source: null,
    };

    async function reRunWith(
      inputData: Record<string, unknown> | null,
      body: { useOriginalInput?: boolean } = dto,
    ): Promise<unknown> {
      getOneQueue = [
        {
          id: 'e1',
          workflowId: 'wf-1',
          workflow: { workspaceId: 'ws-1' },
          executedBy: null,
          inputData,
          chainId: null,
        },
      ];
      jest
        .spyOn(service, 'findById')
        .mockResolvedValue({ id: 'new-exec-id' } as never);
      await service.reRun('e1', 'ws-1', user, body);
      expect(engine.execute).toHaveBeenCalledTimes(1);
      return engine.execute.mock.calls[0][1];
    }

    it('웹채팅으로 시작한 실행이면 identity 만 빼고 나머지 입력은 그대로 넘긴다', async () => {
      const webChatInput = {
        __triggerSource: 'webhook',
        method: 'POST',
        body: { message: 'hi' },
        identity: VERIFIED_IDENTITY,
      };

      const input = await reRunWith(webChatInput);

      expect(input).toEqual({
        __triggerSource: 'webhook',
        method: 'POST',
        body: { message: 'hi' },
      });
      expect(input).not.toHaveProperty('identity');
      // 원본 행의 입력은 바꾸지 않는다.
      expect(webChatInput.identity).toBe(VERIFIED_IDENTITY);
    });

    it('useOriginalInput 을 생략해도(기본 true) identity 를 옮기지 않는다', async () => {
      const input = await reRunWith(
        { body: { message: 'hi' }, identity: VERIFIED_IDENTITY },
        {},
      );

      expect(input).toEqual({ body: { message: 'hi' } });
    });

    it('T632E3 이전 모양의 자식 실행 입력(입력 매핑의 identity · body)이어도 identity 를 옮기지 않는다', async () => {
      const input = await reRunWith({
        identity: { ...VERIFIED_IDENTITY, userId: 'forged.member' },
        body: { message: 'hi' },
      });

      expect(input).toEqual({ body: { message: 'hi' } });
    });

    it('원본 inputData 가 null 이면 빈 객체로 재실행한다', async () => {
      expect(await reRunWith(null)).toEqual({});
    });

    it('원본 inputData 가 빈 객체이면 빈 객체로 재실행한다', async () => {
      expect(await reRunWith({})).toEqual({});
    });

    it('원본 inputData 에 identity 만 있으면 빈 객체로 재실행한다', async () => {
      expect(await reRunWith({ identity: VERIFIED_IDENTITY })).toEqual({});
    });

    it('최상위가 아닌 identity 키는 값 그대로 둔다', async () => {
      const input = await reRunWith({
        body: { message: 'hi', identity: { userId: 'in-body' } },
      });

      expect(input).toEqual({
        body: { message: 'hi', identity: { userId: 'in-body' } },
      });
    });
  });

  it('uses inputOverride path when useOriginalInput=false (no trigger schema → {})', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        chainId: null,
      },
    ];
    chainDepth = 1;
    nodeRepo.findOne.mockResolvedValue(null); // no trigger node → schema undefined → {}
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    await service.reRun('e1', 'ws-1', user, {
      useOriginalInput: false,
      inputOverride: { x: 1 },
    });
    expect(engine.execute).toHaveBeenCalledWith(
      'wf-1',
      { __triggerSource: 'manual', parameters: {} },
      {
        executedBy: 'user-1',
        workspaceId: 'ws-1',
        reRunOf: 'e1',
        chainId: 'e1',
        dryRun: false,
      },
    );
  });

  it('throws INVALID_TRIGGER_PARAMETERS when inputOverride fails trigger schema validation', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        chainId: null,
      },
    ];
    chainDepth = 1;
    // trigger node 에 required 파라미터 → 빈 override 는 missing_required 로 실패.
    nodeRepo.findOne.mockResolvedValue({
      config: {
        parameters: [{ name: 'orderId', type: 'string', required: true }],
      },
    });
    // **코드 값을 직접 단언한다** — 제목만 코드명을 주장하고 본문이
    // `toBeInstanceOf(BadRequestException)` 만 보면, 값이 실수로 되돌아가도 GREEN 이다
    // (`17_06_14` testing W5). 자매 셋(`workflows.controller.spec.ts` ×2 ·
    // `workflows.service.spec.ts`)은 이미 값을 단언하고 있어 여기만 뒤처져 있었다.
    // 관용구는 같은 파일의 자매 테스트(`[회귀] 거부 응답이 details[] 로 …`)와 맞춘다.
    const err = await service
      .reRun('e1', 'ws-1', user, {
        useOriginalInput: false,
        inputOverride: {},
      })
      .catch((err_: unknown) => err_);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'INVALID_TRIGGER_PARAMETERS',
    });
    expect(engine.execute).not.toHaveBeenCalled();
  });

  /**
   * **마스킹 값 재제출을 서버가 거부한다** (EIA §R17 서버측 2층).
   *
   * 프런트 가드(#1188)는 렌더 경로라 `curl` 로 API 를 직접 치면 우회된다. 이 캐너리가
   * 없으면 그 우회로가 다시 열려도 GREEN 이다.
   */
  it('[캐너리] inputOverride 에 마스킹 마커가 실리면 거부한다', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        chainId: null,
      },
    ];
    chainDepth = 1;
    nodeRepo.findOne.mockResolvedValue({
      config: { parameters: [{ name: 'apiKey', type: 'string' }] },
    });

    await expect(
      service.reRun('e1', 'ws-1', user, {
        useOriginalInput: false,
        inputOverride: { apiKey: '***' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(engine.execute).not.toHaveBeenCalled();
  });

  /**
   * **필드별 내역이 봉투에 실린다** — 선존 버그의 회귀 캐너리.
   *
   * 종전 이 호출부는 `errors: err.errors`(내부 reason 원문)를 던졌고 `GlobalExceptionFilter`
   * 는 `details` 만 읽어 **내역이 조용히 버려졌다**. 그 상태로 `MASKED_VALUE_RESUBMITTED`
   * 를 얹으면 사용자는 400 만 보고 이유를 못 받는다 — "마커를 채우라" 대신 일반 오류를
   * 보는, 이 시리즈가 막으려던 바로 그 UX 퇴화다. `details` 로 교정했고 여기서 고정한다.
   */
  it('[회귀] 거부 응답이 details[] 로 필드별 코드를 싣는다 (errors 키 아님)', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        chainId: null,
      },
    ];
    chainDepth = 1;
    nodeRepo.findOne.mockResolvedValue({
      config: { parameters: [{ name: 'apiKey', type: 'string' }] },
    });

    const err = await service
      .reRun('e1', 'ws-1', user, {
        useOriginalInput: false,
        inputOverride: { apiKey: '***' },
      })
      .catch((err_: unknown) => err_);

    expect(err).toBeInstanceOf(BadRequestException);
    const body = (err as BadRequestException).getResponse() as {
      code: string;
      details?: { field: string; code: string }[];
      errors?: unknown;
    };
    expect(body.code).toBe('INVALID_TRIGGER_PARAMETERS');
    // 내부 reason 원문을 그대로 흘리지 않는다.
    expect(body.errors).toBeUndefined();
    expect(body.details).toEqual([
      {
        field: 'apiKey',
        code: 'MASKED_VALUE_RESUBMITTED',
        message: expect.any(String) as unknown as string,
      },
    ]);
  });

  /**
   * **과잉 차단이 아님을 같은 자리에서 고정한다** — 정확 일치만 본다. 부분 포함으로
   * 넓히면 `a***b` 같은 정상 값이 막혀 가드가 정상 워크플로를 망가뜨린다.
   */
  it('[캐너리] 마커를 포함만 하는 값은 통과시킨다', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        inputData: {},
        chainId: null,
      },
    ];
    chainDepth = 1;
    nodeRepo.findOne.mockResolvedValue({
      config: { parameters: [{ name: 'note', type: 'string' }] },
    });
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    await expect(
      service.reRun('e1', 'ws-1', user, {
        useOriginalInput: false,
        inputOverride: { note: 'a***b' },
      }),
    ).resolves.toBeDefined();
    expect(engine.execute).toHaveBeenCalled();
  });

  it('allows chain depth 31 (boundary — not exceeded)', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        inputData: {},
        chainId: 'root',
      },
    ];
    // depth 31 (< 32, 통과).
    chainDepth = 31;
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    await expect(service.reRun('e1', 'ws-1', user, dto)).resolves.toBeDefined();
    expect(engine.execute).toHaveBeenCalled();
  });

  it('records inputModified=true when inputOverride differs from original parameters (W9)', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        inputData: {
          __triggerSource: 'manual',
          parameters: { orderId: 'old' },
        },
        chainId: null,
      },
    ];
    chainDepth = 1;
    // trigger schema 가 orderId 를 받아 override 가 resolveTriggerParameters 를
    // 통과 → executionInput.parameters = { orderId: 'new' } (원본과 다름).
    nodeRepo.findOne.mockResolvedValue({
      config: {
        parameters: [{ name: 'orderId', type: 'string', required: true }],
      },
    });
    jest
      .spyOn(service, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    await service.reRun('e1', 'ws-1', user, {
      useOriginalInput: false,
      inputOverride: { orderId: 'new' },
    });
    expect(engine.execute).toHaveBeenCalledWith(
      'wf-1',
      { __triggerSource: 'manual', parameters: { orderId: 'new' } },
      {
        executedBy: 'user-1',
        workspaceId: 'ws-1',
        reRunOf: 'e1',
        chainId: 'e1',
        dryRun: false,
      },
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ inputModified: true }),
      }),
    );
  });

  it('re-run still resolves when the audit repo save fails — record() swallows (W6/W7)', async () => {
    getOneQueue = [
      {
        id: 'e1',
        workflowId: 'wf-1',
        workflow: { workspaceId: 'ws-1' },
        executedBy: 'user-1',
        inputData: {},
        chainId: null,
      },
    ];
    chainDepth = 1;
    // 실제 AuditLogsService.record() 의 swallow 계약을 검증한다: 내부
    // repository.save() 가 reject 해도 record() 는 console.warn 후 resolve 하므로
    // `await auditLogsService.record(...)` 는 re-run 을 깨지 않는다. 그래서
    // mock 이 아니라 **진짜** AuditLogsService 를 주입하고 save 를 reject 시킨다.
    const auditRepo = {
      create: jest.fn((v: unknown) => v),
      save: jest.fn().mockRejectedValue(new Error('db down')),
    };
    const realAudit = new AuditLogsService(auditRepo as never);
    const saveSpy = jest.spyOn(realAudit, 'record');
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const serviceWithRealAudit = new ExecutionsService(
      execRepo as never,
      {} as never,
      {} as never,
      nodeRepo as never,
      engine as never,
      registry as never,
      realAudit as never,
      // 8번째 인자 `workspacesService` 가 빠져 있었다(TS2554). 타입이 strip 되는 jest
      // 에서는 `undefined` 로 들어가 이 테스트가 밟는 경로가 그것을 안 써서 통과했지만,
      // `reRun` 이 그 의존을 쓰기 시작하는 순간 타입 오류 대신 런타임
      // `Cannot read properties of undefined` 로 터진다.
      {} as never,
    );
    jest
      .spyOn(serviceWithRealAudit, 'findById')
      .mockResolvedValue({ id: 'new-exec-id' } as never);

    const res = await serviceWithRealAudit.reRun('e1', 'ws-1', user, dto);
    expect(engine.execute).toHaveBeenCalled();
    expect(res.reRunOf).toBe('e1');
    expect(saveSpy).toHaveBeenCalled();
    expect(auditRepo.save).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  describe('getChain', () => {
    it('returns chain rows for root id', async () => {
      getOneQueue = [
        {
          id: 'e2',
          workflow: { workspaceId: 'ws-1' },
          chainId: 'root',
          executedBy: 'user-1',
        },
      ];
      getManyQueue = [[{ id: 'root' }, { id: 'e2' }]];
      const rows = await service.getChain('e2', 'ws-1');
      expect(rows).toHaveLength(2);
    });

    it('handles chainId=null (root execution) via rootId = exec.id', async () => {
      getOneQueue = [
        {
          id: 'e-root',
          workflow: { workspaceId: 'ws-1' },
          chainId: null,
          executedBy: 'user-1',
        },
      ];
      getManyQueue = [[{ id: 'e-root' }]];
      const rows = await service.getChain('e-root', 'ws-1');
      expect(rows).toHaveLength(1);
    });

    // 조회 권한은 실행 상세 조회와 같다(워크스페이스 멤버면 된다). 재실행 권한
    // (RR-PL-06)과 달리 Viewer 도, 다른 사람이 시작한 실행도 막지 않는다.
    it.each(['viewer', 'editor'])(
      'returns another user chain to a %s without RERUN_PERMISSION_DENIED',
      async (role) => {
        workspaces.getMemberRole.mockResolvedValue(role);
        getOneQueue = [
          {
            id: 'e2',
            workflow: { workspaceId: 'ws-1' },
            chainId: 'root',
            executedBy: 'someone-else',
          },
        ];
        getManyQueue = [[{ id: 'root' }, { id: 'e2' }]];
        const rows = await service.getChain('e2', 'ws-1');
        expect(rows.map((r) => r.id)).toEqual(['root', 'e2']);
        expect(workspaces.getMemberRole).not.toHaveBeenCalled();
      },
    );

    it('throws RERUN_EXECUTION_NOT_FOUND for another workspace', async () => {
      getOneQueue = [
        { id: 'e2', workflow: { workspaceId: 'OTHER' }, chainId: null },
      ];
      await expect(service.getChain('e2', 'ws-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
