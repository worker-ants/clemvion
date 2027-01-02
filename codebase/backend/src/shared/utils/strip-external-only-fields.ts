/**
 * 외부 수신자에게 보내지 않는 값을 깊이와 상관없이 뺀다. 대상은 셋이다.
 *
 * - debug 전용 필드({@link EXTERNAL_STRIPPED_FIELDS})
 * - SOP 문의의 담당자 승인 기록({@link isSopCaseApproval})
 * - AI 노드 대화 기록의 시스템 메시지({@link withoutSystemMessages})
 *
 * ## `llmCalls`
 *
 * `llmCalls` 는 LLM provider 와의 원본 요청/응답(시스템 프롬프트·대화 이력·tool 정의·
 * 사용자 입력)을 운반한다. 워크스페이스 인증·ownership 으로 게이트된 **내부 WS 채널**
 * (`execution:{executionId}`)에만 전달하고, 외부로 나가는 모든 표면에서는 제거한다.
 *
 * SoT: `spec/5-system/6-websocket-protocol.md` §4.4 `llmCalls[]` strip 결정
 * (+ EIA **§6.2**(waiting — 실제로 샜던 절)·§6.5·§R17, chat-channel CCH-MP-01).
 *
 * ## 왜 공유 유틸인가 — 같은 데이터에 출구가 둘 이상이다
 *
 * 처음엔 이 로직이 `websocket.service.ts` 안에만 있었고, fanout(SSE·webhook·chat-channel)
 * 만 막았다. 그런데 **같은 `iext_*`/`itk_*` 토큰으로 접근하는 REST 스냅샷**
 * (`GET /api/external/executions/:id` → `InteractionService.getStatus`)이 같은
 * `nodeOutput.meta.turnDebug[].llmCalls[]` 를 그대로 돌려주고 있었다 — 그쪽은
 * `deepRedactSecrets` 만 거치는데 그건 **값 마스킹**이지 필드 제거가 아니다
 * (`12_06_21` cross_spec CRITICAL 1, 테스트로 실증).
 *
 * 한 출구를 막고 나머지를 세지 않는 것이 이 결함의 반복 형태라, 처방을 한 곳에 두고
 * **모든 외부 출구가 같은 것을 부르게** 한다.
 *
 * ## ⚠️ 이 함수만 부르는 것은 절반이다 — 값 마스킹을 짝으로 걸어라
 *
 * 여기는 **필드 삭제**만 한다. 외부 표면은 그것과 별개로 **값 마스킹**(API 키·토큰 등
 * secret *패턴*)이 필요하고, 둘은 서로를 대신하지 못한다. 새 표면을 만든다면 자기
 * 형태에 맞는 짝을 반드시 함께 건다:
 *
 * | 표면 형태 | 마스커 | 판정 | 마스크 토큰 | 상한 |
 * |---|---|---|---|---|
 * | REST 스냅샷 | `deepRedactSecrets` | 키 **+ 값** 패턴 | `'***'` | `MAX_REDACT_DEPTH` (`>=`) |
 * | WS fanout | `sanitizePayloadForWs` | **키 패턴만** | `'[REDACTED]'` | `MAX_SANITIZE_DEPTH` (`>`) |
 *
 * 둘은 세 축(판정 범위·토큰·경계 연산자)이 다르다 — **한쪽 테스트가 다른 쪽을 대신하지
 * 못한다**는 뜻이다. 실제로 두 깊이 sweep 의 판별 구간이 갈렸다(`14_55_29` W1).
 * WS 의 `'[REDACTED_DEPTH]'` 는 마스킹이 아니라 **깊이 초과** 표식이라 위 열과 별개다.
 *
 * 두 합성을 공용 헬퍼 하나로 접지 **않은** 이유: WS 는 마스킹이 wire/fanout 분기보다
 * **위에서** 한 번 돌아(내부 wire copy 도 같은 결과를 쓴다) 출구별 합성이 아니고,
 * 마스커·토큰·경계 연산자가 REST 와 다르다. 접으면 호출자가 하나뿐인 헬퍼가 되면서
 * 이름이 "외부 표면 정본 레시피" 로 읽혀 WS 형태에는 틀린 안내가 된다
 * (`15_58_26` architecture W2 — 실측 후 이 표로 대체).
 *
 * ## 계약
 *
 * - **입력을 변형하지 않는다.** 내부 WS wire 는 full payload 를 그대로 유지해야 한다.
 * - **lazy clone-on-write** — 제거가 실제로 일어나기 전에는 아무것도 할당하지 않고,
 *   변경이 없는 서브트리는 입력을 그대로(동일 참조) 돌려준다.
 * - `maxDepth` **값**은 호출부가 명시한다. 각 표면이 자기 자매 sanitizer 와 같은 상한을
 *   쓰게 해서, 두 상한이 조용히 갈라지는 것을 막는다.
 *
 * ## 경계 연산자는 이 함수가 `>` 로 고정한다 — 자매와 다를 수 있다
 *
 * 초판 JSDoc 은 "호출부가 자매와 **같은 값·같은 경계 연산자**를 쓴다" 고 적었는데,
 * REST 호출부의 자매 `deepRedactSecrets` 는 `>=` 다 — **계약이 지켜지지 않는 채로
 * 문서만 그렇게 말하고 있었다** (`14_30_35` architecture/requirement W3).
 *
 * 실제 성질은 이렇다: 연산자는 이 함수가 항상 `>` 로 고정하고, 자매가 `>=` 로 한 단계
 * 먼저 멈추더라도 **그 경계에서 서브트리를 non-object 로 collapse**(`'[REDACTED_DEPTH]'`
 * / `'***'`)한다. 즉 안전의 근거는 "연산자가 같다" 가 아니라 **"그 깊이에서는 둘 중
 * 하나가 객체를 없앤다"** 다.
 *
 * **순서와 무관하다** — 자매가 먼저 돌면 이 함수가 도달했을 때 이미 볼 것이 없고, 이 함수가
 * 먼저 돌면(REST 의 `stripAndRedact`) 상한 밖 서브트리는 손대지 않은 채 남았다가 뒤이어
 * 자매가 collapse 한다. 어느 쪽이든 그 깊이의 raw 내용은 나가지 않는다.
 * (초판은 "자매가 **먼저** collapse 하니 안전" 이라 적어 **한쪽 순서만** 설명했는데, REST
 * 호출부가 정확히 반대 순서였다 — `14_55_29` architecture/documentation W2.)
 *
 * ## 비용 (실측)
 *
 * 호출부는 이 payload 를 이미 한 번 완전 순회한다(`sanitizePayloadForWs` /
 * `deepRedactSecrets`) — 즉 순회가 두 번이다. 8턴 `turnDebugHistory` waiting payload
 * A/B(N=3000, emit 전체): 옛 depth-1 strip **0.0112** → 재귀 strip **0.0314 ms/emit**
 * (2.80배, +20.2 µs).
 *
 * 두 pass 를 하나로 합치지 않은 이유: 자매 sanitizer 는 **wire/fanout 분기 이전**에 돌아
 * 두 채널이 공유하는데, 내부 WS 채널은 `llmCalls` 를 받아야 한다. 합치려면 그 함수에
 * 채널 개념을 넣어야 하고 credential 마스킹·캐시·depth 캡 의미를 건드린다 — 20 µs 를
 * 아끼려고 마스킹 로직을 흔들 이유가 없다.
 *
 * > 이 실측·근거는 종전 `websocket.service.ts` JSDoc 에 있었는데 공유 유틸로 옮기면서
 * > **딸려오지 않았다**. 하필 그 시점에 두 번째 호출자(REST)가 같은 트레이드오프를 지게
 * > 됐는데 문서가 비어 있었다 (`14_30_35` performance W2).
 *
 * ### 시스템 메시지 규칙을 더한 비용 (2027-01-01)
 *
 * 측정 조건: `stripExternalOnlyFields` 하나만 쟀다. 한 번에 3,000회(500턴과 1,000행은 400회) 부르는 묶음을 15번 재서
 * 묶음 평균의 중앙값을 썼다. Node 26.12.1, Apple M3 Pro.
 *
 * 시스템 메시지를 빼는 비용은 `result` 마다 배열을 한두 번 더 도는 것뿐이라 순회 시간에 견주어 작다.
 *
 * | 이벤트 | 크기 | 더하기 전 | 더한 뒤 |
 * |---|---|---|---|
 * | 대화 10턴(`input` · `output` 에 같은 기록) | 29KB | 0.012ms | 0.012ms |
 * | 대화 100턴 | 220KB | 0.108ms | 0.114ms |
 * | 대화 500턴 | 1MB | 0.53ms | 0.56ms |
 * | 대화가 없는 표 1,000행 | 53KB | 0.22ms | 0.22ms |
 *
 * ### 캐시와 문자열 선판정을 넣지 않은 이유 (2027-01-02, NERV Task CLE-T-C7JB5T)
 *
 * 측정 조건: `emitExecutionEvent` 전체를 쟀다. 30~200회 발행하는 묶음을 12번 재서 평균의 중앙값을 썼다.
 * Node 26.12.1, Apple M3 Pro. 캐시는 이벤트의 최상위 값마다 결과를 객체 참조로 기억하는 방식이고
 * 선판정은 JSON 문자열에 뺄 값의 표지가 없으면 순회를 건너뛰는 방식이다.
 *
 * | 이벤트 | 지금 | 캐시 | 선판정 | 순회 없음 |
 * |---|---|---|---|---|
 * | AI 대기 10턴 | 0.78ms | 0.79ms | 1.07ms | 0.68ms |
 * | AI 대기 40턴 | 2.42ms | 2.42ms | 3.15ms | 2.00ms |
 * | 표 1,000행 | 2.50ms | 2.49ms | 1.74ms | 1.58ms |
 * | 같은 표를 새 이벤트로 되풀이 | 2.47ms | 1.58ms | 1.74ms | 1.58ms |
 *
 * - 캐시는 같은 객체를 다시 보낼 때만 빨라진다. AI 이벤트는 턴마다 새 객체라 이득이 없다. 게다가 한 번 보낸
 *   객체를 엔진이 나중에 고치면 옛 결과가 나가서 그때 더한 값이 빠지지 않을 수 있다. 줄어드는 1ms 미만의 시간과 바꾸지 않는다.
 * - 선판정은 AI 이벤트를 1.3배 느리게 한다. 표만 든 이벤트는 0.8ms 빨라진다. 뺄 값의 종류가 늘 때마다 문자열
 *   표지도 함께 고쳐야 하고 하나라도 빠뜨리면 그 값이 밖으로 나간다.
 *
 * ## 순환 참조
 *
 * 다루지 않는다 — 이 payload 는 직후 `JSON.stringify` 로 직렬화되므로 순환이 있으면
 * 어차피 거기서 `TypeError` 로 죽는다. 실패 시점이 앞당겨질 뿐 새 실패 모드가 아니고,
 * 방문 집합을 들고 다니는 비용만 는다.
 */
export const EXTERNAL_STRIPPED_FIELDS = ['llmCalls'] as const;

/**
 * SOP 에이전트 노드 출력의 `cases[].approval`(담당자 승인 기록)인지 본다. 고객에게는 보내지 않는다
 * (CLE-SOP-APPROVAL 「넘김과 노드 출력」).
 *
 * `approval` 은 워크플로 작성자도 쓸 만한 이름이라 승인 요청 ID 가 든 객체만 뺀다. 내부 화면에는 값 마스킹을 거친
 * 값이 가야 하므로 원문을 남기는 목록을 겸하는 {@link EXTERNAL_STRIPPED_FIELDS} 에는 넣지 않는다.
 */
function isSopCaseApproval(key: string, value: unknown): boolean {
  return (
    key === 'approval' &&
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).approvalRequestId === 'string'
  );
}

function isSystemMessage(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as Record<string, unknown>).role === 'system'
  );
}

/**
 * `result` 값 바로 아래 `messages` 배열에서 시스템 메시지를 뺀다. 작성자가 AI 노드에 적은 시스템 프롬프트가 들어 있다
 * ([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)). 뺄 것이 없으면 입력을 그대로 돌려주고, 모두 빠지면 빈 배열을 남긴다.
 *
 * 노드 종류가 아니라 모양으로 찾는다. AI 노드의 출력은 다음 노드의 입력 · 반복과 병합의 결과 · 실행 결과로 복사되고
 * 그 자리에서는 어느 노드의 값인지 알 수 없다. `result` 밖의 `messages` 는 작성자의 업무 데이터일 수 있어 건드리지 않는다.
 */
function withoutSystemMessages(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return result;
  const messages = (result as Record<string, unknown>).messages;
  if (!Array.isArray(messages) || !messages.some(isSystemMessage)) {
    return result;
  }
  return { ...result, messages: messages.filter((m) => !isSystemMessage(m)) };
}

/**
 * 파일 머리에 적은 세 가지를 **어느 깊이에서든** 뺀 값을 돌려준다.
 *
 * @param maxDepth 이 깊이를 **초과**하면 그 아래는 손대지 않는다. 호출부는 자매
 *   sanitizer(`sanitizePayloadForWs` 의 `MAX_SANITIZE_DEPTH`, `deepRedactSecrets` 의
 *   `MAX_REDACT_DEPTH`)와 **같은 값**을 넘긴다. 경계 연산자·실행 순서에 대한 정확한
 *   성질은 위 §"경계 연산자는 이 함수가 `>` 로 고정한다" 참조.
 */
export function stripExternalOnlyFields<T>(value: T, maxDepth: number): T {
  return stripDeep(value, 0, maxDepth) as T;
}

function stripDeep(value: unknown, depth: number, maxDepth: number): unknown {
  if (depth > maxDepth) return value;

  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const s = stripDeep(value[i], depth + 1, maxDepth);
      if (s !== value[i]) out ??= value.slice();
      if (out !== null) out[i] = s;
    }
    return out ?? value;
  }
  if (value === null || typeof value !== 'object') return value;

  const obj = value as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(obj)) {
    if (
      (EXTERNAL_STRIPPED_FIELDS as readonly string[]).includes(k) ||
      isSopCaseApproval(k, v)
    ) {
      out ??= { ...obj };
      delete out[k];
      continue;
    }
    const s = stripDeep(
      k === 'result' ? withoutSystemMessages(v) : v,
      depth + 1,
      maxDepth,
    );
    if (s !== v) {
      out ??= { ...obj };
      // bracket 대입 금지 — `__proto__` 면 접근자를 타 프로토타입을 갈아친다(CWE-1321).
      //
      // 실측: 방어는 위의 **스프레드**가 한다(`{...obj}` 는 CreateDataProperty 라 own
      // `__proto__` 를 옮기고, 그 own 속성이 상속 접근자를 가린다). 빈 `{}` 에서만 오염이
      // 일어난다. 아래 `defineProperty` 는 `out` 생성 방식이 바뀌어도 접근자를 타지 않게
      // 하는 **중복 방어**다 — 회귀는 `__proto__` 테스트가 잡는다(스프레드를 `{}` 로
      // 되돌리는 뮤턴트에서 RED 확인).
      Object.defineProperty(out, k, {
        value: s,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out ?? value;
}
