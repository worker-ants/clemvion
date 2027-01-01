import { Logger } from '@nestjs/common';
import { firstValueFrom, take, toArray } from 'rxjs';
import { EXECUTION_MEMORY_MAX_ENTRIES } from './execution-memory.policy';
import {
  BackgroundRunEventType,
  type ExecutionChannelEvent,
  ExecutionEventType,
  InAppNotificationEventType,
  MAX_SANITIZE_DEPTH,
  NodeEventType,
  WebsocketService,
} from './websocket.service';
import type { SopTracePayload } from './websocket-events.types';
import { sanitizeSopTraceData } from '../sop/trace/sop-trace-sanitize';
import { redactStoredErrorForResponse } from '../../shared/utils/redact-stored-error';
import { builtinNodeComponents } from '../../nodes/core/__test-utils__/builtin-node-components';

describe('WebsocketService', () => {
  let service: WebsocketService;
  let gateway: { broadcastToChannel: jest.Mock };

  /** Fanout Subject から次の 1件を取り出す共有ヘルパー (W-5: 중복 정의 통합). */
  async function nextFanoutEvent(
    svc: WebsocketService,
  ): Promise<ExecutionChannelEvent> {
    return firstValueFrom(svc.executionEvents$.pipe(take(1)));
  }

  async function collectFanoutEvents(
    svc: WebsocketService,
    n: number,
  ): Promise<ExecutionChannelEvent[]> {
    return firstValueFrom(svc.executionEvents$.pipe(take(n), toArray()));
  }

  /**
   * Fake ExecutionSeqAllocator — 실 Redis 없이 per-execution monotonic 발급 +
   * release 의미를 재현해 emit 의 seq 동봉/단조/해제 동작을 결정적으로 검증한다.
   * 실제 분산 발급(INCR)·degraded fallback 은 execution-seq-allocator.service.spec.ts 가 별도 커버.
   */
  function makeFakeAllocator(): {
    next: jest.Mock;
    release: jest.Mock;
  } {
    const counters = new Map<string, number>();
    return {
      next: jest.fn((id: string) => {
        const n = (counters.get(id) ?? 0) + 1;
        counters.set(id, n);
        return Promise.resolve(n);
      }),
      release: jest.fn((id: string) => {
        counters.delete(id);
      }),
    };
  }

  beforeEach(() => {
    gateway = { broadcastToChannel: jest.fn() };
    service = new WebsocketService(
      gateway as never,
      makeFakeAllocator() as never,
      builtinNodeComponents as never,
    );
  });

  describe('emitBackgroundRunEvent', () => {
    it('routes payload to `background:run:<id>` channel with backgroundRunId + timestamp', () => {
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_STARTED,
        {
          executionId: 'exec-1',
          parentNodeExecutionId: 'pne-1',
          startedAt: '2026-05-15T05:04:37.000Z',
        },
      );

      expect(gateway.broadcastToChannel).toHaveBeenCalledTimes(1);
      const [channel, eventType, payload] =
        gateway.broadcastToChannel.mock.calls[0];
      expect(channel).toBe('background:run:bg-run-1');
      expect(eventType).toBe('execution.background_run.started');
      expect(payload).toMatchObject({
        backgroundRunId: 'bg-run-1',
        executionId: 'exec-1',
        parentNodeExecutionId: 'pne-1',
        startedAt: '2026-05-15T05:04:37.000Z',
      });
      expect(typeof (payload as { timestamp: string }).timestamp).toBe(
        'string',
      );
    });

    it('skips emit when backgroundRunId is empty (no channel to route to)', () => {
      service.emitBackgroundRunEvent(
        '',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { status: 'completed' },
      );
      expect(gateway.broadcastToChannel).not.toHaveBeenCalled();
    });

    it('redacts credential-shaped keys in payload via sanitizePayloadForWs', () => {
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        {
          status: 'failed',
          errorMessage: 'pg failure',
          nested: { api_key: 'super-secret', otherField: 'ok' },
        },
      );

      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const nested = payload.nested as Record<string, unknown>;
      expect(nested.api_key).toBe('[REDACTED]');
      expect(nested.otherField).toBe('ok');
      // errorMessage 키 자체는 credential 패턴이 아니므로 보존된다 (processor
      // 측 sanitizeErrorMessage 가 길이 cap / stack/connection 패턴 제거 담당).
      expect(payload.errorMessage).toBe('pg failure');
    });

    it('redacts the full credential key pattern set (password/token/secret/...)', () => {
      // CREDENTIAL_KEY_PATTERN 이 api_key 외의 키들도 일관 마스킹하는지 회귀.
      // 패턴 목록에서 키를 추가/제거하면 본 테스트가 신호를 준다.
      const secrets = {
        password: 'pw',
        passwd: 'pw',
        pwd: 'pw',
        apiKey: 'k',
        secret: 's',
        token: 't',
        accessToken: 'at',
        refresh_token: 'rt',
        privateKey: 'pk',
        client_secret: 'cs',
        authorization: 'Bearer x',
        cookie: 'sid=1',
        // `token` 계열 — 2026-08-17. 이 목록은 bare `token` 만 담고 있었고, 그 탓에
        // 접두형을 덮는 패턴 확장을 **되돌려도 이 파일 48건이 전원 GREEN** 이었다
        // (뮤테이션으로 실증). 공용 SoT 쪽 `FAMILY` 표와 같은 축을 여기서도 고정한다.
        'x-auth-token': 'xat',
        csrf_token: 'ct',
        csrfToken: 'ct2',
        session_token: 'st',
        id_token: 'it',
      };
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { nested: { ...secrets, keep: 'ok' } },
      );
      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const nested = payload.nested as Record<string, unknown>;
      for (const key of Object.keys(secrets)) {
        expect(nested[key]).toBe('[REDACTED]');
      }
      expect(nested.keep).toBe('ok');
    });

    /**
     * **오탐 경계** — 패턴은 `token` 으로 **끝나는** 키만 겨눈다. `tokenizer` 처럼
     * 시작만 하는 정상 설정 키는 보존돼야 한다. 이 캐너리가 없으면 누가 부분일치로
     * 넓혔을 때 노드 config 가 조용히 `[REDACTED]` 가 된다.
     *
     * 반대로 불투명 커서(`nextPageToken`)는 **의도적으로** 마스킹된다 — 공용 SoT 의
     * 동명 캐너리와 같은 결정이다(egress 전용이라 다운스트림은 원문을 읽는다).
     */
    it('token 계열 오탐 경계 — `tokenizer` 는 보존, `nextPageToken` 은 마스킹', () => {
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { nested: { tokenizer: 'lodash', nextPageToken: 'CURSOR-1' } },
      );
      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const nested = payload.nested as Record<string, unknown>;
      expect(nested.tokenizer).toBe('lodash');
      expect(nested.nextPageToken).toBe('[REDACTED]');
    });

    it('preserves nested object reference identity when no credential key is present', () => {
      // GC-pressure 최적화: 자식 변경이 없으면 sanitize 가 새 객체를 만들지
      // 않고 원본 참조를 그대로 반환해야 한다 (Review 후속 #14 / W-25).
      const inner = { count: 3, label: 'ok' };
      const outer = { status: 'completed', detail: { inner } };
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        outer,
      );
      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      // backgroundRunId / timestamp 가 spread 로 추가되므로 payload 자체는 새 객체.
      // detail / detail.inner 두 레벨이 모두 원본 참조 그대로 보존되는지 확인.
      expect(payload.detail).toBe(outer.detail);
      expect((payload.detail as { inner: typeof inner }).inner).toBe(inner);
    });

    it('동일 객체 reference 재방문 시 sanitize 결과를 WeakMap 캐시로 재사용 (C-4)', () => {
      // ForEach 가 같은 outer 객체를 N회 emit 하는 시나리오. 두 emit 모두에서
      // detail/inner 가 원본과 동일 참조를 그대로 통과해야 한다 (변경 없음 → 원본 반환).
      const inner = { count: 1, label: 'ok' };
      const outer = { status: 'ok', detail: inner };
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        outer,
      );
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        outer,
      );
      const p1 = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const p2 = gateway.broadcastToChannel.mock.calls[1][2] as Record<
        string,
        unknown
      >;
      expect(p1.detail).toBe(inner);
      expect(p2.detail).toBe(inner);
    });

    it('redacts the whole subtree when sanitize depth exceeds MAX_SANITIZE_DEPTH', () => {
      // depth 초과 경로에서는 credential 키 매칭을 더 수행할 수 없으므로
      // 보수적으로 하위 트리를 통째 마스킹 (Review 후속 #4).
      // MAX_SANITIZE_DEPTH 를 초과하는 깊이 페이로드 끝에 credential 을 박아
      // 통째 마스킹이 되는지 검증. 상수 변경 시 자동 추적되도록 매직넘버 대신 import.
      //
      // 남는 마커는 `[REDACTED_DEPTH]` 가 아니라 값 마커 `***` 다 (2026-11-06, EGRESS §3.11).
      // 이 채널도 값 마스킹(`maskWireEnvelope`)을 지나게 됐고, 그 마스커의 깊이 상한
      // (`MAX_REDACT_DEPTH`, `depth >= N`, 봉투 최상위부터 셈)이 키 마스커의 상한
      // (`depth > N`, payload 최상위부터 셈)보다 얕은 곳에서 하위 트리를 자른다.
      // `execution:` 채널은 2026-08-16 부터 같다. 원문은 어느 쪽이든 나가지 않는다.
      let deep: Record<string, unknown> = { api_key: 'should-not-leak' };
      for (let i = 0; i < MAX_SANITIZE_DEPTH + 2; i++) deep = { next: deep };
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { wrapper: deep },
      );
      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      // 직렬화해서 어디에도 평문 secret 이 남아있지 않은지 strict 검증.
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('should-not-leak');
      expect(serialized).toContain('"***"');
    });
  });

  describe('seq counter — execution 채널 monotonic 보장', () => {
    // WS spec §2.2 + EIA spec §R7: execution:{id} 채널의 모든 이벤트는 execution 별
    // monotonic seq 를 동봉해야 한다 (외부 SSE 의 `id:` 와 Notification `seq` 가
    // 같은 값을 공유). 본 PR2 의 phase P0 가 그 backend 구현을 담당.

    it('emitExecutionEvent 가 첫 호출 시 seq=1 부터 시작', async () => {
      await service.emitExecutionEvent(
        'exec-1',
        ExecutionEventType.EXECUTION_STARTED,
        { workflowId: 'wf-1' },
      );
      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(payload.seq).toBe(1);
    });

    it('같은 execution 내 다중 emit 은 seq 가 1,2,3... 단조 증가', async () => {
      await service.emitExecutionEvent(
        'exec-A',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      await service.emitNodeEvent(
        'exec-A',
        'node-1',
        NodeEventType.NODE_STARTED,
        {},
      );
      await service.emitExecutionEvent(
        'exec-A',
        ExecutionEventType.AI_MESSAGE,
        {
          message: 'hi',
        },
      );
      await service.emitNodeEvent(
        'exec-A',
        'node-1',
        NodeEventType.NODE_COMPLETED,
        {},
      );

      const seqs = gateway.broadcastToChannel.mock.calls.map(
        (c) => (c[2] as { seq: number }).seq,
      );
      expect(seqs).toEqual([1, 2, 3, 4]);
    });

    it('서로 다른 execution 은 독립된 seq counter 를 사용', async () => {
      await service.emitExecutionEvent(
        'exec-X',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      await service.emitExecutionEvent(
        'exec-Y',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      await service.emitExecutionEvent(
        'exec-X',
        ExecutionEventType.AI_MESSAGE,
        {},
      );
      await service.emitExecutionEvent(
        'exec-Y',
        ExecutionEventType.AI_MESSAGE,
        {},
      );

      const calls = gateway.broadcastToChannel.mock.calls;
      // call[0] = exec-X seq 1, call[1] = exec-Y seq 1, call[2] = exec-X seq 2, call[3] = exec-Y seq 2
      expect((calls[0][2] as { seq: number }).seq).toBe(1);
      expect((calls[1][2] as { seq: number }).seq).toBe(1);
      expect((calls[2][2] as { seq: number }).seq).toBe(2);
      expect((calls[3][2] as { seq: number }).seq).toBe(2);
    });

    it('execution.completed / failed / cancelled 발송 후 counter 가 해제됨 (메모리 누수 방지)', async () => {
      await service.emitExecutionEvent(
        'exec-done',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      await service.emitExecutionEvent(
        'exec-done',
        ExecutionEventType.EXECUTION_COMPLETED,
        {},
      );
      // 같은 execution id 를 새 실행이 재사용하더라도 (e.g. test fixture) 다시 1 부터.
      await service.emitExecutionEvent(
        'exec-done',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      const seqs = gateway.broadcastToChannel.mock.calls.map(
        (c) => (c[2] as { seq: number }).seq,
      );
      expect(seqs).toEqual([1, 2, 1]);
    });

    it('emitKbEvent / emitBackgroundRunEvent 는 seq 를 동봉하지 않음 (execution 채널 한정)', () => {
      service.emitKbEvent('doc-1', 'document:embedding_started', {
        knowledgeBaseId: 'kb-1',
      });
      service.emitBackgroundRunEvent(
        'bg-1',
        BackgroundRunEventType.BACKGROUND_RUN_STARTED,
        {},
      );
      for (const call of gateway.broadcastToChannel.mock.calls) {
        const payload = call[2] as Record<string, unknown>;
        expect(payload).not.toHaveProperty('seq');
      }
    });
  });

  describe('execution routing context (internal fanout envelope 첨부)', () => {
    // Spec [chat-channel.md §3.1 CCH-AD-05]: ChatChannelDispatcher 가
    // execution 의 trigger 와 conversationKey 를 식별할 수 있어야 outbound
    // 발송이 가능. WebsocketService 가 (executionId → {triggerId, chatChannel})
    // 컨텍스트를 등록받아 emit 시점에 fanout envelope (executionEvents$ Subject)
    // 에 자동 첨부한다. wire envelope (gateway.broadcastToChannel) 에는
    // 첨부하지 않음 — WS spec §4.4 의 frontend wire shape 보존.
    // nextFanoutEvent / collectFanoutEvents 는 상위 describe('WebsocketService')
    // 스코프에서 공유 (W-5: 중복 정의 해소).

    it('register 된 execution 의 fanout payload 에 triggerId + workflowId, 이벤트 routing 에 chatChannel 을 싣는다', async () => {
      service.registerExecutionRouting('exec-1', {
        triggerId: 'trg-A',
        workflowId: 'wf-A',
        chatChannel: {
          provider: 'telegram',
          conversationKey: '12345',
          channelUserKey: 'user-1',
        },
      });
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-1',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'hi',
        },
      );
      const fanout = await eventP;
      const payload = fanout.payload;
      expect(payload.triggerId).toBe('trg-A');
      // workflowId 도 첨부 — ChatChannelDispatcher.toChatChannelEvent 가 EiaEvent.base
      // 의 필수 필드로 요구. 누락 시 silent skip 회귀 (PR #318 fix).
      expect(payload.workflowId).toBe('wf-A');
      // chatChannel 은 payload 밖 routing 에만 있다(CLE-API-EGRESS-PIPELINE §6). SSE · 알림 웹훅은
      // payload 만 직렬화하므로 외부 소비자에는 channelUserKey 가 실리지 않는다.
      expect(payload).not.toHaveProperty('chatChannel');
      expect(JSON.stringify(payload)).not.toContain('user-1');
      expect(fanout.routing).toEqual({
        chatChannel: {
          provider: 'telegram',
          conversationKey: '12345',
          channelUserKey: 'user-1',
        },
      });
    });

    it('wire envelope (gateway broadcast) 에는 triggerId/chatChannel 미주입 — WS spec §4.4 wire shape 보존', async () => {
      service.registerExecutionRouting('exec-1', {
        triggerId: 'trg-A',
        chatChannel: { provider: 'telegram', conversationKey: '12345' },
      });
      await service.emitExecutionEvent(
        'exec-1',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'hi',
        },
      );
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire).not.toHaveProperty('triggerId');
      expect(wire).not.toHaveProperty('chatChannel');
      expect(wire).not.toHaveProperty('routing');
      // wire envelope 의 다른 field 는 그대로 유지
      expect(wire.message).toBe('hi');
      expect(wire.executionId).toBe('exec-1');
    });

    it('register 안 한 execution (수동 실행 등) 은 fanout envelope 에도 routing context 없음', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-manual',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'hi',
        },
      );
      const fanout = await eventP;
      expect(fanout.payload).not.toHaveProperty('triggerId');
      expect(fanout.payload).not.toHaveProperty('chatChannel');
      expect(fanout.routing).toBeUndefined();
    });

    it('triggerId 만 register 된 경우 (chatChannel 미설정 webhook trigger) chatChannel 미주입', async () => {
      // 일반 webhook 트리거 — triggerId 만 알려진 케이스. NotificationFanout 은
      // triggerId 만으로 통과하지만 ChatChannelDispatcher 는 chatChannel 까지 필요해
      // silent skip. 두 가드 모두 의도대로 동작하려면 triggerId/chatChannel 이
      // 독립적으로 register 가능해야 한다.
      service.registerExecutionRouting('exec-wh', { triggerId: 'trg-webhook' });
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-wh',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'hi',
        },
      );
      const fanout = await eventP;
      expect(fanout.payload.triggerId).toBe('trg-webhook');
      expect(fanout.payload).not.toHaveProperty('chatChannel');
      expect(fanout.routing).toBeUndefined();
    });

    it('terminal event 발송 후 routing context 자동 release — 같은 executionId 재사용 시 첨부 안 됨', async () => {
      service.registerExecutionRouting('exec-2', {
        triggerId: 'trg-A',
        chatChannel: { provider: 'telegram', conversationKey: '12345' },
      });
      const eventsP = collectFanoutEvents(service, 3);
      await service.emitExecutionEvent(
        'exec-2',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'first',
        },
      );
      await service.emitExecutionEvent(
        'exec-2',
        ExecutionEventType.EXECUTION_COMPLETED,
        { status: 'completed' },
      );
      // 같은 executionId 를 새 실행이 재사용했다고 가정. register 안 함.
      await service.emitExecutionEvent(
        'exec-2',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-2',
          message: 'reused',
        },
      );
      const events = await eventsP;
      expect(events[0].payload.triggerId).toBe('trg-A');
      expect(events[1].payload.triggerId).toBe('trg-A');
      // 새 실행은 register 안 했으니 routing context 없음.
      expect(events[2].payload).not.toHaveProperty('triggerId');
    });

    it('releaseExecutionRouting 명시 호출 — terminal 이외 경로의 정리 (예: 엔진 에러로 정상 종료 안 됨)', async () => {
      service.registerExecutionRouting('exec-3', { triggerId: 'trg-A' });
      service.releaseExecutionRouting('exec-3');
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-3',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'hi',
        },
      );
      const fanout = await eventP;
      expect(fanout.payload).not.toHaveProperty('triggerId');
    });

    it('register 이전 emit (race) — 그 emit 은 첨부 없이 통과, 이후 register/emit 부터 첨부', async () => {
      const eventsP = collectFanoutEvents(service, 2);
      await service.emitExecutionEvent(
        'exec-race',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'before-register',
        },
      );
      service.registerExecutionRouting('exec-race', { triggerId: 'trg-late' });
      await service.emitExecutionEvent(
        'exec-race',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-2',
          message: 'after-register',
        },
      );
      const events = await eventsP;
      expect(events[0].payload).not.toHaveProperty('triggerId');
      expect(events[1].payload.triggerId).toBe('trg-late');
    });

    it('emitNodeEvent 도 fanout envelope 에 routing context 첨부 — emitExecutionEvent 와 동일 경로 공유', async () => {
      // `attachRoutingContext` 는 emit 메서드 양쪽에서 호출. emitNodeEvent
      // 의 fanout 도 NotificationFanout / ChatChannelDispatcher 가 구독하는
      // 같은 stream 으로 흘러가므로 동일하게 routing 첨부돼야 한다.
      service.registerExecutionRouting('exec-node', {
        triggerId: 'trg-N',
        chatChannel: { provider: 'telegram', conversationKey: '999' },
      });
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent(
        'exec-node',
        'node-1',
        NodeEventType.NODE_COMPLETED,
        { nodeType: 'template', output: 'x' },
      );
      const fanout = await eventP;
      expect(fanout.payload.triggerId).toBe('trg-N');
      expect(fanout.payload).not.toHaveProperty('chatChannel');
      expect(fanout.routing?.chatChannel).toEqual({
        provider: 'telegram',
        conversationKey: '999',
      });
      expect(fanout.payload.nodeId).toBe('node-1');
    });

    it('credential-shape 키가 routing.chatChannel 안에 있으면 sanitize 가 마스킹 (defense in depth)', async () => {
      // chatChannel 자체는 conversationKey/channelUserKey 같은 비-secret 만 담는 게
      // 정상이지만, 호출자 회귀로 secret 이 섞일 위험에 대비해 fanout envelope 의
      // sanitize 가 일관 적용되는지 확인.
      service.registerExecutionRouting('exec-4', {
        triggerId: 'trg-A',
        chatChannel: {
          provider: 'telegram',
          conversationKey: '12345',
          api_key: 'should-not-leak',
        },
      });
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-4',
        ExecutionEventType.AI_MESSAGE,
        {
          nodeId: 'n-1',
          message: 'hi',
        },
      );
      const fanout = await eventP;
      const chatChannel = fanout.routing?.chatChannel as Record<
        string,
        unknown
      >;
      expect(chatChannel.api_key).toBe('[REDACTED]');
      expect(chatChannel.conversationKey).toBe('12345');
    });
  });

  describe('park 한 인스턴스와 끝낸 인스턴스가 다를 때 (CLE-T-4J965H)', () => {
    // 엔진은 세그먼트를 가져간 인스턴스에서 routing 을 등록하고 terminal 이벤트를 보낸 인스턴스만
    // 푼다. A 가 park 하고 B 가 끝내면 A 의 항목은 유휴 TTL 과 상한으로만 회수된다.
    const TTL_MS = 86_400 * 1000;

    afterEach(() => {
      jest.useRealTimers();
    });

    function routingOf(svc: WebsocketService): { size: number } {
      return (svc as unknown as { executionRouting: { size: number } })
        .executionRouting;
    }

    function makeInstance(): WebsocketService {
      return new WebsocketService(
        { broadcastToChannel: jest.fn() } as never,
        makeFakeAllocator() as never,
        builtinNodeComponents as never,
      );
    }

    it('A 가 park 하고 B 가 끝내면 A 의 routing 항목은 유휴 TTL 뒤 다음 등록 때 회수된다', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-15T00:00:00Z') });
      const a = makeInstance();
      const b = makeInstance();
      a.registerExecutionRouting('exec-parked', { triggerId: 'trg-A' });
      await a.emitExecutionEvent(
        'exec-parked',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        {},
      );
      b.registerExecutionRouting('exec-parked', { triggerId: 'trg-A' });
      await b.emitExecutionEvent(
        'exec-parked',
        ExecutionEventType.EXECUTION_COMPLETED,
        {},
      );
      expect(routingOf(b).size).toBe(0);
      expect(routingOf(a).size).toBe(1);

      jest.setSystemTime(Date.now() + TTL_MS);
      a.registerExecutionRouting('exec-next', { triggerId: 'trg-B' });
      expect(routingOf(a).size).toBe(1);
    });

    it('EXECUTION_SEQ_TTL_SECONDS 를 routing 의 유휴 TTL 로도 쓴다', () => {
      const prev = process.env.EXECUTION_SEQ_TTL_SECONDS;
      process.env.EXECUTION_SEQ_TTL_SECONDS = '60';
      jest.useFakeTimers({ now: new Date('2026-11-15T00:00:00Z') });
      try {
        const a = makeInstance();
        a.registerExecutionRouting('exec-short', { triggerId: 'trg' });
        jest.setSystemTime(Date.now() + 59_999);
        a.registerExecutionRouting('exec-other', { triggerId: 'trg' });
        expect(routingOf(a).size).toBe(2); // 아직 60초가 지나지 않았다
        jest.setSystemTime(Date.now() + 1);
        a.registerExecutionRouting('exec-third', { triggerId: 'trg' });
        expect(routingOf(a).size).toBe(2); // exec-short 만 회수된다
      } finally {
        if (prev === undefined) delete process.env.EXECUTION_SEQ_TTL_SECONDS;
        else process.env.EXECUTION_SEQ_TTL_SECONDS = prev;
      }
    });

    it('유휴 TTL 이 지난 항목은 fanout 봉투에 붙지 않는다', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-15T00:00:00Z') });
      const a = makeInstance();
      a.registerExecutionRouting('exec-idle', { triggerId: 'trg-A' });
      jest.setSystemTime(Date.now() + TTL_MS);
      const eventP = nextFanoutEvent(a);
      await a.emitExecutionEvent(
        'exec-idle',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      const fanout = await eventP;
      expect(fanout.payload.triggerId).toBeUndefined();
    });

    it('이벤트를 내는 동안에는 유휴 시각이 다시 재져 항목이 남는다', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-15T00:00:00Z') });
      const a = makeInstance();
      a.registerExecutionRouting('exec-busy', { triggerId: 'trg-A' });
      jest.setSystemTime(Date.now() + TTL_MS - 1);
      await a.emitNodeEvent(
        'exec-busy',
        'node-1',
        NodeEventType.NODE_STARTED,
        {},
      );
      jest.setSystemTime(Date.now() + TTL_MS - 1);
      const eventP = nextFanoutEvent(a);
      await a.emitExecutionEvent(
        'exec-busy',
        ExecutionEventType.EXECUTION_STARTED,
        {},
      );
      expect((await eventP).payload.triggerId).toBe('trg-A');
    });

    it('항목 수는 상한을 넘지 않고 넘친 항목을 지울 때 경고를 남긴다', () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const a = makeInstance();
        // 첫 항목 id 에 개행을 넣어 경고 로그의 sanitize 를 함께 확인한다.
        a.registerExecutionRouting('exec-0\r\nforged', { triggerId: 'trg' });
        for (let i = 1; i <= EXECUTION_MEMORY_MAX_ENTRIES; i++) {
          a.registerExecutionRouting(`exec-${i}`, { triggerId: 'trg' });
        }
        expect(routingOf(a).size).toBe(EXECUTION_MEMORY_MAX_ENTRIES);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toBe(
          `routing context 상한(${EXECUTION_MEMORY_MAX_ENTRIES}) 초과로 1건 회수: exec-0  forged`,
        );
      } finally {
        warn.mockRestore();
      }
    });
  });

  // Spec [WS §4.4 llmCalls[] strip-only 결정 / EIA §6.5 / chat-channel CCH-MP-01]:
  // debug 전용 llmCalls (raw LLM 요청/응답) 는 인증 내부 WS(에디터) 채널에만
  // 전달하고, 외부 fanout (SSE / webhook / chat-channel) 에서는 strip 한다.
  // nextFanoutEvent 는 상위 describe('WebsocketService') 스코프 공유 헬퍼 사용 (W-5).
  describe('llmCalls strip — 외부 fanout 수신자 보호', () => {
    const aiPayload = {
      nodeId: 'n-1',
      message: 'hi',
      turnCount: 1,
      messages: [{ role: 'assistant', content: 'hi' }],
      metadata: { model: 'claude' },
      llmCalls: [
        {
          requestPayload: { system: 'SECRET PROMPT', messages: [] },
          responsePayload: { content: 'hi' },
          durationMs: 12,
        },
      ],
    };

    it('wire envelope (에디터 WS) 는 llmCalls 를 그대로 포함', async () => {
      await service.emitExecutionEvent(
        'exec-ws',
        ExecutionEventType.AI_MESSAGE,
        aiPayload,
      );
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire.llmCalls).toBeDefined();
      expect(Array.isArray(wire.llmCalls)).toBe(true);
    });

    it('fanout envelope (외부: SSE/webhook/chat) 는 llmCalls 를 strip', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-fan',
        ExecutionEventType.AI_MESSAGE,
        aiPayload,
      );
      const fanout = await eventP;
      expect(fanout.payload).not.toHaveProperty('llmCalls');
      // 나머지 비-debug 필드는 외부 수신자에게도 그대로 유지
      expect(fanout.payload.message).toBe('hi');
      expect(fanout.payload.turnCount).toBe(1);
      expect(fanout.payload).toHaveProperty('messages');
      expect(fanout.payload).toHaveProperty('metadata');
    });

    it('strip 은 wire envelope 를 변형하지 않는다 (같은 emit 의 WS copy 보존)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-both',
        ExecutionEventType.AI_MESSAGE,
        aiPayload,
      );
      const fanout = await eventP;
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire.llmCalls).toBeDefined();
      expect(fanout.payload).not.toHaveProperty('llmCalls');
    });

    /**
     * **`waiting_for_input` 은 `llmCalls` 를 중첩해서 싣는다 — 종전 strip 은 최상위 전용이었다.**
     *
     * `stripExternalOnlyFields` 는 `EXTERNAL_STRIPPED_FIELDS`(=`['llmCalls']`)를
     * **depth-1 shallow delete** 했었다. 그런데 AI turn1 의
     * waiting emit 은 raw payload 를 최상위가 아니라 한 단계 아래에 넣는다
     * (`ai-turn-orchestrator.service.ts:615`):
     *
     *     initialTurnDebug: { llmCalls: turnDebugHistory[0], metadata }
     *
     * `turnDebugHistory[i]` 는 `{turnIndex, llmCalls: LlmCallRecord[], …}` 이고
     * `LlmCallRecord` 는 `requestPayload`/`responsePayload` 를 갖는다
     * (`ai-turn-executor.ts:2336` · `llm-tracing/llm-call-record.ts:19`).
     *
     * WS §4.4(`6-websocket-protocol.md:519`)는 이 raw payload 가
     * **모든 외부 수신자**(EIA SSE · notification webhook · chat-channel)에서
     * strip 된다고 선언한다. 아래는 그 선언을 실제 wire 로 검증한다.
     *
     * 기존 strip 테스트는 **최상위 `llmCalls`** 만, 그것도 `AI_MESSAGE` 에서만 봤다 —
     * 이 경로는 아무도 보지 않았다.
     */
    it('waiting_for_input 의 중첩 initialTurnDebug.llmCalls 도 외부 fanout 에 남으면 안 된다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-waiting-nested',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        {
          status: 'waiting_for_input',
          waitingNodeId: 'n-ai',
          waitingNodeType: 'ai_agent',
          interactionType: 'ai_conversation',
          // 경로 2 — `buildConversationMetaFromResumeState:97` 이
          // `turnDebug: state.turnDebugHistory` 로 **전체 히스토리**를 싣는다.
          // WS §4.4:449 가 정의한 `nodeOutput.meta.turnDebug` 정본 shape.
          nodeOutput: {
            interactionType: 'ai_conversation',
            meta: {
              turnDebug: [
                {
                  turnIndex: 0,
                  llmCalls: [{ requestPayload: { system: 'SECRET PROMPT B' } }],
                  ragSources: [],
                },
              ],
            },
          },
          // 경로 1 — ai-turn-orchestrator.service.ts:615 의 실제 shape 그대로
          initialTurnDebug: {
            llmCalls: {
              turnIndex: 0,
              llmCalls: [
                {
                  requestPayload: { system: 'SECRET PROMPT A', messages: [] },
                  responsePayload: { content: 'hi' },
                  durationMs: 12,
                },
              ],
              ragSources: [],
            },
            metadata: { model: 'claude', inputTokens: 10, outputTokens: 3 },
          },
        },
      );
      const fanout = await eventP;

      // 외부 수신자에게 raw LLM 요청/응답이 **어떤 경로로도** 도달해서는 안 된다.
      // 두 경로를 함께 본다 — 한쪽만 막으면 나머지가 남는다.
      const fanoutJson = JSON.stringify(fanout.payload);
      expect(fanoutJson).not.toContain('SECRET PROMPT A'); // top-level initialTurnDebug
      expect(fanoutJson).not.toContain('SECRET PROMPT B'); // nodeOutput.meta.turnDebug

      // **대조군** — 인증된 에디터 WS 채널은 둘 다 그대로 받아야 한다. 이게 없으면
      // "payload 를 통째로 날려서" 통과하는 구현도 GREEN 이 된다 (`10_32_27` testing W6:
      // 같은 블록의 다른 strip 테스트는 전부 이 짝을 갖는데 이것만 빠져 있었다).
      const wireJson = JSON.stringify(
        gateway.broadcastToChannel.mock.calls[0][2],
      );
      expect(wireJson).toContain('SECRET PROMPT A');
      expect(wireJson).toContain('SECRET PROMPT B');
      // 비-debug 필드는 그대로 유지돼야 한다 (대조군 — 통째로 사라진 게 아님을 확인).
      expect(fanout.payload.waitingNodeId).toBe('n-ai');
      expect(fanout.payload.interactionType).toBe('ai_conversation');
    });

    it('llmCalls 없는 이벤트는 그대로 fanout (no-op strip)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-plain',
        ExecutionEventType.AI_MESSAGE,
        { nodeId: 'n-1', message: 'hi' },
      );
      const fanout = await eventP;
      expect(fanout.payload.message).toBe('hi');
      expect(fanout.payload).not.toHaveProperty('llmCalls');
    });

    // W-1/W-4 방어심층화: emitNodeEvent fanout 도 strip 적용.
    // 현재 node 이벤트에 llmCalls 는 없으나, 미래 누출 경로를 차단하기 위해
    // emitExecutionEvent 와 동일 패턴으로 strip 을 걸어둔다.
    it('emitNodeEvent fanout 도 llmCalls 를 strip (방어심층화 — W-1/W-4)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent(
        'exec-node-strip',
        'node-1',
        NodeEventType.NODE_COMPLETED,
        {
          nodeType: 'template',
          output: { result: 'ok' },
          // 미래 node 이벤트에 llmCalls 가 포함되는 경우를 시뮬레이션
          llmCalls: [{ requestPayload: { system: 'SECRET' } }],
        },
      );
      const fanout = await eventP;
      // fanout 에 llmCalls 가 없어야 한다
      expect(fanout.payload).not.toHaveProperty('llmCalls');
      // wire envelope 에는 그대로 유지 (strip 은 fanout 전용)
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire.llmCalls).toBeDefined();
      // 다른 필드는 보존
      expect(fanout.payload.nodeId).toBe('node-1');
    });
  });

  /**
   * `llmCalls strip` 에서 **분리했다** (2026-08-27). 그 블록명 아래에 있으면 다음 사람이
   * allowlist 테스트를 거기서 찾지 않는다 (`23_16_40` testing INFO 14).
   *
   * 두 관심사는 같은 `toFanoutEnvelope` 파이프라인을 지나지만 **막는 것이 다르다** —
   * `llmCalls` strip 은 **알려진 한 필드**를 떨어뜨리고, allowlist 는 **모르는 모든 키**를
   * 떨어뜨린다(fail-closed). 뒤 두 케이스는 어느 쪽도 아닌 파이프라인 자체의 불변식이다.
   */
  describe('nodeOutput allowlist · fanout 파이프라인 불변식', () => {
    /**
     * **fanout `nodeOutput` 은 fail-closed allowlist 다** — EIA §R17.
     *
     * `stripExternalOnlyFields` 는 이름을 아는 `llmCalls` 만 뺀다(fail-open). 그래서
     * 핸들러가 새로 넣은 내부 필드는 이름이 목록에 없다는 이유로 **그대로 나갔다**.
     * REST `getStatus` 는 #1205 에서 allowlist 로 닫혔고, 이 테스트가 SSE/fanout 쪽
     * 같은 문을 고정한다.
     *
     * `_retryState` 를 고른 이유: `NodeHandlerOutput` 의 비공개 필드인데 `_resumeState`
     * 와 달리 **`NodeExecution.outputData` 에 실제로 영속된다**(`retry-turn.service.ts`).
     * 즉 가상의 필드가 아니라 현존하는 fail-open 사례다.
     */
    it('[캐너리] fanout 의 `nodeOutput` 에서 allowlist 밖 내부 필드가 제거된다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-allowlist-form',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        {
          status: 'waiting_for_input',
          waitingNodeId: 'n-form',
          waitingNodeType: 'form',
          interactionType: 'form',
          nodeOutput: {
            config: { fields: [] },
            output: { ok: true },
            _retryState: { attempts: 3, lastError: 'INTERNAL DETAIL' },
            someUnknownInternalField: 'INTERNAL DETAIL',
          },
        },
      );
      const fanout = await eventP;
      const nodeOutput = fanout.payload.nodeOutput as Record<string, unknown>;
      expect(nodeOutput).not.toHaveProperty('_retryState');
      expect(nodeOutput).not.toHaveProperty('someUnknownInternalField');
      // 대조군 — 허용 키는 남는다(통째로 날려서 통과하는 구현 배제).
      expect(nodeOutput.config).toEqual({ fields: [] });
      expect(nodeOutput.output).toEqual({ ok: true });

      // **내부 WS 는 안 바뀐다** — 이 작업의 안전 조건이다. 에디터 콘솔은 디버깅을
      // 위해 원문을 그대로 받는다(WS §4.4 strip-only 결정).
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const wireNodeOutput = wire.nodeOutput as Record<string, unknown>;
      expect(wireNodeOutput).toHaveProperty('_retryState');
      expect(wireNodeOutput).toHaveProperty('someUnknownInternalField');
    });

    /**
     * 버튼 waiting 은 `nodeOutput` 을 **한 겹 아래**(`buttonConfig.nodeOutput`) 에
     * 싣는다(`button-interaction.service.ts:421`). 두 자리를 함께 고정하지 않으면
     * 이 저장소가 반복해 겪은 *"넷 중 하나만"* 형태가 그대로 재발한다.
     */
    it('[캐너리] fanout 의 `buttonConfig.nodeOutput` 도 같은 allowlist 를 지난다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-allowlist-buttons',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        {
          status: 'waiting_for_input',
          waitingNodeId: 'n-btn',
          waitingNodeType: 'carousel',
          interactionType: 'buttons',
          buttonConfig: {
            buttons: [{ id: 'b1', label: 'Yes' }],
            nodeOutput: {
              config: { prompt: 'pick' },
              _retryState: { attempts: 1, lastError: 'INTERNAL DETAIL' },
            },
          },
        },
      );
      const fanout = await eventP;
      const bc = fanout.payload.buttonConfig as Record<string, unknown>;
      const nodeOutput = bc.nodeOutput as Record<string, unknown>;
      expect(nodeOutput).not.toHaveProperty('_retryState');
      // 형제 필드는 보존 — `buttonConfig` 재조립이 `buttons` 를 떨구면 렌더가 깨진다.
      expect(bc.buttons).toEqual([{ id: 'b1', label: 'Yes' }]);
      expect(nodeOutput.config).toEqual({ prompt: 'pick' });

      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const wireBc = wire.buttonConfig as Record<string, unknown>;
      expect(wireBc.nodeOutput).toHaveProperty('_retryState');
    });

    /**
     * **copy-on-change 는 `buttonConfig` 분기에도 있다** (`22_51_46` testing W2).
     *
     * 위 `제거할 필드가 없으면 … 동일 객체` 테스트는 **top-level 분기만** 고정한다 —
     * `buttonConfig` 쪽 `if (narrowed !== inner)` 가드를 지워도 잡는 테스트가 없었다.
     * 그 가드가 죽으면 버튼 waiting 이벤트마다 `buttonConfig` 를 통째로 재조립하고,
     * 그러면 이 파일이 성능 근거로 못박아 둔 clone-on-write 계약이 한 분기에서만
     * 조용히 깨진다.
     *
     * 뮤테이션 M5 가 이 테스트의 존재 이유다 — 그 가드만 제거하면 여기만 RED 다.
     */
    it('[캐너리] `buttonConfig.nodeOutput` 이 이미 깨끗하면 `buttonConfig` 를 재조립하지 않는다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-bc-identity',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        {
          status: 'waiting_for_input',
          waitingNodeId: 'n-btn-clean',
          waitingNodeType: 'carousel',
          buttonConfig: {
            buttons: [{ id: 'b1', label: 'Yes' }],
            // 전부 allowlist 안 — 좁힐 것이 없다.
            nodeOutput: { config: { prompt: 'pick' }, output: {} },
          },
        },
      );
      const fanout = await eventP;
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      // envelope 자체와 `buttonConfig` 서브트리 **양쪽**의 동일성 — 하나만 보면
      // 나머지 층에서 일어나는 불필요한 재구성을 놓친다(`10_32_27` testing W5 와 같은 형태).
      expect(fanout.payload).toBe(wire);
      expect(fanout.payload.buttonConfig).toBe(wire.buttonConfig);
    });

    /**
     * **chat-channel 렌더 보존** — Discord/Telegram/Slack 은 `nodeOutput` 을 flat
     * legacy shape 으로 읽는다(`extractRendered` 가 `nodeOutput.rendered`, 카드/제목
     * 렌더가 `nodeOutput.payload`·`nodeOutput.title`, 라우팅이 `nodeOutput.nodeType`).
     * allowlist 를 REST 표면 기준으로만 잡으면 이 넷이 조용히 사라져 **외부 채널의
     * 메시지가 빈 상태로 나간다** — 유출이 아니라 기능 파손이라 마스킹 테스트로는
     * 잡히지 않는다. 그래서 보존을 명시적으로 못박는다.
     */
    it.each([
      ['rendered', 'hello **world**'],
      ['payload', { items: [{ title: 'a' }] }],
      ['title', '주문 확인'],
      ['nodeType', 'ai_agent'],
    ])(
      '[캐너리] chat-channel 이 top-level 로 읽는 `%s` 는 fanout 에 남는다 (waiting)',
      async (key, value) => {
        const eventP = nextFanoutEvent(service);
        await service.emitExecutionEvent(
          `exec-chat-${key}`,
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          {
            status: 'waiting_for_input',
            waitingNodeId: 'n-chat',
            nodeOutput: { [key]: value },
          },
        );
        const fanout = await eventP;
        const nodeOutput = fanout.payload.nodeOutput as Record<string, unknown>;
        expect(nodeOutput[key]).toEqual(value);
      },
    );

    /**
     * **같은 넷을 `output` 경로에도 따로 단언한다** (`11_05_39` testing INFO 8).
     *
     * 두 경로가 같은 헬퍼를 공유하므로 *논리적으로는* 위 waiting 케이스가 보장하지만,
     * **직접 증거는 아니다** — 헬퍼가 키별로 분기하도록 바뀌거나 `output` 배선만 빠지면
     * waiting 쪽은 GREEN 인 채로 chat-channel `node.completed` 렌더가 조용히 빈다.
     * `node.completed` 는 Discord/Telegram/Slack 의 **비차단 presentation** 발송 경로라
     * (CCH-MP-06) 그 파손이 waiting 과 별개로 드러난다.
     */
    it.each([
      ['rendered', 'hello **world**'],
      ['payload', { items: [{ title: 'a' }] }],
      ['title', '주문 확인'],
      ['nodeType', 'ai_agent'],
    ])(
      '[캐너리] chat-channel 이 top-level 로 읽는 `%s` 는 fanout 에 남는다 (node.completed)',
      async (key, value) => {
        const eventP = nextFanoutEvent(service);
        await service.emitNodeEvent(
          `exec-chat-out-${key}`,
          'n-chat-out',
          NodeEventType.NODE_COMPLETED,
          { nodeType: 'template', output: { [key]: value } },
        );
        const fanout = await eventP;
        const out = (fanout.payload as Record<string, unknown>)
          .output as Record<string, unknown>;
        expect(out[key]).toEqual(value);
      },
    );

    /**
     * **`envelope.output` 도 같은 allowlist 를 지난다** — `23_29_27` cross_spec CRITICAL
     * 이 연 잔여를 2026-08-24 에 닫았다. **이 테스트는 그 전 라운드의 `[잔여]` 캐너리를
     * 뒤집은 것이다** — 그 캐너리의 JSDoc 이 *"닫히면 RED 가 되고 그 단언을 뒤집는 것이
     * 그 작업의 일부"* 라고 적어 뒀고, 이 커밋이 그 계약을 이행한다.
     *
     * `execution.node.completed`/`.failed` 는 `NodeExecution.outputData` 를 **`output`**
     * 이라는 다른 키로 최상위에 싣는다(emit **6곳**). 키 이름이 달라 `nodeOutput` 만 찾은
     * 종전 배선이 이 표면을 통째로 지나쳤다.
     *
     * ## 유예 근거가 실측에 반증됐다
     *
     * *"이종 payload 라 같은 목록을 걸면 버튼 재개 record 가 `{}` 가 된다"* 고 적었는데,
     * 그 flat record 는 `contextService.setNodeOutput` 으로 **in-memory 캐시**에만
     * 들어간다 — `outputData` 가 되는 것은 `buildResumedStructuredOutput` 이 반환하는
     * `NodeHandlerOutput` 이다. 실 DB 조회(e2e 285건 후 teardown 전, 84 object 행)에서
     * top-level 키는 `meta`·`config`·`output`·`port`·`status`·`conversationConfig` 뿐이고
     * **전부 목록 안**이었다.
     */
    it('[캐너리] `execution.node.*` 의 `envelope.output` 도 allowlist 를 지난다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent(
        'exec-node-output-closed',
        'n-done',
        NodeEventType.NODE_COMPLETED,
        {
          nodeType: 'carousel',
          status: 'completed',
          output: {
            config: {},
            output: { rendered: 'card' },
            _retryState: { attempt: 1 },
            someUnknownInternalField: 'INTERNAL DETAIL',
          },
        },
      );
      const fanout = await eventP;
      const out = (fanout.payload as Record<string, unknown>).output as Record<
        string,
        unknown
      >;
      expect(out).not.toHaveProperty('_retryState');
      expect(out).not.toHaveProperty('someUnknownInternalField');
      // 대조군 — 렌더 필드는 남는다(통째로 날려서 통과하는 구현 배제).
      expect(out.output).toEqual({ rendered: 'card' });
      expect(out.config).toEqual({});

      // **내부 WS 는 안 바뀐다** — 에디터 콘솔은 원문을 그대로 받는다.
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const wireOut = wire.output as Record<string, unknown>;
      expect(wireOut).toHaveProperty('_retryState');
      expect(wireOut).toHaveProperty('someUnknownInternalField');
    });

    it('SOP 문의의 담당자 승인 기록은 편집기에만 보내고 고객이 받는 이벤트에서는 뺀다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent(
        'exec-sop-approval',
        'n-sop',
        NodeEventType.NODE_COMPLETED,
        {
          nodeType: 'sop_agent',
          status: 'completed',
          output: {
            config: {},
            output: {
              result: {
                cases: [
                  {
                    caseId: 'case-1',
                    status: 'cancelled',
                    approval: {
                      approvalRequestId: 'ap-1',
                      status: 'rejected',
                      decidedAt: '2026-12-27T00:00:00.000Z',
                    },
                  },
                ],
              },
            },
          },
        },
      );
      const payload = (await eventP).payload;
      // AI 노드라 `config` 도 함께 빠진다 ([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)).
      expect(payload.output).toEqual({
        output: {
          result: { cases: [{ caseId: 'case-1', status: 'cancelled' }] },
        },
      });

      const wire = gateway.broadcastToChannel.mock.calls[0][2] as {
        output: { output: { result: { cases: { approval?: unknown }[] } } };
      };
      expect(wire.output.output.result.cases[0].approval).toMatchObject({
        approvalRequestId: 'ap-1',
      });
    });

    it('승인을 기다리는 카드의 allowedDecisions 는 고객이 받는 대기 이벤트에 남는다', async () => {
      const eventP = nextFanoutEvent(service);
      const conversationConfig = {
        pendingConfirmations: [
          {
            caseId: 'case-1',
            actionId: 'act-1',
            version: 3,
            allowedDecisions: ['cancel'],
          },
        ],
      };
      await service.emitExecutionEvent(
        'exec-sop-approval-waiting',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        { nodeOutput: { conversationConfig } },
      );
      expect((await eventP).payload.nodeOutput).toEqual({ conversationConfig });
    });

    /**
     * 외부로 나가는 AI 노드의 `config` ([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)).
     *
     * 노드 출력이 실리는 세 자리마다 노드 종류를 읽는 봉투 키가 다르다. 자리마다 AI 노드와 화면을 그리는 노드를
     * 함께 본다.
     */
    describe('AI 노드의 `config`', () => {
      const AI_CONFIG = { model: 'm-1', systemPrompt: '작성자 지시문' };

      /** 내부 WebSocket 으로 나간 봉투. */
      const wireOf = () =>
        gateway.broadcastToChannel.mock.calls[0][2] as Record<string, unknown>;

      it.each([
        'ai_agent',
        'text_classifier',
        'information_extractor',
        'sop_agent',
      ])('`%s` 입력 대기의 `nodeOutput` 에서 빠진다', async (type) => {
        const eventP = nextFanoutEvent(service);
        const rest = {
          interactionType: 'ai_conversation',
          conversationConfig: { messages: [], maxTurns: 7 },
          meta: { interactionType: 'ai_conversation' },
        };
        await service.emitExecutionEvent(
          `exec-ai-config-${type}`,
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          {
            waitingNodeId: 'n-ai',
            waitingNodeType: type,
            nodeOutput: { ...rest, config: AI_CONFIG },
          },
        );
        expect((await eventP).payload.nodeOutput).toEqual(rest);
        // 에디터가 받는 값은 그대로다.
        expect(wireOf().nodeOutput).toEqual({ ...rest, config: AI_CONFIG });
      });

      it('`buttonConfig.nodeOutput` 에서도 빠지고 버튼은 남는다', async () => {
        const eventP = nextFanoutEvent(service);
        const buttons = [{ id: 'b1', label: 'Yes' }];
        await service.emitExecutionEvent(
          'exec-ai-config-buttons',
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          {
            waitingNodeId: 'n-ai',
            waitingNodeType: 'ai_agent',
            buttonConfig: {
              buttons,
              nodeOutput: { config: AI_CONFIG, output: {} },
            },
          },
        );
        expect((await eventP).payload.buttonConfig).toEqual({
          buttons,
          nodeOutput: { output: {} },
        });
        expect(wireOf().buttonConfig).toEqual({
          buttons,
          nodeOutput: { config: AI_CONFIG, output: {} },
        });
      });

      it.each([NodeEventType.NODE_COMPLETED, NodeEventType.NODE_FAILED])(
        '`%s` 의 `output` 에서도 빠진다',
        async (eventType) => {
          const eventP = nextFanoutEvent(service);
          const output = { result: { message: '안녕하세요' } };
          await service.emitNodeEvent(
            `exec-ai-config-${eventType}`,
            'n-ai',
            eventType,
            {
              nodeType: 'ai_agent',
              output: { config: AI_CONFIG, output, port: 'out' },
            },
          );
          expect((await eventP).payload.output).toEqual({
            output,
            port: 'out',
          });
          expect(wireOf().output).toEqual({
            config: AI_CONFIG,
            output,
            port: 'out',
          });
        },
      );

      it('화면을 그리는 노드는 세 자리 모두 `config` 를 그대로 싣는다', async () => {
        const eventsP = collectFanoutEvents(service, 3);
        const nodeOutput = { config: { title: '주문 확인' }, output: {} };
        await service.emitExecutionEvent(
          'exec-view-config',
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          { waitingNodeType: 'form', nodeOutput },
        );
        await service.emitExecutionEvent(
          'exec-view-config',
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          {
            waitingNodeType: 'carousel',
            buttonConfig: { buttons: [], nodeOutput },
          },
        );
        await service.emitNodeEvent(
          'exec-view-config',
          'n-table',
          NodeEventType.NODE_COMPLETED,
          { nodeType: 'table', output: nodeOutput },
        );
        const [form, buttons, table] = await eventsP;
        expect(form.payload.nodeOutput).toEqual(nodeOutput);
        expect(buttons.payload.buttonConfig).toEqual({
          buttons: [],
          nodeOutput,
        });
        expect(table.payload.output).toEqual(nodeOutput);
      });

      it('노드 종류가 없는 봉투에서는 뺀다 (fail-closed)', async () => {
        const eventP = nextFanoutEvent(service);
        await service.emitExecutionEvent(
          'exec-no-type',
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          { nodeOutput: { config: AI_CONFIG, output: {} } },
        );
        expect((await eventP).payload.nodeOutput).toEqual({ output: {} });
      });

      it('AI 답변에 실린 표시물의 `config` 는 남는다', async () => {
        const eventP = nextFanoutEvent(service);
        const presentations = [
          { type: 'table', config: { columns: ['a'] }, output: { rows: [] } },
        ];
        await service.emitExecutionEvent(
          'exec-ai-presentations',
          ExecutionEventType.AI_MESSAGE,
          { nodeId: 'n-ai', message: '표입니다', presentations },
        );
        expect((await eventP).payload.presentations).toEqual(presentations);
      });
    });

    /**
     * **`.failed` 도 같은 문을 지난다** (`11_34_04` testing INFO 2).
     *
     * 위 캐너리들이 전부 `NODE_COMPLETED` 라 `.failed` 변형은 **직접 증거가 없었다**.
     * 단일 chokepoint 라 이벤트 타입 분기가 없으니 *논리적으로는* 보장되지만, 그건
     * 이 PR 이 INFO 8 에서 이미 거부한 논법이다 — 게다가 WS §4.1 표에
     * **"`.failed` 의 `output` 도 같은 allowlist 를 지난다"** 를 이번에 내가 써 넣었다.
     * **문서한 보장이 구현보다 넓지 않도록** 그 방향을 직접 못박는다.
     *
     * `finalizeErrorPortNode` 는 `error` 와 `output`(= `outputData`)을 **함께** 싣는다 —
     * 그래서 `error` 는 그대로 남고 `output` 안의 목록 밖 키만 떨어지는지도 같이 본다.
     */
    it('[캐너리] `execution.node.failed` 의 `envelope.output` 도 allowlist 를 지난다', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent(
        'exec-node-failed-allowlist',
        'n-failed',
        NodeEventType.NODE_FAILED,
        {
          nodeType: 'http',
          status: 'failed',
          error: { code: 'UPSTREAM_ERROR', message: 'boom' },
          output: {
            config: {},
            output: { error: { code: 'UPSTREAM_ERROR' } },
            _retryState: { attempt: 3 },
          },
        },
      );
      const fanout = await eventP;
      const payload = fanout.payload as Record<string, unknown>;
      const out = payload.output as Record<string, unknown>;
      expect(out).not.toHaveProperty('_retryState');
      // 형제 필드 `error` 는 allowlist 대상이 아니다 — envelope 최상위에 그대로 남는다.
      expect(payload.error).toEqual({
        code: 'UPSTREAM_ERROR',
        message: 'boom',
      });
      // 도메인 값은 한 겹 아래(`output.output`) — WS §4.1 이 이번에 정정한 그 층이다.
      expect(out.output).toEqual({ error: { code: 'UPSTREAM_ERROR' } });
    });

    /**
     * **flat view 가 오면 목록 밖 키가 떨어지는 것을 고정한다.**
     *
     * flat view 는 `execution-context.service.ts` 주석이 *"already-flattened …
     * 의도적으로 bare (예: `{parameters: {}}`)"* 라 부르는 평면 캐시 값이다. 예전에는
     * `ai-turn-orchestrator.service.ts` 의 AI 턴 종료 폴백이 구조화 캐시가 비었을 때 이
     * 값을 그대로 `outputData` 에 썼다. 이제 그 폴백은 `storedOutputAsStructured` 로
     * 노드 출력 형태(`config` · `output`)로 바꿔 쓴다(NERV Task CLE-T-JJD7ZX).
     *
     * 이 테스트는 그 폴백이 아니라 egress 쪽 방어를 고정하므로 남긴다. 어떤 경로로든
     * 그런 shape 이 오면 목록 밖 키는 떨어진다. 이것이 fail-closed 의 정의다.
     */
    it('[잔여 고정] flat 폴백 shape 이 오면 목록 밖 키는 떨어진다 (fail-closed 의 정의)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent(
        'exec-node-output-flat',
        'n-flat',
        NodeEventType.NODE_COMPLETED,
        {
          nodeType: 'template',
          // `nodeOutputCache` 의 bare flat view 예시.
          output: { parameters: {}, rendered: 'body', items: [1, 2] },
        },
      );
      const fanout = await eventP;
      const out = (fanout.payload as Record<string, unknown>).output as Record<
        string,
        unknown
      >;
      // 목록 안 — chat-channel 렌더러가 top-level 로 읽는 키다.
      expect(out.rendered).toBe('body');
      // 목록 밖 — 떨어진다.
      expect(out).not.toHaveProperty('parameters');
      expect(out).not.toHaveProperty('items');
    });

    /**
     * 재귀 strip 의 비용 근거를 단언한다 — 제거할 게 없으면 **새 객체를 만들지 않고
     * 입력을 그대로** 돌려준다(clone-on-write). 이게 깨지면 모든 실행 이벤트가
     * payload 전체를 복제하게 되므로, 성능 주장이 주석에만 있으면 안 된다.
     */
    it('제거할 필드가 없으면 fanout payload 가 wire envelope 과 동일 객체다 (할당 없음)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent(
        'exec-identity',
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        {
          status: 'waiting_for_input',
          waitingNodeId: 'n-1',
          nodeOutput: {
            meta: { turnDebug: [{ turnIndex: 0, ragSources: [] }] },
          },
        },
      );
      const fanout = await eventP;
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      // envelope **자체**의 동일성 — 종전엔 자식(`nodeOutput`) 하나만 봐서 최상위에서
      // 불필요한 재구성이 일어나는 회귀를 못 잡았다 (`10_32_27` testing W5).
      expect(fanout.payload).toBe(wire);
      // 중첩까지 복제되지 않았는지도 함께.
      expect(fanout.payload.nodeOutput).toBe(wire.nodeOutput);
    });

    /**
     * **strip 구현이 `__proto__` 를 만나도 안전해야 한다** (`10_32_27` security W1).
     *
     * 초판은 `out[k] = v` bracket 대입이라, `JSON.parse` 로 만들어진 own `__proto__`
     * 키를 만나면 (a) 그 키를 own property 로 남기지 않아 **값이 조용히 사라지고**
     * (b) 반환 객체의 프로토타입을 갈아쳐, 값이 `null` 이면 `hasOwnProperty` 조차 없는
     * 객체가 되어 하류에서 `TypeError` 로 죽을 수 있었다(CWE-1321).
     *
     * **fixture 가 위험 지점을 통과해야 한다.** 첫 판에는 `__proto__` 값 안에 strip 대상이
     * 없어서 `if (s !== v)` 대입 분기에 아예 들어가지 않았고, 뮤테이션(대입을 bracket 으로
     * 되돌림)에서 **테스트가 살아남았다** — 판별력 0이었다. `__proto__` 의 **값 안에**
     * `llmCalls` 를 넣어야 자식이 바뀌고, 그래야 `__proto__` 키로 대입이 일어난다.
     */
    it('payload 에 __proto__ 키가 있어도 값 손실·프로토타입 오염이 없다', async () => {
      const eventP = nextFanoutEvent(service);
      const hostile = JSON.parse(
        // `__proto__` 의 값이 strip 으로 **바뀌어야** 대입 분기를 탄다.
        '{"__proto__":{"polluted":true,"llmCalls":[{"requestPayload":{}}]},"keep":"ok"}',
      ) as Record<string, unknown>;
      await service.emitExecutionEvent(
        'exec-proto',
        ExecutionEventType.AI_MESSAGE,
        { nested: hostile },
      );
      const fanout = await eventP;
      const nested = (fanout.payload as Record<string, unknown>)
        .nested as Record<string, unknown>;

      // 비-strip 값은 살아 있다.
      expect(nested.keep).toBe('ok');
      // `__proto__` 는 own property 로 보존돼야 한다 — 사라지면 payload 손실이다.
      expect(Object.prototype.hasOwnProperty.call(nested, '__proto__')).toBe(
        true,
      );
      // 그 안의 strip 은 됐고, 나머지는 남았다.
      const inner = Object.getOwnPropertyDescriptor(nested, '__proto__')
        ?.value as Record<string, unknown>;
      expect(inner).not.toHaveProperty('llmCalls');
      expect(inner.polluted).toBe(true);
      // 프로토타입이 갈리지 않았다 — 표준 메서드가 그대로 있어야 한다.
      expect(Object.getPrototypeOf(nested)).toBe(Object.prototype);
      expect(typeof nested.hasOwnProperty).toBe('function');
      // 전역 오염도 없다.
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    /**
     * **깊이 경계 전수 — 리뷰어 결론이 갈렸던 자리다** (`11_02_16` CRITICAL 1).
     *
     * **종전에는** `stripDeep` 이 `depth >= MAX_SANITIZE_DEPTH` 에서 멈추고 형제
     * `sanitizePayloadForWs` 는 `depth > MAX_SANITIZE_DEPTH` 에서 `'[REDACTED_DEPTH]'`
     * 로 치환해 **경계 연산자가 어긋나 있었다**. testing reviewer 는 그 어긋남으로 depth 10
     * 에서 누출이 재현된다 했고, security/side_effect/requirement 셋은 "값은 이미 redact 돼
     * 필드명만 남는다" 고 반대 결론을 냈다.
     *
     * 아래 sweep 이 **누출 없음**을 확정했고, 같은 커밋에서 연산자를 형제와 같은 `>` 로
     * 통일했다 — 지금 두 함수의 경계는 동일하다. 이 문단은 그 이력의 기록이다.
     *
     * **논증 대신 실제 파이프라인으로 훑었고, 결론은 "누출 없음" 이다** — 필드명이 남는
     * 경우는 있어도 raw 내용은 어느 깊이에서도 나가지 않는다. testing 쪽 CRITICAL 은
     * 파이프라인이 아니라 두 함수 로직을 **복제한 스크립트**의 산물이었다.
     *
     * **각 케이스의 판별력을 실측해 둔다** (strip 을 no-op 으로 만든 뮤턴트에서 관측):
     *
     * | depth | strip 없이도 통과? | 무엇을 지키나 |
     * |---|---|---|
     * | `0` · `MAX-5` · `MAX-3` | **아니오 (RED)** | `stripDeep` 이 실제로 지운다 |
     * | `MAX-2` 이상 | 예 | 마커가 `MAX_SANITIZE_DEPTH` 밖이라 `sanitizePayloadForWs` 가 먼저 `[REDACTED_DEPTH]` 로 치환 |
     *
     * 전환점은 **`MAX-3` ↔ `MAX-2` 사이**다(둘 다 표본에 있다). 마커가 `llmCalls` 배열 안
     * 두 단계 더 들어가 있어, 노드 깊이 `MAX-2` 부터 마커 자체가 상한 밖으로 나간다.
     *
     * 즉 깊은 쪽은 **누출 테스트로서는 판별력이 없다**. 그래도 남겨 두는 이유는 그것이
     * 이 설계의 방어 구조 자체이기 때문이다 — 깊은 곳은 strip 이 아니라 sanitize 의 상한이
     * 막는다. 나중에 그 상한이 사라지면 여기가 RED 로 알려준다.
     *
     * **깊이는 상수 상대값으로 쓴다.** 리터럴로 박으면 `MAX_SANITIZE_DEPTH` 가 바뀌었을 때
     * 테스트는 계속 통과하면서 **경계 판별력만 조용히 잃는다**. 같은 파일 `:203` 의 자매
     * 경계 테스트가 이미 그 관례를 명시해 뒀는데 초판이 어겼다 (`12_06_20` maintainability W2).
     * 판별력 전환점(`MAX-3`)도 표본에 포함한다.
     */
    it.each([
      0,
      MAX_SANITIZE_DEPTH - 5,
      MAX_SANITIZE_DEPTH - 3,
      MAX_SANITIZE_DEPTH - 2,
      MAX_SANITIZE_DEPTH - 1,
      MAX_SANITIZE_DEPTH,
      MAX_SANITIZE_DEPTH + 1,
      MAX_SANITIZE_DEPTH + 2,
    ])(
      'depth %i 의 llmCalls raw 내용이 외부 fanout 에 남지 않는다',
      async (depth) => {
        const marker = `SECRET AT DEPTH ${depth}`;
        // depth 만큼 중첩한 뒤 그 자리에 llmCalls 를 놓는다.
        let node: Record<string, unknown> = {
          llmCalls: [{ requestPayload: { system: marker } }],
        };
        for (let i = 0; i < depth; i++) node = { nest: node };

        const eventP = nextFanoutEvent(service);
        await service.emitExecutionEvent(
          `exec-depth-${depth}`,
          ExecutionEventType.AI_MESSAGE,
          node,
        );
        const fanout = await eventP;

        expect(JSON.stringify(fanout.payload)).not.toContain(marker);
      },
    );

    // 대화 기록의 시스템 메시지도 같은 경계를 지난다([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)).
    it.each([
      0,
      MAX_SANITIZE_DEPTH - 5,
      MAX_SANITIZE_DEPTH - 4,
      MAX_SANITIZE_DEPTH - 3,
      MAX_SANITIZE_DEPTH - 2,
      MAX_SANITIZE_DEPTH - 1,
      MAX_SANITIZE_DEPTH,
      MAX_SANITIZE_DEPTH + 1,
    ])(
      'depth %i 의 시스템 메시지가 외부 fanout 에 남지 않는다',
      async (depth) => {
        const marker = `시스템 지시문 ${depth}`;
        let node: Record<string, unknown> = {
          result: { messages: [{ role: 'system', content: marker }] },
        };
        for (let i = 0; i < depth; i++) node = { nest: node };

        const eventP = nextFanoutEvent(service);
        await service.emitExecutionEvent(
          `exec-system-depth-${depth}`,
          ExecutionEventType.AI_MESSAGE,
          node,
        );
        const fanout = await eventP;

        expect(JSON.stringify(fanout.payload)).not.toContain(marker);
      },
    );
  });

  describe('emitNotificationEvent', () => {
    it('`notifications:<userId>` 채널에 notification.new 를 spec §4.5 shape 으로 emit', () => {
      service.emitNotificationEvent('user-42', {
        id: 'notif-1',
        type: 'execution_failed',
        title: 'Workflow failed',
        message: 'run xyz failed',
        resourceType: 'execution',
        resourceId: 'exec-9',
      });

      expect(gateway.broadcastToChannel).toHaveBeenCalledTimes(1);
      const [channel, event, payload] =
        gateway.broadcastToChannel.mock.calls[0];
      expect(channel).toBe('notifications:user-42');
      expect(event).toBe('notification.new');
      // WS spec §4.5 정확 shape — timestamp/seq 등 확장 필드 없음.
      expect(payload).toEqual({
        id: 'notif-1',
        type: 'execution_failed',
        title: 'Workflow failed',
        message: 'run xyz failed',
        resourceType: 'execution',
        resourceId: 'exec-9',
      });
    });

    it('고객 요청 승인 알림에는 approvalRequestId 를 함께 싣는다', () => {
      service.emitNotificationEvent('user-42', {
        id: 'notif-3',
        type: 'sop_approval_requested',
        title: 't',
        message: 'm',
        resourceType: 'procedure_book',
        resourceId: 'book-1',
        approvalRequestId: 'req-1',
      });

      expect(gateway.broadcastToChannel.mock.calls[0][2]).toEqual({
        id: 'notif-3',
        type: 'sop_approval_requested',
        title: 't',
        message: 'm',
        resourceType: 'procedure_book',
        resourceId: 'book-1',
        approvalRequestId: 'req-1',
      });
    });

    it('초대 알림에는 문구 코드와 끼울 값을 함께 싣는다', () => {
      const notification = {
        id: 'notif-4',
        type: 'team_invite',
        title: 't',
        message: 'm',
        resourceType: 'workspace_invitation',
        resourceId: 'inv-1',
        messageCode: 'team-invite:without-inviter',
        messageParams: { workspaceName: 'Acme' },
      };
      service.emitNotificationEvent('user-42', notification);

      expect(gateway.broadcastToChannel.mock.calls[0][2]).toEqual(notification);
    });

    it('resource attribution 누락 시 payload resource* 를 null 로 정규화', () => {
      service.emitNotificationEvent('user-1', {
        id: 'notif-2',
        type: 'team_invite',
        title: 'Invited',
        message: 'welcome',
      });

      const payload = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(payload.resourceType).toBeNull();
      expect(payload.resourceId).toBeNull();
    });

    it('userId 가 비면 no-op (채널 식별 불가)', () => {
      service.emitNotificationEvent('', {
        id: 'notif-3',
        type: 'x',
        title: 't',
        message: 'm',
      });
      expect(gateway.broadcastToChannel).not.toHaveBeenCalled();
    });

    it('broadcast 예외를 삼켜 적재 경로를 깨지 않는다 (best-effort)', () => {
      gateway.broadcastToChannel.mockImplementation(() => {
        throw new Error('socket server not ready');
      });
      expect(() =>
        service.emitNotificationEvent('user-1', {
          id: 'notif-4',
          type: 'x',
          title: 't',
          message: 'm',
        }),
      ).not.toThrow();
    });
  });

  /**
   * **자유 텍스트 값 안의 자격증명 마스킹** (EIA §R17 / 결정 2026-08-16).
   *
   * ## 표면마다 따로 단언하는 이유
   *
   * 두 emit(`emitExecutionEvent`·`emitNodeEvent`)이 한 헬퍼를 부르므로 한 번만
   * 검증하면 된다고 생각하기 쉽다. 그러면 **한쪽에서 호출을 지워도 스위트가 초록**이다 —
   * 이 저장소가 *"자매 넷 중 하나만"* 으로 반복해 겪은 형태다. 두 emit × (wire·fanout)
   * 네 조합을 각각 겨눈다.
   *
   * 무수정 프로브가 실증한 누출: `error`(Bearer 토큰) · `input`(자격증명 포함 URI) ·
   * `output`(스택 프래그먼트). 키 이름은 전부 credential 패턴이 **아니라서**
   * `sanitizePayloadForWs` 가 못 잡는다.
   */
  describe('값-패턴 마스킹 — emit 두 경로 × wire·fanout', () => {
    const LEAKY_ERROR =
      'Upstream rejected: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.LEAKED';
    const LEAKY_INPUT = { note: 'db=postgres://user:pw@db.internal:5432/prod' };

    it('① emitNodeEvent — fanout 은 error 값 안의 토큰을 마스킹', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent('e1', 'n1', NodeEventType.NODE_FAILED, {
        error: LEAKY_ERROR,
        input: LEAKY_INPUT,
      });
      const fanout = await eventP;
      expect(fanout.payload.error).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(fanout.payload.error).toContain('***');
      // 자격증명 포함 URI 는 scheme 보존 마스킹 → 호스트는 남고 자격증명만 사라진다
      expect(JSON.stringify(fanout.payload.input)).not.toContain('user:pw');
    });

    it('② emitNodeEvent — wire 도 마스킹 (R17 boundary parity: 수신 인구가 REST 와 동일)', async () => {
      await service.emitNodeEvent('e2', 'n1', NodeEventType.NODE_FAILED, {
        error: LEAKY_ERROR,
      });
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire.error).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(wire.error).toContain('***');
    });

    it('③ emitExecutionEvent — fanout 마스킹 (비-종결 이벤트에는 이 층이 없었다)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent('e3', ExecutionEventType.AI_MESSAGE, {
        message: LEAKY_ERROR,
      });
      const fanout = await eventP;
      expect(fanout.payload.message).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      // 양성 단언 — 없으면 "필드 소실/undefined" 회귀도 GREEN 이다 (`23_50_03` testing W3).
      expect(fanout.payload.message).toContain('***');
    });

    it('④ emitExecutionEvent — wire 도 마스킹', async () => {
      await service.emitExecutionEvent('e4', ExecutionEventType.AI_MESSAGE, {
        message: LEAKY_ERROR,
      });
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire.message).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(wire.message).toContain('***');
    });

    it('llmCalls 는 wire 에서 원문 유지 — 에디터 디버깅 탈출구 (strip-only 결정 보존)', async () => {
      // 이 예외가 없으면 WS §Rationale 이 "에디터 디버깅 가치를 훼손한다"며 기각한
      // 값-레벨 마스킹 상태가 된다. fanout 에서는 어차피 통째로 strip 된다.
      const eventP = nextFanoutEvent(service);
      await service.emitExecutionEvent('e5', ExecutionEventType.AI_MESSAGE, {
        message: 'ok',
        llmCalls: [{ requestPayload: { system: LEAKY_ERROR } }],
      });
      const fanout = await eventP;
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      const calls = wire.llmCalls as Array<{
        requestPayload: { system: string };
      }>;
      expect(calls[0].requestPayload.system).toBe(LEAKY_ERROR);
      // 외부에는 필드 자체가 안 나간다
      expect(fanout.payload).not.toHaveProperty('llmCalls');
    });

    it('앞선 키-마스킹의 `[REDACTED]` 마커를 `***` 로 덮지 않는다 (계약 캐너리)', async () => {
      // sanitizePayloadForWs 가 credential 키를 `[REDACTED]` 로 먼저 마스킹한다.
      // 값-마스커가 그 위를 덮으면 같은 값이 표면마다 다르게 보인다.
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent('e6', 'n1', NodeEventType.NODE_FAILED, {
        apiKey: 'sk-live-CONTROL',
      });
      const fanout = await eventP;
      const wire = gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(wire.apiKey).toBe('[REDACTED]');
      expect(fanout.payload.apiKey).toBe('[REDACTED]');
    });

    it('평범한 에러 메시지는 손상되지 않는다 (마스킹이 과하지 않음)', async () => {
      const eventP = nextFanoutEvent(service);
      await service.emitNodeEvent('e7', 'n1', NodeEventType.NODE_FAILED, {
        error: 'Node timed out after 30s',
      });
      const fanout = await eventP;
      expect(fanout.payload.error).toBe('Node timed out after 30s');
    });

    // 실행 REST 의 `nodeExecutions[].error` 와 받는 사람이 같아 같은 마스커를 건다 (EGRESS 규칙 2).
    describe('노드 이벤트 `error` 의 DB 연결 문자열 (CLE-T-8EVR3H)', () => {
      const BARE_URI = 'postgres://db.internal:5432/prod';

      /** 내부 WebSocket 으로 나간 봉투. */
      const wireOf = () =>
        gateway.broadcastToChannel.mock.calls[0][2] as Record<string, unknown>;

      it.each([
        NodeEventType.NODE_FAILED,
        NodeEventType.NODE_COMPLETED,
        NodeEventType.NODE_SKIPPED,
      ])(
        '%s — wire · fanout 모두 자격 증명 없는 연결 문자열을 가린다',
        async (eventType) => {
          const eventP = nextFanoutEvent(service);
          await service.emitNodeEvent('e8', 'n1', eventType, {
            error: `connect failed: ${BARE_URI} refused`,
          });
          const fanout = await eventP;
          expect(wireOf().error).toBe('connect failed: *** refused');
          expect(fanout.payload.error).toBe('connect failed: *** refused');
        },
      );

      it('취소 이벤트의 객체형 `error` 는 `message` 만 가리고 `code` 는 남긴다', async () => {
        const eventP = nextFanoutEvent(service);
        await service.emitNodeEvent('e12', 'n1', NodeEventType.NODE_CANCELLED, {
          error: {
            code: 'EXECUTION_CANCELLED',
            message: `cancelled while calling ${BARE_URI}`,
          },
        });
        const masked = {
          code: 'EXECUTION_CANCELLED',
          message: 'cancelled while calling ***',
        };
        expect((await eventP).payload.error).toEqual(masked);
        expect(wireOf().error).toEqual(masked);
      });

      it('실행 REST 응답의 `error.message` 와 같은 값이 된다', async () => {
        const message = `Bearer abc.def at ${BARE_URI} via redis://cache:6379/0`;
        await service.emitNodeEvent('e9', 'n1', NodeEventType.NODE_FAILED, {
          error: message,
        });
        expect(wireOf().error).toBe(
          redactStoredErrorForResponse({ message })?.message,
        );
        expect(wireOf().error).not.toContain('db.internal');
        expect(wireOf().error).not.toContain('cache:6379');
      });

      it('`error` 밖의 필드는 공용 기준 그대로라 연결 문자열이 남는다', async () => {
        const payload = {
          nodeType: 'code',
          error: 'boom',
          input: { url: BARE_URI },
          output: { config: { url: BARE_URI }, output: { error: BARE_URI } },
        };
        await service.emitNodeEvent(
          'e10',
          'n1',
          NodeEventType.NODE_FAILED,
          payload,
        );
        expect(wireOf().input).toEqual(payload.input);
        expect(wireOf().output).toEqual(payload.output);
      });

      it('`error` 가 없는 이벤트에 키를 만들지 않는다', async () => {
        await service.emitNodeEvent('e11', 'n1', NodeEventType.NODE_STARTED, {
          nodeType: 'code',
        });
        expect(wireOf()).not.toHaveProperty('error');
      });
    });
  });

  /**
   * `kb:<documentId>` · `background:run:<id>` 채널도 `execution:` wire 와 같은 값 마스킹을
   * 지난다 (CLE-T-7ZYES5, EGRESS §3.11).
   *
   * 두 채널의 구독 인가는 워크스페이스 소유만 보고 역할을 보지 않는다. 그래서 뷰어도 이 wire
   * 봉투를 그대로 받는다. 역할을 보지 않는다는 사실은 각 authorizer spec 의 「역할을 보지
   * 않는다」 테스트가 고정한다. 이 describe 는 그 수신자에게 가는 값을 고정한다.
   *
   * 지금 발행처는 값을 미리 정제한다(kb `error` 는 고정 문구, background `errorMessage` 는
   * `sanitizeErrorMessage`). 여기서는 발행처가 정제를 잊은 경우를 겨눈다. 그래서 입력에
   * 자격 증명 모양을 직접 넣는다.
   */
  describe('kb · background 채널 값 마스킹 — 뷰어도 받는 wire', () => {
    const LEAKY_ERROR =
      'Upstream rejected: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.LEAKED';
    const TOKEN_FRAGMENT = 'eyJhbGciOiJIUzI1NiJ9';
    const LEAKY_URI = 'db=postgres://user:pw@db.internal:5432/prod';

    function onlyWire(): Record<string, unknown> {
      expect(gateway.broadcastToChannel).toHaveBeenCalledTimes(1);
      return gateway.broadcastToChannel.mock.calls[0][2] as Record<
        string,
        unknown
      >;
    }

    it('emitKbEvent — error 값 안의 토큰을 가린다', () => {
      service.emitKbEvent('doc-1', 'document:embedding_failed', {
        error: LEAKY_ERROR,
      });
      const wire = onlyWire();
      expect(wire.error).not.toContain(TOKEN_FRAGMENT);
      // 양성 단언. 없으면 필드가 사라지는 회귀도 통과한다.
      expect(wire.error).toContain('***');
    });

    it('emitKbEvent — 중첩 값 안의 자격 증명 URI 도 가린다', () => {
      service.emitKbEvent('doc-1', 'document:graph_failed', {
        detail: { source: LEAKY_URI },
      });
      const wire = onlyWire();
      const detail = JSON.stringify(wire.detail);
      expect(detail).not.toContain('user:pw');
      expect(detail).toContain('db.internal');
    });

    it('emitBackgroundRunEvent — errorMessage 값 안의 토큰을 가린다', () => {
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { status: 'failed', errorMessage: LEAKY_ERROR },
      );
      const wire = onlyWire();
      expect(wire.errorMessage).not.toContain(TOKEN_FRAGMENT);
      expect(wire.errorMessage).toContain('***');
    });

    it('emitBackgroundRunEvent — 중첩 값 안의 자격 증명 URI 도 가린다', () => {
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { status: 'failed', detail: { source: LEAKY_URI } },
      );
      const wire = onlyWire();
      const detail = JSON.stringify(wire.detail);
      expect(detail).not.toContain('user:pw');
      expect(detail).toContain('db.internal');
    });

    it('키 이름 마스킹의 `[REDACTED]` 마커를 `***` 로 덮지 않는다 (두 채널, 규칙 5)', () => {
      service.emitKbEvent('doc-1', 'document:embedding_failed', {
        apiKey: 'sk-live-CONTROL',
      });
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        { apiKey: 'sk-live-CONTROL' },
      );
      const [kbWire, bgWire] = gateway.broadcastToChannel.mock.calls.map(
        (c) => c[2] as Record<string, unknown>,
      );
      expect(kbWire.apiKey).toBe('[REDACTED]');
      expect(bgWire.apiKey).toBe('[REDACTED]');
    });

    it('식별자 · 시각 · 평범한 문구는 그대로다 (마스킹이 과하지 않다)', () => {
      service.emitKbEvent('doc-1', 'document:embedding_failed', {
        error: 'Embedding failed',
        chunkCount: 12,
      });
      service.emitBackgroundRunEvent(
        'bg-run-1',
        BackgroundRunEventType.BACKGROUND_RUN_COMPLETED,
        {
          executionId: 'exec-1',
          status: 'failed',
          errorMessage: 'Node timed out after 30s',
          durationMs: 1200,
        },
      );
      const [kbWire, bgWire] = gateway.broadcastToChannel.mock.calls.map(
        (c) => c[2] as Record<string, unknown>,
      );
      expect(kbWire).toMatchObject({
        documentId: 'doc-1',
        error: 'Embedding failed',
        chunkCount: 12,
      });
      expect(typeof kbWire.timestamp).toBe('string');
      expect(bgWire).toMatchObject({
        backgroundRunId: 'bg-run-1',
        executionId: 'exec-1',
        status: 'failed',
        errorMessage: 'Node timed out after 30s',
        durationMs: 1200,
      });
      expect(typeof bgWire.timestamp).toBe('string');
    });
  });

  /**
   * 하위호환 re-export facade — `websocket-events.types.ts` 의 값을
   * `websocket.service` 를 통해서도 꺼낼 수 있어야 한다.
   *
   * **이 spec 이 그 facade 의 유일한 소비자다** — `websocket-events.types.spec.ts` 가
   * "`websocket.service` 로의 eager 값 간선" 을 금지하면서 이 파일만 예외로 두는데, 그
   * 예외의 근거가 "여기가 facade 를 실제로 검증한다" 이기 때문이다.
   *
   * **`InAppNotificationEventType` 만 그 검증에서 빠져 있었다** (`23_30_12` testing INFO 2).
   * 나머지 셋은 이 파일이 **실제로 써서** 덮인다(재수출이 끊기면 컴파일이 깨진다) —
   * 그런데 이 값은 쓰는 자리가 없어 import 조차 없었고, 재수출 줄이 오탈자로 사라져도
   * 아무것도 RED 를 내지 않았다. 쓰이지 않는 값은 **명시 단언으로만** 덮인다.
   */
  /**
   * `execution.sop_trace` 는 내부 WebSocket 전용이다(CLE-API-WS-EVENTS 「`execution.sop_trace` 에는 seq 를 배정하지
   * 않는다」, CLE-SOP-EVAL-TRACE 「실시간 전달」). 순번 카운터를 올리면 SSE 재전송 버퍼의 순번에 구멍이 생겨
   * `execution.replay_unavailable` 거짓 양성이 나고, fanout 에 넣으면 웹채팅 SSE 로 절차 판단이 나간다.
   */
  describe('emitSopTraceEvent — 내부 전용 추적 묶음', () => {
    const TRACE: SopTracePayload = {
      nodeId: 'node-sop',
      nodeExecutionId: 'ne-sop',
      sessionId: 'session-1',
      events: [
        {
          id: 1042,
          type: 'acquire',
          turnIndex: 3,
          caseId: 'c1',
          bookId: 'book-1',
          bookVersion: 4,
          at: '2026-12-03T09:00:01.250Z',
          data: { field: 'orderNo', ok: true, source: 'user', value: 'A1002' },
        },
      ],
    };

    it('execution:<id> 채널에 executionId · 페이로드 · timestamp 봉투로 보내고 seq 를 싣지 않는다', () => {
      service.emitSopTraceEvent('exec-1', TRACE);

      expect(gateway.broadcastToChannel).toHaveBeenCalledTimes(1);
      const [channel, eventType, wire] =
        gateway.broadcastToChannel.mock.calls[0];
      expect(channel).toBe('execution:exec-1');
      expect(eventType).toBe('execution.sop_trace');
      expect(wire).toEqual({
        executionId: 'exec-1',
        ...TRACE,
        timestamp: expect.any(String),
      });
      expect(wire).not.toHaveProperty('seq');
    });

    it('실행 이벤트 순번 카운터를 올리지 않는다', async () => {
      const allocator = makeFakeAllocator();
      service = new WebsocketService(
        gateway as never,
        allocator as never,
        builtinNodeComponents as never,
      );

      service.emitSopTraceEvent('exec-1', TRACE);
      await service.emitExecutionEvent(
        'exec-1',
        ExecutionEventType.AI_MESSAGE,
        { message: 'hi' },
      );

      expect(allocator.next).toHaveBeenCalledTimes(1);
      const next = gateway.broadcastToChannel.mock.calls[1][2] as {
        seq: number;
      };
      expect(next.seq).toBe(1);
    });

    it('외부 fanout(SSE · EIA 알림 · 채팅 채널)으로 보내지 않는다', async () => {
      const received: ExecutionChannelEvent[] = [];
      const sub = service.executionEvents$.subscribe((e) => received.push(e));

      service.emitSopTraceEvent('exec-1', TRACE);
      await service.emitExecutionEvent(
        'exec-1',
        ExecutionEventType.AI_MESSAGE,
        { message: 'hi' },
      );
      sub.unsubscribe();

      // 대조: 같은 구독이 일반 실행 이벤트는 받는다. 구독이 죽어 있어도 통과하는 테스트가 되지 않게 한다.
      expect(received.map((e) => e.eventType)).toEqual([
        ExecutionEventType.AI_MESSAGE,
      ]);
    });

    it('이벤트 data 값 안의 자격 증명을 가린다', () => {
      service.emitSopTraceEvent('exec-1', {
        ...TRACE,
        events: [
          {
            ...TRACE.events[0],
            type: 'tool_call',
            data: {
              args: {
                memo: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.LEAKED',
                apiKey: 'sk-live-should-not-leak',
              },
            },
          },
        ],
      });

      const wire = gateway.broadcastToChannel.mock.calls[0][2] as {
        events: Array<{ data: { args: Record<string, string> } }>;
      };
      const args = wire.events[0].data.args;
      expect(args.memo).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(args.memo).toContain('***');
      expect(args.apiKey).not.toContain('sk-live-should-not-leak');
    });

    it('저장 전에 가린 data 는 발행에서 다시 드러나지 않고 값 패턴 표시는 그대로다', () => {
      // 저장 행의 data 는 `sanitizeSopTraceData` 가 이미 가렸다(CLE-T-684HF0). 발행은 `execution:` wire 와 같은 관문을
      // 다시 건다(CLE-API-EGRESS-SURFACE §3.12).
      const stored = sanitizeSopTraceData({
        args: {
          memo: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.LEAKED',
          password: 'hunter2',
          url: 'postgres://user:pw@db.internal:5432/prod',
        },
      });
      // 대조: 저장 전 가림이 실제로 무언가를 가렸다.
      expect(JSON.stringify(stored)).not.toContain('hunter2');
      expect(JSON.stringify(stored)).not.toContain('eyJhbGciOiJIUzI1NiJ9');

      service.emitSopTraceEvent('exec-1', {
        ...TRACE,
        events: [{ ...TRACE.events[0], type: 'tool_call', data: stored }],
      });

      const wire = gateway.broadcastToChannel.mock.calls[0][2] as {
        events: Array<{ data: { args: Record<string, string> } }>;
      };
      const args = wire.events[0].data.args;
      const storedArgs = (stored as { args: Record<string, string> }).args;
      // 값 패턴으로 가린 표시는 다시 바뀌지 않는다.
      expect(args.memo).toBe(storedArgs.memo);
      expect(args.url).toBe(storedArgs.url);
      // 자격 증명 키는 WS 키 이름 마스킹이 `[REDACTED]` 로 바꾼다. 다른 `execution:` 이벤트와 같은 표시이고 값은 어느 쪽에도 없다.
      expect(storedArgs.password).toBe('***');
      expect(args.password).toBe('[REDACTED]');
    });
  });

  describe('re-export facade', () => {
    it('`InAppNotificationEventType` 을 facade 로 꺼낼 수 있다', () => {
      // import 자체가 컴파일 타임 계약이고, 값 단언이 런타임 계약이다.
      // 개명(`NotificationEventType` → 현재 이름, `#1238`)에도 wire 값은 불변이어야 한다.
      expect(InAppNotificationEventType.NOTIFICATION_NEW).toBe(
        'notification.new',
      );
    });
  });
});
