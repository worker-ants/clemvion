---
id: "CLE-NODE-OUTPUT-ECHO"
title: "노드 출력 규약 — 설정 에코"
type: "convention"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-OUTPUT"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-OUTPUT"]
area: "CLE-NODE"
content_hash: "d5a47e9b433549a13563399b344409a2f731111941a63b36898adf9003081c1d"
read_as: "approved"
task: null
source_paths: []
mirror_sha256: "c38551fb62a11e46bb3066fdf0f12c83159c2d2dbea88780c4be43511a15812e"
etag: "sha256-425e7a27de86191c6b74fc634e8dee244ffc9493929968ffe434e11119da5f92"
---
## 개요

이 문서는 [노드 출력 규약](CLE-NODE-OUTPUT.md) 의 하위 문서로 설정 에코(`NodeHandlerOutput.config`)에 무엇을 어떤 형태로 싣는지(Principle 7)를 정한다. `config` 와 `output` 을 나누는 기준은 부모 문서의 [Principle 1.1](CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다), 나가는 페이로드의 마스킹 방식은 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)이 정한다.

## Principle 7. 설정 에코 원칙

`NodeHandlerOutput.config` 에는 워크플로우를 만드는 사람이 설정한 원본 값(표현식 평가 전)을 그대로 싣는다. 표현식(`{{ ... }}`)이 들어간 필드는 평가 전 형태를 싣고, 평가 결과는 `output.*` 에 둔다.

다음 노드는 두 경로를 다르게 쓴다.

- `$node["X"].config.<field>`: 노드를 어떻게 설정했는가(원본 템플릿)
- `$node["X"].output.<field>`: 노드가 실제로 무엇을 만들고 썼는가(평가 결과)

규칙은 다음과 같다.

1. 마스킹은 나가는 곳(egress)에서만 한다. 표현식은 원문을 읽는다. `config` 는 `NodeExecution.outputData` 에 원문으로 저장하고, REST 응답(`redactStoredDataForResponse`)과 WebSocket 전송(`maskWireEnvelope`)에서만 가린다. 두 경로 모두 공용 `deepRedactSecrets*` 를 쓴다. 방식은 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)이 정한다. 외부 이벤트와 상태 조회에는 AI 노드의 `config` 를 싣지 않는다([실행 표면 §3.13](../CLE-API/CLE-API-EGRESS-SURFACE.md#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)).
2. 그래서 핸들러가 `config` 에 시크릿 평문을 싣지 않는 것이 상시 불변식이다. egress 는 키 이름 마스킹과 값 패턴 마스킹이 알아보는 값만 가린다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md#13-마스커의-종류)). DB 와 표현식은 원문을 본다.
3. `config` 와 `output` 이 겹치지 않는 것은 [Principle 1.1](CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다)의 핵심 전제다. 핸들러가 `context.rawConfig` 를 다시 싣는 방식으로 이를 지킨다. 엔진 쪽 요구사항(옛 레이블 `ENG-RC-01`~`04`)은 [노드 핸들러 계약 §원본 설정 노출 요구](../CLE-EXEC/CLE-EXEC-HANDLER.md#원본-설정-노출-요구)에 있고 인터페이스도 같은 문서에 있다.

### 싣는 값

항상 싣는 값은 사용자가 화면에서 설정한 비민감 값이다. 원본 형태로 싣는다.

- `method`, `url`(자격 증명을 뺀 원본), `queryType`, `mode`, `model`, `systemPrompt`(원본, `{{ }}` 포함 가능), `userPrompt`(원본), `subject`(원본), `body`(원본), `code`(원본 사용자 코드 본문, `code.config.code`), `breakCondition`(원본 식, `loop.config.breakCondition`), `fields`, `title`, `submitLabel`, `layout`, `items`, `columns`, `chartType`, `conditions`, `categories`, `iterationLimit`, `branchCount`, `maxTurns`, `maxCollectionRetries`, `outputFormat` 등.

`code.config.code` 는 `systemPrompt`·`userPrompt`·`body` 와 같은 부류인 사용자가 쓴 원본 텍스트다. `config.code` 에 그대로 싣는다(디버깅과 다음 노드 참조용, 비민감). 코드가 `expression-exclusions` 에 올라 있는 것은 표현식 평가 대상에서 뺀다는 뜻일 뿐이다. 싣지 않는다는 뜻이 아니다. 기준은 [Code 노드](../CLE-NODE-DATA/CLE-NODE-CODE.md)다.

Loop `breakCondition` 도 같다. 엔진은 이 식을 회차마다 다시 평가하므로 미리 평가하지 않는다. 핸들러는 원본 식을 `config.breakCondition` 에 그대로 싣는다. 기준은 [Loop 노드](../CLE-NODE-LOGIC/CLE-NODE-LOOP.md)다. [표현식 제외 키](../CLE-WF/CLE-WF-EXPR-ENGINE.md#표현식-제외-키)에 오른 키는 모두 평가에서만 빠지고 에코에서는 빠지지 않는다.

크기가 큰 값도 싣는다.

- `form.config.fields` 가 아주 커도 그대로 싣는다. 정의상 구조 정보다.
- `ai_agent.config.systemPrompt` 가 수천 줄이어도 그대로 싣는다. 디버깅에 쓴다.

### 싣지 않는 값

절대 싣지 않는 값은 다음과 같다.

- 자격 증명(password, apiKey, token, secret, OAuth 자격 증명)
- URL 에 박힌 자격 증명. `https://user:pass@host` 는 `https://host` 로 정리한다.
- 파일 업로드 원본 바이너리. 참조만 싣는다.

egress 값 마스킹이 이 금지를 한 번 더 막는다. 위 금지는 핸들러의 의무지만 핸들러가 놓치거나 자유 텍스트 필드(`code`, `systemPrompt`, `body` 등) 안에 자격 증명 리터럴이 들어 있으면 잡지 못한다. 그래서 `outputData` 가 응답이나 이벤트로 나갈 때 자격 증명 값 패턴(`Bearer …`, 자격 증명이 든 URI 등)을 `***` 로 바꾼다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md), [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md)). 이는 "그대로 싣는다" 원칙의 예외가 아니다. 금지 목록이 이미 자격 증명을 에코 대상에서 뺐고, 마스킹은 그 규칙을 나가는 곳에서 한 번 더 지키는 방어층이다. 마스킹은 자격 증명이 아닌 설정(코드 로직, 프롬프트 본문, 필드 정의)을 바꾸지 않는다. DB 는 원문을 그대로 둔다. 마스커와 스캐너의 깊이 상한, 경계 연산자, 표시 좌표계는 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)이 정한다.

### 원본 설정과 평가 결과

원본 설정과 평가 결과의 관계는 다음과 같다([Principle 1.1](CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다) 재확인).

- 원본 설정 필드는 `output` 에 복사하지 않는다.
- 표현식 평가 결과는 `output.*` 에 한 번만 둔다. 이름은 [8.2](CLE-NODE-OUTPUT.md#82-통일된-1차-이름)의 카테고리별 원칙을 따른다.
- 표현식을 쓰지 않는 필드(예: `mode`, `chartType`)는 원본과 평가 결과가 같다.

`context.rawConfig` 의 변경을 막는 규칙은 다음과 같다.

1. 엔진은 `Object.freeze` 를 적용한 얕은 스냅샷을 넘긴다. 최상위 필드를 바꾸면 strict 모드에서 TypeError 가 난다.
2. 얕은 동결이다. `rawConfig.headers.foo = '...'` 같은 중첩 객체 변경은 막지 못한다. 핸들러는 rawConfig 를 읽기 전용으로 다루고, 바꿔야 하면 `structuredClone` 으로 복제한다.

반대 방향의 규칙도 있다. 핸들러는 반환한 `config` 객체를 반환한 뒤 바꾸지 않는다. 엔진은 핸들러가 반환한 `config` 를 복사하지 않고 노드 출력 캐시(`structuredOutputCache`)에 참조 그대로 저장한다. 반환한 뒤 그 객체나 안의 중첩 객체를 바꾸면 캐시의 설정 에코도 함께 바뀌어 뒤 노드의 표현식이 바뀐 값을 읽는다. 이 계약은 `execution-context.service.ts` 의 `setStructuredOutput` 주석과 캐너리 테스트 두 건(어댑터가 `config` 를 그대로 넘기는지, 캐시가 반환값을 그대로 담는지)이 고정한다([Rationale](#설정을-원문으로-저장하고-나가는-곳에서만-가린다)).

### 명시 나열

설정 에코는 키를 하나씩 나열해서 만든다.

1. 권장 방식은 비민감 필드를 하나씩 적는 것이다. 아래 핸들러 구현 예를 따른다.
2. spread 로 싣지 않는다. `{ ...context.rawConfig }` 나 `{ ...rawConfig, ...overrides }` 형태를 금지한다. 이유는 [Rationale](#설정-에코를-명시-나열로-만드는-이유)에 있다.
3. 기준 구현은 `background.handler.ts` 의 명시 나열 블록(`notes`, `notifyOnFailure`, `maxDurationMs` 만 나열)이다. `background.handler.spec.ts` 의 자격 증명 누출 방지 테스트가 이를 강제한다. 이 테스트는 rawConfig 에 가상의 `apiKey` 를 넣어도 에코에 새지 않는지 확인한다.
4. 모든 노드 핸들러는 스키마의 비민감 필드를 항상 싣는다. 한 노드가 내는 모든 출력(정상 · 조건 · 에러 · 입력 대기 · 재개)에 같은 키를 싣는다. 기본값과 같거나 빈 배열이거나 그 실행 모드에서 쓰지 않는 필드라는 이유로 빼지 않는다. 노드마다 에코를 만드는 함수를 하나만 두고 스키마의 필드와 에코의 키가 같은지 테스트로 확인한다. 값이 `undefined` 여도 키를 둔다. 이런 키는 출력을 JSON 으로 저장하거나 내보낼 때 빠지므로 저장된 출력과 API 응답에는 보이지 않는다. 표현식으로 읽으면 `undefined` 다. 설정하지 않은 필드에 핸들러가 기본값을 채우는지, 채우지 않으면 동작이 어떤 값일 때와 같은지는 노드 문서의 출력 필드 표에 필드마다 적는다. 이런 필드는 선택 필드라 표에 `?` 를 붙인다([Principle 11](CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙) 규칙 2). 표에 적는 형식은 [설정 에코 표의 범례](#설정-에코-표의-범례)를 따른다.

핸들러 구현 예는 다음과 같다. 핸들러는 `context.rawConfig` 를 싣고, 평가한 값으로 동작한다.

```ts
async execute(input, config /* 평가된 설정 */, context /* { rawConfig, ... } */) {
  const evaluatedSubject = config.subject as string;          // "Hello Alice"
  const evaluatedBody = config.body as string;
  await sendMail({ subject: evaluatedSubject, body: evaluatedBody, ... });

  return {
    config: {
      // 원본을 싣는다. 사용자가 표현식으로 썼다면 "{{ name }}" 그대로.
      // 비민감 필드를 하나씩 적는다.
      integrationId: context.rawConfig?.integrationId,
      to: context.rawConfig?.to,
      subject: context.rawConfig?.subject,                    // "Hello {{ name }}"
      body: context.rawConfig?.body,
      bodyType: context.rawConfig?.bodyType,
    },
    output: {
      messageId: info.messageId,
      // 평가한 값. 다음 노드가 실제로 보낸 내용을 읽는다.
      subject: evaluatedSubject,
      body: evaluatedBody,
      bodyType: config.bodyType,
    },
  };
}
```

### 설정 에코 표의 범례

노드 문서의 출력 필드 표에서 `config.*` 행은 다음 범례를 따른다. 노드 문서는 아래 내용을 되풀이하지 않고 이 절을 링크한다.

- `config.*` 의 값은 표현식을 평가하기 전 원본이다. 평가 결과는 `output.*` 에 있다.
- 필드 이름 뒤의 `?` 는 사용자가 설정하지 않았고 핸들러가 기본값을 채우지 않아 값이 `undefined` 일 수 있다는 뜻이다. 키는 늘 실리지만 저장된 출력과 API 응답에는 보이지 않는다([명시 나열](#명시-나열) 규칙 4).
- `?` 가 붙은 행의 설명에는 설정하지 않았을 때의 동작만 한 구절로 적는다. 예: "설정하지 않으면 `false` 와 같다".
- 핸들러가 기본값을 채우는 필드는 `?` 없이 쓰고 그 기본값을 적는다.
- 타입 열에는 `undefined` 를 쓰지 않는다. 그 뜻은 `?` 가 나타낸다.

## 미결 사항

- **정보 추출기의 설정 에코 키 이름(Principle 7)**: 이 규약은 비민감 스키마 필드를 모두 항상 싣는다고 정한다. [정보 추출기 노드](../CLE-NODE-AI/CLE-NODE-EXTRACTOR.md)는 `outputSchema` 를 `schema` 키로 싣고 이를 미뤄 둔 알려진 결함으로 적는다. 결정 필요: 이 이름을 예외로 인정할지, 노드를 규약에 맞출지. Loop `breakCondition` 은 2026-11-12 에 싣기로 정했고 구현됐다(결정 NERV Task `CLE-T-QV1NFT`, 구현 `CLE-T-CYCGST`, `loop.handler.ts`). ForEach `errorPolicy` 는 핸들러가 이미 싣고 [ForEach 노드](../CLE-NODE-LOGIC/CLE-NODE-FOREACH.md) 출력 표 정리는 NERV Task `CLE-T-W0377J` 가 맡는다.
- **설정 에코를 만드는 함수(규칙 4)**: 함수를 따로 둔 노드는 AI 에이전트 · 정보 추출기 · 텍스트 분류기 · SOP 에이전트 · 워크플로우 호출이다. Switch · Database Query 를 비롯한 나머지 노드는 아직 핸들러 안에서 에코 객체를 바로 만든다. 결정 필요: 나머지 노드를 한 번에 옮길지, 노드를 고칠 때마다 옮길지.

## 구현 위치

- `codebase/backend/src/nodes/ai/conversation-config-echo.ts` (재개 출력이 이어받을 대기 출력이 없을 때 엔진이 쓰는 `conversationConfigEchoOf`. 노드 종류에 맞는 에코 함수를 고른다)
- `codebase/backend/src/nodes/ai/ai-agent/ai-agent-config-echo.ts` (`buildAiAgentConfigEcho`)
- `codebase/backend/src/nodes/ai/information-extractor/information-extractor-config-echo.ts` (`buildInformationExtractorConfigEcho`)
- `codebase/backend/src/nodes/ai/text-classifier/text-classifier.handler.ts` (`buildTextClassifierConfigEcho`)
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-output.ts` (`buildSopAgentConfigEcho`)
- `codebase/backend/src/nodes/flow/workflow/sub-workflow-error-output.ts` (`buildWorkflowConfigEcho`)

## Rationale

### 설정을 원문으로 저장하고 나가는 곳에서만 가린다

결정일: 2026-08-24

예전에는 `config` 를 "해석된 설정값(자격 증명 제거)" 으로 정의했다. 이 서술은 엔진 경계(`handler-output.adapter.ts`)가 저장 전에 마스킹한다는 전제에 기대고 있었다. 그 경계는 제거됐다. 저장 전에 가리면 `$node["X"].config.<field>` 가 리터럴 `****abcd` 를 읽는다. 이는 보이는 정보가 줄어드는 정도가 아니라 기능이 오염되는 문제였다. 그래서 `config` 는 원문으로 저장하고 REST·WebSocket 으로 나갈 때만 가리기로 했다. [응답 자격 증명 마스킹 §1.1](../CLE-API/CLE-API-EGRESS.md#11-egress-only)의 egress 전용 원칙과 같은 방향이다. 근거와 경위는 [실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md)의 R-5 에 있다. 같은 날 정리한 `_resumeState`·`_retryState` 의 자격 증명 제외 방식은 [포트 · 흐름 상태 · 에러](CLE-NODE-OUTPUT-FLOW.md#_resumestate--_retrystate-의-자격-증명-제외-방식)에 있다.

이 결정 전에는 마스킹이 `config` 의 새 사본을 만들었으므로 핸들러가 반환한 객체가 캐시에 남지 않았다. 이 결정 뒤로는 핸들러의 객체가 그대로 캐시에 남는다. 그래서 반환한 `config` 를 바꾸지 않는다는 규칙을 2026-11-28 에 [원본 설정과 평가 결과](#원본-설정과-평가-결과)에 적었다(NERV Task `CLE-T-GC9EZS`). 규칙을 적기 전부터 코드 주석과 캐너리 테스트가 이 계약을 고정하고 있었다.

### egress 값 마스킹을 방어층으로 둔 이유

결정일: 2026-08-17

"절대 싣지 않는다" 목록은 핸들러의 의무다. 하지만 핸들러가 놓치거나 자유 텍스트 필드 안에 자격 증명 리터럴이 박혀 있으면 이 의무만으로는 막지 못한다. 그래서 나가는 경로에서 값 패턴을 한 번 더 가린다. 새 예외를 만든 것이 아니라 같은 금지를 다른 층에서 한 번 더 지키는 것이다.

### 설정 에코를 명시 나열로 만드는 이유

spread 로 싣지 않는 이유는 세 가지다.

1. 자격 증명 누출 위험. 스키마에 새 민감 필드가 생기면 자동으로 노출된다.
2. 회귀를 알아채기 어렵다. 어떤 필드가 실리는지 단위 테스트로 명시해 검증할 수 없다.
3. 죽은 필드가 계속 실린다. 폐기 예정 필드가 자동으로 계속 나온다.

규칙 4 에 처음 적어 둔 보강 대상 필드(`switch.hasDefault`, `if-else.strictComparison`, `map.errorPolicy`, `foreach.errorPolicy`, `carousel.maxItems`, `chart.dataField` · `groupBy` · `colors`, `template.helpers`, `table.pagination`, `variable-modification.recordValues`)는 2026-11-07 에 코드와 대조하니 핸들러가 모두 싣고 있어서 목록을 지웠다(NERV Task `CLE-T-ETAZAT`). If/Else · Switch · 변수 수정 문서의 출력 예시와 필드 표는 같은 날 맞췄다(NERV Task `CLE-T-FZ6N7A`). 미설정 필드가 JSON 에서 빠진다는 점도 같은 날 규칙 4 와 Principle 11 규칙 2 에 적었다. Map · ForEach · Table · Carousel · Template 문서의 출력 필드 표를 이 형식에 맞추는 일은 NERV Task `CLE-T-W0377J` 가 맡는다.

2026-11-12 에 규칙 4 에 예외 목록(노드 · 필드 · 이유)을 두는 안을 검토하고 기각했다. [Loop 노드](../CLE-NODE-LOGIC/CLE-NODE-LOOP.md) 는 엔진이 `breakCondition` 을 직접 평가한다는 이유로 이 필드를 싣지 않는다고 적어 두었다. 표현식 평가에서 빼는 것과 에코에서 빼는 것은 다른 일이라서 Code `code` 처럼 싣기로 했다. 예외를 두면 다음 노드가 노드마다 어떤 필드가 빠지는지 따로 알아야 한다. 결정은 NERV Task `CLE-T-QV1NFT` 이고 구현은 `CLE-T-CYCGST` 에서 했다.

2026-11-14 에 [싣는 값](#싣는-값)에 Loop `breakCondition` 을 Code `code` 와 같은 경우로 적었다. 제외 목록만 보고 에코에서도 빠진다고 읽지 않도록 [표현식 제외 키](../CLE-WF/CLE-WF-EXPR-ENGINE.md#표현식-제외-키)와 [노드 핸들러 계약](../CLE-EXEC/CLE-EXEC-HANDLER.md#표현식-컨텍스트-구성)의 제외 목록에도 같은 설명을 한 줄씩 더했다(NERV Task `CLE-T-V462FA`). 동작은 바뀌지 않는다.

2026-11-13 에 Principle 7 의 작업 레이블 표기를 지웠다. 한 작업 안에서 쓰던 레이블이라 다른 문서에서는 뜻을 알 수 없다. 동작은 바뀌지 않는다.

### AI 노드도 모든 출력에 모든 필드를 싣는다

결정일: 2026-12-31

AI 에이전트 · 정보 추출기 · 텍스트 분류기는 규칙 4 와 다르게 일부 필드를 뺐다. 시스템 컨텍스트 두 필드는 기본값과 같으면 빼고 빈 배열도 뺐다. AI 에이전트와 정보 추출기는 같은 노드인데도 출력 케이스마다 싣는 필드가 달랐고 메모리 필드는 어느 출력에도 없었다. 다음 노드의 표현식을 쓰는 사람은 케이스마다 어떤 필드가 있는지 따로 알아야 했고 대기 화면은 정보 추출기의 최대 턴 수를 읽지 못했다. 그래서 예외를 두지 않고 규칙 4 대로 늘 싣는다(NERV Task `CLE-T-GTMPK5`). SOP 에이전트도 설정하지 않은 필드의 키를 빼고 있어서 함께 맞춘다. 규칙은 모든 노드에 적용한다.

모델 설정 ID 와 통합 ID 도 싣는다. 설정을 가리키는 ID 이고 자격 증명이 아니라서 [비민감 필드](#명시-나열)다.

이 규칙은 저장된 출력과 에디터, 다음 노드의 표현식이 읽는 `config` 에 적용한다. 외부로 나가는 AI 노드 설정의 범위는 에코 규칙과 나눠서 외부 표면에서 정한다. 2027-01-01 에 외부 출구에서는 AI 노드의 `config` 를 키째 빼기로 했다([근거](../CLE-API/CLE-API-EGRESS-SURFACE.md#ai-노드의-설정과-시스템-메시지를-외부에서-뺀-이유), NERV Task `CLE-T-1E6YFR`). 그래서 에코하는 필드가 늘어도 외부 계약은 넓어지지 않는다.

빈 배열을 빼던 이유는 "설정하지 않음" 을 "비어 있음" 으로 오해하지 않게 하려는 것이었다. 지금은 저장한 값이 `[]` 이면 `[]` 를 싣고 설정하지 않았으면 `undefined` 라서 두 경우가 구분된다.

기각한 대안은 둘이다. 예외 목록을 두는 안은 [2026-11-12 의 기각](#설정-에코를-명시-나열로-만드는-이유)을 뒤집을 새 근거가 없다. 빠진 필드만 케이스마다 더하는 안은 스키마에 필드가 생길 때 다시 어긋난다.

### 출력 표의 설정 에코 범례를 이 문서에 둔다

결정일: 2026-11-19

노드 문서마다 출력 필드 표의 `config.*` 행에 "원본을 그대로 싣는다", "미설정이면 키가 JSON 에서 빠진다" 같은 같은 설명을 길게 되풀이했고 문서마다 문구가 조금씩 달랐다. 일부 문서는 타입 열에 `undefined` 를 적었다. 그래서 범례를 [설정 에코 표의 범례](#설정-에코-표의-범례) 한 곳에 두고 노드 문서는 링크와 필드별 미설정 동작만 적게 했다(NERV Task `CLE-T-C9900V`). 에코하는 키와 동작은 바뀌지 않는다.

기각한 대안은 둘이다. 부모 문서 [Principle 11](CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙)에 범례를 두는 안은 설정 에코 규칙과 범례가 두 문서로 갈린다. 노드 문서마다 설명을 그대로 두는 안은 사본마다 문구가 다시 갈린다.

