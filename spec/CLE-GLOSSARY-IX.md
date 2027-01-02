---
id: "CLE-GLOSSARY-IX"
title: "용어 사전 — 외부 상호작용과 채널"
type: "convention"
version: 15
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "304064e570b6d30dea35b3d28b80834bf4a92551fed62df0622bbce6dc58cd71"
read_as: "approved_fallback"
task: "CLE-T-040MTP"
source_paths: []
mirror_sha256: "f156151d5b61439b652818ae96c3a6639b9f9ffc9f21ce7f5fa661bda202cd46"
etag: "sha256-a4e91f9d90f39ffa1496320a8e51309105476ac3200447963a41a07d510b1339"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「외부 상호작용과 채널」 영역 용어다. 표기 원칙 · 약어와 표의 열 순서는 [용어 사전](CLE-GLOSSARY.md) 에, 상태값 표기는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 에 있다. 여러 영역에 걸친 같은 말은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 이 가른다.

## 용어

| 표준 용어 | 영문 · 코드 식별자 | 정의 | 쓰지 않는 표기 | 기준 문서 |
| --- | --- | --- | --- | --- |
| External Interaction API | External Interaction API, EIA, `/api/external/*` | 실행 중인 워크플로우와 외부 시스템이 주고받는 공개 API. 나가는 EIA 알림 웹훅과 들어오는 REST·SSE 두 채널로 되어 있다. 화면 라벨은 "외부 인터랙션" 이다. | 외부 상호작용 API, 외부 표면(이 뜻으로), 트리거-원격 인터랙션 채널 | [External Interaction API](CLE-IX/CLE-EIA.md) |
| EIA 알림 웹훅 | Outbound Notification Webhook, `config.notification` | 실행 이벤트를 트리거에 등록한 외부 URL 로 HMAC 서명해 보내는 채널. 인앱 알림과 다르다. | notification webhook, outbound notification, 알림(단독) | [EIA 알림 웹훅](CLE-IX/CLE-EIA-NOTIFY.md) |
| 인바운드 인터랙션 | Inbound Interaction | 외부 클라이언트가 REST 로 명령을 보내고 SSE 로 이벤트를 받는 채널. | 없음 | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |
| 인터랙션 명령 | interaction commands | `submit_form`, `click_button`, `submit_message`, `end_conversation`, `cancel`. 앞의 넷은 재개 명령이다. | 없음 | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |
| 인터랙션 토큰 | interaction token | EIA 인바운드 요청을 인증하는 토큰. 실행 단위 토큰과 트리거 단위 토큰이 있다. | 없음 | [External Interaction API](CLE-IX/CLE-EIA.md) |
| 실행 단위 토큰 | per_execution token, `iext_*` | 실행 하나에만 쓰는 수명이 짧은 JWT. 실행이 끝나면 무효가 된다. | Per Execution(본문), per-execution, 단명 토큰, 위젯 토큰 | [External Interaction API](CLE-IX/CLE-EIA.md) |
| 트리거 단위 토큰 | per_trigger token, `itk_*` | 트리거 설정에 저장하는 영구 토큰. | Per Trigger(본문), per-trigger | [External Interaction API](CLE-IX/CLE-EIA.md) |
| 토큰 전략 | `tokenStrategy` | 두 토큰 중 무엇을 쓸지 정하는 트리거 설정. 기본값은 실행 단위다. | 없음 | [External Interaction API](CLE-IX/CLE-EIA.md) |
| 트리거 단위 토큰 재발급 | `revoke-token` | 트리거 단위 토큰을 새로 발급하고 옛 토큰을 바로 무효로 만드는 동작. 엔드포인트 이름과 달리 폐기만 하지 않는다. | 토큰 폐기(이 동작 이름으로) | [External Interaction API](CLE-IX/CLE-EIA.md) |
| 알림 서명 시크릿 | notification signing secret, `wsk_*` | EIA 알림 웹훅의 HMAC 서명 비밀. | signing secret(단독) | [EIA 알림 웹훅](CLE-IX/CLE-EIA-NOTIFY.md) |
| 시크릿 교체 | `rotate-secret` | 알림 서명 시크릿이나 고객 식별 시크릿을 발급하고 바꾸는 절차 전체. 어느 시크릿인지 문맥으로 알 수 없으면 「고객 식별 시크릿 교체」 처럼 이름을 붙인다. 엔드포인트 하나만 가리킬 때는 `rotate-secret` 을 함께 적는다. | secret 회전 | 알림 서명 시크릿은 [EIA 알림 웹훅](CLE-IX/CLE-EIA-NOTIFY.md#시크릿-교체), 고객 식별 시크릿은 [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치](CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY-SECRET.md#시크릿-교체와-유예) |
| 발송 건강도 | `notification_health` | EIA 알림 웹훅의 발송 상태. 저하돼도 트리거를 끄지 않는다. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [EIA 알림 웹훅](CLE-IX/CLE-EIA-NOTIFY.md) |
| 멱등 키 | `Idempotency-Key` | 같은 EIA 요청을 다시 보내도 같은 응답을 받게 하는 헤더. 채팅 채널의 중복 제거 키와 다른 장치다. | 없음 | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |
| SSE 재전송 버퍼 | SSE replay buffer | SSE 가 다시 연결될 때 놓친 이벤트를 정한 기간 동안 다시 보내는 버퍼. 채우지 못하면 `execution.replay_unavailable` 을 보낸다. | 5분 이벤트 버퍼 | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |
| 내부 신뢰 호출 | `in_process_trusted` | 채팅 채널 어댑터처럼 HTTP 를 거치지 않고 EIA 서비스를 부르는 서버 내부 호출. 토큰 검증을 건너뛴다. | 없음 | [EIA 데이터와 흐름](CLE-IX/CLE-EIA-DATA.md) |
| 실행 토큰 테이블 | `ExecutionToken`, `execution_token` | 발급한 실행 단위 토큰을 실행별로 추적하는 테이블. | 없음 | [EIA 데이터와 흐름](CLE-IX/CLE-EIA-DATA.md) |
| 표시 메시지 이벤트 | `execution.message` | 버튼 없는 Presentation 노드 결과를 SSE 로 알리는 이벤트. AI 응답 이벤트(`execution.ai_message`)와 다르다. | 없음 | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |
| 대기 노드 ID | `waitingNodeId` | 입력 대기 중인 노드를 가리키는 wire 필드. 문서의 논리 표기 `node.id` 와 같은 값이다. | 없음 | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |
| 대기 표면 | `WaitingInteractionType` | 입력 대기 노드가 무엇을 기다리는지 나타내는 값. 값과 본문 표기는 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | interactionType(이 뜻으로 단독), 인터랙션 표면 | [인터랙션 타입 레지스트리](CLE-IX/CLE-IX-TYPES.md) |
| 사용자 행동 기록 | `interaction_data.interactionType` | 사용자가 실제로 한 행동(`form_submitted`, `button_click`, `button_continue`). 대기 표면과 이름만 같은 별개 값이다. | interactionType(이 뜻으로 단독) | [인터랙션 타입 레지스트리](CLE-IX/CLE-IX-TYPES.md) |
| 인터랙션 타입 레지스트리 | interaction type registry | 여러 계층이 함께 쓰는 인터랙션 값의 단일 목록. | 인터랙션 유형 레지스트리 | [인터랙션 타입 레지스트리](CLE-IX/CLE-IX-TYPES.md) |
| 대화 스레드 | ConversationThread | 실행 동안 사용자 인터랙션과 AI 대화를 시간순으로 쌓는 기록. park 할 때 실행에 저장한다. SOP 에이전트의 요청 건(`case`)과 다르다. | Conversation Thread, conversation thread, thread(본문) | [대화 스레드](CLE-IX/CLE-IX-THREAD.md) |
| 대화 기록 항목 | `ConversationTurn` | 대화 스레드에 쌓이는 바뀌지 않는 기록 한 건. AI 대화 턴 하나가 항목 여러 개를 만든다. | turn(이 뜻으로) | [대화 스레드](CLE-IX/CLE-IX-THREAD.md) |
| 항목 출처 | `ConversationTurnSource` | 대화 기록 항목이 어디서 왔는지 나타내는 값. 화면은 백엔드 값에 화면 전용 값을 더한다. 값은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | source(단독) | [대화 스레드](CLE-IX/CLE-IX-THREAD.md) |
| 사용자 입력 마커 | `[user-input]` | Presentation 노드를 거친 사용자 텍스트를 LLM 쪽에서 감싸 프롬프트 주입을 막는 표시. 화면에서는 지운다. | 마커(단독) | [대화 스레드](CLE-IX/CLE-IX-THREAD.md) |
| 출처 접두 | `[from <nodeLabel>]` | LLM 에 보내는 메시지 앞에 붙이는 노드 출처 표시. 저장 · 발행하는 메시지 기록에도 남고 대화 화면에서는 뗀다. 스레드 항목의 `text` 에는 없다. | 없음 | [대화 스레드](CLE-IX/CLE-IX-THREAD.md) |
| 채팅 채널 | Chat Channel, `config.chatChannel` | Telegram·Slack·Discord 봇을 웹훅 트리거에 연결해 워크플로우를 대화로 돌리는 기능. 새 트리거 유형이 아니라 웹훅 트리거 설정이다. 화면 라벨은 "Chat Channel" 이다. | 챗 채널, chat channel(본문), Chat Channel(본문), 채널(단독) | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 채널 프로바이더 | `provider` | 채팅 채널이 붙는 외부 메신저. 만든 뒤 바꿀 수 없다. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. 채팅 채널 영역 문서는 개요에서 단독 「프로바이더」 를 이 뜻으로 정의하면 그렇게 줄여 쓸 수 있다. | provider(본문 단독) | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 채널 어댑터 | `ChatChannelAdapter` | 채널 프로바이더마다 있는 변환·발송 구현. 진입 어댑터·SSE 어댑터와 다르다. | 어댑터(단독), provider 어댑터 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 봇 토큰 | bot token, `botToken`, `botTokenRef` | 채널 봇의 외부 API 자격 증명. 평문은 시크릿 저장소에만 두고 트리거 설정에는 참조만 둔다. | Bot Token(본문), bot token(본문) | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 봇 토큰 재발급 | `rotate-bot-token` | 봇 토큰을 바꾸는 유일한 경로. 24시간 유예 동안 옛 토큰도 받는다. | 봇 토큰 회전 | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 인바운드 서명 자료 | `inboundSigning` | 메신저 요청의 출처를 확인하는 자료. Telegram 은 서버가 발급하고 Slack·Discord 는 사용자가 입력한다. | signing secret(단독) | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| UI 매핑 | `uiMapping` | 노드 출력을 채널 메시지로 바꾸는 옵션 묶음(폼 모드, 시각형 노드 표시, 버튼 배치). | 없음 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 폼 모드 | `uiMapping.formMode` | 채널에서 Form 을 받는 방식. 값과 본문 표기는 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 다단계 텍스트 시퀀스, 다단계 prompt 시퀀스 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 안내 문구 | `languageHints`, `languageLocale` | 봇이 스스로 보내는 안내 메시지와 그 기본 언어. 웹채팅 위젯 언어(`locale`)와 다르다. | 없음 | [채팅 채널 데이터와 흐름](CLE-CHAT/CLE-CHAT-DATA.md) |
| 채널 건강도 | `chat_channel_health` | 채팅 채널의 동작 상태. 저하돼도 트리거를 끄지 않는다. 저하 원인은 [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) 이 정한다. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 채널 대화 상태 | `ChannelConversation`(개념 이름), `ChannelConversationState`(타입), `ChannelConversationService`(서비스) | 채팅방과 진행 중인 실행을 잇는 만료가 있는 Redis 값. 대화 스레드와 다르다. | conversation thread(이 뜻으로), 대화 상태(단독) | [채팅 채널 데이터와 흐름](CLE-CHAT/CLE-CHAT-DATA.md) |
| 대화 키·채널 사용자 키 | `conversationKey`, `channelUserKey` | 채널 안의 대화와 사용자를 구분하는 키. | 없음 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 실행 소유자 | `channelUserKey` | 채팅 채널에서 `channelUserKey` 가 채널 대화 상태의 값과 같은 채널 사용자. 그 대화에서 실행을 시작한 사람이다. [용어 사전 — 제품과 워크스페이스](CLE-GLOSSARY-WS.md) 의 워크스페이스 역할 「소유자」(`owner`)와 다르다. 메신저 사용자를 가리키므로 워크스페이스 멤버 권한과 관계없다. 채팅 채널 영역 문서는 「실행 소유자」 를 정의한 뒤 단독 「소유자」 로 줄여 쓸 수 있다. | 없음 | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 채널 업데이트·채널 메시지 | `ChannelUpdate`, `ChannelMessage` | 어댑터의 입력과 출력을 공통 형태로 정한 타입. | 없음 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 중복 제거 키 | `idempotencyKey` | 메신저가 같은 update 를 다시 보낼 때 짧은 기간 안에 다시 온 것을 거르는 키. EIA 멱등 키와 다르다. | 없음 | [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) |
| 실행 실패 안내 분류 | `classifyExecutionFailure` | 실패 원인을 채널 안내 문구 키 가운데 하나로 고르는 함수. | 없음 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 제어 안내 | control-plane message | 도움말·그룹 채팅 거절처럼 노드 렌더를 거치지 않고 바로 보내는 봇 안내. | 없음 | [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) |
| 웹채팅 | Web Chat, `channel-web-chat` | 외부 웹페이지에 넣는 웹채팅 위젯과 웹채팅 SDK·운영 콘솔 전체. 사이드바 메뉴 이름과 같다. | 웹챗, Web Chat(본문), Channel Web Chat, 채팅 위젯 | [웹채팅](CLE-WEBCHAT/CLE-WEBCHAT.md) |
| 웹채팅 위젯 | web chat widget | iframe 안에서 도는 채팅 화면 앱(SPA). | 위젯 SPA, 동봉 위젯, 공개 위젯, 임베드 위젯, 익명 위젯 | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 웹채팅 SDK | `@workflow/web-chat`, `ClemvionChat` | 호스트 페이지가 위젯을 넣고 조작하는 SDK. | 위젯 SDK | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| 스니펫 로더 | `loader.js` | 설치 스크립트가 불러오는 웹채팅 SDK 파일. | 없음 | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| EIA 클라이언트 SDK | `@workflow/sdk` | EIA HTTP·SSE 를 직접 부르는 별도 클라이언트. 웹채팅 SDK 와 다르다. | SDK(단독), headless client | [웹채팅 구조](CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md) |
| 웹채팅 운영 콘솔 | admin console, `/web-chat` | 제품 안에서 웹채팅을 만들고 외형·설치 스크립트·미리보기를 다루는 화면. | admin 콘솔, 콘솔(단독) | [웹채팅 운영 콘솔](CLE-WEBCHAT/CLE-WEBCHAT-CONSOLE.md) |
| 웹채팅 인스턴스 | web chat instance | 인터랙션이 켜진 웹훅 트리거와 연결 워크플로우 한 쌍. 새 엔티티를 만들지 않는다. | 인스턴스(단독) | [웹채팅 운영 콘솔](CLE-WEBCHAT/CLE-WEBCHAT-CONSOLE.md) |
| 제어 인스턴스 | `ChatInstance` | 웹채팅 SDK `boot()` 가 돌려주는 JS 제어 객체. | 공개 인스턴스 | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| 부팅 설정 | `BootConfig` | 위젯을 띄울 때 넘기는 설정 객체. 인증 토큰은 넣지 않는다. | boot 옵션 | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| 외형 | appearance, `config.interaction.appearance` | 운영 콘솔이 저장하는 위젯 색·위치·봇 이름·환영 메시지 같은 표시 설정. 화면 라벨은 "외형 · 콘텐츠" 다. | 외형/콘텐츠 | [웹채팅 운영 콘솔](CLE-WEBCHAT/CLE-WEBCHAT-CONSOLE.md) |
| 설치 스크립트 | install snippet | 호스트 사이트 `</body>` 앞에 붙이는 설치 코드. 큐 스텁과 로더 두 블록이다. | 설치 스니펫, 스니펫(단독) | [웹채팅 운영 콘솔](CLE-WEBCHAT/CLE-WEBCHAT-CONSOLE.md) |
| 라이브 미리보기 | live preview | 운영 콘솔 안에서 위젯을 실제로 띄워 대화까지 해 보는 기능. 대화 미리보기와 다르다. | 없음 | [웹채팅 운영 콘솔](CLE-WEBCHAT/CLE-WEBCHAT-CONSOLE.md) |
| 런처·패널 | launcher, panel | 위젯이 접혔을 때의 진입 버튼과 펼쳤을 때의 대화창. | 없음 | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 위젯 대화 상태 | widget state | 위젯의 로컬 상태 값(`collapsed`, `panel`, `booting`, `streaming`, `awaiting_user_message`, `ended`, `blocked`). | 없음 | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 즉시 시작 | eager start | 패널을 열자마자 실행을 시작하는 방식. | eager 시작 | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 새 대화 | new chat, `resetSession` | 현재 대화를 버리고 새 실행을 시작하는 동작. | 새 세션, restart, new chat(본문) | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 대화 종료 | end conversation | 사용자가 위젯 대화를 끝내는 동작. AI 대화를 기다리는 중이면 `end_conversation`, 아니면 `cancel` 을 보낸다. | 채팅 종료 | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 위젯 세션 | widget session | 위젯이 sessionStorage 에 보관하는 대화 한 건(실행 ID·토큰·API 주소). 로그인 세션과 다르다. | 저장 세션, 세션(단독) | [웹채팅 인증과 세션](CLE-WEBCHAT/CLE-WEBCHAT-SESSION.md) |
| 임베드 허용 도메인 | `interactionAllowedOrigins` | 위젯을 넣을 수 있는 호스트 origin 이면서 EIA CORS 추가 허용 목록인 워크스페이스 설정. | CORS allowlist, 임베드 allowlist | [웹채팅 보안](CLE-WEBCHAT/CLE-WEBCHAT-SECURITY.md) |
| 임베드 검증 | embed check, `embed-config` | 위젯이 뜰 때 호스트 origin 을 임베드 허용 도메인과 비교하는 클라이언트 검증. 맞지 않으면 차단(`blocked`) 상태가 된다. | soft 검증 | [웹채팅 보안](CLE-WEBCHAT/CLE-WEBCHAT-SECURITY.md) |
| 위젯 배포 주소 | widget CDN base | 웹채팅 위젯과 로더를 서빙하는 origin. 기본값은 배포 자신의 주소다. | 위젯 CDN(기본 배포를 가리킬 때) | [웹채팅 구조](CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md) |
| 동봉 배포 | co-deploy | 위젯을 제품과 같은 릴리스로 묶어 같은 origin 에서 서빙하는 배포 방식. | 동봉(이 뜻으로 단독) | [웹채팅 구조](CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md) |
| 호스트 페이지 | host page | 웹채팅 위젯을 올리는 외부 웹페이지. | 호스트(단독), 고객 사이트 | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| postMessage 프로토콜 | `wc:*` | 호스트 페이지와 위젯 iframe 사이의 메시지 규약. | 브리지(단독) | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| 위젯 고유 문구 | widget chrome | 위젯이 스스로 그리는 UI 문자열. 운영자가 넣은 콘텐츠와 AI 응답은 빠진다. | chrome, 위젯 chrome | [웹채팅 위젯](CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md) |
| 유휴 실행 회수 | `WEBCHAT_IDLE_TIMEOUT` | 버려진 웹채팅 위젯 실행을, 토큰이 모두 만료되고 유예 시간이 지나면 취소하는 장치. | idle reaper, backstop, B-2 | [웹채팅 인증과 세션](CLE-WEBCHAT/CLE-WEBCHAT-SESSION.md) |
| 사용 모드 | Hosted iframe, BYO-UI | 위젯 iframe 을 쓰는 방식과, 고객이 자기 UI 로 EIA 를 직접 부르는 방식. | M1, M2 | [웹채팅 구조](CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md) |
| API 기준 주소 | `apiBase` | 위젯이 EIA 를 부를 서버 주소. | API origin | [웹채팅 SDK](CLE-WEBCHAT/CLE-WEBCHAT-SDK.md) |
| 고객 식별 | customer identity, `identity` | 호스트 서버가 회원 ID 와 발급 시각에 서명하고 clemvion 서버가 웹채팅 대화를 시작할 때 검증한 값. 트리거 출력의 `identity` 에 실린다. 검증에 성공한 값으로 principal 을 만든다. | 없음 | [웹채팅 고객 식별](CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) |
| principal | principal, `principal` | 검증에 성공한 고객 식별에서 엔진이 만들어 SOP 에이전트 노드에 넘기는 고객. 회원 ID 와 회원 ID 출처가 들어 있고 소유자 확인에 쓴다. 번역하지 않는다. 검증된 고객 식별이 없으면 principal 도 없다. | 없음 | [SOP 턴 처리 — 권한 경계와 LLM 에 넘기는 데이터](CLE-SOP/CLE-SOP-TURN-VALID-ACCESS.md#principal) |
| 고객 식별 시크릿 | identity signing secret, `wci_*` | 호스트 서버가 고객 식별에 서명하고 clemvion 서버가 검증할 때 쓰는 HMAC 비밀. 웹훅 트리거마다 발급한다. 알림 서명 시크릿(`wsk_*`)과 다르다. | signing secret(단독) | [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치](CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY-SECRET.md) |

## Rationale

2026-10-02 에 [용어 사전](CLE-GLOSSARY.md) 한 문서의 「외부 상호작용과 채널」 절에서 옮겼다. 나눈 이유와 표준을 고른 기준은 그 문서의 Rationale 에 있다.

### 「고객 식별」 을 더했다

결정일: 2026-12-03

[SOP 에이전트](CLE-SOP/CLE-SOP.md) 영역과 [웹채팅 고객 식별](CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) 이 새로 쓰는 말이라 올렸다. 서명 · 검증 규칙은 웹채팅에 있으므로 이 문서에 둔다. SOP 에이전트의 나머지 용어는 [용어 사전 — AI 와 지식 저장소](CLE-GLOSSARY-AI.md) 에 있다.

- 「고객 식별」 · principal: 트리거 출력 필드 `identity` 와 SOP 에이전트가 쓰는 principal 은 같은 값의 두 면이다. 행을 나누면 정의가 서로를 가리켜야 해서 한 행에 두 식별자를 적었다. 2026-12-24 에 행을 나눴다(「principal 과 고객 식별 시크릿을 더했다」).
- 「대화 스레드」: SOP 에이전트의 원형 프로토타입은 고객 요청 하나를 thread 로 불렀다. clemvion 은 이 단위를 「요청 건」(`case`)으로 부른다. 두 말이 섞이지 않게 정의 칸에 다르다고 적었다.

### 웹채팅 위젯 정의를 다듬었다

결정일: 2026-11-19

- 「웹채팅」 · 「웹채팅 위젯」 · 「호스트 페이지」 · 「위젯 배포 주소」: 「웹채팅」 은 외부 웹페이지에 넣는 위젯을 포함한다고 적고 「웹채팅 위젯」 은 「채팅 화면 앱(SPA)」 으로 정의했다. 웹채팅 SDK 표기도 맞췄다. 쓰지 않는 표기(공개 · 익명 · 임베드 · 동봉 위젯, 위젯 SPA, 고객 사이트)는 「웹채팅 위젯」 · 「호스트 페이지」 행에 둔다. 사전 밖 본문 17편의 정리는 NERV Task `CLE-T-JNXZWY` 가 맡는다.
- 「인터랙션 타입 레지스트리」: 행 이름을 문서 제목과 같은 「타입」 으로 맞추고 「유형」 을 쓰지 않는 표기로 옮겼다.

### 「실행 소유자」 를 더했다

결정일: 2026-11-14

15차 7번 묶음(NERV Task `CLE-T-G2JRMF`)이 [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) 에 새로 쓴 말이라 올렸다. 워크스페이스 역할 「소유자」 와 글자가 겹쳐서 정의 칸에 둘이 다르다고 적었다(NERV Task `CLE-T-5NBJKP`). 채팅 채널 문서는 이 말을 정의한 뒤 단독 「소유자」 로 줄여 쓰므로 「채널 프로바이더」 행처럼 쓰는 조건을 정의 칸에 적었다.

### 「안내 문구」 · 「채널 대화 상태」 · 「채널 프로바이더」 행을 고쳤다

결정일: 2026-11-12

NERV Task `CLE-T-GNTWP9` 에서 고쳤다.

- 「안내 문구」: 기준 문서를 [채팅 채널 데이터와 흐름](CLE-CHAT/CLE-CHAT-DATA.md) 으로 바꿨다. `languageHints` · `languageLocale` 필드와 안내 문구 기본값을 그 문서가 정한다. 이 용어가 그 문서의 필드 절과 「안내 문구 기본값」 절에 걸쳐 있어 절 앵커는 걸지 않았다.
- 「채널 대화 상태」: 코드 식별자에 타입 `ChannelConversationState` 와 서비스 `ChannelConversationService` 를 더했다. `ChannelConversation` 은 [채팅 채널 데이터와 흐름 「채널 대화 상태」](CLE-CHAT/CLE-CHAT-DATA.md#채널-대화-상태) 가 쓰는 개념 이름이고 코드에 이 이름의 타입은 없다.
- 「채널 프로바이더」: 채팅 채널 영역 문서가 개요에서 정의하면 단독 「프로바이더」 로 줄여 쓸 수 있다는 문장을 정의 칸에 더했다. [채팅 채널 어댑터 규약](CLE-CHAT/CLE-CHAT-ADAPTER.md) 이 개요에서 그렇게 정의하고 단독 「프로바이더」 를 쓴다. 쓰는 조건이라 쓰지 않는 표기 칸 대신 정의 칸에 적었다. 「시크릿 교체」 행도 쓰는 조건을 정의 칸에 둔다. 쓰지 않는 표기 칸의 «provider(본문 단독)» 는 영문 단독 표기라 이 허용과 겹치지 않는다. [용어 사전 — 다의어 구분(영문 · 코드 표기)](CLE-GLOSSARY-POLY-EN.md) 의 「provider」 행에도 같은 조건을 적었다.

### 「시크릿 교체」 정의를 넓혔다

결정일: 2026-10-17

NERV Task `CLE-T-6YY7KY` 가 고쳤다. 옛 정의는 `rotate-secret` 동작 하나만 가리켰다. 기준 문서 [EIA 알림 웹훅 「시크릿 교체」](CLE-IX/CLE-EIA-NOTIFY.md#시크릿-교체) 는 같은 이름 아래에서 첫 발급, 유예 중 재교체, 매시 승격 작업의 승격까지 정한다. 다른 문서도 이 절을 가리켜 첫 발급이나 승격을 말한다. 그래서 정의를 절이 다루는 범위에 맞췄다. 엔드포인트만 가리킬 때 `rotate-secret` 을 함께 적게 해서 두 뜻이 섞이지 않게 했다.

- 기각한 대안: 기준 문서의 절 이름을 «시크릿 발급과 교체» 로 바꾸는 안. 여러 문서가 `#시크릿-교체` 앵커로 이 절을 가리킨다. 절 이름을 바꾸면 그 링크를 모두 고쳐야 한다. 용어 정의를 넓히면 같은 효과를 얻는다.
- 정의 칸에는 절차의 단계를 늘어놓지 않았다. 이 초안의 첫 저장은 첫 발급 · 교체 · 유예 중 재교체 · 승격을 정의에 적었다. 2026-10-17 스펙 초안 일관성 검토가 [용어 사전](CLE-GLOSSARY.md) 개요의 한 줄 정의 원칙과 표기 원칙 14 에 어긋난다고 짚었다. 단계는 기준 문서 칸이 가리키는 절에 있다.

### 「채널 건강도」 정의를 채팅 채널의 동작 상태로 넓혔다

결정일: 2026-10-05

「채널 어댑터의 외부 호출 상태」 는 분당 한도 초과와 트리거의 워크플로우가 다른 워크스페이스에 있는 경우(NERV Task `CLE-T-XYR067`)를 담지 못한다. 원인을 정의 칸에 늘어놓지 않고 기준 문서인 [채팅 채널](CLE-CHAT/CLE-CHAT-CORE.md) 을 가리킨다. 2026-10-03 정의 보정과 같은 이유다.

### 미러 반영 리뷰 뒤 고친 행

결정일: 2026-10-04

- 「대기 표면」: 「EIA 밖으로 나가는 값이 따로 있다」 를 지웠다. 값과 본문 표기는 그대로 색인 「상태값과 enum 표기」 를 가리킨다(색인 「정의 보정」 의 「상태값의 정본」, 개요의 한 줄 정의 원칙). 경로별로 나가는 값은 [인터랙션 타입 레지스트리](CLE-IX/CLE-IX-TYPES.md) 가 적는다(2026-11-19 색인 행도 그 문서를 가리키게 고쳤다).

### 정의 보정

결정일: 2026-10-03

NERV Task `CLE-T-V22XN8` 가 정한 정의 보정을 반영했다.

- 정의에서 기준 문서의 수치(토큰 수명 · 재전송 기간 · Redis 수명 · 중복 제거 창 · 회수 대기)를 뺐다(색인 표기 원칙 14). 비밀을 함께 받는 기간은 표준 용어 「24시간 유예」 로 부른다.
- 「폼 모드」 · 「대기 표면」 · 「발송 건강도」 · 「채널 건강도」 · 「채널 프로바이더」 · 「항목 출처」: 값 목록을 지우고 색인 「상태값과 enum 표기」 를 가리킨다. 「실행 실패 안내 분류」 는 안내 문구 키의 개수를 지웠다. 키가 늘 때마다 정의가 낡는다. 「사용자 행동 기록」(`interactionType`)은 색인 표에 없는 값이라 목록을 둔다.

### 분할 검토에서 고친 행

결정일: 2026-10-02

- 「유휴 실행 회수」 정의의 「공개 위젯」 은 이 사전이 쓰지 않는 표기라 「웹채팅 위젯」 으로 바꿨다.

### principal 과 고객 식별 시크릿을 더했다

결정일: 2026-12-24

NERV Task `CLE-T-S56K6B` 가 더했다.

- principal: 「고객 식별」 행은 «검증에 성공한 회원 ID» 를 principal 로 적었다. 코드의 principal(`VerifiedPrincipal`)에는 회원 ID 와 함께 회원 ID 출처가 들어 있고 실행기는 그 출처로 다른 쇼핑몰의 회원인지 가린다. 한 행으로는 이 차이를 적기 어렵고 SOP 에이전트 문서가 principal 을 단독으로 많이 써서 행을 나눴다. 2026-12-03 에 한 행으로 둔 이유(정의가 서로를 가리킨다)보다 뜻을 바로 찾는 쪽을 골랐다.
- 고객 식별 시크릿: 알림 서명 시크릿과 모양 · 교체 방식이 비슷해 섞이기 쉽다. 단독 «signing secret» 을 쓰지 않는 규칙을 알림 서명 시크릿과 똑같이 두었다.
- 「시크릿 교체」: 고객 식별 시크릿도 `rotate-secret` 경로로 발급하고 바꾸며 이전 값을 함께 받는 유예가 있다. 이름을 따로 만들지 않고 정의를 두 시크릿으로 넓혔다. [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 의 「회전」 에서는 두 시크릿을 갈라야 해서 「고객 식별 시크릿 교체」 로 적는다.
- 기각한 대안: principal 을 «인증된 고객» 으로 번역하는 안. 로그인한 고객이나 워크스페이스 사용자로 읽힌다.
