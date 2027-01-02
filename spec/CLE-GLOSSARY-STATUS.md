---
id: "CLE-GLOSSARY-STATUS"
title: "용어 사전 — 상태값과 enum 표기"
type: "convention"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "c2adfe0389ff0d4381bb15b74cdd6794df652a354c8205d8dcd4ce1418cc812c"
read_as: "approved_fallback"
task: "CLE-T-ED6366"
source_paths: []
mirror_sha256: "f686d703ad879c86a44eea56c4ac81027894612a9aeaaf53a82fb64b4ac9f114"
etag: "sha256-e7a8bd714f5d24f442f3339429dea4408c3d8561b7642c14c08a48dc7fc9f7ac"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」다. enum 값마다 화면 라벨과 본문 표기를 정한다. 표기 원칙과 약어는 [용어 사전](CLE-GLOSSARY.md) 에 있다.

## 상태값과 enum 표기

enum 값은 백틱으로 적고 화면 라벨과 본문 표기는 아래 대응표대로 쓴다. 값 집합의 기준은 각 값을 정한 기준 문서이고 이 절은 화면 라벨과 본문 표기의 정본이다. 기준 문서는 실행 · 노드 실행 · 흐름 지시 상태가 [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md), 에러 처리 정책이 [노드 에러 처리 정책](CLE-NODE/CLE-NODE-ERROR.md), 통합이 [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md), 지식 저장소가 [문서 임베딩](CLE-KB/CLE-KB-EMBED.md), 관측이 [로깅과 헬스 체크](CLE-OBS/CLE-OBS-LOGGING.md), 보강함 항목이 [SOP 보강함](CLE-SOP/CLE-SOP-INBOX.md#상태-전이), 승인 요청이 [SOP 승인 요청 — 데이터 모델과 API](CLE-SOP/CLE-SOP-APPROVAL-DATA.md#상태)다. 용어 행은 값 목록 대신 [용어 사전](CLE-GLOSSARY.md) 의 같은 이름 절을 가리키고 그 절이 이 문서로 잇는다. 값마다 다른 동작은 용어 행에 둘 수 있고 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 은 뜻을 가르려고 값을 함께 적는다. 화면 라벨이 문서마다 다르게 적힌 경우는 [용어 사전 — 결정이 필요한 표기](CLE-GLOSSARY-OPEN.md)에 모았다.

### 실행 상태 (`Execution.status`)

| enum | 화면 라벨 | 본문 표기 | 비고 |
| --- | --- | --- | --- |
| `pending` | 대기 중 | 대기 중 | 실행 내역 필터에는 없다. |
| `running` | 실행 중 | 실행 중 | 없음 |
| `waiting_for_input` | 대기 | 입력 대기 | 화면 라벨이 "대기 중" 과 헷갈린다(결정 항목 D28). |
| `completed` | 완료 | 완료 | 통계 범례는 "성공" 이다(결정 항목 D31). |
| `failed` | 실패 | 실패 | 없음 |
| `cancelled` | 취소됨 | 취소됨 | 사용자 중지와 시스템 취소를 모두 포함한다. |

### 노드 실행 상태 (`NodeExecution.status`)

실행 상태 여섯 값에 `skipped` 가 더해진다.

| enum | 캔버스 표시 | 본문 표기 |
| --- | --- | --- |
| `pending` | 변화 없음 | 대기 중 |
| `running` | 실행 중(파란 테두리) | 실행 중 |
| `waiting_for_input` | 입력 대기 중 | 입력 대기 |
| `completed` | 성공(초록 체크) | 완료 |
| `failed` | 실패(빨간 테두리) | 실패 |
| `cancelled` | 없음 | 취소됨 |
| `skipped` | 건너뜀(회색) | 건너뜀 |

### 흐름 지시 상태 (`NodeHandlerOutput.status`)

| 값 | 본문 표기 | 뜻 |
| --- | --- | --- |
| 없음(`undefined`) | 일반 완료 | 다음 노드로 넘어간다. |
| `waiting_for_input` | 입력 대기 | 엔진이 park 한다. |
| `resumed` | 재개 출력 | 입력을 받은 직후 한 번 보이는 상태. |
| `ended` | 대화 종료 | AI 노드가 멀티턴 대화나 단일 턴 실행을 마친다. |
| `requires_integration` | 통합 필요 | 통합 서비스를 쓸 수 없을 때. |

### 에러 처리 정책 (`config.errorHandling.policy`)

| enum | 화면 라벨 | 본문 표기 |
| --- | --- | --- |
| `stop_workflow` | 워크플로우 중단 | 워크플로우 중단(기본) |
| `skip_node` | 노드 건너뛰기 | 노드 건너뛰기 |
| `use_default_output` | 기본 출력 사용 | 기본 출력 사용 |
| `retry` | 재시도 | 노드 재시도 |
| `route_to_error_port` | 에러 포트로 라우팅 | 에러 포트로 라우팅 |

항목 에러 정책(`config.errorPolicy`)은 ForEach·Map 이 `stop`·`skip`·`continue`, Parallel 이 `stop`·`continue`·`cancel-others-on-fail` 을 쓴다. 본문에는 값을 그대로 적는다.

### 트리거와 실행 출처

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| `Trigger.type` | `webhook`, `schedule`, `manual` | 웹훅, 스케줄, 수동 | 웹훅 트리거, 스케줄 트리거, 수동 트리거 |
| `triggerSource`(실행 출처) | `subworkflow`, `manual`, `schedule`, `webhook`, `unknown` | 서브 워크플로우, 수동 실행, 스케줄, Webhook, — | 서브 워크플로우, 수동 실행, 스케줄, 웹훅, 알 수 없음 |
| `__triggerSource`(엔진 마커) | `manual`, `webhook`, `schedule` | 없음 | 진입 경로 마커 |
| `triggerType`(큐 우선순위) | `manual`, `webhook`, `schedule` | 없음 | 우선순위 입력 |
| `result.cancelledBy` | `user`, `system`, `timeout` | 없음 | 사용자, 시스템, 시간 초과 |

### 워크스페이스와 계정

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| `Workspace.type` | `personal`, `team` | 개인 워크스페이스, 팀 워크스페이스 | 같음 |
| `WorkspaceMember.role` | `owner`, `admin`, `editor`, `viewer` | 소유자, 관리자, 멤버, 뷰어 | 소유자, 관리자, 편집자, 뷰어(`editor` 화면 라벨은 결정 항목 D10) |
| `LoginHistory.event` | `login_success`, `login_failed`, `totp_failed`, `webauthn_failed`, `logout`, `session_revoked`, `token_reuse_detected` | 로그인 성공, 로그인 실패, 2FA 실패, 없음, 로그아웃, 세션 강제 종료, 토큰 재사용 감지 | 화면 라벨과 같게 쓴다. `webauthn_failed` 는 "Passkey 인증 실패" 로 쓴다. |

### 통합

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| `Integration.status` | `connected` | 연결됨(필터), Connected(목록 배지) | 연결됨 |
| 같은 필드 | `expired` | 만료됨, Expired | 만료됨 |
| 같은 필드 | `error` | 오류, Error | 오류 |
| 같은 필드 | `pending_install` | Pending install(배지), 필터 없음 | 설치 대기 |
| 화면 필터 전용 | `expiring`, `attention` | 만료 임박, 주의 필요 | 만료 임박, 주의 필요 |
| `Integration.scope` | `personal`, `organization` | 개인, 조직 | 개인, 조직 |
| `status_reason`(오류) | `auth_failed`, `insufficient_scope`, `network`, `unknown_error` | 없음 | 값 그대로 |
| `status_reason`(만료) | `token_expired`, `install_timeout` | 없음 | 값 그대로 |
| `status_reason`(설치 대기) | `oauth_*` 콜백 실패 사유 | 사유별 안내 문구 | 값 그대로 |
| 응답 전용 | `credentials_unreadable` | 없음 | DB 에 없는 응답 전용 값으로 밝혀 적는다. |

통합 목록 배지는 영문 라벨을 코드에 직접 적어 두었다. 대응표는 [용어 사전 — 결정이 필요한 표기](CLE-GLOSSARY-OPEN.md) 의 「통합 상태 배지」 항목(D30)에 있다.

### 지식 저장소

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| `Document.embedding_status`, `graph_extraction_status` | `pending` | 대기 중 | 대기 중 |
| 같은 필드 | `processing` | 처리 중 | 처리 중 |
| 같은 필드 | `completed` | 준비됨 | 준비됨(처리 완료) |
| 같은 필드 | `error` | 재시도 중 | 재시도 중(일시 에러) |
| 같은 필드 | `failed` | 실패 | 실패(최종) |
| `reembed_status`, `reextract_status` | `idle`, `in_progress` | 재임베딩 중(진행 중일 때만) | 대기, 진행 중 |
| `rag_mode` | `vector`, `graph` | Vector — 유사도 검색, Graph — entity·relation 그래프 검색 | Vector RAG, Graph RAG |
| `rerank_mode` | `off`, `cross_encoder`, `cross_encoder_llm` | 사용 안 함, Cross-encoder, Cross-encoder + LLM grading | 리랭킹 끔, Cross-encoder, Cross-encoder + LLM 그레이딩 |
| `chunking_mode` (미구현) | `standard`, `parent_child` | 기본, 부모 · 자식 | 기본 방식, 부모 · 자식 방식 |
| KB 도구 결과 | `not_searchable`, `search_failed`, `grounding: none` | 재임베딩 필요 · 검색 불가(저장 청크 차원이 NULL 이고 재임베딩 중이 아닌 저장소의 목록 카드와 상세 배너) | 검색 불가, 검색 실패, 근거 없음 |

### AI 노드와 에이전트 메모리

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| `mode` | `single_turn`, `multi_turn` | Single Turn, Multi Turn | 단일 턴, 멀티턴 |
| `memoryStrategy` | `manual`, `summary_buffer`, `persistent` | 없음 | 값 그대로(설명은 "수동·요약 버퍼·영속"). 노드마다 쓸 수 있는 값이 다르다([AI 노드 공통 — 대화 맥락 · 메모리 · 시스템 컨텍스트](CLE-NODE-AI/CLE-NODE-AI-COMMON-CONTEXT.md)) |
| `ModelConfig.kind` | `chat`, `embedding`, `rerank` | Chat, Embedding, Rerank | 같음 |
| 에이전트 메모리 `kind` | `fact`, `preference`, `entity` | 사실, 선호, 엔티티 | 사실, 선호, 엔티티(메모리 종류) |
| 대기 표면 | `form`, `buttons`, `ai_conversation`, `ai_form_render`, `sop_confirmation` | 없음 | 값 그대로. EIA 경로별 `interactionType` 값은 [인터랙션 타입 레지스트리](CLE-IX/CLE-IX-TYPES.md) 가 적는다. |
| 사용자 입력 기록 `type` | `form_submitted`, `button_click`, `button_continue`, `message_received`, `approval_decided` | 폼 제출, 버튼 클릭, 링크 이동, 없음, 없음 | 값 그대로. `ai_form_render` 는 폼 요청이라 이 기록이 아니다. `approval_decided` 는 사용자 입력이 아니라 승인 요청의 결정이나 시한 만료를 반영한 기록이다([SOP 승인 요청 「결정 턴」](CLE-SOP/CLE-SOP-APPROVAL.md#결정-턴)) |
| 승인 요청 `sop_approval_request.status` | `pending`, `approved`, `rejected`, `expired`, `closed` | 승인 대기, 승인, 거절, 시한 만료, 종료 | 같음 |
| 승인 요청 처리 결과 `sop_approval_request.result` | `executed`, `failed`, `unknown`, `not_run`, `not_applied` | 실행됨, 실행 실패, 처리 결과를 확인하지 못함, 실행하지 않음, 실행하지 않고 대화가 끝남 | 같음 |
| 승인 요청을 닫은 이유 `sop_approval_request.close_reason` | `customer_cancelled`, `version_changed`, `session_ended`, `execution_ended` | 없음 | 값 그대로 |
| 보강함 항목 `sop_inbox_item.status` | `new`, `reviewing`, `resolved`, `dismissed` | 새 항목, 검토 중, 해결, 제외 | 같음 |
| 보강함 다시 분류 결과 `sop_inbox_item.result` | `procedure_found`, `undecided`, `concept_only`, `none`, `human`, `end`, `failed` | 절차 찾음, 후보 절차가 여럿, 개념만 찾음, 맞는 개념 없음, 상담원 연결, 대화 끝, 판정 실패 | 같음. `failed` 는 응답에만 쓰고 행에는 실패 이유만 저장한다 |
| 보강함 다시 분류 실패 이유 `sop_inbox_item.result_reason` | `provider_error`, `invalid_answer`, `narrow_failed`, `model_unavailable`, `time_limit` | 모델 호출 실패, 모델 답을 읽을 수 없음, 개념이나 절차 후보를 고르지 못함, 쓸 수 있는 모델이 없음, 시간 한도 초과 | 값 그대로 |
| 시나리오 실행 `sop_scenario_run.status` | `queued`, `running`, `completed`, `failed`, `cancelled` | 대기 중, 돌리는 중, 끝남, 실패, 취소됨 | 같음 |
| 시나리오 결과 `sop_scenario_result.status` | `pending`, `running`, `passed`, `failed`, `unjudged`, `skipped` | 대기, 돌리는 중, 통과, 실패, 견준 기대 없음, 돌리지 못함 | 같음 |
| 시나리오 실행 실패 이유 `sop_scenario_run.failure_reason` | `draft_changed`, `embedding_failed`, `timeout`, `interrupted`, `internal_error` | 초안이 바뀜, 임베딩 실패, 시한 초과, 중단됨, 내부 오류 | 값 그대로 |
| 시나리오가 멈춘 이유 `sop_scenario_result.stop_reason` | `tool_value_missing`, `tool_value_invalid`, `decision_target_missing`, `model_error`, `internal_error` | 도구 값 없음, 도구 값 오류, 고를 대상 없음, 모델 호출 실패, 내부 오류 | 값 그대로 |
| 작성 실행 `sop_authoring_run.status` | `queued`, `running`, `completed`, `failed`, `cancelled` | 대기 중, 실행 중, 완료, 실패, 취소됨 | 같음 |
| 작성 실행 단계 `sop_authoring_run.phase` | `outlining`, `filling`, `assembling` | 항목 찾는 중, 칸 채우는 중, 정리하는 중 | 후보 뽑기, 칸 채우기, 조립 |
| 작성 실행 실패 이유 `sop_authoring_run.failure_reason` | `source_expired`, `model_error`, `timeout`, `interrupted`, `internal_error` | 원문 없음, 모델 호출 실패, 시한 초과, 중단됨, 내부 오류 | 값 그대로 |
| 작성 실행 입력 `sop_authoring_run.source_kind` | `text`, `md`, `txt`, `pdf` | 붙여 넣은 글, 나머지는 파일 이름 | 글, 파일 |
| 항목 출처 | `presentation_user`, `ai_user`, `ai_assistant`, `ai_tool`, `system`(+화면 `system_error`, `rag`) | 없음 | 값 그대로 |

### 관측

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| 큐 건강도 `health` | `healthy`, `degraded`, `down` | 정상, 지연, 점검 필요(전체는 시스템 정상, 일부 지연, 점검 필요) | 정상, 지연, 점검 필요 |
| 헬스 체크 `status` | `healthy`, `unhealthy`(구성 요소 `redis` 는 Redis 미설정이면 `unconfigured`) | 없음 | 정상, 비정상 |
| 발송 건강도 `notification_health` | `unknown`, `healthy`, `degraded` | 확인 안 됨, 정상, 저하됨 | 확인 안 됨, 정상, 저하됨 |
| 채널 건강도 `chat_channel_health` | `unknown`, `healthy`, `degraded` | 확인 안 됨, 정상, 저하됨 | 확인 안 됨, 정상, 저하됨 |
| `Notification.channel` | `in_app`, `email`, `both` | 없음 | 인앱, 이메일, 둘 다 |
| `AlertRule.type` | `failure_rate`, `duration`, `llm_cost`, `sop_violation`, `sop_tool_failure_rate` | 실패율, 평균 전체 경과, LLM 비용, SOP 위반 건수, SOP 도구 호출 실패율 | 같음 |
| `AlertRule.channel` | `in_app`, `email` | 인앱, 인앱 + 이메일 | 인앱, 이메일 |

### 외부 상호작용과 채널

| 필드 | 값 | 화면 라벨 | 본문 표기 |
| --- | --- | --- | --- |
| `tokenStrategy` | `per_execution`, `per_trigger` | Per Execution, Per Trigger | 실행 단위, 트리거 단위 |
| 채널 `provider` | `telegram`, `slack`, `discord` | Telegram, Slack, Discord | 같음 |
| `uiMapping.formMode` | `auto`, `native_modal`, `multi_step` | 자동, 네이티브 모달, multi_step | 자동, 네이티브 모달, 다단계 질문 |
| `uiMapping.visualNode` | `auto`, `text`, `photo` | auto, text, photo | 값 그대로 |

### 카탈로그와 스펙 문서

| 필드 | 값 | 본문 표기 |
| --- | --- | --- |
| 카탈로그 상태 | `supported`, `planned`, `deprecated` | 지원, 지원 예정, 폐기 |
| 문서 상태(`doc_status`) | `draft`, `in_review`, `approved` | 값 그대로. NERV 문서의 승인 단계다. 미러 frontmatter 의 `status` 가 이 값이다. |
| 구현 상태(본문 머리 줄) | 구현됨, 부분 구현, 미구현 | 값 그대로. 문서가 약속한 기능이 코드에 있는지 적는다. |
| 옛 스펙 상태(`status`) | `backlog`, `spec-only`, `partial`, `implemented`, `archived` | 옛 스펙 트리 frontmatter 의 값이었다(옛 트리는 지웠다). 새 문서에는 쓰지 않는다. 카탈로그 상태와 섞지 않는다. |

## Rationale

### 옮긴 곳

2026-12-24 에 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 절에서 옮겼다. 옮긴 이유는 그 문서의 Rationale 에 있다.

### 상태값의 정본

결정일: 2026-10-03

같은 값 목록이 두 곳에 있었다. 하위 문서 행은 「상태값과 enum 표기」 를 가리킨다(NERV Task `CLE-T-V22XN8`).

### `duration` 라벨을 「평균 전체 경과」 로 바꿨다

결정일: 2026-11-14

`AlertRule.type` 의 `duration` 라벨만 「평균 실행 시간」 에서 바꿨다(값은 완료 실행의 `duration_ms` 평균 그대로). 이름은 [용어 사전 — 관측과 운영](CLE-GLOSSARY-OBS.md) 과 [통계](CLE-OBS/CLE-OBS-STATS.md) 를 따른다.

### 흐름 지시 상태 `ended` 의 뜻을 넓혔다

결정일: 2026-11-19

단일 턴 AI 노드도 이 값으로 끝나 정의를 넓혔다(NERV Task `CLE-T-TC36RK`). 내는 노드가 없는 `requires_playwright` 는 올리지 않았다(NERV 질문 `01a1f2b8-ae38-71bd-bd4b-f4e01e99337c` 답 A).

### `AlertRule.channel` 에 화면 라벨을 적었다

결정일: 2026-12-25

NERV Task `CLE-T-H5GAS8` 에서 알림 규칙 화면에 채널 선택과 채널 열이 생겼다. `email` 규칙은 인앱과 이메일로 함께 보낸다([알림 규칙](CLE-OBS/CLE-OBS-NOTIFY-RULES.md)). 그래서 라벨은 「인앱 + 이메일」이다. 본문에서 값을 가리킬 때는 「이메일」로 쓴다.
