import type { TriggerIdentity, VerifiedPrincipal } from './trigger-identity';
import type { ConversationThread } from '../../shared/conversation-thread/conversation-thread.types';
import type { RestoredCall } from '../../shared/execution-resume/restored-call.types';
import type { RunningCallStackFrame } from '../../shared/execution-resume/resume-call-stack.types';
import type { SopTurnInput } from '../../modules/sop/runner/sop-runner.types';

import type {
  ConversationEndReason,
  UniversalEndReason,
} from '@workflow/ai-end-reason';
/**
 * webhook 트리거의 HTTP transport 파생 데이터 — expression `$trigger` 의 소스.
 * `TriggerExecutionInput`(4-execution-engine §6.1.1)의 webhook 한정 필드와 동형이다
 * (`parameters` 는 제외 — `$params`/`$input.parameters` 로 노출). headers 는 lowercase
 * 키이며, `$trigger` 노출 시점에 민감 헤더 값이 마스킹된다.
 */
export interface TriggerExpressionData {
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  method?: string;
  /**
   * 웹채팅 시작 검증 결과(`$trigger.identity`). 웹채팅 인스턴스로 시작한 실행에만 있다. 요청 필드가 아니라 서버가 채운
   * 값이라 {@link TRIGGER_TRANSPORT_KEYS} 에 넣지 않는다([표현식 변수](CLE-WF-EXPR-VARS#웹훅-요청-뷰와-환경-변수-주입)).
   */
  identity?: TriggerIdentity;
}

/**
 * webhook adapter 가 engine input(→ `Execution.inputData`)에 stamp 하는 HTTP
 * transport 키. `$trigger` 추출(`extractTriggerData`)과 Manual Trigger 핸들러의
 * webhook 후방 탐지(`detectTriggerSource`)가 **동일 집합**을 판정 기준으로 써야
 * 하므로 단일 SoT 로 공유한다 — 필드 추가/변경 시 한쪽만 갱신돼 두 판정이
 * 어긋나는 drift 를 방지.
 */
export const TRIGGER_TRANSPORT_KEYS = [
  'body',
  'headers',
  'query',
  'method',
] as const;

export interface ExecutionContext {
  executionId: string;
  workflowId: string;
  /**
   * The logical node id (graph node UUID) for the handler invocation. Distinct
   * from {@link nodeExecutionId}, which is the per-row identifier — handlers
   * use this when emitting WS events that must be addressable by the static
   * graph node (e.g. AI Agent's tool_call_started/completed).
   *
   * 엔진이 dispatch 직전 항상 주입한다. `?` 표기는 핸들러를 `executeNode`
   * 경유 없이 직접 unit test 하는 fixture 가 생략을 허용하기 위함.
   * Legacy resume state captured before this field existed 의 경우에도
   * absent 가능 — consumers should fall back to `''` and skip the
   * side-effect rather than throw.
   */
  nodeId?: string;
  /**
   * Current NodeExecution row id — 엔진이 dispatch 직전 항상 주입한다.
   * `?` 표기는 핸들러를 직접 unit test 하는 fixture 가 생략을 허용하기 위함.
   */
  nodeExecutionId?: string;
  /**
   * 워크플로 작성자가 노드에 지정한 label. 엔진이 dispatch 직전 nodeId 와 함께
   * 주입한다. AI 노드의 System Context Prefix (`node` 섹션) 가 `node.label ?? ''`
   * 폴백을 위해 사용. 직접 unit test 하는 fixture 는 생략 허용.
   */
  nodeLabel?: string;
  /**
   * Node type 식별자 (예: `'ai_agent'`, `'text_classifier'`). 엔진이 dispatch
   * 직전 nodeId 와 함께 주입한다. AI 노드의 System Context Prefix (`node` 섹션)
   * 가 사용. 직접 unit test 하는 fixture 는 생략 허용.
   */
  nodeType?: string;
  /**
   * 엔진이 createContext 시점에 주입하는 런타임 변수. 알려진 `__`-prefix 키:
   * - `__workspaceId: string` — 현 실행의 워크스페이스 식별자
   * - `__workspaceName?: string` — `Workspace.name` 복제값. AI 노드의 System
   *   Context Prefix (spec/4-nodes/3-ai/0-common.md §11) 의 `workspace` 섹션이
   *   `(unnamed)` 폴백 대신 실제 이름을 노출할 때 사용. 빈 string 또는 부재면
   *   `(unnamed)` 폴백.
   * - `__workspaceTimezone?: string` — `Workspace.settings.timezone` (IANA)
   *   복제값. AI 노드의 System Context Prefix (spec/4-nodes/3-ai/0-common.md §11.3)
   *   가 timezone SoT 로 사용. 빈 string 또는 부재면 제품 기본값 `PRODUCT_DEFAULT_TIMEZONE`
   *   (`'Asia/Seoul'`) fallback. 서버 `process.env.TZ` 는 읽지 않는다.
   * - `__dryRun?: boolean` — Re-run dry-run 모드 (spec/5-system/13-replay-rerun.md
   *   §7.2). `true` 면 외부 부수효과 노드(HTTP/Email/DB-write/cafe24-write)가 실제
   *   호출 대신 mock 출력(`{ _dryRun: true, skippedReason, wouldHaveCalled }`)을
   *   반환한다. Execution.dry_run 컬럼에서 createContext 시점에 주입되며 rehydration
   *   에서도 복원. 미설정/`false` 면 정상 실행.
   */
  variables: Record<string, unknown>;
  nodeOutputCache: Record<string, unknown>;
  /**
   * Per-node {@link NodeHandlerOutput} view. Populated in parallel with
   * `nodeOutputCache` by the engine after each handler call. Expression
   * resolver reads from this cache to expose `$node[X].config / .output /
   * .meta / .port / .status`.
   *
   * `ExecutionContextService.createContext` 가 항상 `{}` 로 초기화하므로
   * non-optional. 핸들러는 거의 읽지 않으며 (engine / expression resolver
   * 가 주 소비자), 직접 unit test 시 `makeExecutionContext()` 헬퍼가
   * default `{}` 를 제공한다.
   */
  structuredOutputCache: Record<string, NodeHandlerOutput>;
  /**
   * Per-node fully resolved (expression-evaluated) config snapshot. Populated
   * by the engine right after expression resolution, before handler invocation.
   *
   * Distinct from {@link rawConfig} (pre-evaluation, frozen) and from
   * `structuredOutputCache[nodeId].config` (handler's raw echo per CONVENTIONS
   * Principle 7). Container engine paths (`runContainerInner` / `runParallel`)
   * read this when computing iteration parameters — they cannot read
   * `structuredOutputCache` because handlers echo raw `{{...}}` templates.
   *
   * NOT exposed to expression context: `$node[X].config` continues to surface
   * the raw echo so downstream templates preserve original `{{...}}` strings.
   * The omission is enforced inside
   * {@link ExpressionResolverService.buildExpressionContext} — handlers must
   * never receive this field via the `$node[...]` namespace.
   *
   * Marked `Readonly` at both layers so handlers cannot mutate the cache
   * (compile-time block in TS-strict; engine writes through the dedicated
   * setter on `ExecutionContextService`).
   *
   * `createContext` 가 항상 `{}` 로 초기화하므로 non-optional.
   */
  readonly engineResolvedConfigCache: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  loopContext?: {
    index: number;
    count: number;
    isFirst: boolean;
    isLast: boolean;
  };
  itemContext?: {
    item: unknown;
    index: number;
    isFirst: boolean;
    isLast: boolean;
  };
  /**
   * webhook 트리거 실행의 HTTP transport payload — expression `$trigger` 의 데이터
   * 소스 (spec/5-system/5-expression-language.md §4.5). `rehydrateContext`(신규+resume
   * 공통 진입점)가 durable 한 `Execution.inputData`(`__triggerSource='webhook'`)에서 1회
   * 추출해 주입한다 — 재수화 후에도 `{}` 로 비지 않도록 in-memory 가 아니라 inputData 파생.
   * 엔진만 쓰는 파생 소스다. `buildExpressionContext` 가 `$trigger.{body,headers,query,method,identity}` 로
   * 노출하고(headers 값은 주입 시점 마스킹), SOP 에이전트 노드의 고객 식별도 이 값에서 읽는다.
   * manual/schedule/background 등 transport 가 없는 경로는 미설정 → `$trigger = {}`.
   *
   * 직접 읽지 않는다. 엔진 쪽 코드는 `triggerDataOf` 로 읽고, 노드 핸들러는 `visibleTriggerIdentityOf` 만 쓴다.
   * 이유와 규칙은 두 함수의 JSDoc(`modules/execution-engine/utils/sub-workflow-identity.ts`)에 있다. 다른 곳에서
   * 직접 읽으면 저장소 가드 `repo-guards/__tests__/trigger-data-readers.spec.ts` 가 실패한다.
   */
  triggerData?: TriggerExpressionData;
  expressionContext?: Record<string, unknown>;
  /**
   * 노드 정의에 저장된 **원본 config** (expression 평가 전). 핸들러가
   * `NodeHandlerOutput.config` echo 에 사용한다 — `config` 인자는 평가 후 값
   * 이고, 본 필드는 워크플로 작성자가 입력한 raw 형태(`{{ ... }}` 포함) 그대로다.
   *
   * 엔진이 매 노드 호출 직전에 `Object.freeze` 적용한 shallow snapshot 을
   * 주입한다. **Shallow freeze 임에 유의** — top-level 필드 mutation 은 strict
   * 모드에서 TypeError 가 발생하지만, `rawConfig.headers.foo = '...'` 같은
   * 중첩 객체 변이는 차단되지 않는다. 핸들러는 rawConfig 를 read-only 로
   * 다루어야 하며, 변형이 필요한 경우 `structuredClone` 등으로 복제한다.
   *
   * 상세: PRD `ENG-RC-*`, Spec `4-execution-engine.md` §5.5 / §6.1,
   * CONVENTIONS Principle 7.
   *
   * 엔진이 dispatch 직전 항상 주입한다. `?` 표기는 핸들러를 `executeNode`
   * 경유 없이 직접 unit test 하는 fixture 가 생략을 허용하기 위함 — 24개
   * 프로덕션 핸들러는 `context.rawConfig ?? config` 폴백 패턴을 사용한다.
   */
  rawConfig?: Readonly<Record<string, unknown>>;
  /**
   * `createContext` 가 항상 `0` 으로 초기화하므로 non-optional. Sub-workflow
   * inline execution 진입 시마다 1씩 증가하여 무한 재귀를 방지한다.
   */
  recursionDepth: number;
  /**
   * When set, the engine will persist every NodeExecution created under this
   * context with `parent_node_execution_id = this value`. Stamped by
   * WorkflowHandler before an inline sub-workflow run so children can be
   * grouped under their invoking Sub-Workflow row in the run-results
   * timeline. Must be restored to the prior value on inline-run return so
   * sibling nodes don't inherit it.
   */
  parentNodeExecutionId?: string;
  /**
   * Workflow 실행 동안 발생하는 사용자 인터랙션 (presentation 노드의 form
   * 제출·버튼 클릭) 과 AI 대화 turn 의 시간순 누적. AI Agent 노드가 노드
   * 설정 (`contextScope`) 으로 자동 주입받는다.
   *
   * `ExecutionContextService.createContext` 가 항상 빈 thread
   * (`createEmptyConversationThread()`) 로 초기화하므로 non-optional —
   * 핸들러는 항상 객체가 존재한다고 가정해도 안전하다.
   *
   * **Mutation 단일 진입점**: `ConversationThreadService.append*` 만 thread 를
   * 변형한다. 핸들러가 `context.conversationThread.turns.push(...)` 같은
   * 직접 mutation 을 수행하지 않는다 — opt-out 검사 / seq 부여 / totalChars
   * 갱신이 service 에 집중되어 있다.
   *
   * 상세: `spec/conventions/conversation-thread.md`.
   */
  conversationThread: ConversationThread;
  /**
   * 엔진 내부 상태. DB 에서 이어서 실행할 때만 들어가고 핸들러는 읽지 않는다. 바깥 그래프부터 이어서 실행할 노드가 든
   * 그래프까지 호출마다 끝난 노드가 순서대로 들어 있다.
   */
  _restoredCalls?: RestoredCall[];
  /**
   * 엔진 내부 상태 — `ExecutionContextService` 의 in-memory
   * `Map<key, ExecutionContext>` 라우팅 키 (spec/conventions/execution-context.md
   * 원칙 4). 핸들러는 읽지 않는다. **기본값 = `executionId`** (비-background
   * context 는 항상 동일 → 동작 불변). background 서브그래프 본문만
   * `bg:<executionId>:<backgroundRunId>` 별도 키를 써서 부모와 동일한 executionId 를
   * 공유하더라도 in-memory context 가 부모 cleanup(`deleteContext(executionId)`)에
   * 의해 삭제되지 않도록 격리한다. in-memory 전용 — Redis 키 패턴과 무관.
   */
  _contextKey?: string;
  /**
   * 노드 단계 cancellation signal (parallel-p2 결정 A + H, 2026-05-30 —
   * SoT: spec/conventions/node-cancellation.md). 장기 외부 I/O 를 수행하는
   * 노드 (HTTP / DB / AI / Email / Cafe24 / MakeShop) 는 본 signal 을 fetch /
   * cancel / timeout 등에 전파한다. signal 이 abort 된 경우 노드는 즉시
   * cleanup 후 `AbortError` 류를 throw — 엔진의 errorPolicyHandler 가
   * 그 에러를 cancelled 의미로 분류. 단 `reason` 이 `ServerAbortReason` 이면 서버 쪽 중단
   * (시간 한도 · 안전 종료)이라 `cancelled` 가 아니라 `failed` + 코드로 마감한다.
   *
   * **생산자** (signal 을 만들고 set 하는 caller):
   *  - `ParallelExecutor` 의 cancel-others-on-fail errorPolicy (parallel-p2 §5)
   *  - 엔진의 선형 세그먼트(`armSegmentAbort`) — 시간 한도 · 안전 종료가 `ServerAbortReason` 태그를 실어
   *    abort 한다 (`server-abort.ts`, [노드 취소] 규칙 23)
   *  - 결과를 기다리는 자식 실행을 부른 쪽(`executeSync`) — 시한이 지났거나 부른 실행이 끝났을 때
   *    `AwaitedChildAbortReason` 을 실어 abort 한다 (CLE-EXEC-AWAIT)
   *  - 향후 사용자 cancel 버튼 (외부 cancel 은 아직 신호를 보내지 않는다)
   *
   * **소비자** (signal 을 fetch / SDK 인자로 전파하는 handler):
   *  - HTTP — `fetch(url, { signal })`
   *  - DB — abort 시 별도 연결로 PG `pg_cancel_backend`/MySQL `KILL QUERY`
   *    (in-flight 취소, best-effort — node-cancellation §2.1)
   *  - AI — Anthropic / OpenAI SDK 의 `signal` 옵션
   *  - Email — 사전 abort 체크만 (in-flight SMTP 중단은 의도적 best-effort 미채택)
   *  - Cafe24 / MakeShop — client 의 per-call `AbortController` 로 cascade
   *    (이미 aborted 면 즉시 abort, `finally` 에서 listener 해제 — HTTP 와 동일
   *    패턴. 취소는 `recordNetworkFailure` 카운터에 넣지 않는다: 로컬 timeout
   *    abort 와 `upstream.aborted` 로 구분)
   *  - signal 미지원 노드 (CPU 바운드 / 즉시 완료) 는 무시 가능 — best-effort
   *
   * 미설정 (= 활성 cancellation 컨텍스트 없음) 이면 노드는 평소처럼 동작.
   *
   * `chat-channel` 은 여기 해당하지 않는다 — 노드가 아니라 `webhook` 트리거의
   * `config.chatChannel` 변형이고(`Trigger.type` 표, spec/1-data-model.md), 구현은
   * `modules/chat-channel/**` 의 어댑터다. 그 어댑터는 `executionEvents$` 를
   * **구독해 외부 채널로 발송**하는 outbound 방향이라(CCH-AD-05) 노드 실행
   * 컨텍스트를 갖지 않으며 `abortSignal` 참조가 0건이다. 취소된 실행은 오히려
   * `execution.cancelled` 를 발송해야 하므로 cascade 대상 자체가 아니다.
   */
  abortSignal?: AbortSignal;
  /**
   * 엔진 내부 상태 — 중첩 sub-workflow(`executeInline`) durable park/재개용
   * **호출 체인 스택**. `executeInline` 진입 시(recursionDepth>0) outermost→innermost
   * 순으로 frame(`{workflowId, invokerNodeId, recursionDepth}` 과 걸린 시간 한도)을 push, finally 에서
   * pop 한다. 중첩 blocking 노드가 release park 할 때 `stageDurableResumeSnapshot` 가
   * 이 스택을 `Execution.resume_call_stack`(V087) 에 상태전이 트랜잭션과 원자 영속하고,
   * §7.5 rehydration 이 이를 읽어 frame-by-frame 재진입한다. top-level(중첩 없음)은
   * 빈 배열/미설정 → 컬럼 NULL. 핸들러는 읽지 않는다 (`_` prefix = internal).
   *
   * 타입: `src/shared/execution-resume/resume-call-stack.types.ts` 의 `RunningCallStackFrame`. 저장할 때
   * `ResumeCallStackFrame` 으로 바꾼다.
   * spec: 5-system/4-execution-engine.md §7.5/§Rationale(exec-park D6), 1-data-model §2.13.
   */
  _callStack?: RunningCallStackFrame[];
  /**
   * 엔진 내부 상태 — 지금 컨테이너 본문이나 병렬 분기 안이면 가장 가까운 그 노드. 엔진이 본문 · 분기를 도는 동안에만
   * 넣고 `executeInline` 이 읽어, 거기서 부른 서브 워크플로우 안의 노드가 입력 대기에 들어가지 못하게 막는다
   * (CLE-EXEC-CONTAINER 「본문에 입력 대기 노드를 두지 않는다」, REQ-PARALLEL-032). 서브 워크플로우가 부른 서브
   * 워크플로우까지 이어진다. 비동기 호출과 Background 본문은 새 맥락에서 돌므로 이어지지 않는다. 핸들러는 읽지 않는다.
   */
  _inputWaitForbiddenBy?: InputWaitForbiddenBy;
  /**
   * 엔진 내부 상태 — 부른 쪽이 결과를 기다리는 자식 실행(`executeSync`)이면 `true`. 노드가 입력을 기다리려 하면 엔진이
   * 에러 처리 정책과 상관없이 실행을 끝낸다(CLE-EXEC-AWAIT 「입력 대기를 허용하지 않는다」). 동기로 부른 서브 워크플로우 ·
   * 컨테이너 본문 · 병렬 분기까지 이어지고, 비동기 호출과 Background 본문은 새 맥락에서 돌아 이어지지 않는다. 핸들러는
   * 읽지 않는다.
   */
  _calledForResult?: boolean;
}

/** 입력 대기를 막는 바깥 노드. 에러 메시지를 만드는 데 쓴다. */
export interface InputWaitForbiddenBy {
  /** 에러 메시지 앞에 붙는 말. 저장되는 `error.code` 가 아니다. */
  messagePrefix: 'CONTAINER_INVALID_CHILD' | 'PARALLEL_INVALID_CHILD';
  /** 메시지에 적을 바깥 노드. 예: `container "주문마다"` */
  place: string;
}

/**
 * Parallel 컨테이너 분기 실행 컨텍스트.
 *
 * `parentParallelConcurrency` 는 중첩 Parallel 의 concurrency 곱셈 cap (spec 결정 #3/G/D)
 * 전파용으로 Parallel 분기 내부에서만 의미가 있어, 전 노드 공통 ExecutionContext 가 아니라
 * 본 컨테이너 전용 인터페이스로 분리한다.
 * SoT: spec/conventions/execution-context.md §원칙 2.
 *
 * 외부 Parallel 의 `ParallelExecutor` 가 branch context clone 시 자기
 * `effectiveConcurrency` 를 이 필드에 set 한다. 내부 Parallel 이 이를 읽어
 * 자기 `effectiveConcurrency = Math.min(internalEffective, Math.floor(32 / parent))`
 * 로 silent clamp (cap = 32, 결정 #3). 중첩 깊이 ≤ 2 가드 (planParallelBody
 * 정적 검증) 하에서만 set 되므로 한 단계만 누적.
 *
 * 상세: spec/4-nodes/1-logic/10-parallel.md §6 + § Rationale 결정 G.
 */
export interface ParallelBranchContext extends ExecutionContext {
  parentParallelConcurrency: number;
  /**
   * 이번 병렬 분기 실행에서 엔진이 분기 사본 캐시에 출력을 쓴 노드 ID 집합.
   * `ParallelExecutor` 가 분기 컨텍스트를 만들 때 빈 집합으로 넣고, 엔진이 출력을 쓸 때마다
   * 채운다. 엔진은 이 집합으로 병렬 분기의 결과 노드(REQ-PARALLEL-030)를 고르고 바깥
   * 컨텍스트에 옮길 출력을 정한다. 컨텍스트를 만들 때 함께 생기므로 기록할 곳이 빠진 채
   * 분기가 실행되는 일은 없다. 핸들러는 읽지 않는다.
   */
  branchWrittenNodeIds: Set<string>;
  /**
   * 이번 병렬 분기 실행에서 건너뛰어 앞서 남긴 출력을 지운 노드 ID 집합. 분기가 끝나면 엔진이 바깥
   * 컨텍스트의 사본에서도 같은 노드의 출력을 지운다. 한 노드는 이 집합과 `branchWrittenNodeIds`
   * 가운데 마지막에 일어난 쪽에만 있다. 핸들러는 읽지 않는다.
   */
  branchClearedNodeIds: Set<string>;
}

/**
 * SOP 에이전트 노드 전용 맥락([실행 컨텍스트](CLE-EXEC-CONTEXT) 규칙 3). 엔진이 `sop_agent` 노드를 실행할 때만 채운다.
 * 이 필드들은 다른 노드 핸들러에는 보이지 않는다. 재개 체크포인트에 넣지 않고 재개할 때마다 엔진이 다시 만든다. 고객 식별은
 * 실행 입력에서, 연결 여부는 그래프에서 읽는다([SOP 에이전트 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락)). 공통 필드인
 * `recursionDepth` 도 재개 상태에 다시 넣는다. 도구로 부른 워크플로우의 깊이를 이 값에서 센다.
 */
export interface SopAgentExecutionContext extends ExecutionContext {
  /** 실행 입력의 최상위 `identity` 를 서버가 검증한 결과(`verifiedPrincipalOf`). 검증된 고객이 없으면 `null` 이다. */
  principal: VerifiedPrincipal | null;
  /**
   * 실행 입력의 최상위 `identity` 를 바꾸지 않은 사본(`triggerIdentityOf`). 검증 실패도 `reason` 까지 그대로이고 없으면
   * `null` 이다. runner 가 `turn_start` 추적에만 싣는다. 권한 판단에는 `principal` 만 쓴다.
   */
  identity: TriggerIdentity | null;
  /**
   * `out_of_scope` 포트에서 나가는 연결선이 있는지. 그 턴이 끝난 뒤 엔진이 따라갈 그래프에서 본다. 되돌아가는 연결선도 센다.
   * 노드 설정이나 표현식으로 넣을 수 없다.
   */
  outOfScopePortConnected?: boolean;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Unified handler return shape.
 *
 * - `config` — the resolved input settings for debugging / audit / downstream
 *   reference via `$node["<label>"].config.<field>`. Credential material
 *   (tokens, passwords, api_keys) MUST be stripped before returning.
 * - `output` — the primary produced value consumed by downstream nodes.
 *   Shape is domain-specific (array, object, primitive). Exposed as
 *   `$node["<label>"].output.<field>`.
 * - `meta` — optional execution metadata (durationMs, statusCode, tokensUsed,
 *   etc.). Exposed as `$node["<label>"].meta.<field>`.
 * - `port` — optional routing directive; the engine forwards only edges that
 *   match this port. May be a `string[]` to activate multiple output ports
 *   simultaneously (e.g. multi-label classification).
 * - `status` — optional flow-control directive (`waiting_for_input`,
 *   `requires_integration`, `ended`). The value set and the wait/resume
 *   contract live in CLE-EXEC-STATE.
 */
export interface NodeHandlerOutput {
  config: Record<string, unknown>;
  output: unknown;
  meta?: Record<string, unknown>;
  port?: string | string[];
  status?: string;
  /**
   * Engine-internal resume continuation state (CONVENTIONS §4.3). Populated
   * by multi-turn handlers (ai_agent, information_extractor) when they
   * return `status: 'waiting_for_input'` — the engine passes it back in on
   * the next user message. Deliberately outside `output` so expression
   * resolver and UI autocomplete don't surface it to workflow authors.
   *
   * Non-resumable handlers should omit this field entirely — it's declared
   * `?` here (rather than pushed onto a separate subtype) because adapter,
   * flat-cache conversion, and engine resume lookup all need a single
   * pass-through type. See {@link ResumableNodeHandlerOutput} for a
   * narrowing helper.
   */
  _resumeState?: Record<string, unknown>;
  /**
   * Engine-internal retry continuation state (CONVENTIONS §4.2.1, spec
   * 4-execution-engine §1.3). Populated by AI Agent multi-turn when it
   * terminates on a *retryable* error (`output.error.details.retryable ===
   * true`). The engine keeps this field when it saves the node row, so it
   * persists into `NodeExecution.outputData` (DB JSONB) and can later be
   * consumed by `execution.retry_last_turn`. It is not an engine control
   * field either: unlike `_resumeState`, the downstream-value fallback
   * `toDownstreamValue()` leaves it in place.
   * Carries a subset of `_resumeState` plus `expiresAt` (ISO 8601 TTL).
   * Still excluded from expression resolver / autocomplete like
   * `_resumeState` (internal-only).
   */
  _retryState?: Record<string, unknown>;
}

/**
 * Sub-type for handlers that DO emit resume state (multi-turn LLM nodes).
 * Use in handler return signatures and test fixtures to assert
 * `_resumeState` is present without having to guard against `undefined`.
 */
export interface ResumableNodeHandlerOutput extends NodeHandlerOutput {
  _resumeState: Record<string, unknown>;
  status: 'waiting_for_input';
}

/**
 * 모든 노드 타입이 구현하는 단일 핸들러 컨트랙트 (spec/5-system/4-execution-engine.md §5.1).
 *
 *  - **validate(config)** — 노드 정의의 정적 유효성 검사. 엔진은 `executeNode`
 *    진입 직후 호출해 INVALID_NODE_CONFIG 를 fail-fast 한다. 사용자 입력
 *    의존성 (예: `{{ ... }}` 참조) 은 expression resolution 후 별도 점검.
 *  - **execute(input, config, context)** — 실제 노드 실행. config 는 expression
 *    평가가 끝난 값 (raw 가 필요하면 `context.rawConfig` 사용). 반환값은
 *    canonical {@link NodeHandlerOutput} (config / output / meta? / port? /
 *    status?) 이어야 하며, `adaptHandlerReturn` 가 production strict mode 에서
 *    contract 위반을 throw 한다.
 *
 * Multi-turn 대화형 노드는 추가로 {@link ResumableNodeHandler} 를 구현한다.
 *
 * 신규 핸들러 작성 시 {@link CONVENTIONS} (`user_memo/node-specs-improvement/CONVENTIONS.md`)
 * Principle 1~11 을 우선 검토한다.
 */
export interface NodeHandler {
  validate(config: Record<string, unknown>): ValidationResult;
  execute(
    input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput>;
}

/**
 * 사용자 입력 origin 신호. AI Agent `render_form` 활성 중 사용자가 일반 채팅
 * 메시지를 보내면 (form bypass), engine dispatch 가 `'ai_message'` 로 신호하여
 * handler 가 cancelled tool_result fallback 분기를 적용할 수 있게 한다
 * (spec/4-nodes/3-ai/1-ai-agent.md §6.2 step 2.c.bypass).
 *
 * 옵션 미전달 시 (구 호출자 / `information_extractor`) handler 는 기존 휴리스틱
 * (`state.pendingFormToolCall` set 여부 + userMessage shape) 로 분기 — 하위 호환.
 *
 * `'sop_approval'` 은 사용자 입력이 아니다. SOP 에이전트 노드에만 오고 담당자의 결정이나 시한 만료를 반영하는 턴이다
 * (CLE-SOP-APPROVAL 「결정 턴」). 이때 `userMessage` 는 승인 요청 ID 이고 결정은 {@link ResumableMessageOptions.approval} 에 있다.
 */
export type ResumableMessageSource =
  'ai_message' | 'form_submitted' | 'sop_approval';

/** 결정 턴의 입력. 엔진이 재개 신호의 ID 로 승인 요청 행을 읽어 만든다. */
export type SopApprovalTurnInput = Omit<
  Extract<SopTurnInput, { kind: 'approval' }>,
  'kind'
>;

/**
 * `processMultiTurnMessage` 의 세 번째 파라미터 타입. `source` 외 필드가 추가될
 * 때 인터페이스·핸들러·엔진 세 곳을 한 번에 갱신할 수 있도록 named type 으로 분리.
 *
 * 구현체가 `options` 를 사용하지 않는 경우 파라미터명을 `_options` 로 선언해
 * no-op 의도를 명시한다 (spec/4-nodes/3-ai/1-ai-agent.md §6.2 step 2.c.bypass
 * 는 AI Agent 한정 — 다른 구현체는 의도적으로 무시).
 */
export interface ResumableMessageOptions {
  source: ResumableMessageSource;
  /** `source` 가 `'sop_approval'` 일 때만 있다. */
  approval?: SopApprovalTurnInput;
  /**
   * resume 턴 LLM 호출과 provider 도구 호출(`ProviderExecCtx.signal`)에 전파할 abort signal
   * (defense-in-depth cancellation).
   * **현재 orchestrator 의 resume 경로에는 abort 소스가 없어**(초기 실행만
   * `ExecutionContext.abortSignal` 보유) 대개 undefined 다 —
   * spec/conventions/node-cancellation.md 가 명시한 gap 이며 abort 컨텍스트 도입은
   * `node-cancellation-infrastructure` 후속. 본 필드는 그 소스가 생겼을 때 핸들러의
   * chat 호출까지 signal 이 도달하도록 **executor-side plumbing 을 미리 열어둔 것**
   * 이다(있으면 전파, 없으면 no-op). timeout 백스톱(§12.16)은 signal 과 독립 동작.
   * 소스를 만들 때 함께 걸 일: AI 에이전트 resume chat 두 호출의 `rethrowIfNodeCancelled`
   * catch 와 orchestrator `handleAiMessageTurn` 의 AbortError 처리. 지금은 둘 다 없어서
   * 소스만 만들면 취소로 끊긴 resume chat 실패가 `handleAiTurnError` 로 가 error 종결이
   * 된다(노드 취소 규칙 3 위반). 취소로 끊긴 도구 호출이 다시 던지는 `AbortError` 도 같은 길로 간다.
   */
  signal?: AbortSignal;
}

/**
 * Multi-turn 대화형 노드 (ai_agent, information_extractor) 가 구현해야 하는
 * 추가 메서드. 엔진의 `waitForAiConversation` 가 이 메서드들을 호출하므로
 * 핸들러는 두 메서드 모두를 반드시 구현해야 한다 (둘 다 optional 이 아님).
 *
 * `'processMultiTurnMessage' in handler` narrowing 가드로 일반 NodeHandler 와
 * 분기한다 (CRIT #4 — duck-typing 의존 제거).
 *
 * ## `TEndReason` — 구현체가 자기 도메인으로 좁히는 종결 사유
 *
 * 두 노드의 종결 **의미가 다르다** (ai_agent 는 `condition` 라우팅, IE 는
 * `completed` / `max_retries`). 합치면 각 노드의 종결 의미가 흐려지므로 합치지
 * 않고 타입 인자로 받는다 — 값 도메인 SoT 는 `@workflow/ai-end-reason`, 거버넌스는
 * spec/conventions/interaction-type-registry.md §4.
 *
 * 제네릭이 아니면 이 계약은 **구현될 수 없다**: 두 유니온은 서로 부분집합이
 * 아니라 (`condition` ∉ IE, `completed` ∉ Agent) 메서드 파라미터 bivariance 가
 * 양방향 모두 실패해, IE 가 `implements` 를 선언하는 순간 TS2416 이 난다. 어느
 * 클래스도 `implements` 를 선언하지 않아 tsc 가 이 계약을 **전혀 검사하지 않던**
 * 상태가 그래서 생겼다. 이제 두 핸들러 모두 자기 도메인으로 `implements` 한다.
 *
 * **`implements` 가 커버하는 축과 아닌 축**: 메서드 존재·`state` 파라미터·반환
 * 타입은 `implements` 가 잡지만 `endReason` **파라미터 자체는 못 잡는다** —
 * bivariance 메커니즘·커버 범위 상세는 {@link AssertEndReasonDomain} 이 SoT,
 * 각 핸들러는 그 단언으로 "선언 도메인 == 실제 수용 도메인" 을 잠근다.
 *
 * ## 기본값이 **합집합이 아니라 교집합**({@link UniversalEndReason})인 이유
 *
 * 타입 인자 없이 `ResumableNodeHandler` 라고 쓰는 자리는 곧 **노드 타입을 모르는
 * 범용 호출부**다. 기본값을 합집합(`ConversationEndReason`)으로 두면 계약은 "IE
 * 고유값도 받는다" 고 선언하는데 정작 구현체는 bivariance 로 좁은 채 통과해,
 * `AiTurnExecutor` 의 port switch 가 `'completed'` 를 만나면 조용히 fallthrough
 * 한다 — 넓히기는 안전을 **악화**시킨다. 그래서 넓은 쪽이 아니라 좁은 쪽을
 * 기본값으로 둬, 아무 생각 없이 쓴 자리가 안전한 쪽으로 떨어지게 한다.
 * 노드 고유값을 넘겨야 하는 자리는 구현체 타입을 정적으로 아는 자리뿐이다.
 */
export interface ResumableNodeHandler<
  TEndReason extends ConversationEndReason = UniversalEndReason,
> extends NodeHandler {
  /**
   * 사용자 메시지를 받아 다음 LLM turn 을 진행. waiting 또는 종료 결과 반환.
   *
   * `options.source` 는 engine 의 `waitForAiConversation` dispatch 가 `'ai_message'`
   * vs `'form_submitted'` 를 결정적으로 알려주는 신호. AI Agent handler 의
   * form bypass 분기 (pendingFormToolCall set + `source: 'ai_message'`) 에서
   * cancelled tool_result fallback 을 적용한다.
   */
  processMultiTurnMessage(
    userMessage: string,
    state: Record<string, unknown>,
    options?: ResumableMessageOptions,
  ): Promise<unknown>;

  /**
   * 사용자가 명시적으로 대화 종료 / max_turns 도달 / error 시 호출. 종료 결과 반환.
   *
   * `errorPayload` (2026-05-19) — spec/4-nodes/3-ai/1-ai-agent.md §7.9. engine 의
   * `handleAiTurnError` 가 turn 처리 중 throw 된 예외에서 추출한 sanitized
   * 결과 (`code` / `message` / `details`) 를 전달한다. 정상 종결 (`user_ended` /
   * `max_turns` / `condition`) 에서는 caller 가 undefined 를 전달한다.
   *
   * **구현체마다 errorPayload 소비 방식이 다르다** — 이 인자는 "반드시 output.error
   * 에 그대로 set 해야" 하는 범용 계약이 **아니다**:
   *  - `AiAgentHandler` 는 이 값을 `output.error` 에 **verbatim relay** 하고
   *    (`errorPayload.details.retryable` 이 SoT), retryable 이면
   *    `failedUserMessage`/`failedUserMessageSource` 로 `_retryState` 를 만들어
   *    `execution.retry_last_turn` 재진입을 준비한다 (spec §7.9). AI Agent 의
   *    retryable 판정은 HTTP status 기반이다 (§10).
   *  - `InformationExtractorHandler` 는 뒤 세 인자를 **의도적으로 무시하고
   *    self-fill** 한다 — IE 의 실제 LLM 실패는 내부 catch(`buildErrorOutput`)로
   *    처리돼 이 메서드에 도달하지 않고(엔진 경로는 uncaught throw safety net 뿐),
   *    IE 의 `retryable` 은 spec/4-nodes/3-ai/3-information-extractor.md §5.3 이
   *    **code 기반 invariant** (`LLM_CALL_FAILED`/`LLM_RATE_LIMIT` → `true`) 로
   *    잠근 것이라 status 기반 errorPayload 를 relay 하면 §5.3 을 위반한다. 또
   *    IE 는 `retry_last_turn`/`_retryState` 미지원이라 message 인자도 무관하다.
   *    상세 SoT 는 그 핸들러의 `endMultiTurnConversation` docblock.
   *
   * `endReason` 은 구현체의 **자기 도메인**(`TEndReason`)이다 —
   * `AiAgentHandler` 는 `AiAgentEndReason`, `InformationExtractorHandler` 는
   * `InformationExtractorEndReason` 으로 좁혀 `implements` 한다. `implements`
   * 만으로는 이 파라미터가 안 잠긴다 — {@link AssertEndReasonDomain} 이 SoT.
   *
   * 반대로 **엔진의 범용 호출부**는 노드 타입을 모른 채 가드
   * ({@link isResumableNodeHandler}) 로 narrow 하므로 두 도메인의 교집합
   * ({@link UniversalEndReason} = `user_ended` / `max_turns` / `error`) 만 넘길 수
   * 있다. 예전엔 그 호출부가 `'user_ended'` / `'error'` 만 넘긴다는 **호출 패턴**이
   * 안전을 지켰지만 (타입은 검사하지 않았다), 이제 그 교집합이 타입으로 잠겨
   * 노드 고유값(`'completed'` / `'condition'`)을 넘기면 컴파일이 깨진다.
   */
  endMultiTurnConversation(
    state: Record<string, unknown>,
    endReason: TEndReason,
    errorPayload?: { code: string; message: string; details?: unknown },
    /**
     * spec/4-nodes/3-ai/1-ai-agent.md §7.9 — retryable error 종결 시, 실패한
     * turn 을 일으킨 사용자 메시지 (+ dispatch source). `state.messages` 는
     * turn 처리 전 history snapshot 이라 이 메시지를 포함하지 않으므로,
     * `_retryState` 가 별도로 운반해 retry 재진입이 같은 마지막 turn 을
     * replay 할 수 있게 한다. 정상 종결에서는 undefined.
     */
    failedUserMessage?: string,
    failedUserMessageSource?: ResumableMessageSource,
  ): unknown;
}

/**
 * (본 프로젝트 bivariance/TS2416 락 설계의 SoT — 다른 위치는 이 docblock 을 링크만 한다.)
 *
 * 구현체의 **실제 endReason 수용 도메인 == `implements` 로 선언한 도메인** 을
 * 고정하는 컴파일 타임 단언. `implements` 가 못 잡는 축을 메운다 — 메서드
 * 파라미터는 bivariant 이고 (backend 는 `strictFunctionTypes` 가 꺼져 있어
 * property 문법으로 바꿔도 마찬가지), 구현이 선언보다 좁게 받아도
 * (`endReason: 'user_ended'`) `implements ResumableNodeHandler<InformationExtractorEndReason>`
 * 는 그대로 통과하고, 그 순간 타입 인자는 검사되지 않는 주석이 된다.
 *
 * 사용 (각 핸들러 파일, 클래스 선언 직후):
 * ```ts
 * const _lock: AssertEndReasonDomain<MyHandler, MyEndReason> = true;
 * void _lock;
 * ```
 *
 * **커버 범위**: 선언 도메인과 수용 도메인의 **양방향 일치**(좁히기·넓히기 모두
 * 위반). 커버하지 **않는 것**: 핸들러의 `port` switch 가 그 도메인의 모든 값을
 * 실제로 분기하는지 — 두 핸들러 모두 `default` 로 방어하므로 그건 타입이 아니라
 * 런타임 계약이다 (IE 는 `default: 'error'`).
 */
export type AssertEndReasonDomain<
  THandler extends {
    endMultiTurnConversation: (...args: never[]) => unknown;
  },
  TDeclared extends ConversationEndReason,
> = [Parameters<THandler['endMultiTurnConversation']>[1]] extends [TDeclared]
  ? [TDeclared] extends [Parameters<THandler['endMultiTurnConversation']>[1]]
    ? true
    : never
  : never;

/**
 * Type guard — `'processMultiTurnMessage' in handler` shorthand.
 *
 * 반환 타입의 {@link UniversalEndReason} 이 이 가드의 핵심이다. 가드는 런타임
 * `typeof` 검사라 **어느 노드의 핸들러인지 알 수 없으므로**, 호출자에게 정직하게
 * 줄 수 있는 계약은 "모든 구현체가 처리하는 값만 넘길 수 있다" 뿐이다. 이 좁히기는
 * sound 하다 — 교집합 ⊆ 각 구현체 도메인이라 두 구현체 모두 이 타입을 만족한다
 * (contravariance).
 *
 * 노드 고유값을 넘겨야 한다면 그건 이 가드가 아니라 **구현체 타입을 정적으로 아는
 * 자리**의 일이다. 여기서 `ResumableNodeHandler<ConversationEndReason>` 로 넓히면
 * 계약만 넓어지고 구현체는 좁은 채 남아 port switch 가 조용히 fallthrough 한다.
 */
export function isResumableNodeHandler(
  handler: NodeHandler,
): handler is ResumableNodeHandler<UniversalEndReason> {
  return (
    typeof (handler as Partial<ResumableNodeHandler>)
      .processMultiTurnMessage === 'function' &&
    typeof (handler as Partial<ResumableNodeHandler>)
      .endMultiTurnConversation === 'function'
  );
}
