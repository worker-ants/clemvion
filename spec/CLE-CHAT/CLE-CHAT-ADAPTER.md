---
id: "CLE-CHAT-ADAPTER"
title: "채팅 채널 어댑터 규약"
type: "convention"
version: 25
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-CHAT"
ancestors: ["CLE-VISION", "CLE-IX", "CLE-CHAT"]
area: "CLE-CHAT"
content_hash: "4a7907ba79c37e671f672335fc37056551cd2983b48c8078d69bf6a4a75917ac"
read_as: "approved_fallback"
task: "CLE-T-4E7W5Y"
source_paths: ["spec/conventions/chat-channel-adapter.md"]
mirror_sha256: "9328a73813a16a1630442d9c8106298171a7ae26a0507bfdae7c0eb930c7e3a5"
etag: "sha256-c70bfff3290316a5f23d9133b11b671b4bda740eea70bd740e11c4cfc697f8c0"
---
> 구현 상태: 구현됨 · 원문: `spec/conventions/chat-channel-adapter.md` · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 규약은 외부 메신저(Telegram, Slack, Kakao 등)마다 있는 채널 어댑터(`ChatChannelAdapter`)가 구현해야 하는 함수 시그니처와 데이터 타입 계약을 정한다. 모든 채널 어댑터가 이 인터페이스를 지키면 [채팅 채널](CLE-CHAT-CORE.md) 의 시스템 동작과 저절로 맞는다.

채널 어댑터가 여러 채널 프로바이더에 공통으로 따르는 동작도 여기서 정한다. 이벤트별 렌더 매핑, 실행 실패 안내 분류 알고리즘, Form 입력 흐름(네이티브 모달과 다단계 질문), SOP 확인 카드와 선택지다. 프로바이더별 API 호출, 길이 한도, escape, 모달 수용 필드 타입 같은 세부는 [Telegram 어댑터](CLE-CHAT-TELEGRAM.md), [Slack 어댑터](CLE-CHAT-SLACK.md), [Discord 어댑터](CLE-CHAT-DISCORD.md) 가 정한다. 이 문서에서 단독으로 쓴 「프로바이더」 는 채널 프로바이더를 뜻한다.

다음은 다른 문서가 정한다. `Trigger.config.chatChannel` 필드 계약과 안내 문구 기본값은 [채팅 채널 데이터와 흐름](CLE-CHAT-DATA.md) 이, 요구사항·봇 토큰 재발급 API·인바운드 응답 계약은 [채팅 채널](CLE-CHAT-CORE.md) 이, External Interaction API(EIA) 이벤트 페이로드는 [EIA 알림 웹훅](../CLE-IX/CLE-EIA-NOTIFY.md) 이 정한다.

## 규칙

1. 모든 채널 어댑터는 [채널 어댑터 인터페이스](#채널-어댑터-인터페이스) 의 필수 함수를 구현한다. 선택 함수(`revokeBotToken?`, `enrichInbound?`, `defaultInteractionResponse?`, `handshakeResponse?`, `ackDroppedUpdate?`, `openFormModal?`, `buildFormSubmissionResponse?`)는 프로바이더가 해당 기능을 지원할 때만 구현한다.
2. `parseUpdate`, `renderNode`, `escapeControlText`, `defaultInteractionResponse`, `handshakeResponse`, `buildFormSubmissionResponse` 는 순수 함수다. DB 에 접근하지 않고 외부 API 를 부르지 않는다. 부수 효과는 `setupChannel`, `teardownChannel`, `sendMessage`, `ackInteraction`, `ackDroppedUpdate`, `revokeBotToken`, `enrichInbound`, `openFormModal` 이 맡는다. 외부 API 로 알아내야 하는 update 정보는 `parseUpdate` 뒤에 `enrichInbound` 가 채운다.
3. `parseUpdate` 는 해석할 수 없거나 무시할 update 에 `null` 을 돌려준다. `null` 의 뜻은 "채널 어댑터가 해석하지 않음" 하나뿐이다. 안내 메시지를 보낼지는 호출자(`HooksService`)가 raw body 의 프로바이더 메타(예: Telegram `chat.type`, `from.is_bot`)를 보고 정한다.
4. `setupChannel` 은 같은 설정으로 다시 불러도 등록이 깨지지 않아야 한다(멱등). 이 멱등은 발급 시크릿 값이 그대로라는 뜻이 아니다([setupChannel 멱등의 뜻](#setupchannel-멱등의-뜻)).
5. `setupChannel` 이 자격 증명 거부로 실패하면 던지는 `Error` 에 `code: 'BOT_TOKEN_INVALID'` 를 싣는다. `teardownChannel` 은 best-effort 라 실패를 경고 로그로만 남기고 이 판별의 대상이 아니다. 호출자는 `err.code === 'BOT_TOKEN_INVALID'` 정확 일치로만 분류하고 `message` 를 해석하지 않는다([setupChannel 실패 판별](#setupchannel-실패-판별)).
6. `renderNode` 의 입력은 `EiaEvent | ChatChannelInternalEvent` union 이다. 구현체는 `event.type` 으로 나눈다. 새 이벤트를 받으려면 새 함수가 아니라 union variant 를 더한다(R-CCA-7).
7. 제어 안내(control-plane message)를 `renderNode` 를 거치지 않고 보낼 때 호출자는 발송 직전 `escapeControlText` 로 escape 한다. `renderNode` 출력은 렌더러가 이미 escape 했으므로 `sendMessage` 가 다시 escape 하지 않는다.
8. 실행 실패 안내는 프로바이더와 무관한 순수 함수 `classifyExecutionFailure` 하나로 분류한다. 입력은 `error.code` 와 `error.details.statusCode` 뿐이다([실행 실패 안내 분류](CLE-CHAT-ADAPTER-RENDER.md#실행-실패-안내-분류)).
9. Form 입력 대기는 [Form 입력 흐름](#form-입력-흐름) 을 따른다. 네이티브 모달 조건에 맞지 않으면 모든 채널 어댑터가 같은 다단계 질문을 쓴다.
10. 봇 토큰과 인바운드 서명 자료는 시크릿 저장소 참조로만 들고 다닌다. 평문을 설정 JSON, 로그, metric 에 내놓지 않는다. `SetupResult.issuedInboundSigning` 한 번만 예외다. 클라이언트가 만든 실패 문장은 `chat_channel_last_error` 에 저장되고 로그에도 남는다. 그래서 프로바이더 API 클라이언트(`providers/<프로바이더>/<프로바이더>-client.ts`)는 그 문장(fetch 예외, API 호출 재시도 소진 사유)을 돌려주거나 로그에 남기기 전에 그 호출에 쓴 봇 토큰을 지운다(알려진 비밀 치환, `replaceKnownSecret`, [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md) §1.1). 지우는 대상은 토큰과 글자 그대로 같은 부분과 양끝 공백을 뗀 토큰이다(fetch 는 헤더 값 양끝 공백을 떼고 원문에 싣는다). 프로바이더가 돌려준 4xx 본문은 실패 판별(규칙 5, 「setupChannel 실패 판별」)의 입력이라 바꾸지 않는다. 호출자가 `message` 를 해석하지 않는다는 규칙과는 다른 층이다(클라이언트가 `code` 를 정하는 단계다). 본문의 설명 문구는 `chat_channel_last_error` 와 로그에 원문대로 남는다. 치환 범위는 이 규칙이 정본이고 근거는 [R-CCA-19](#r-cca-19-알려진-비밀-치환은-클라이언트가-만든-문장에만-한다) 에 있다. 트리거 응답으로 나갈 때의 마스킹은 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md#310-트리거-응답의-마지막-오류) 이 정한다.
11. `sendMessage` 는 프로바이더별 고정 URL 만 부른다. 사용자가 정하는 URL 은 쓰지 않는다(SSRF(Server-Side Request Forgery) 차단). 인바운드 본문이 준 URL 을 부르는 채널 어댑터(지금은 Slack `ackInteraction` 의 `response_url` 하나)는 프로바이더의 고정 호스트인지 먼저 확인하고 리다이렉트를 따라가지 않는다([Slack 어댑터 「response_url 허용 주소」](CLE-CHAT-SLACK-OUTBOUND.md#response_url-허용-주소)). 서명 비밀을 트리거 작성자가 넣으므로 서명을 통과한 본문도 주소의 근거가 되지 않는다.
12. 채널 프로바이더 식별자(`provider`)는 소문자 kebab-case 이고 [채널 어댑터 레지스트리](#채널-어댑터-레지스트리) 에 등록한다.
13. 인터페이스를 바꾸면 관련 문서를 함께 고친다([변경 관리](#변경-관리)).
14. 프로바이더 API 클라이언트는 실패를 `ok: false` 표지로 돌려주고 채널 어댑터는 이 표지로 실패를 판정한다. 실패한 `sendMessage` 는 throw 하고 `setupChannel` 의 하위 호출 실패는 `setupChannel` 실패다([클라이언트 실패 판정](#클라이언트-실패-판정), [R-CCA-11](CLE-CHAT-ADAPTER-SETUP.md#r-cca-11-클라이언트-실패는-okfalse-표지로-판정한다)).
15. SOP 에이전트 노드의 확인 카드와 선택지는 [SOP 확인 카드와 선택지](#sop-확인-카드와-선택지) 를 따른다. 카드 응답에는 렌더한 카드의 키를 콜백 데이터에서 그대로 옮기고, 대기 중인 카드에서 빠진 키를 채우지 않는다.

## 하위 문서

이 규약은 다음 하위 문서로 나뉜다. 이 문서에는 요구사항 줄이 없어 요구사항 번호 목록은 비어 있다.

| 하위 문서 | 맡는 내용 | 요구사항 |
|---|---|---|
| [인터페이스와 함수 책임](CLE-CHAT-ADAPTER-IFACE.md) | `ChatChannelAdapter` 시그니처, 함수 책임 표, 인터랙션 기본 응답과 수신 확인, 인터랙션 기본 응답 타입 | 없음 |
| [채널 등록 실패와 토큰 폐기](CLE-CHAT-ADAPTER-SETUP.md) | `setupChannel` 멱등의 뜻, 실패 판별(`BOT_TOKEN_INVALID`), 클라이언트 실패 판정(`ok: false`), 이전 봇 토큰 폐기 | 없음 |
| [이벤트와 데이터 타입](CLE-CHAT-ADAPTER-TYPES.md) | `EiaEvent`, `ChatChannelInternalEvent`, `ChannelUpdate`, `ChannelMessage`, `ChatChannelConfig`, `SetupResult`·`SendResult` | 없음 |
| [이벤트 렌더와 실패 안내](CLE-CHAT-ADAPTER-RENDER.md) | 이벤트별 렌더 매핑, 시각형 렌더 입력, 긴 본문 나누기, 실행 실패 안내 분류 | 없음 |
| [Form 입력 흐름](CLE-CHAT-ADAPTER-FORM.md) | 네이티브 모달 경로, 다단계 질문, 네이티브 모달 타입 | 없음 |

## 채널 어댑터 인터페이스

→ [채팅 채널 어댑터 규약 — 인터페이스와 함수 책임](CLE-CHAT-ADAPTER-IFACE.md#채널-어댑터-인터페이스)

### 인터랙션 기본 응답과 수신 확인

→ [채팅 채널 어댑터 규약 — 인터페이스와 함수 책임](CLE-CHAT-ADAPTER-IFACE.md#인터랙션-기본-응답과-수신-확인)

### setupChannel 멱등의 뜻

→ [채팅 채널 어댑터 규약 — 채널 등록 실패와 토큰 폐기](CLE-CHAT-ADAPTER-SETUP.md#setupchannel-멱등의-뜻)

### setupChannel 실패 판별

→ [채팅 채널 어댑터 규약 — 채널 등록 실패와 토큰 폐기](CLE-CHAT-ADAPTER-SETUP.md#setupchannel-실패-판별)

#### 클라이언트 실패 판정

→ [채팅 채널 어댑터 규약 — 채널 등록 실패와 토큰 폐기](CLE-CHAT-ADAPTER-SETUP.md#클라이언트-실패-판정)

## Form 입력 흐름

→ [채팅 채널 어댑터 규약 — Form 입력 흐름](CLE-CHAT-ADAPTER-FORM.md#form-입력-흐름)

## SOP 확인 카드와 선택지

[SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)는 확인 카드와 선택지를 입력 대기 출력에 싣는다. 카드 · 선택지의 모양과 응답 계약은 [확인 카드와 선택지](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#확인-카드)가 정한다. 채팅 채널은 대기 표면을 `ai_conversation` 으로 합치지 않고 받는다([인터랙션 타입 레지스트리 — 서버 안 소비자](../CLE-IX/CLE-IX-TYPES.md#서버-안-소비자-채팅-채널)). [이벤트별 렌더 매핑](CLE-CHAT-ADAPTER-RENDER.md#이벤트별-렌더-매핑)의 입력 대기 행과 [이벤트와 데이터 타입](CLE-CHAT-ADAPTER-TYPES.md)의 `interactionType` 에도 아래 두 경우를 더한다.

### 확인 카드

`waiting_for_input` 의 `interactionType` 이 `sop_confirmation` 이면 `conversationConfig.pendingConfirmations` 의 카드마다 메시지 하나를 실린 순서대로 보낸다.

| 부분 | 내용 |
|---|---|
| 머리 | `procedureName`. 승인 수준(`level: 'approve'`)이면 `sopApprovalNotice` 를 붙인다. 확정 버튼이 없는 카드에는 붙이지 않는다 |
| 요약 | `summary`. `null` 이면 `sopNoSummary` |
| 값 | `values` 를 한 줄에 하나씩 `label: value` 로 적는다. 문자열이 아닌 값은 JSON 으로 적는다. `aiGenerated` 면 `sopAiGeneratedMark`, `needsCheck` 면 `sopNeedsCheckMark` 를 붙인다 |
| 버튼 | 확정(`sopConfirmLabel`) · 취소(`sopCancelLabel`). 수정 버튼은 1단계에 없다. 카드에 `allowedDecisions` 가 있으면 그 배열에 있는 버튼만 단다. 승인 대기 카드에는 취소만 단다([SOP 승인 요청 「고객에게 보이는 것」](../CLE-SOP/CLE-SOP-APPROVAL.md#고객에게-보이는-것)) |

- 그 턴의 응답 문장은 `execution.ai_message` 로 이미 보냈다. 카드에 다시 싣지 않는다(R-CCA-6).
- 카드 문구는 렌더러의 escape 와 멘션 알림 끄기를 거친다. 길면 [긴 본문 나누기](CLE-CHAT-ADAPTER-RENDER.md#긴-본문-나누기)대로 나누고 버튼은 마지막 조각에 단다.

### 카드 응답

- 버튼의 콜백 데이터는 `sc:<결정>:<version>:<caseId>:<actionId>` 다. 결정은 확정 `c`, 취소 `x` 다. 값은 그 카드의 `version` · `caseId` · `actionId` 그대로다.
- `HooksService` 는 `button_callback` 의 콜백 데이터가 `sc:` 로 시작하면 EIA 명령 `submit_form` 을 부른다. 명령의 `data`(노드가 받는 `formData`)는 `{ decision: 'confirm' | 'cancel', caseId, actionId, version }` 이고 값은 콜백 데이터에서 옮긴다.
- 명령을 부르기 전에 그 실행의 지금 대기 출력에 `conversationConfig.pendingConfirmations` 가 있는지 본다. 없으면(Form 노드처럼 다른 노드가 기다리는 중이거나 카드를 이미 처리함) 명령을 부르지 않고 버린 update 의 수신 확인만 한다. 있으면 카드 키가 지금 카드와 달라도 그대로 보낸다(아래 옛 카드 항목).
- 콜백 데이터를 해석할 수 없으면 명령을 부르지 않고 버린 update 의 수신 확인(`ackDroppedUpdate`)만 한다.
- 옛 카드의 응답처럼 요청 건 · 보류 action · 버전이 지금과 다른 응답은 노드가 실행하지 않고 지금 카드를 다시 보낸다([확인 카드와 선택지 — 응답](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)). 채널은 카드 키를 지금 카드와 대조하지 않는다. EIA 가 명령을 거부하면(실행이 대기 중이 아님 등) 다른 버튼 클릭이 거부될 때와 같게 처리한다.
- 콜백 데이터는 가장 좁은 한도인 Telegram `callback_data` 64바이트 안에 든다. 요청 건 ID · 보류 action ID · 절차 ID 의 길이와 문자는 [SOP 턴 처리 — 요청 건과 절차 진행 「ID 형식」](../CLE-SOP/CLE-SOP-TURN-CASE.md#id-형식)이 정한다(앞의 둘은 16자 이하, 절차 ID 는 32자 이하 ASCII). 승인 버전을 10자리로 잡아도 `sc:` 는 49바이트(접두 3 + 결정 1 + 구분자 3 + 버전 10 + ID 16 × 2), `sp:` 는 52바이트(접두 3 + 구분자 1 + 16 + 32)다. ASCII 라 글자 수가 곧 바이트 수다.
- 형식을 어긴 ID 등으로 콜백 데이터가 프로바이더 한도에 들지 않으면 그 카드를 [버튼을 달 수 없을 때](#버튼을-달-수-없을-때)처럼 그린다. 키를 줄이거나 순번으로 바꿔 싣지 않는다.
- 콜백 데이터 접두(`sc:` · `sp:`)의 목록과 형식은 이 절과 [선택지](#선택지)가 정본이다. [이벤트와 데이터 타입 「버튼 콜백 데이터」](CLE-CHAT-ADAPTER-TYPES.md#버튼-콜백-데이터)의 표는 이것을 옮겨 적은 것이다. 접두를 새로 둘 때는 여기에 더하고 Presentation 버튼 id(UUID)와 겹치지 않는 글자로 시작하게 한다.

### 선택지

`ai_conversation` 대기나 `sop_confirmation` 대기에 `conversationConfig.pendingChoices` 가 있으면 요청 건마다 메시지 하나를 보낸다. 본문은 `sopChoicePrompt` 이고 선택지마다 `label` 버튼 하나를 단다. `ai_conversation` 대기에서는 R-CCA-6 의 예외로 이 메시지만 보낸다. SOP 에이전트 노드는 카드와 선택지가 한 턴에 함께 있으면 `sop_confirmation` 으로 기다린다([입력 대기 이벤트 상세](../CLE-API/CLE-API-WS-EVENTS-WAITING.md#4-입력-대기-이벤트-상세-executionwaiting_for_input)). 이때는 확인 카드 메시지들을 먼저 보내고 선택지 메시지를 그 뒤에 보낸다.

- 버튼의 콜백 데이터는 `sp:<caseId>:<procedureId>` 다.
- `HooksService` 는 그 실행의 지금 대기에 실린 `pendingChoices` 에서 같은 `caseId` · `procedureId` 의 `label` 을 찾아 EIA 명령 `submit_message` 로 그 문구를 보낸다. 대기 표면이 `sop_confirmation` 이어도 같다. 엔진은 `sop_confirmation` 대기를 `ai_conversation` 과 같은 표면으로 묶어 메시지 명령도 받는다([인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md)). 노드는 문구가 보여 준 선택지와 같으면 고른 절차로 받는다([확인 카드와 선택지 — 선택지](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#선택지)).
- 찾지 못하면(이미 다음 턴으로 넘어감 등) 명령을 부르지 않고 버린 update 의 수신 확인만 한다.
- 콜백 데이터가 한도에 들지 않으면(계산은 [카드 응답](#카드-응답)) 그 요청 건의 선택지는 버튼 없이 그린다.

### 버튼을 달 수 없을 때

채널 어댑터가 버튼을 지원하지 않거나 콜백 데이터가 한도를 넘을 때다.

- 확인 카드는 같은 문구 끝에 `sopConfirmUnavailable` 을 붙여 보낸다. 고객의 텍스트 답은 확정이 아니다([확인 · 실행 · 처리 넘김 — 카드 응답](../CLE-SOP/CLE-SOP-TURN-HITL.md#카드-응답)).
- 선택지는 `sopChoicePrompt` 아래에 문구를 한 줄에 하나씩 적는다. 고객이 문구를 그대로 쓰면 버튼을 누른 것과 같은 길로 간다.

### 고정 문구

카드와 선택지의 고정 문구는 `languageHints` 키 아홉 개로 바꿀 수 있다. `sopConfirmLabel` · `sopCancelLabel` · `sopApprovalNotice` · `sopNoSummary` · `sopAiGeneratedMark` · `sopNeedsCheckMark` · `sopChoicePrompt` · `sopConfirmUnavailable` · `sopSelectedPrefix` 이다. 한국어 · 영어 기본값의 정본은 [채팅 채널 데이터와 흐름 — 설정과 안내 문구 「안내 문구 기본값」](CLE-CHAT-DATA-CONFIG.md#안내-문구-기본값)이다. 고객이 보는 문구라 합쇼체이고 요청은 «~해 주세요» 로 쓴다([봇 안내 문구의 문체](CLE-CHAT-DATA-CONFIG.md#봇-안내-문구의-문체)).

## 채널 어댑터 레지스트리

```typescript
interface ChannelAdapterRegistry {
  register(adapter: ChatChannelAdapter): void;
  get(provider: string): ChatChannelAdapter;
  has(provider: string): boolean;
}
```

`provider` 문자열은 소문자 kebab-case 다(예: `"telegram"`, `"slack"`, `"kakao-talk"`). 새 채널 어댑터를 더하는 절차는 다음과 같다.

1. 프로바이더 문서를 만든다(구체 명세).
2. `codebase/backend/src/modules/chat-channel/providers/<name>/<name>.adapter.ts` 에 `ChatChannelAdapter` 를 구현한다.
3. `ChatChannelModule` 생성자에서 `registry.register(adapter)` 로 레지스트리에 등록한다.
4. [채팅 채널](CLE-CHAT-CORE.md) 의 채널 프로바이더 카탈로그에 행을 더한다.
5. 채널 어댑터 구현체에 `supportsNativeForm` 값을 선언한다. 지원하면 모달 수용 필드 타입 범위를 프로바이더 문서에 적는다.

## 보안

- 자격 증명은 [시크릿 저장소](../CLE-INT/CLE-INT-SECRET.md) 참조만 둔다([채팅 채널 「신뢰성과 보안」](CLE-CHAT-CORE.md#신뢰성과-보안) 의 자격 증명 저장 요구사항). 평문 노출 금지와 그 예외는 규칙 10, 고정 URL(SSRF 차단)은 규칙 11 이 정한다.
- `parseUpdate` 는 raw body 의 출처를 검증한 뒤에 부른다. 진입점 핸들러가 프로바이더별 인바운드 서명(Telegram `X-Telegram-Bot-Api-Secret-Token` 등)을 먼저 검증한다. 1차 범위의 세 채널 프로바이더는 서명 자료가 필수다. 예외로 저장된 `inboundSigningRef` 가 없는 옛 행은 이 검증을 건너뛴다. 이 예외는 2026-11-14 에 현행 유지로 정했다. 근거와 위험은 [채팅 채널 데이터와 흐름 — 인바운드·아웃바운드 흐름 「인바운드 서명 자료 참조가 없는 행」](CLE-CHAT-DATA-FLOW.md#인바운드-서명-자료-참조가-없는-행) 에 있다.

## 변경 관리

이 규약은 [채팅 채널](CLE-CHAT-CORE.md) 의 시스템 동작과 함께 바뀐다. 인터페이스를 바꾸면 [채팅 채널](CLE-CHAT-CORE.md) 과 영향받는 모든 프로바이더 문서([Telegram 어댑터](CLE-CHAT-TELEGRAM.md), [Slack 어댑터](CLE-CHAT-SLACK.md), [Discord 어댑터](CLE-CHAT-DISCORD.md))를 함께 고친다. 채널 프로바이더 목록이나 지원 상태가 바뀌면 [채팅 채널](CLE-CHAT-CORE.md) 의 채널 프로바이더 카탈로그도 고친다. "영향받는 모든" 의 해석은 [R-CCA-9](CLE-CHAT-ADAPTER-SETUP.md#r-cca-9-실패-사유를-message-가-아니라-code-로-선언한다) 를 본다.

## 미결 사항

- **시각형 렌더러 입력 모양과 노드 출력의 불일치**: 세 프로바이더 문서의 시각형 매트릭스는 Chart 입력을 `output.payload.{title, series, labels}`, Carousel 카드를 `imageUrl` 로 적고 "노드가 무엇을 만드나" 기준이라고 못박았다. 그러나 [Chart 노드](../CLE-NODE-PRES/CLE-NODE-CHART.md) 출력은 `output.data`(`{ x, y? }[]`, 제목은 `config.title`)이고, [Carousel 노드](../CLE-NODE-PRES/CLE-NODE-CAROUSEL.md) 출력은 `output.items[].image`(동적 모드, 정적 모드는 `config.items`)다. 현재 구현(렌더러)도 `series`·`labels`·`imageUrl` 을 찾으므로 그래프의 Chart 노드 출력이 채팅 채널에서 비어 보일 수 있다. 노드 출력 계약에 맞춰 매트릭스와 렌더러를 고칠지, 렌더러 앞에 변환 층을 둘지 정해야 한다. 같은 충돌이 [Presentation 노드 공통 §미결 사항](../CLE-NODE-PRES/CLE-NODE-PRES-COMMON.md#미결-사항) 에도 올라 있다.
- **버튼 달린 Template 의 입력 대기 처리**: Template 도 버튼이 있으면 입력 대기로 들어간다([Template 노드](../CLE-NODE-PRES/CLE-NODE-TEMPLATE.md)). 그런데 [이벤트별 렌더 매핑](CLE-CHAT-ADAPTER-RENDER.md#이벤트별-렌더-매핑) 의 버튼 입력 대기 행과 [채팅 채널 「노드와 채널 UI 매핑」](CLE-CHAT-CORE.md#노드와-채널-ui-매핑) 의 시각형 노드 요구사항은 시각형 앞 메시지를 carousel·table·chart 로만 열거한다. 현재 구현(Telegram 렌더러)은 template 도 처리한다. 두 곳에 template 을 더할지 정해야 한다. 같은 충돌이 [Template 노드 §미결 사항](../CLE-NODE-PRES/CLE-NODE-TEMPLATE.md#미결-사항) 에도 올라 있다.
- **Form 필드 `description`**: 다단계 질문의 둘째 줄과 Discord 모달 placeholder 가 `field.description` 을 쓰지만 [Form 노드](../CLE-NODE-PRES/CLE-NODE-FORM.md) 의 필드 정의와 `formFieldSchema` 에는 없다. 현재 구현은 스키마 passthrough 로 통과한 값을 `form-mode.ts` 가 읽는다. 설정 화면에서 넣을 방법도 없다. 정식 필드로 둘지 프로바이더 문서에서 뺄지 정해야 한다.
- **`sendMessage` 의 중복 제거 책임**: 옛 규약은 "호출자가 EIA `seq` 와 `X-Clemvion-Delivery` 로 중복을 거른다" 고 적었다. 채널 어댑터는 서버 안 `executionEvents$` 를 받아 웹훅 헤더가 없다. 현재 구현(chat-channel 모듈)에서 해당 헤더 참조는 0건이고 `seq` 는 전달만 된다. 중복 제거는 [채팅 채널 「R-CC-20 인바운드 중복 제거는 전용 서비스로 한다」](CLE-CHAT-CORE.md#r-cc-20-인바운드-중복-제거는-전용-서비스로-한다) 가 인바운드 쪽만 정했다. [채팅 채널](CLE-CHAT-CORE.md) 의 미결 사항과 함께 정해야 한다.
- **`WORKER_HEARTBEAT_TIMEOUT` 등 분류 표에 없는 코드**: EIA 는 `execution.failed` 가 `WORKER_HEARTBEAT_TIMEOUT` 을 실을 수 있다고 적었다. 그런데 분류 표에 행이 없어 매번 알 수 없는 코드(`executionFailedInternal` 과 warn 로그)로 처리된다. 이 코드는 stalled 재배달을 모두 소진한 워커 쪽 최종 실패다([장애 복구와 안전 종료 「운영 중 stalled 재배달」](../CLE-EXEC/CLE-EXEC-RECOVERY.md#운영-중-stalled-재배달)). [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md) 의 `SUB_WORKFLOW_NOT_FOUND`·`SUB_WORKFLOW_TIMEOUT`·`SUB_WORKFLOW_QUEUE_FAILED`·`EMAIL_HOST_BLOCKED` 도 분류 표에 없어 같은 경로를 탄다. 지금 구현(`execution-failure-classifier.ts`)도 이 다섯 코드를 따로 매핑하지 않는다. 행을 더할지와 어느 키로 보낼지(`SUB_WORKFLOW_TIMEOUT` 은 시간 초과 안내 후보) 정해야 한다.
- **`render_form` 임시 텍스트의 답변 안내**: 임시 텍스트는 "답변을 메시지로 보내주세요." 로 끝난다. 이 안내를 따른 답은 늘 폼 호출 취소 경로를 탄다([AI 에이전트 노드 「멀티턴」](../CLE-NODE-AI/CLE-NODE-AGENT.md#멀티턴)). LLM 이 취소를 보고 폼을 다시 부르는 반복도 생길 수 있다. 안내 문구를 이 의미에 맞출지 정해야 한다(R-CCA-13 (b)).

## 구현 위치

- `codebase/backend/src/modules/chat-channel/**`
- `codebase/backend/src/modules/chat-channel/types.ts`: 채널 어댑터 인터페이스와 데이터 타입(`InboundInteractionResponse` 포함)
- `codebase/backend/src/modules/hooks/hooks.service.ts`: 인터랙션 기본 응답 적용(`withDefaultInteractionResponse`), 버린 update 의 수신 확인(`ackDroppedUpdateAndIgnore`), 처리한 인터랙션의 `ackInteraction` 호출, SOP 카드 · 선택지 콜백(`sc:` · `sp:`)을 EIA 명령으로 바꾸기(`resolveSopCallbackDto`)
- `codebase/backend/src/modules/hooks/hooks.controller.ts`: 인터랙션 응답 본문과 빈 본문의 `200` 전송
- `codebase/backend/src/modules/executions/executions.service.ts`: 지금 대기 출력의 `conversationConfig` 읽기(`getWaitingConversationConfig`)
- `codebase/backend/src/modules/chat-channel/shared/sop-card.ts`: 카드 · 선택지 읽기(`readSopCards` · `readSopChoices` · `findSopChoiceLabel`), 지금 대기의 카드 여부 판정(`hasSopCardList`), 콜백 데이터 만들기 · 해석 · 한도 판정(`encodeSopCallback` · `parseSopCallbackData` · `carriableSopCallbackData`), 카드 문구 합성과 렌더(`composeSopCardText` · `renderSopPrompts`)
- `codebase/backend/src/modules/chat-channel/providers/*/*-message.renderer.ts`: SOP 확인 카드 · 선택지 렌더

관련 후속 계획(미구현): Discord Gateway, Slack Socket Mode, 시각형 SSR PNG.

## Rationale

이 규약의 결정 근거는 주제를 맡은 하위 문서 끝 `Rationale` 에 있다. SOP 확인 카드와 선택지의 근거(R-CCA-18)와 규칙 10 의 치환 범위 근거(R-CCA-19)는 이 문서에 있다.

| 하위 문서 | Rationale 항목 |
|---|---|
| [인터페이스와 함수 책임](CLE-CHAT-ADAPTER-IFACE.md#rationale) | R1 책임 분리, R2 ack 와 escapeControlText, R-CCA-14 인터랙션 기본 응답과 버린 update 수신 확인, R-CCA-15 핸드셰이크 응답 선택 함수와 Telegram `answerCallbackQuery` 한 번 |
| [채널 등록 실패와 토큰 폐기](CLE-CHAT-ADAPTER-SETUP.md#rationale) | R-CCA-9 실패 사유를 code 로 선언, R-CCA-10 이전 봇 토큰 폐기 시점, R-CCA-11 클라이언트 실패 `ok:false` 판정 |
| [이벤트와 데이터 타입](CLE-CHAT-ADAPTER-TYPES.md#rationale) | R3 EiaEvent 를 EIA 에 맡긴다 |
| [이벤트 렌더와 실패 안내](CLE-CHAT-ADAPTER-RENDER.md#rationale) | R-CCA-5 실행 실패 분류 함수, R-CCA-6 ai_conversation 입력 대기, R-CCA-7 renderNode union, R-CCA-12 uiMapping.visualNode, R-CCA-13 render_form 임시 텍스트, 멘션 알림 끄기(번호 없음, 2026-11-14), R-CCA-16 따라가지 않은 3xx 안내, R-CCA-17 긴 본문 나누기와 코드 블록 |
| [Form 입력 흐름](CLE-CHAT-ADAPTER-FORM.md#rationale) | R4 다단계 질문 강제, R-CCA-8 네이티브 폼 모달 예외 |

다른 문서가 가리키는 항목은 다음과 같다.

### R-CCA-7 renderNode 시그니처를 union 으로 넓혀 내부 이벤트를 받는다

→ [채팅 채널 어댑터 규약 — 이벤트 렌더와 실패 안내](CLE-CHAT-ADAPTER-RENDER.md#r-cca-7-rendernode-시그니처를-union-으로-넓혀-내부-이벤트를-받는다)

### R-CCA-8 네이티브 폼 모달 예외: 필드 5개 이하 모달 하나

→ [채팅 채널 어댑터 규약 — Form 입력 흐름](CLE-CHAT-ADAPTER-FORM.md#r-cca-8-네이티브-폼-모달-예외-필드-5개-이하-모달-하나)

### R-CCA-10 이전 봇 토큰은 24시간 유예가 끝난 정리 작업이 폐기한다

→ [채팅 채널 어댑터 규약 — 채널 등록 실패와 토큰 폐기](CLE-CHAT-ADAPTER-SETUP.md#r-cca-10-이전-봇-토큰은-24시간-유예가-끝난-정리-작업이-폐기한다)

### R-CCA-12 uiMapping.visualNode 를 세 값으로 바꾼다

→ [채팅 채널 어댑터 규약 — 이벤트 렌더와 실패 안내](CLE-CHAT-ADAPTER-RENDER.md#r-cca-12-uimappingvisualnode-를-세-값으로-바꾼다)

### R-CCA-13 render_form 1차 범위 임시 텍스트와 렌더러 입력 모양

→ [채팅 채널 어댑터 규약 — 이벤트 렌더와 실패 안내](CLE-CHAT-ADAPTER-RENDER.md#r-cca-13-render_form-1차-범위-임시-텍스트와-렌더러-입력-모양)

### R-CCA-18 SOP 카드 응답은 렌더한 카드의 키를 콜백 데이터에 싣는다

결정일: 2026-12-03

확인 카드 버튼의 콜백 데이터에 그 카드의 요청 건 ID · 보류 action ID · 승인 버전을 모두 싣고, 응답 `formData` 는 그 값으로만 만든다. 콜백 데이터가 프로바이더 한도를 넘으면 버튼을 달지 않는다.

- `execution.submit_form` 은 `formData` 로만 카드를 가리킨다([확인 카드와 선택지 — 응답](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)). 채널이 대기 중인 카드에서 키를 채우면 카드가 여럿이거나 바뀐 뒤 누른 버튼이 다른 카드에 적용된다. 고객이 보지 않은 값으로 실행될 수 있다.
- 선택지 문구는 길어서 콜백 데이터에 싣지 않는다. 대신 `caseId` · `procedureId` 쌍이 지금 대기와 정확히 맞을 때만 그 문구를 보낸다. 다른 선택지로 바뀌지 않고, 문구를 받은 노드가 한 번 더 대조한다.
- 키를 그대로 실을 수 있는 것은 ID 형식에 길이 상한이 있어서다([SOP 턴 처리 — 요청 건과 절차 진행 「ID 형식」](../CLE-SOP/CLE-SOP-TURN-CASE.md#id-형식)). 계산은 [카드 응답](#카드-응답)에 있다.
- 기각: 버튼에 카드 순번만 싣고 서버가 지금 카드 목록에서 찾는 안. 위 첫째 이유로 받지 않는다.
- 기각: 한도를 넘으면 키를 잘라 싣는 안. 잘린 키는 다른 카드와 겹칠 수 있다.
- 기각: 채널 쪽에 카드 키를 저장하고 짧은 토큰만 싣는 안. 저장과 만료 규칙을 새로 정해야 한다. 처음 초안은 ID 에 길이 상한이 없다는 전제에서 이 안과 ID 상한 가운데 무엇을 고를지 미결로 남겼다. 같은 날 ID 형식에 상한(16자 · 32자 ASCII)을 두기로 정해 키를 그대로 실어도 64바이트 안에 들게 되었으므로 이 안을 쓰지 않고 미결을 닫았다.

### R-CCA-19 알려진 비밀 치환은 클라이언트가 만든 문장에만 한다

결정일: 2026-10-05

규칙 10 의 치환 범위를 정한 결정이다(NERV Task `CLE-T-H0GF4K`). 이 항목은 그 범위와 책임 문서를 정리한 것이고 동작은 바꾸지 않는다.

- 클라이언트가 만든 문장(fetch 예외, 재시도 소진 사유)에는 요청 헤더나 URL 에 실은 봇 토큰이 그대로 들어올 수 있다. 그래서 만든 자리에서 지운다.
- 프로바이더가 돌려준 4xx 본문은 자격 증명 거부를 가리는 입력이라 클라이언트가 고치지 않는다.
- 남는 한계: 프로바이더가 4xx 본문에 토큰을 되돌려 주면 `chat_channel_last_error` 와 로그에 남는다. 트리거 응답에서는 나가는 시점의 값 패턴만 이 값을 가린다.
- 책임 문서: 치환 범위는 이 문서의 규칙 10 이 정한다. [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md) §1.1 과 [시크릿 저장소 「규칙」](../CLE-INT/CLE-INT-SECRET.md#규칙) 14 는 이 규칙을 가리키고, 저장과 표시는 [채팅 채널 — 메시지 발송과 채널 건강도](CLE-CHAT-CORE-RENDER.md) 가 정한다.
