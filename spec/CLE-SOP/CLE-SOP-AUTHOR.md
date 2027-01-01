---
id: "CLE-SOP-AUTHOR"
title: "SOP 작성 어시스턴트"
type: "feature"
version: 7
status: "approved"
requirements: ["REQ-SOPAUTHOR-001", "REQ-SOPAUTHOR-002", "REQ-SOPAUTHOR-003", "REQ-SOPAUTHOR-004", "REQ-SOPAUTHOR-005", "REQ-SOPAUTHOR-006", "REQ-SOPAUTHOR-007", "REQ-SOPAUTHOR-008", "REQ-SOPAUTHOR-009", "REQ-SOPAUTHOR-010", "REQ-SOPAUTHOR-011", "REQ-SOPAUTHOR-012", "REQ-SOPAUTHOR-013", "REQ-SOPAUTHOR-014", "REQ-SOPAUTHOR-015", "REQ-SOPAUTHOR-016", "REQ-SOPAUTHOR-017"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "4f585521274e91b09ae860c09c9d0b40c77aa9ff733c7e12c6cd08c8b3020f4a"
read_as: "approved_fallback"
task: "CLE-T-3EXKX8"
source_paths: []
mirror_sha256: "4cde8af86bea49b151db1a4b37c9c1e9ce466d6717237559ad45aaf89d5bd93f"
etag: "sha256-3841b52340a43610b815f4f3a9270e7adfe9d852cf9e4d7aebc373724988c1e2"
---
## 개요

작성 어시스턴트(authoring assistant)는 반품 규정 같은 문서를 넣으면 [절차집](CLE-SOP-BOOK.md)에 더할 개념, 절차, 안내 문서를 제안하는 기능이다. [SOP 에이전트](CLE-SOP.md) 영역의 3단계 기능이다.

편집자가 글을 붙여 넣거나 파일을 올리면 서버가 문서를 나누어 모델에 묻고 제안을 만든다. 제안의 항목마다 근거가 된 문서의 문장이 붙는다. 편집자가 고른 항목만 브라우저에서 편집 중인 초안에 더해진다. 저장과 승인은 지금처럼 사람이 한다.

제안은 새 항목을 더하기만 한다. 있는 항목을 고치거나 지우지 않고 도구 계약을 만들지 않는다. 맞는 도구 계약이 없으면 필요한 도구의 이름과 쓰임새만 보여 준다.

제안을 만드는 단계와 검사 규칙은 하위 문서 [제안 만들기](CLE-SOP-AUTHOR-PROPOSAL.md)에서 정한다.

### 사용자 가치

- 편집자는 빈 절차집에서 시작하지 않고 이미 있는 규정 문서에서 초안의 뼈대를 얻는다.
- 편집자는 항목마다 근거 문장을 보고 규정과 맞는지 판단한다.
- 편집자는 규정대로 처리하려면 어떤 도구가 더 필요한지 안다.

### 용어

| 용어 | 뜻 |
| --- | --- |
| 작성 어시스턴트 | 규정 문서에서 절차집 초안을 제안하는 이 기능. 워크플로우 에디터의 [AI 어시스턴트](../CLE-WF/CLE-WF-ASSIST.md)와 다르다 |
| 작성 실행 | 문서 하나로 제안을 만드는 일 한 번(`sop_authoring_run`). 워크플로우 실행(`execution`)과 다르다 |
| 제안 | 작성 실행의 결과. 제안 항목과 필요한 도구의 목록이다 |
| 제안 항목 | 절차집에 더할 개념 · 절차 · 안내 문서 하나 |
| 근거 문장 | 제안 항목의 바탕이 된 원문의 문장. 원문에 그대로 있는지 코드로 확인한 것만 저장한다 |
| 필요한 도구 | 규정을 처리하는 데 있어야 하지만 절차집에 맞는 계약이 없는 도구. 이름과 쓰임새만 보여 준다 |

### 요구사항

- REQ-SOPAUTHOR-001 WHEN 편집자 이상이 글이나 파일 하나로 작성 실행을 요청하면 THE SYSTEM SHALL 파일을 글로 바꾸고 상한을 검사한 뒤 작성 실행을 큐에 넣고 202 로 답한다.
- REQ-SOPAUTHOR-002 WHEN 글이 없거나 상한을 넘거나 파일을 읽지 못하면 THE SYSTEM SHALL 이유를 구분할 수 있는 코드로 거절하고 작성 실행을 만들지 않으며 모델을 부르지 않는다.
- REQ-SOPAUTHOR-003 WHEN 작성 실행을 만들면 THE SYSTEM SHALL 원문을 DB 에 저장하지 않고 Redis 에 30분까지만 두며 워커가 읽을 때 지운다. 원문을 에러 메시지 · 로그 · 추적에 싣지 않는다.
- REQ-SOPAUTHOR-004 WHEN 작성 실행이 돌면 THE SYSTEM SHALL 문서 나누기, 항목 후보 뽑기, 칸 채우기, 조립을 정해진 차례로 하고 모델에 도구를 주지 않는다.
- REQ-SOPAUTHOR-005 WHEN 제안 항목을 만들면 THE SYSTEM SHALL 근거 문장이 원문에 그대로 있는지 코드로 확인하고 확인한 근거가 없는 항목에는 이유를 붙여 고를 수 없게 한다.
- REQ-SOPAUTHOR-006 WHEN 모델이 쓴 글에 수가 있으면 THE SYSTEM SHALL 그 항목의 근거 문장에 같은 수와 단위가 있는지 확인하고 없으면 이유를 붙여 고를 수 없게 한다.
- REQ-SOPAUTHOR-007 WHEN 절차를 제안하면 THE SYSTEM SHALL 저장된 초안에 있는 도구 계약만 연결하고 맞는 계약이 없으면 연결을 비우고 필요한 도구에 이름과 쓰임새를 적는다.
- REQ-SOPAUTHOR-008 WHEN 상태를 바꾸는 도구를 연결한 절차를 제안하면 THE SYSTEM SHALL 자동화 수준을 `approve` 로 정한다. 자동화 수준과 값의 근거 요건(`grounding`)은 코드가 정하고 문서와 모델 출력으로 바뀌지 않는다.
- REQ-SOPAUTHOR-009 WHEN 편집자가 고른 항목을 더하면 THE SYSTEM SHALL 브라우저에서 편집 중인 초안에 새 항목으로만 더하고 저장하지 않은 편집과 있는 항목을 바꾸지 않는다.
- REQ-SOPAUTHOR-010 WHEN 더할 항목의 ID 가 편집 중인 초안과 겹치면 THE SYSTEM SHALL 새 ID 를 붙이고 함께 더하는 항목끼리의 참조도 새 ID 로 바꾼다.
- REQ-SOPAUTHOR-011 WHEN 편집자가 항목을 고르고 더하기 전이면 THE SYSTEM SHALL 정의 스키마와 승인 검증으로 더한 뒤의 정의를 검사해 새로 생기는 오류와 경고를 보여 준다. 이 결과로 더하기를 막지 않는다.
- REQ-SOPAUTHOR-012 WHEN 절차집에 끝나지 않은 작성 실행이 있으면 THE SYSTEM SHALL 새 요청을 409 `SOP_AUTHORING_RUN_IN_PROGRESS` 로 거절한다. 동시에 온 요청도 하나만 받는다.
- REQ-SOPAUTHOR-013 WHEN 편집자 이상이 작성 실행을 취소하거나 작성 실행이 시한을 넘으면 THE SYSTEM SHALL 진행 중인 모델 호출을 끊고 새 호출을 시작하지 않으며 제안을 남기지 않는다.
- REQ-SOPAUTHOR-014 WHEN 서버가 작성 실행 도중에 내려가 진행 신호가 끊기거나 원문이 사라지면 THE SYSTEM SHALL 그 작성 실행을 실패로 끝내고 저절로 다시 돌리지 않는다.
- REQ-SOPAUTHOR-015 WHEN 편집자가 화면을 새로 고치거나 다시 열면 THE SYSTEM SHALL 진행 중인 작성 실행의 상태와 최근에 완료한 작성 실행 5개의 제안을 다시 보여 준다.
- REQ-SOPAUTHOR-016 WHEN 뷰어가 작성 실행을 요청하거나 조회하거나 취소하면 THE SYSTEM SHALL 403 `EDITOR_REQUIRED` 로 거절한다. 절차집이나 작성 실행이 현재 워크스페이스에 없으면 404 `RESOURCE_NOT_FOUND` 로 답한다.
- REQ-SOPAUTHOR-017 WHEN 원문의 일부에서 후보를 뽑지 못하면 THE SYSTEM SHALL 나머지로 제안을 만들고 읽지 못한 부분의 자리를 제안과 함께 보여 준다.

## 하위 문서

| 문서 | 내용 | 상세를 적는 요구사항 |
| --- | --- | --- |
| [SOP 작성 어시스턴트 — 제안 만들기](CLE-SOP-AUTHOR-PROPOSAL.md) | 문서 나누기, 모델에 묻는 것, 근거와 수의 확인, 제안의 모양, 초안에 더하는 규칙 | REQ-SOPAUTHOR-004 ~ 011, 017 |

## 입력

한 번에 글 하나나 파일 하나를 받는다. 둘 다 있거나 둘 다 없으면 400 `VALIDATION_ERROR` 다.

| 입력 | 글로 바꾸는 방법 |
| --- | --- |
| 붙여 넣은 글 | 그대로 쓴다 |
| `.md` · `.txt` | UTF-8 로 읽는다. UTF-8 이 아니면 읽지 못한 파일이다 |
| `.pdf` | [지식 저장소의 파서](../CLE-KB/CLE-KB-EMBED.md#지원-형식)로 쪽마다 글을 뽑는다. 별도 스레드에서 읽고 시간이나 메모리가 [상한](#상한)을 넘으면 멈춘다 |

글로 바꾸는 일은 요청을 처리하는 동안 끝낸다. 읽지 못하는 파일은 작성 실행을 만들기 전에 알려 준다. 스캔한 PDF 는 뽑을 글이 없어서 빈 문서로 거절한다.

읽은 글은 다음 차례로 다듬는다. 이 문서와 하위 문서에서 원문은 이렇게 다듬은 글이다.

1. 줄바꿈과 쪽 나눔 문자를 `\n` 으로 맞춘다.
2. DB 에 저장할 수 없거나 화면에 보이지 않는 글자를 뺀다. NUL 과 짝 없는 서로게이트, 줄바꿈과 탭을 뺀 C0 제어 문자, DEL, U+FFFD, BOM 이다.
3. 이어진 결합 문자를 30개까지만 남기고 NFC 로 정규화한다.

파일 이름에도 2번과 3번을 적용하고 뒤의 255자만 남긴다.

[상한](#상한)의 글자 수는 원문에서 유니코드 코드 포인트로 센다. 3번을 하기 전의 글이 상한의 4배를 넘으면 정규화하지 않고 `SOP_AUTHORING_SOURCE_TOO_LONG` 으로 거절한다. PDF 는 쪽마다 본다([Rationale](#정규화하기-전에도-길이를-본다)).

### 상한

| 대상 | 상한 | 정하는 곳 |
| --- | --- | --- |
| 원문 | 30,000자 | `SOP_AUTHORING_MAX_SOURCE_CHARS` |
| 제안 항목 | 40개. 넘으면 문서 순서로 앞의 것만 남기고 뺀 수를 보여 준다 | `SOP_AUTHORING_MAX_ITEMS` |
| 작성 실행의 모델 호출 | 60번. 다시 묻기, 나눠 묻기, 재시도도 센다 | `SOP_AUTHORING_MAX_LLM_CALLS` |
| 작성 실행의 시간 | 10분 | `SOP_AUTHORING_TIMEOUT_MS` |
| 파일 | 5MB, PDF 는 50쪽 | 상수 |
| PDF 하나를 글로 바꾸는 시간과 메모리 | 10초(차례를 기다린 시간은 넣지 않는다), 512MB | 상수 |
| 글로 바꾸기를 기다리는 PDF | 서버마다 하나씩 바꾸고 4건까지 기다린다. 넘으면 503 `SERVICE_UNAVAILABLE` | 상수 |

환경 변수의 값이 1 이상의 정수가 아니면 표의 기본값을 쓴다. 모델 호출이 상한에 닿으면 아직 묻지 못한 조각은 읽지 못한 부분으로, 칸을 채우지 못한 항목은 고를 수 없는 항목으로 남기고 끝낸다.

## 작성 실행

```mermaid
stateDiagram-v2
  [*] --> queued: 요청
  queued --> running: 워커가 시작
  queued --> cancelled: 취소
  queued --> failed: 30분 안에 시작하지 못함
  running --> completed: 제안을 저장
  running --> cancelled: 취소
  running --> failed: 시한 · 모델 에러 · 원문 없음 · 진행 신호 끊김
```

1. 요청을 받으면 절차집, 채팅 모델 설정, 끝나지 않은 작성 실행, 원문을 차례로 확인하고 `sop_authoring_run` 행을 만든다. 이미 작성 실행이 있으면 파일을 읽기 전에 409 로 답한다. 원문을 Redis 키 `sop:authoring-source:<작성 실행 ID>` 에 30분 시한으로 넣고 큐 `sop-authoring-run` 에 작성 실행 ID 만 넣는다. Redis 나 큐에 넣지 못하면 행을 지우고 503 `SERVICE_UNAVAILABLE` 로 답한다. 응답은 늦었지만 워커가 이미 시작했으면 지우지 않고 202 로 답한다. 넣는 사이에 취소됐으면 원문을 지우고 `cancelled` 인 작성 실행을 돌려준다.
2. 워커는 `queued` 인 행만 조건부 갱신으로 `running` 으로 바꾼다. 바꾸지 못하면 아무것도 하지 않는다.
3. 원문을 읽으면서 Redis 에서 지운다. 원문이 없으면 `source_expired` 실패로 끝낸다.
4. 저장된 초안을 한 번 읽어 그 revision 을 행에 적고 작성 실행이 끝날 때까지 쓴다.
5. [제안을 만들고](CLE-SOP-AUTHOR-PROPOSAL.md#단계) 단계와 진행한 수를 행에 적는다.
6. 워커는 5초마다 `heartbeat_at` 을 갱신하며 취소 요청을 읽는다. 갱신한 행이 없으면 멈춘다.

- `queued` 를 취소하면 바로 `cancelled` 로 바꾸고 Redis 의 원문을 지운다. `running` 을 취소하면 취소 요청을 적고 워커가 멈춘 뒤 `cancelled` 로 바꾼다.
- 큐의 재시도를 쓰지 않는다. `heartbeat_at` 이 60초 넘게 멈춘 `running` 과 30분 넘게 시작하지 못한 `queued` 는 작성 실행을 조회하거나 새로 요청하거나 취소할 때 `interrupted` 실패로 바꾼다. 서버가 정상 종료할 때는 워커가 바로 바꾼다.
- 제안은 작성 실행이 `running` 일 때만 저장한다. 취소 · 시한 · 실패로 끝난 작성 실행에는 제안이 없다.
- 절차집마다 `completed` 는 최근 5개, `failed` · `cancelled` 는 둘을 합쳐 마지막 하나만 남긴다. 새 작성 실행을 만들 때 오래된 것을 지운다.
- 실패 로그에는 작성 실행 ID, 단계, 에러의 종류, 글자 수만 적는다. 제공자의 에러 글에 요청 내용이 섞일 수 있어 그 글을 적지 않는다.

### 모델

채팅 모델 설정 하나를 고른다. 고르지 않으면 워크스페이스 기본 설정이고 기본 설정도 없으면 400 `MODEL_CONFIG_DEFAULT_MISSING` 이다. 모델은 작성 어시스턴트의 어댑터가 [LLM 서비스](../CLE-AI/CLE-AI-LLM-SERVICE.md)의 `chat` 으로 부른다. SOP 에이전트 노드의 어댑터를 거치지 않지만 호출의 시한과 재시도는 [SOP LLM 연산](CLE-SOP-TURN-LLM.md)과 같은 값을 쓴다. 다시 시도하는 일도 어댑터가 하고 LLM 서비스의 재시도는 `disableInnerRetry` 로 끈다. 그래서 어댑터의 시도 하나를 [상한](#상한)의 모델 호출 하나로 센다.

출력 한도는 어댑터가 정해 보낸다. 답이 한도에서 끊기거나 모델이 한도를 거절할 때는 [답의 길이](CLE-SOP-AUTHOR-PROPOSAL.md#답의-길이)를 따른다. 온도는 보내지 않고 모델 설정의 기본 파라미터도 채우지 않는다([Rationale](#모델-설정의-기본-파라미터를-채우지-않는다)).

모델 호출은 [LLM 사용량](../CLE-AI/CLE-AI-USAGE.md)에 워크스페이스 · 모델과 함께 남고 워크플로우 · 워크플로우 실행 · 노드 실행은 비운다. 작성 실행 하나의 토큰 합계는 `sop_authoring_run` 에 적는다.

## 데이터 모델

### `sop_authoring_run`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 작성 실행 ID |
| `workspace_id` · `procedure_book_id` | uuid | 복합 FK → `procedure_book(id, workspace_id)` CASCADE |
| `status` | varchar(16) | `queued` · `running` · `completed` · `failed` · `cancelled` |
| `failure_reason` | varchar(32), null | `failed` 의 이유. `source_expired` · `model_error` · `timeout` · `interrupted` · `internal_error` |
| `source_kind` | varchar(8) | `text` · `md` · `txt` · `pdf` |
| `source_name` | varchar(255), null | 올린 파일의 이름. 붙여 넣은 글이면 null |
| `source_chars` | integer | 원문의 글자 수 |
| `draft_revision` | integer, null | 제안을 만들 때 읽은 초안의 revision |
| `phase` | varchar(16), null | `outlining` · `filling` · `assembling` |
| `phase_done` · `phase_total` | integer | 지금 단계에서 마친 수와 전체 수 |
| `proposal` | jsonb, null | [제안](CLE-SOP-AUTHOR-PROPOSAL.md#제안의-모양). `completed` 일 때만 값이 있다. 저장하거나 조회할 때 가리지 않는다 |
| `model_config_id` · `model` | uuid · varchar(200) | 쓴 채팅 모델 설정과 모델 ID. FK 를 걸지 않아 설정을 지워도 남는다 |
| `input_tokens` · `output_tokens` | integer | 채팅 호출의 토큰 합계 |
| `requested_by` | uuid | FK → `user` NO ACTION |
| `created_at` · `started_at` · `heartbeat_at` · `cancel_requested_at` · `finished_at` | timestamptz | `created_at` 말고는 null 이 될 수 있다 |

테이블은 마이그레이션 `sop_authoring_run` 하나로 만든다. 새 테이블이라 `CONCURRENTLY` 를 쓰지 않는다.

| 인덱스 | 쓰는 곳 |
| --- | --- |
| `(procedure_book_id, workspace_id, created_at DESC)` | 최근 작성 실행, 절차집 삭제 연쇄 |
| `(procedure_book_id)` UNIQUE WHERE `status IN ('queued', 'running')` | 절차집마다 작성 실행 하나 |

`requested_by` 에는 인덱스를 두지 않는다. 사용자를 가리키는 다른 FK 와 같다([인덱스 목록](../CLE-PLAT/CLE-PLAT-DATA-INDEX.md#인덱스-목록)).

## API

경로는 `/api/procedure-books/:id` 아래다. 절차집 규약은 [화면과 API](CLE-SOP-BOOK-UI-API.md)를 따른다. 모두 편집자 이상만 부른다.

| 메서드 | 경로 | 하는 일 |
| --- | --- | --- |
| POST | `/authoring-runs` | multipart. `text` 나 `file` 하나와 `modelConfigId?`. 202 와 작성 실행 |
| GET | `/authoring-runs` | [고정 목록](../CLE-API/CLE-API-CONV-RESP.md#53-고정-목록-응답). 끝나지 않은 작성 실행, 완료한 최근 5개, 실패하거나 취소한 마지막 하나의 상태와 항목 수. 최근 것부터 놓고 제안은 싣지 않는다 |
| GET | `/authoring-runs/:runId` | 상태, 진행, 토큰, 제안 |
| POST | `/authoring-runs/:runId/cancel` | 200 과 작성 실행. 이미 끝났으면 그대로 돌려준다 |

별도의 요청 빈도 한도를 두지 않고 [전역 한도](../CLE-API/CLE-API-CONV-RATE.md#7-요청-빈도-제한)를 따른다. 절차집마다 작성 실행이 하나이고 기다리는 PDF 의 수도 정해져 있다.

고른 항목을 더하는 API 는 없다. 더하기는 브라우저에서 끝나고 저장은 절차집의 `PATCH` 와 `expectedRevision` 을 그대로 쓴다.

### 에러

| 코드 | HTTP | 언제 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 글과 파일이 둘 다 있거나 둘 다 없다 · 정하지 않은 필드가 있다 · 붙여 넣은 글이 5MB 를 넘는다 |
| `INVALID_FILE_TYPE` | 400 | 받지 않는 파일 형식이다 |
| `MODEL_CONFIG_DEFAULT_MISSING` | 400 | 채팅 설정을 고르지 않았는데 워크스페이스 기본 채팅 설정이 없다 |
| `EDITOR_REQUIRED` · `NOT_A_MEMBER` | 403 | 뷰어가 요청했다 · 멤버가 아니다 |
| `RESOURCE_NOT_FOUND` | 404 | 절차집이나 작성 실행이 없다 |
| `MODEL_CONFIG_NOT_FOUND` | 404 | 고른 설정이 없거나 채팅 설정이 아니다 |
| `SOP_AUTHORING_RUN_IN_PROGRESS` | 409 | 이 절차집에 끝나지 않은 작성 실행이 있다. `details.runId` |
| `PAYLOAD_TOO_LARGE` | 413 | 파일이 5MB 를 넘는다 |
| `SOP_AUTHORING_SOURCE_EMPTY` | 422 | 읽은 글이 없다. 스캔한 PDF 도 여기에 든다 |
| `SOP_AUTHORING_SOURCE_TOO_LONG` | 422 | 글자 수나 PDF 쪽수가 상한을 넘는다. `details.unit`(`chars` · `pages`) · `details.limit` |
| `SOP_AUTHORING_FILE_UNREADABLE` | 422 | 파일을 읽지 못했다. `details.reason`(`corrupt` · `password` · `encoding` · `timeout` · `memory`) |
| `SERVICE_UNAVAILABLE` | 503 | 큐나 Redis 에 넣지 못했다 · 기다리는 PDF 가 많다 · 서버가 내려가 PDF 를 읽다가 멈췄다 |

글과 파일 가운데 하나를 고르는 요청이라 파일이 없어도 `FILE_REQUIRED` 를 쓰지 않는다. 빈 파일은 `SOP_AUTHORING_SOURCE_EMPTY` 다.

### 권한과 워크스페이스 경계

모든 요청은 절차집을 ID 와 현재 워크스페이스로 먼저 찾는다. 작성 실행은 ID · 절차집 · 워크스페이스 셋으로, 모델 설정은 현재 워크스페이스와 `chat` 종류로 거른다. 다른 워크스페이스의 것은 없는 것과 같은 답을 받는다.

## 화면

절차집 [상세](CLE-SOP-BOOK-UI.md#상세)의 머리에 「문서에서 초안 만들기」 버튼을 둔다. 편집자 이상에게만 보인다. 누르면 옆에서 여는 패널이 열리고 뒤의 편집 화면과 편집 중인 내용은 그대로 남는다.

- **입력**: 글과 파일 가운데 하나를 고르고 채팅 모델 설정을 고른다. 문서를 모델에 보내고 비용이 든다는 것, 원문은 저장하지 않고 인용한 문장만 남는다는 것, 고객 정보나 비밀값이 든 문서를 넣지 말라는 것을 알린다. 저장하지 않은 편집이 있으면 제안은 저장된 초안의 도구 계약과 개념을 보고 만든다고 알린다.
- **진행**: 3초마다 상태를 읽어 단계와 진행한 수를 보이고 취소 버튼을 둔다. 패널을 닫아도 작성 실행은 계속된다. 실패하면 이유를 보이고 글이나 파일을 다시 넣어 새로 요청하라고 안내한다.
- **제안**: 절차 · 개념 · 안내 문서로 나눠 보인다. 항목마다 내용과 근거 문장(문서의 절 제목이나 쪽 번호)을 보인다. 고를 수 없는 항목에는 이유를 보인다. 읽지 못한 부분이 있으면 목록 위에 그 자리를 알린다. 비워 둔 칸(조건식, 이어지는 절차 등)과 그 때문에 승인 검증에 걸릴 것을 미리 알린다. 자동화 수준이 `approve` 인 절차에는 고객이 확인해도 실행하지 않고 처리를 넘긴다는 것과 바로 실행하려면 `confirm` 으로 낮춰야 한다는 것을 한 줄로 알린다.
- **필요한 도구**: 이름, 쓰임새, 그 도구가 필요한 절차를 보인다. 도구 계약은 「도구」 탭에서 직접 만든다고 알린다.
- **더하기 전 검사**: 고른 항목을 더하면 새로 생기는 오류와 경고만 보이고 처음부터 있던 것은 보이지 않는다. 검증 결과에 문제가 일부만 실린 경우는 이와 다를 수 있다. 이 경우는 제안 만들기 [「초안에 더하기」](CLE-SOP-AUTHOR-PROPOSAL.md#초안에-더하기)를 따른다.
- **더한 뒤**: 더한 항목 수와 저장해야 남는다는 것을 알린다. 다른 사람이 먼저 저장했으면 저장할 때 지금의 충돌 대화상자가 뜬다.
- **지난 작성 실행**: 완료한 최근 5개에서 골라 제안을 다시 연다. 마지막 작성 실행이 실패했거나 취소됐으면 그 이유도 보인다.
- **절차집 삭제 확인 창**: 작성 실행의 제안도 함께 지워진다고 알린다.

## 남은 결정

- 대화로 초안 고치기, [보강함](CLE-SOP-INBOX.md) 묶음에서 시작하는 제안, 있는 항목을 바꾸는 제안은 넣지 않았다. 쓰임을 보고 정한다.
- 제안의 품질을 재는 문서 모음은 아직 없다. 실제 모델의 결과를 모은 뒤 정한다.

## 구현 위치

- `codebase/backend/migrations/V*__sop_authoring_run.sql`: 테이블과 인덱스
- `codebase/backend/src/modules/sop/authoring/`: 컨트롤러, 서비스, 큐 워커, 문서 읽기, 제안 만들기
- `codebase/backend/src/modules/sop/run/`: 시나리오 실행과 함께 쓰는 실행 감시와 실행 행 만들기
- `codebase/backend/src/modules/knowledge-base/parsers/pdf-worker-reader.ts` · `pdf.worker.ts`: 지식 저장소와 함께 쓰는 PDF 읽기 워커
- `codebase/frontend/src/components/procedure-book/authoring-*`: 패널과 더하기 함수
- `codebase/frontend/src/lib/api/sop-authoring.ts`: API 호출과 응답 타입
- `codebase/backend/test/sop-authoring.e2e-spec.ts`: 요청부터 승인 검증까지의 흐름, 권한, 입력 거절
- `codebase/backend/test/sop-authoring-store.e2e-spec.ts`: 상태 전이와 보관
- `codebase/frontend/e2e/procedure-books/procedure-book-authoring.spec.ts`: 화면에서 제안을 받아 더하고 저장하는 흐름

## Rationale

### 새 항목을 더하기만 한다

결정일: 2026-12-26

있는 항목은 사람이 고친 결과일 수 있다. 모델이 그 항목을 바꾸면 편집자가 바뀐 칸을 하나씩 찾아야 하고 고객이 따르던 규칙이 모르는 사이에 바뀐다. 더하기만 하면 제안이 틀려도 더한 항목을 지우면 끝난다.

- 기각: 있는 항목을 바꾸는 제안. 바뀐 곳을 견주는 화면이 먼저 필요하다.
- 기각: 도구 계약까지 만드는 안. 계약에는 연결과 응답 경로가 필요하고 규정 문서에는 그 정보가 없다. 모양만 맞는 계약은 승인 뒤 실제 호출에서 실패한다.

### 저장은 사람이 한다

결정일: 2026-12-26

제안을 서버에서 초안에 바로 쓰면 다른 사람이 편집 중인 내용과 부딪친다. 브라우저의 편집 상태에 더하면 되돌리기와 저장 충돌 처리를 지금 것 그대로 쓴다. [AI 어시스턴트](../CLE-WF/CLE-WF-ASSIST.md)도 편집 화면의 상태만 바꾸고 저장은 사람에게 맡긴다.

- 기각: 고른 항목을 서버에서 더하는 API. 저장하지 않은 편집을 함께 보내야 하고 충돌 규칙이 하나 더 생긴다.

### AI 어시스턴트의 세션을 쓰지 않는다

결정일: 2026-12-26

AI 어시스턴트의 세션은 워크플로우 하나에 딸리고 모델이 대화하며 도구를 골라 부른다. 이 기능에는 워크플로우가 없고 단계가 정해져 있다. 문서 속 지시문이 도구 호출로 이어질 길을 없애려고 모델에 도구를 주지 않는다.

- 기각: 세션의 워크플로우를 비울 수 있게 바꿔 함께 쓰는 안. 두 기능의 권한과 화면이 달라 세션을 읽는 곳마다 갈래가 생긴다.

### 원문은 Redis 에 잠깐만 둔다

결정일: 2026-12-26

규정 문서에는 밖에 알리지 않은 내용이 있을 수 있다. 제안을 확인하는 데는 근거 문장이면 충분하다. DB 에 두면 지운 뒤에도 백업에 남는다. 확인한 근거 문장은 제안과 함께 DB 에 남으므로 백업에도 남는다. 워커가 읽을 때 지우므로 끊긴 작성 실행을 이어 돌릴 수 없고 편집자가 문서를 다시 넣어야 한다.

- 기각: 원문을 큐 작업에 싣는 안. 큐에 남은 작업과 실패한 작업의 기록에 원문이 남는다.
- 기각: 원문을 행에 저장하고 끝나면 지우는 안. 백업과 복제에 남고 끊긴 작성 실행의 원문을 따로 치워야 한다.

### 정규화하기 전에도 길이를 본다

결정일: 2026-12-26

NFC 로 정규화할 때는 이어진 결합 문자의 순서도 맞춘다. 그 시간은 이어진 길이의 제곱으로 늘고 그동안 서버가 다른 요청을 처리하지 못한다. 5MB 까지 받으므로 이런 글 하나로 서버가 멈출 수 있다. 30개는 유니코드가 정한 Stream-Safe 형식(UAX #15)의 수이고 실제 글자를 적는 데 쓰는 수보다 훨씬 많다.

정규화하면 글자 수는 적어도 4분의 1이 남는다. 그래서 정규화하기 전에 상한의 4배를 넘은 글은 정규화해도 상한을 넘는다. 결합 문자를 아주 길게 이은 글은 30개까지 자르면 상한 안에 들 수도 있지만 함께 거절한다.

- 기각: 정규화하기 전의 글자 수에 상한을 그대로 적용하는 안. macOS 에서 만든 글은 한글이 자모로 나뉘어 있어 화면에 보이는 글자 수가 상한 안이어도 거절된다.

### 절차집마다 작성 실행 하나만 받는다

결정일: 2026-12-26

두 편집자가 같은 문서를 함께 돌리면 같은 항목이 두 벌 생긴다. 하나로 막고 지금 도는 작성 실행을 보여 준다. 부분 UNIQUE 인덱스로 지켜서 서버가 여러 대여도 하나만 받는다.

[시나리오 실행](CLE-SOP-SCENARIO.md)은 워크스페이스마다 하나다. 시나리오 실행은 많으면 100턴이고 턴마다 모델을 여러 번 부른다. 작성 실행은 많아야 60번이라 절차집이 달라 겹쳐도 부담이 작다. 서버마다 동시에 도는 작성 실행이 둘이고 작성 실행 하나가 모델을 동시에 셋까지만 불러서, 같은 모델 설정을 쓰는 고객 대화가 제공자의 요청 한도에 밀리는 일도 줄인다.

서버가 여러 대면 그만큼 더 많은 작성 실행이 함께 돈다. 워크스페이스 전체의 동시 호출 수는 따로 막지 않는다. 제공자의 한도에 걸리면 [SOP LLM 연산](CLE-SOP-TURN-LLM.md)의 재시도 규칙을 따르고 그래도 안 되면 그 작성 실행만 실패한다.

- 기각: 워크스페이스마다 하나로 막는 안. 다른 절차집을 만드는 사람이 까닭 없이 기다린다.

### 모델 설정의 기본 파라미터를 채우지 않는다

결정일: 2026-12-26

모델 설정 폼은 손대지 않아도 온도 0.7 과 최대 길이 4,096 을 저장한다. 이 길이로는 후보가 많은 조각의 답이 끊기고 온도가 높으면 인용문이 원문과 달라져 버려지기 쉽다. LLM 서비스의 기준은 사용자가 설정을 고르는 호출에서 채우는 것이지만 [SOP LLM 연산](CLE-SOP-TURN-LLM.md#모델-설정-기본-파라미터를-채우지-않는다)과 같은 이유로 채우지 않는다.

- 기각: 길이만 정하고 온도는 채우는 안. 폼이 늘 0.7 을 저장하므로 편집자가 고르지 않은 값이 들어간다.

### 완료한 작성 실행 5개만 남긴다

결정일: 2026-12-26

제안에는 내부 규정의 문장이 들어 있어 쌓아 두지 않는다. [시나리오 결과](CLE-SOP-SCENARIO.md)처럼 최근 5개를 남기고 실패하거나 취소된 것은 세지 않는다. 실패를 함께 세면 다섯 번 실패했을 때 비용을 들여 받은 제안이 모두 지워진다. 실패한 작성 실행에는 제안이 없어서 마지막 이유 하나만 남겨도 된다.

- 기각: 상태를 가리지 않고 5개를 남기는 안. 모델 설정이 잘못돼 되풀이해 실패하면 쓸 수 있는 제안이 사라진다.
- 기각: 기간으로 지우는 안. 지우는 일을 따로 돌려야 하고 자주 쓰는 절차집에는 많이 쌓인다.

### 끊긴 작성 실행은 다시 돌리지 않는다

결정일: 2026-12-26

다시 돌리면 사람이 누르지 않은 모델 비용이 든다. 원문도 이미 지워졌다. 진행 신호로 끊긴 것을 가려 실패로 끝내고 사람이 다시 누르게 한다.

### 조회도 편집자만 한다

결정일: 2026-12-26

제안에는 내부 규정의 문장이 들어 있고 아직 절차집에 더하지 않은 내용이다. 제안으로 할 수 있는 일은 초안에 더하는 것뿐이라 뷰어에게는 쓰임이 없다.

- 기각: 시나리오 결과처럼 멤버 모두에게 보이는 안. 시나리오 결과는 뷰어도 보는 절차집에서 나온 것이다.

### 탭이 아니라 옆 패널에서 연다

결정일: 2026-12-26

절차집 상세에는 이미 탭이 열 개 있고 이 기능은 초안을 만들 때 가끔 쓴다. 패널로 열면 편집 중인 항목을 뒤에 두고 제안과 견줄 수 있다.

### 제안의 글은 가리지 않는다

결정일: 2026-12-26

제안은 편집자가 초안에 그대로 더할 글이라 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)을 적용하지 않는다. 자격 증명으로 보이는 글자를 가리면 안내 문서에 가림 표시가 들어간다. 초안의 정의도 적은 그대로 둔다. [시나리오 결과](CLE-SOP-SCENARIO.md)의 응답을 가리는 것과 다른 점은 둘이다. 제안은 그대로 정의가 되는 글이고 편집자만 읽는다. 그래서 입력 화면에서 고객 정보와 비밀값이 든 문서를 넣지 말라고 알리고 조회를 편집자로 제한한다.

- 기각: 저장하거나 조회할 때 가리는 안. 근거 문장이 원문과 달라 보이고 더한 글을 사람이 다시 고쳐야 한다.

### 근거 문장은 절차집에 남기지 않는다

결정일: 2026-12-26

[정의 형식](CLE-SOP-BOOK-SCHEMA.md)에 출처 칸을 더하면 승인 버전과 내보낸 YAML 에 내부 규정의 문장이 섞인다. 편집자가 항목을 고치면 근거와 내용이 어긋나는데 그것을 알려 줄 방법도 없다. 근거는 고를 때 필요하고 최근 작성 실행에서 다시 볼 수 있다.

이 결정은 출처를 적는 칸에만 해당한다. 안내 문서의 본문은 [근거 문장을 이어 만들므로](CLE-SOP-AUTHOR-PROPOSAL.md#안내-문서-본문은-원문-문장을-그대로-잇는다) 편집자가 더하면 그 문장이 절차집에 남는다.
