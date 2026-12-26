---
id: "CLE-GLOSSARY-POLY-EN"
title: "용어 사전 — 다의어 구분(영문 · 코드 표기)"
type: "convention"
version: 3
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY-POLY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY", "CLE-GLOSSARY-POLY"]
area: null
content_hash: "09c907a6ddff47ad58e87a462b5e4b3e3d2a4ac7237b5a2755566fb02bb9650e"
read_as: "approved_fallback"
task: "CLE-T-BR5WZN"
source_paths: []
mirror_sha256: "a9706bd47ffaeddc8dfdd9ad5a2a066793833481551aa46c21dee2501097b2a1"
etag: "sha256-217aa3f0b94b03019f1a8a02d889b247274766ec393f63fb30e0a60915baf60e"
---
## 개요

[용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 가운데 단어를 영문이나 코드 표기로 적는 행이다. 한국어로 적는 단어는 그 문서에 있다. 단어마다의 행은 두 문서 가운데 한 곳에만 둔다.

## 다의어 구분

본문에서는 "구분 표기" 열의 말을 쓴다. 단어 자체를 단독으로 쓰지 않는다. 뜻 칸에 단독 사용 조건을 적은 「provider」 행은 그 조건을 따른다.

| 단어 | 뜻 | 구분 표기 |
| --- | --- | --- |
| `exponential` | EIA 알림 웹훅의 재시도 간격 설정 값(`notification.retry.backoff: "exponential"`). 사용자 정의 backoff 전략 `exp-base4` 로 간격을 늘리고 간격에 상한을 둔다. 값은 [EIA 알림 웹훅 「재시도와 실패 처리」](CLE-IX/CLE-EIA-NOTIFY.md#재시도와-실패-처리) 에 있다 | EIA 알림 웹훅 재시도 간격(`exp-base4`) |
| `exponential` | 재개 큐(`execution-continuation`)의 큐 재시도 간격. 사용자 정의 backoff 전략 `continuation-exp4` 로 간격을 늘리고 간격에 상한을 두지 않는다. 값은 [큐 워커와 동시 실행 제한 「재개 큐」](CLE-EXEC/CLE-EXEC-WORKER.md#재개-큐) 에 있다. 이 전략을 고른 근거는 [큐 워커와 동시 실행 제한의 재개 큐 재시도 간격 결정](CLE-EXEC/CLE-EXEC-WORKER.md#재개-큐-재시도-간격을-사용자-정의-전략으로-4배씩-늘린다) 에 있다 | 재개 큐 재시도 간격(`continuation-exp4`) |
| `exponential` | BullMQ 내장 backoff 전략(`backoff.type: 'exponential'`). 위 두 사용자 정의 전략과 간격을 늘리는 배수가 다르다(예: 만료 스캐너 작업의 큐 재시도) | BullMQ 내장 `exponential` |
| source | 대화 기록 항목의 출처(`ConversationTurnSource`) | 항목 출처 |
| source | WebSocket 메시지와 저장된 노드 출력 메시지의 `live`·`injected` 표시 | 전송 출처 표시 |
| source | 수동 트리거 노드의 진입 경로(`meta.source`) | 진입 경로 표시 |
| source | 실행이 시작된 곳(`triggerSource`) | 실행 출처 |
| source | 토큰 갱신이 시작된 경로(`proactive` 등) | 갱신 경로 |
| replay | 끝난 실행으로 새 실행 만들기 | 재실행 |
| replay | SSE 재연결 때 놓친 이벤트 다시 보내기 | SSE 재전송 |
| replay | AI 에이전트(멀티턴) · SOP 에이전트 노드의 마지막 턴 다시 돌리기 | 마지막 턴 재시도 |
| replay | 조회·재실행·멀티턴 재개를 묶은 정책 이름 | 실행 기록 재사용 정책 |
| `resumed` | 노드 출력 `status: resumed` | 재개 출력 |
| `resumed` | [ack 이벤트](CLE-GLOSSARY-API.md)의 `resumed` 불리언 | 재개 수락 여부 |
| `resumed` | `execution.resumed` 이벤트 | 재개 이벤트 |
| scope | 통합을 누가 쓰는지(`Integration.scope`) | 공개 범위 |
| scope | OAuth 동의로 받은 권한(`credentials.scopes`) | 권한 범위 |
| scope | 에이전트 메모리 네임스페이스(`scope_key`) | 메모리 범위 키 |
| scope | 시크릿 참조 경로의 첫 칸(`secret://<scope>/…`) | 시크릿 범위 |
| scope | 대화 스레드·컨텍스트가 유지되는 범위(예: 대화 스레드의 유지 범위는 실행 하나다) | 유지 범위 |
| scope | EIA 요청 컨텍스트가 외부 HTTP 호출인지 내부 신뢰 호출인지 가르는 값(`InteractionRequestContext.scope`, 값 `in_process_trusted`). 예: 채팅 채널 어댑터는 내부 신뢰 호출로 EIA 서비스를 부른다 | 내부 신뢰 호출 |
| entity | 데이터 모델의 테이블 단위(예: Integration 엔티티) | 엔티티 |
| entity | Graph RAG 의 의미 단위 | Entity |
| entity | 에이전트 메모리 종류 값 | 메모리 종류 `entity` |
| entity | Cafe24 카탈로그의 하위 리소스 | 하위 리소스 |
| rerank | cross-encoder 재정렬 | 리랭킹 |
| rerank | Graph RAG 의 등장 빈도 가중 재정렬 | 중심성 가중치 |
| rerank | 리랭킹에 쓰는 모델 설정 | 리랭커 |
| `error` | 통합 상태 `error`(조치가 필요함) | 오류 상태(통합) |
| `error` | 문서 임베딩 상태 `error`(자동 재시도 중) | 재시도 중 |
| `error` | 실행 실패. 실행에는 `error` 상태가 없다 | 실패(`failed`) |
| `error` | 연결선 `type=error` | 에러 연결선 |
| OAuth state | 소셜 로그인 인가 짝짓기(`auth_oauth_state`) | 로그인 OAuth state |
| OAuth state | 통합 연결 인가 짝짓기(`integration_oauth_state`) | 통합 OAuth state |
| turn | 사용자 메시지 한 번과 LLM 응답 한 주기 | 대화 턴 |
| turn | 대화 스레드의 기록 한 건 | 대화 기록 항목 |
| turn | 한 번의 LLM 호출 기록(`turnDebug`) | LLM 호출 |
| turn | AI 어시스턴트 대화 한 차례 | 어시스턴트 턴 |
| budget | AI 노드 도구 호출 횟수(`maxToolCalls`) | 도구 호출 한도 |
| budget | 롤링 요약 토큰 한도(`memoryTokenBudget`) | 메모리 토큰 예산 |
| budget | LLM 요청의 도구 정의 크기 | 도구 정의 크기 예산 |
| budget | 어시스턴트 한 턴 도구 호출 수 | 어시스턴트 도구 호출 한도 |
| budget | RAG 주입 토큰 상한 | 주입 토큰 예산 |
| display-only | 버튼 없는 Presentation 노드 | 표시 전용 노드 |
| display-only | 입력을 기다리지 않는 표시 도구 | 표시 전용 도구 |
| snapshot | 저장 시점의 워크플로우 | 버전 스냅샷 |
| snapshot | park 할 때 저장한 대화 스레드 | 대화 스레드 스냅샷 |
| snapshot | 재구독 때 보내는 실행 상태 | 실행 스냅샷 이벤트 |
| snapshot | 한 턴 동안 고정한 원본 설정 | 턴 설정 사본 |
| `/docs` | 앱 안 사용 설명서 | 사용자 가이드(`/docs`) |
| `/docs` | 백엔드 Swagger UI 경로 | Swagger UI(백엔드 `/docs`) |
| provider | AI 모델 제공 서비스 | 모델 프로바이더 |
| provider | 통합 OAuth 동의 서비스 | OAuth 제공자 |
| provider | 채팅 채널 메신저. 채팅 채널 영역 문서가 개요에서 이 뜻으로 정의하면 단독 「프로바이더」 로 줄여 쓸 수 있다 | 채널 프로바이더 |
| provider | AI 에이전트 도구 구현(`AgentToolProvider`) | 도구 프로바이더 |
| operation | 외부 쇼핑몰 API 호출 하나 | operation |
| operation | Transform 의 처리 단계 | 변환 연산 |
| `interactionType` | 입력 대기 노드가 받는 입력 종류 | 대기 표면 |
| `interactionType` | 사용자가 실제로 한 행동 | 사용자 행동 기록 |
| MCP | Streamable HTTP 로 연결하는 바깥 서버. `service_type` 이 `mcp` 인 통합 하나가 서버 하나다. AI 에이전트 노드와 SOP 도구 실행기가 쓴다 | 외부 MCP 서버 |
| MCP | Cafe24 · MakeShop 통합을 MCP 도구와 같은 모양으로 AI 에이전트 노드에 보여 주는 프로세스 안 연결 | 내부 MCP 브리지 |
| MCP | 절차집 도구 계약이 외부 MCP 서버의 도구 하나를 부르게 하는 바인딩(`service: mcp`). 도구는 작성자가 고르고 LLM 은 계약의 인자만 채운다 | MCP 바인딩 |

## Rationale

### 옮긴 곳

2026-12-24 에 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 에서 옮겼다. 단어 표기에 따라 나눈 이유는 그 문서의 Rationale 에 있다.

### 「`exponential`」 의 세 뜻을 갈랐다

결정일: 2026-10-17

NERV Task `CLE-T-6YY7KY` 가 더했다. EIA 알림 웹훅의 설정 값 `backoff: "exponential"`, 재개 큐의 큐 재시도 간격, BullMQ 내장 backoff 전략이 모두 «exponential» 로 불렸다. 셋은 간격을 늘리는 배수나 간격 상한이 다르다.

- 재개 큐는 BullMQ 내장 전략을 쓰고 있어서 [큐 워커와 동시 실행 제한 「재개 큐」](CLE-EXEC/CLE-EXEC-WORKER.md#재개-큐) 가 적은 간격과 실제 간격이 달랐다. 2026-10-17 사용자 결정으로 코드를 그 문서의 의도에 맞춘다. 재개 큐는 사용자 정의 전략 `continuation-exp4` 를 쓴다. 이 결정과 기각한 대안은 [큐 워커와 동시 실행 제한의 재개 큐 재시도 간격 결정](CLE-EXEC/CLE-EXEC-WORKER.md#재개-큐-재시도-간격을-사용자-정의-전략으로-4배씩-늘린다) 에 있다.
- EIA 알림 웹훅 재시도 간격에는 2026-10-17 사용자 결정으로 상한을 두었다([EIA 알림 웹훅 「재시도와 실패 처리」](CLE-IX/CLE-EIA-NOTIFY.md#재시도와-실패-처리)). 두 사용자 정의 전략은 이 상한의 유무 때문에 이름을 나눴다.
- 뜻 칸에는 첫 간격 · 배수 · 상한 시간을 적지 않고 기준 문서를 가리켰다(색인 표기 원칙 14). 두 사용자 정의 전략의 배수와 상한은 우리 기준 문서가 정하는 값이다. 기준 문서가 값을 바꾸면 이 표가 뒤처진다. 전략 이름 `exp-base4` · `continuation-exp4` 에 든 숫자는 원칙 14 가 예외로 둔 «이름에 든 숫자» 라 그대로 적었다.
- BullMQ 내장 전략의 배수는 라이브러리가 정한 값이라 원칙 14 의 대상으로 보지 않을 수도 있다. 그래도 세 행은 «배수가 다르다» 만으로 갈리므로 이 숫자도 적지 않았다.
- 기각한 대안: 뜻 칸에 «1초에서 4배씩» · «2배씩» 같은 수치를 적는 안. 위 원칙 14 의 이유로 택하지 않았다.
- 기각한 대안: 두 사용자 정의 전략을 한 행으로 묶는 안. 간격 상한의 유무와 전략 이름이 달라서 본문이 어느 쪽을 말하는지 구분 표기로 밝혀야 한다.

### 「scope」 에 행을 더하고 「provider」 행을 고쳤다

결정일: 2026-11-12

NERV Task `CLE-T-GNTWP9` 가 더했다.

- 「scope」: EIA 요청 컨텍스트의 `scope` 행을 더했다. 이 값은 [External Interaction API 「내부 신뢰 호출」](CLE-IX/CLE-EIA.md#내부-신뢰-호출) 이 정한다. 구분 표기는 [용어 사전 — 외부 상호작용과 채널](CLE-GLOSSARY-IX.md) 의 표준 용어 「내부 신뢰 호출」 과 맞췄다.
- 「provider」: 채팅 채널 메신저 행에 단독 「프로바이더」 를 쓰는 조건을 적었다. [용어 사전 — 외부 상호작용과 채널](CLE-GLOSSARY-IX.md) 의 「채널 프로바이더」 행과 같은 조건이다. 조건 없이 단독으로 쓰면 다른 provider 뜻과 섞인다.

### 「MCP」 행을 더했다

결정일: 2026-12-26

절차집의 도구 계약이 MCP 서버의 도구를 부르게 되면서(NERV Task `CLE-T-BR5WZN`) AI 에이전트 노드의 MCP 서버 연결과 섞이기 쉬워졌다. 부르는 형식은 [SOP 도구 실행기 — MCP 바인딩](CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md) 이 정한다.
