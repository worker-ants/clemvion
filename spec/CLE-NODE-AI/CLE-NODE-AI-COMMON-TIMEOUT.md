---
id: "CLE-NODE-AI-COMMON-TIMEOUT"
title: "AI 노드 공통 — LLM 호출 타임아웃"
type: "convention"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-AI-COMMON"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-AI-COMMON"]
area: "CLE-NODE-AI"
content_hash: "83d3fe6bdd7a2c433f543b4186f6daf875d0577b263159ca2a3a16e6d538ff67"
read_as: "approved_fallback"
task: "CLE-T-HPCQMC"
source_paths: []
mirror_sha256: "b52dda400c76645b991437d9c8d2ed8679f983e40342ebb36d2707fc69b0745a"
etag: "sha256-94d282da4e76a7b0f42bff6f22e27f5d07cf5c0e653b537d641d283680e42bee"
---
## 개요

이 문서는 [AI 노드 공통](CLE-NODE-AI-COMMON.md) 의 하위 문서로 LLM 호출 경로마다 앱이 거는 타임아웃과 한도를 넘었을 때의 처리를 다룬다. 본문의 NF-AI-01 과 「규칙」 번호는 [부모 문서](CLE-NODE-AI-COMMON.md#규칙)의 것이다. 값을 정한 근거는 [부모 문서의 Rationale](CLE-NODE-AI-COMMON.md#rationale)에 있다.

## LLM 호출 경로별 타임아웃

아래 표가 NF-AI-01 의 기준이다. 앱이 호출에 거는 타임아웃(`LlmService.chat` 의 `timeoutMs` 등)을 적는다. 값과 동작은 소유 문서가 정한다.

| 호출 경로 | 앱 타임아웃 | 한도를 넘거나 호출이 실패하면 | 소유 문서 |
|-----------|-------------|-------------------------------|-----------|
| AI 에이전트 턴의 LLM 호출(단일 턴과 멀티턴 재개의 첫 호출과 도구 루프 호출. 마지막 턴 다시 시도도 재개 경로다) | 호출마다 10분. `AI_AGENT_LLM_CALL_TIMEOUT_MS` 로 바꾸고 `0` 이면 끈다 | 타임아웃이 나면 단일 턴과 멀티턴 재개 모두 재시도할 수 있는 `LLM_CALL_FAILED` 로 끝난다. 그 밖의 분류는 [에러 코드](CLE-NODE-AGENT.md#에러-코드)를 따른다. 단일 턴에서는 두 경우 모두 `error` 포트로 낸다 | [AI 에이전트 노드](CLE-NODE-AGENT.md) |
| AI 에이전트 롤링 요약(`summary_buffer`·`persistent` 메모리 전략의 요약 호출) | 턴의 LLM 호출과 같은 값(`AI_AGENT_LLM_CALL_TIMEOUT_MS`). 단일 턴은 노드 취소 신호(`context.abortSignal`)도 넘긴다. 멀티턴 재개에는 엔진이 신호를 넘기지 않아 그 턴의 다른 `chat` 호출과 같다 | 그 턴이 실패하고 단일 턴과 멀티턴 재개 모두 `error` 포트로 낸다. 타임아웃은 재시도할 수 있는 `LLM_CALL_FAILED` 다. 요약 모델 설정(`summaryModelConfigId`)을 조회하지 못할 때도 `error` 포트로 낸다. 분류는 [AI 에이전트 노드 §출력 포트](CLE-NODE-AGENT.md#출력-포트), 근거는 [AI 에이전트 노드 Rationale](CLE-NODE-AGENT.md#단일-턴-롤링-요약-실패도-error-포트로-보낸-이유) 에 있다 | [AI 에이전트 노드](CLE-NODE-AGENT.md) |
| 텍스트 분류기·정보 추출기 | `LlmService.chat` 기본값 10분 | `LLM_CALL_FAILED` | [텍스트 분류기 노드](CLE-NODE-CLASSIFIER.md), [정보 추출기 노드](CLE-NODE-EXTRACTOR.md) |
| SOP 에이전트 턴의 LLM 호출(분류 · 추출 · 판정 · 작성). [보강함의 다시 분류](../CLE-SOP/CLE-SOP-INBOX.md#다시-분류)와 [시나리오 실행](../CLE-SOP/CLE-SOP-SCENARIO.md#시나리오-실행)의 호출도 한도가 같다 | 호출마다 60초. 서버 설정 `SOP_LLM_CALL_TIMEOUT_MS` 로 바꾼다 | LLM 에러 분류 `timeout` 이다. 그 에러로 노드의 턴이 끝나면 재시도할 수 있는 `LLM_CALL_FAILED` 를 `error` 포트 모양의 출력에 싣고 노드 실행을 `failed` 로 끝낸다. 실행은 [재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#적용-범위)을 따른다. 턴 밖의 두 호출은 각 문서를 따른다. 노드 취소 신호는 엔진이 넘기는 경우(지금은 넘기는 쪽이 없다)에만 규칙 17 을 따른다 | [SOP 턴 처리 — 한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#한도), [SOP 에이전트 노드 — 실행](CLE-NODE-SOP-EXEC.md#에러-코드) |
| SOP 작성 어시스턴트의 후보 뽑기 · 칸 채우기 | 위와 같다 | 실패한 자리는 읽지 못한 부분이나 채우지 못한 항목으로 남긴다. 후보 뽑기가 모두 실패하거나 제공자가 인증 · 사용 한도 · 잘못된 요청으로 거절하면 작성 실행이 실패한다 | [SOP 작성 어시스턴트](../CLE-SOP/CLE-SOP-AUTHOR.md#모델) |
| 워크플로우 AI 어시스턴트 턴 | 없음. 스트리밍 호출(`chatStream`)만 쓴다 | 스트림 에러 코드로 턴이 끝난다 | [워크플로우 AI 어시스턴트](../CLE-WF/CLE-WF-ASSIST.md) |
| 문서 임베딩 배치 | 60초 | 일시 에러로 보아 다시 시도한다 | [문서 임베딩](../CLE-KB/CLE-KB-EMBED.md) |
| Graph RAG 추출(청크 하나의 `chat`) | 90초 | 일시 에러로 보아 문서 단위로 다시 시도한다 | [Graph RAG](../CLE-KB/CLE-KB-GRAPH.md) |
| 모델 목록 조회 | 30초 | `LLM_MODEL_LIST_FAILED` | [LLM 클라이언트](../CLE-AI/CLE-AI-LLM.md) |
| 그 밖의 `chat` 호출(지식 저장소 검색의 LLM 채점 리랭킹, 에이전트 메모리 추출 등) | `LlmService.chat` 기본값 10분 | 호출한 쪽의 실패 처리를 따른다 | 각 기능 문서 |
| `chat` 이 아닌 호출(연결 테스트, RAG 검색어 임베딩, 에이전트 메모리 임베딩 등) | 없음. SOP 메시지와 보강함의 임베딩은 10초, SOP 절차집의 임베딩(승인, 시나리오의 초안)은 60초 | 호출한 쪽의 실패 처리를 따른다 | 각 기능 문서 |

- `timeoutMs` 를 주지 않은 `chat` 호출에는 `LlmService.chat` 이 기본값 10분(`LLM_CHAT_DEFAULT_TIMEOUT_MS`)을 건다. `timeoutMs` 를 `0` 으로 주면 끈다. `chatStream` · `embed` 에는 기본값이 없다.
- 프로바이더에 따라 SDK 요청 타임아웃도 걸린다. 먼저 걸리는 쪽이 실제 상한이다. 그 값과 재전송, SDK 타임아웃이 없는 프로바이더는 [LLM 클라이언트](../CLE-AI/CLE-AI-LLM.md#호출-신뢰성-계약) 가 정한다.
- 어느 경로도 LLM 타임아웃을 `LLM_TIMEOUT` 코드로 내보내지 않는다([에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)).
- AI 노드의 LLM 호출이 노드 취소 신호로 끝나면 경로와 상관없이 이 표의 결과를 따르지 않는다. 규칙 17 대로 노드 실행이 `cancelled` 로 끝난다.

## 구현 위치

- `codebase/backend/src/modules/llm/llm.service.ts` (`timeoutMs` 를 받지 못한 `chat` 호출의 기본 타임아웃)
- `codebase/backend/src/nodes/ai/ai-agent/llm-call-timeout.ts` (AI 에이전트의 `AI_AGENT_LLM_CALL_TIMEOUT_MS`)
- `codebase/backend/src/nodes/ai/shared/agent-memory-injection.ts` (롤링 요약 호출의 타임아웃)
- `codebase/backend/src/modules/sop/llm/sop-llm.config.ts` (SOP 의 `SOP_LLM_CALL_TIMEOUT_MS`)

## Rationale

표에 호출 경로마다 현행 값을 적는 이유와 앱 타임아웃이 없던 호출에 상한을 정한 이유는 부모 문서의 [LLM 호출 타임아웃을 호출 경로별 현행 값으로 적는다](CLE-NODE-AI-COMMON.md#llm-호출-타임아웃을-호출-경로별-현행-값으로-적는다)와 [앱 타임아웃이 없던 호출의 상한을 정한다](CLE-NODE-AI-COMMON.md#앱-타임아웃이-없던-호출의-상한을-정한다)에 있다.
