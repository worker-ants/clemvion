import type { NodeComponentRegistry } from './node-component.registry';
import type { NodeHandlerOutput } from './node-handler.interface';

// 자매 `strip-external-only-fields.ts` 와 **의도적으로 분리**된 파일이다
// (`19_00_23` architecture W2). 그쪽은 **순수·범용** deny-list(다중 소비처, 깊은 순회)라
// 도메인 타입을 몰라야 하는데, 이 allowlist 는 `NodeHandlerOutput` 에 결속돼 있다.
// 한 파일에 두면 하위 계층이 상위 도메인 타입을 참조하게 된다.
//
// **소비처는 둘이다** — EIA REST `getStatus` 와 WS `toFanoutEnvelope`(SSE/webhook/
// chat-channel fanout). 초판 주석은 *"소비처도 `getStatus` 한 곳"* 이라 적었는데
// 2026-08-23 에 SSE 를 같은 강도로 닫으며 그 문장이 낡았다. 소비처가 둘이 된 지금도
// `shared/utils/` 배치는 유지한다 — 둘 다 shared 아래 계층이라 상향 참조가 없고,
// 정본 트래커의 재배치 항목이 요구한 판단 시점이 바로 여기다(결론: 이번 라운드 무변경).
//
// 두 정책의 관계: deny-list 는 **어느 깊이에서든 아는 것을 뺀다**(fail-open),
// 이 allowlist 는 **최상위에서 아는 것만 남긴다**(fail-closed). `getStatus` 와
// `toFanoutEnvelope` 는 **둘 다** 두 정책을 지난다.
//
// 외부 출구는 `allowlistNodeOutputKeys` 가 아니라 파일 끝의 `narrowExternalNodeOutput` 을 부른다.
// 허용 목록만 걸면 AI 노드의 `config` 가 그대로 나간다([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)).

/**
 * `nodeOutput` 의 **최상위** 키 allowlist — EIA §R17.
 *
 * ## 왜 deny-list 로는 부족한가
 *
 * 자매 파일 `strip-external-only-fields.ts` 의 `EXTERNAL_STRIPPED_FIELDS` 는 **한 칸짜리
 * deny-list** 라 **새 핸들러가 새 키를
 * 내면 기본값이 통과**한다(fail-open). 실제로 새는 것이 있다 — `NodeHandlerOutput` 의
 * 엔진 내부 필드 `_retryState` 는 `NodeExecution.outputData` 에 **저장되고**
 * (`retry-turn.service.ts`), `llmCalls` 가 아니므로 그대로 외부로 나간다. 자매 필드
 * `_resumeState` 의 JSDoc 이 *"표현식 리졸버·UI 자동완성에 노출되지 않게 `output` 밖에
 * 뒀다"* 고 적은 그 의도가 외부 REST 에서만 지켜지지 않고 있었다.
 *
 * ## 이 목록은 **타입에 결속**돼 있다 — 산문 주장이 아니다
 *
 * `nodeOutput` 은 `NodeExecution.outputData` = `NodeHandlerOutput` shape 이다. 목록을
 * 손으로 나열하면 두 번째 손-동기화 지점이 생기므로, 아래 {@link
 * assertAllowlistCoversHandlerContract} 가 **컴파일타임에** 그 타입의 공개 키를 전부
 * 덮는지 검사한다 — `NodeHandlerOutput` 에 공개 키가 늘면 **빌드가 깨진다**.
 *
 * 반대 방향(allowlist 가 타입보다 넓은 것)은 **의도적으로 허용**한다: `formConfig` 등
 * wire 전용 키는 핸들러 계약에 없지만 위젯 파서가 top-level 로 읽는다.
 *
 * `_resumeCheckpoint`(엔진 제어 필드 목록 `toDownstreamValue` 에만 등장, 이 타입의 키 아님)처럼 **목록에 없는
 * 것은 전부** 떨어진다 — fail-closed 라 열거하지 않아도 닫힌다.
 *
 * | 그룹 | 키 | 근거 |
 * |---|---|---|
 * | 핸들러 계약 공개분 | `config` · `output` · `meta` · `port` · `status` | `NodeHandlerOutput` |
 * | wire 전용 (위젯) | `formConfig` · `conversationConfig` · `buttonConfig` · `interactionType` | 위젯 파서가 top-level 로 읽는다 |
 * | wire 전용 (chat-channel) | `payload` · `title` · `rendered` · `nodeType` | Discord/Telegram/Slack 렌더러가 flat legacy shape 으로 읽는다. SoT: `spec/5-system/15-chat-channel.md` §(c) *renderPresentationByType shape 처리 우선순위* |
 *
 * 이 표는 아래 배열의 요약이 아니라 **그 배열과 함께 갱신되어야 하는 미러**다 —
 * `22_26_33` rationale/convention W3 이 잡은 대로, 배열만 늘리면 표가 조용히 낡는다.
 *
 * ## **최상위만** 거른다 — 그 아래는 렌더 payload 자체다
 *
 * 깊은 곳은 폼 필드·캐러셀 아이템 같은 **작성자 데이터**라 열거할 수 없다. fail-open
 * 위험은 *새 최상위 핸들러 키*에 있고, 값 축은 자매 `deepRedactSecrets` 가 맡는다.
 *
 * ## 왜 `getStatus` 의 나머지 두 출구에는 안 거나
 *
 * `stripAndRedact` 는 세 출구(waiting `nodeOutput` · terminal `result` · terminal `error`)
 * 전부에 걸리지만, 이 allowlist 는 **shape 에 묶여 있다**. `result` 는
 * `Execution.outputData` = **작성자가 정의한 워크플로 출력**이라 allowlist 를 걸면 정상
 * 데이터가 잘린다. 즉 이건 "세 곳 중 하나만 고쳤다" 가 아니라 **`NodeHandlerOutput`
 * shape 인 곳이 하나뿐**이라서다.
 */
export const NODE_OUTPUT_ALLOWED_KEYS = Object.freeze([
  // NodeHandlerOutput 공개분 (`_resumeState`·`_retryState` 는 의도적 제외)
  'config',
  'output',
  'meta',
  'port',
  'status',
  // wire 전용 (위젯) — `eia-events.ts` 의 parseWaitingForInput 이 top-level 로 읽는다
  'formConfig',
  'conversationConfig',
  'buttonConfig',
  'interactionType',
  // wire 전용 (chat-channel) — Discord/Telegram/Slack 렌더러가 **top-level** 로 읽는다.
  // 위젯은 `output.rendered`·`config.items` 처럼 한 겹 아래로 읽어 이 넷 없이도 되지만,
  // chat-channel 은 flat legacy shape 을 그대로 본다 — `extractRendered` 가
  // `nodeOutput.rendered` 를, 카드·제목 렌더가 `nodeOutput.payload`·`nodeOutput.title` 을,
  // 라우팅이 `nodeOutput.nodeType` 을 읽는다.
  //
  // **표면별로 목록을 가르지 않는다** — 그러면 손-동기화 지점이 둘 생긴다.
  //
  // 다만 이 넷은 **§R17 이 정의한 키가 아니다** — `NodeHandlerOutput` 계약 밖의,
  // chat-channel legacy flat shape 보존을 위한 **별개 carve-out** 이다. §R17 의 표가
  // 이들을 "wire 전용 (chat-channel 렌더러)" 로 **별도 갈래**에 둔 것이 그 뜻이고,
  // 위 위젯 4키와 마찬가지로 목록이 줄어드는 것은 **리터럴 테스트**가 막는다. 엔진 내부
  // 필드와 이름이 겹치는 것은 아래 `WireOnlyNodeOutputKey` assertion 이 막는다(2026-11-06).
  'payload',
  'title',
  'rendered',
  'nodeType',
  // `as const` 는 **컴파일타임 리터럴 타입**만 준다 — `.push`/`.splice` 를 막지 않는다.
  // 이 상수는 보안 경계라 런타임 불변까지 강제한다 (`19_24_24` security INFO 2).
] as const);

/**
 * 컴파일타임 결속 — `NodeHandlerOutput` 의 **공개** 키가 전부 allowlist 에 있는지 검사한다.
 *
 * 새 공개 키가 그 인터페이스에 추가되면 이 줄이 타입 오류를 낸다. 그때 판단할 것은
 * "외부 표면에 내보낼 키인가" 이고, 답이 예면 목록에 더하고 아니오면 아래 `Exclude` 에
 * 더한다 — **어느 쪽이든 의식적인 결정을 강제**한다. 목록만 있고 결속이 없으면 새 키가
 * 조용히 차단되어(fail-closed 라 안전하지만) 렌더가 이유 없이 비는 형태로 나타난다.
 */
type PublicHandlerOutputKey = Exclude<
  keyof NodeHandlerOutput,
  // 엔진 내부 — 외부 표면에 나가면 안 된다(이 allowlist 의 존재 이유).
  '_resumeState' | '_retryState'
>;
const assertAllowlistCoversHandlerContract: PublicHandlerOutputKey extends (typeof NODE_OUTPUT_ALLOWED_KEYS)[number]
  ? true
  : never = true;
void assertAllowlistCoversHandlerContract;

/**
 * wire 전용 키 8개 — `NodeHandlerOutput` 계약 밖이지만 위젯 파서와 채팅 채널 렌더러가
 * `nodeOutput` 최상위에서 읽는다. 위 배열의 뒤 두 갈래와 같은 목록이다.
 *
 * ## 이름 기반 허용 목록의 한계 (CLE-T-7ZYES5, EGRESS §3.8)
 *
 * 허용 목록은 키 **이름**만 본다. 그래서 엔진 내부 필드가 이 8개와 같은 이름으로
 * `nodeOutput` 최상위에 붙으면 외부로 그대로 나간다. `_retryState` 가 deny-list 를 통과한
 * 것과 같은 형태가 이름만 바꿔 다시 생기는 것이다.
 *
 * 아래 {@link assertWireOnlyKeysDoNotCollideWithHandlerContract} 가 `NodeHandlerOutput` 의
 * 키(엔진 내부 `_resumeState`·`_retryState` 포함)와 이 8개가 겹치면 빌드를 깨뜨린다. 엔진
 * 내부 필드는 그 타입에 선언하는 것이 이 저장소의 관례라 거기서 막는다.
 *
 * 타입 밖에서 붙는 필드는 막지 못한다. `NodeHandlerOutput` 에 선언하지 않고 객체에 직접 키를
 * 더하는 경로가 그렇다. 그 경우는 리뷰 체크리스트(EGRESS §3.8)가 맡는다.
 */
type WireOnlyNodeOutputKey =
  | 'formConfig'
  | 'conversationConfig'
  | 'buttonConfig'
  | 'interactionType'
  | 'payload'
  | 'title'
  | 'rendered'
  | 'nodeType';

type AllowedNodeOutputKey = (typeof NODE_OUTPUT_ALLOWED_KEYS)[number];

/**
 * 이 union 과 위 배열을 양쪽으로 묶는다. union 에만 키를 더하거나 배열에만 키를 더하면 아래
 * 두 줄 중 하나가 타입 오류를 낸다. 그래서 이름 충돌 검사가 실제 목록과 같은 키를 본다.
 */
const assertWireOnlyKeysAreAllowed: WireOnlyNodeOutputKey extends AllowedNodeOutputKey
  ? true
  : never = true;
const assertAllowlistIsHandlerContractPlusWireOnly: [
  Exclude<AllowedNodeOutputKey, PublicHandlerOutputKey | WireOnlyNodeOutputKey>,
] extends [never]
  ? true
  : never = true;
void assertWireOnlyKeysAreAllowed;
void assertAllowlistIsHandlerContractPlusWireOnly;

/**
 * `NodeHandlerOutput` 의 어떤 키도 wire 전용 이름을 쓰지 않는다. 겹치면 이 줄이 타입 오류를
 * 낸다. 새 내부 필드라면 다른 이름을 고르고, 외부에 내보낼 공개 키라면 wire 전용 갈래가 아니라
 * 공개 키 갈래로 옮긴다.
 */
const assertWireOnlyKeysDoNotCollideWithHandlerContract: [
  Extract<keyof NodeHandlerOutput, WireOnlyNodeOutputKey>,
] extends [never]
  ? true
  : never = true;
void assertWireOnlyKeysDoNotCollideWithHandlerContract;

/**
 * {@link NODE_OUTPUT_ALLOWED_KEYS} 에 없는 **최상위** 키를 떨어뜨린다 (fail-closed).
 *
 * 외부 출구에서 직접 부르지 않는다. AI 노드의 `config` 까지 빼는 {@link narrowExternalNodeOutput} 을 부른다.
 *
 * 입력이 객체가 아니면 그대로 돌려준다 — 배열·원시값은 이 계약의 형태가 아니고,
 * 억지로 `{}` 로 만들면 렌더가 조용히 빈다.
 *
 * @returns 떨어뜨릴 키가 없으면 **같은 참조**(copy-on-change). 자매 `stripDeep` 과 같은
 *   관례다 — waiting 폴링은 잦고 대개 떨어뜨릴 것이 없다.
 */
export function allowlistNodeOutputKeys<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const obj = value as Record<string, unknown>;
  const allowed = NODE_OUTPUT_ALLOWED_KEYS as readonly string[];
  let out: Record<string, unknown> | null = null;
  for (const k of Object.keys(obj)) {
    if (allowed.includes(k)) continue;
    out ??= { ...obj };
    // `delete` 로 안전하다 — 자매 `stripDeep` 이 `Object.defineProperty` 를 쓰는 것은
    // **대입**(`out[k] = v`)이 상속 setter 를 탈 수 있어서고, `[[Delete]]` 는 own 속성만
    // 건드려 그 경로가 없다. 위 스프레드가 own `__proto__` 를 먼저 옮겨 오는 것도 같다.
    delete out[k];
  }
  return (out ?? obj) as T;
}

/** 노드 종류로 등록 정보를 찾는 조회. 실제 구현은 `NodeComponentRegistry` 다. */
export type NodeComponentLookup = Pick<NodeComponentRegistry, 'getComponent'>;

/**
 * 외부 수신자에게 보낼 노드 출력을 좁힌다. 허용 목록({@link allowlistNodeOutputKeys})으로 최상위 키를 거른 뒤
 * AI 노드의 `config` 를 키째 뺀다([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)). SSE · 채팅 채널 · 알림 웹훅 · 상태 조회가 모두 이 함수를
 * 지난다.
 *
 * AI 노드인지는 등록 정보의 `metadata.category` 로 정한다. 종류가 없거나 등록되지 않은 종류면 `config` 를 뺀다
 * (fail-closed). 그래서 노드 출력을 싣는 새 발행 지점은 노드 종류를 함께 실어야 한다. 빠뜨리면 폼 · 캐러셀처럼
 * 화면을 그리는 노드의 `config` 도 빠진다.
 *
 * 이름이 비슷한 `toExternalNodeOutput` 은 상태 조회에서 `interactionType` 값을 외부 값으로 바꾸는 함수다. 키를 빼지
 * 않으므로 이 함수를 대신하지 못한다. 대화 기록의 시스템 메시지는 `stripExternalOnlyFields` 가 뺀다.
 *
 * @returns 뺄 것이 없으면 같은 참조. 원본은 바꾸지 않는다.
 */
export function narrowExternalNodeOutput<T>(
  value: T,
  nodeType: unknown,
  components: NodeComponentLookup,
): T {
  const narrowed = allowlistNodeOutputKeys(value);
  if (
    narrowed === null ||
    typeof narrowed !== 'object' ||
    !Object.hasOwn(narrowed, 'config') ||
    mayExposeConfig(nodeType, components)
  ) {
    return narrowed;
  }
  const out = { ...(narrowed as Record<string, unknown>) };
  delete out.config;
  return out as T;
}

/** 외부 수신자가 이 종류의 노드 `config` 를 받아도 되는지. 등록된 AI 아닌 노드만 그렇다. */
function mayExposeConfig(
  nodeType: unknown,
  components: NodeComponentLookup,
): boolean {
  if (typeof nodeType !== 'string') return false;
  const component = components.getComponent(nodeType);
  return component !== undefined && component.metadata.category !== 'ai';
}
