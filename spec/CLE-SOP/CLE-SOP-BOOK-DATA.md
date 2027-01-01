---
id: "CLE-SOP-BOOK-DATA"
title: "절차집 — 저장 구조"
type: "design"
version: 9
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "34989b4f1bbb1c9bde165db9df0480a4d8983aade3f4ea504aa774acac974acf"
read_as: "approved_fallback"
task: "CLE-T-3EXKX8"
source_paths: []
mirror_sha256: "b5482d4eb389f1eacbcd6ab20bfa00a8b3aece348655d6e99227062d5eeb5e59"
etag: "sha256-5c7b68a965f3fe35d1d49dc7cf8583a5b5f4793cb4f0f545fef546b0a4af95f3"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 하위 문서다. 절차집과 승인 버전의 테이블, 승인할 때 계산해 승인 버전에 두는 임베딩을 정한다. 초안 저장 · 승인 단계와 요구사항은 [절차집](CLE-SOP-BOOK.md)에 있다. 이 문서에는 요구사항 번호가 없다. 맡는 범위는 부모 문서의 [하위 문서](CLE-SOP-BOOK.md#하위-문서) 절에 있다.

## `procedure_book`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 절차집 ID |
| `workspace_id` | uuid | 소속 워크스페이스. DB FK CASCADE 라 워크스페이스를 지우면 함께 지운다 |
| `name` | varchar(100) | 표시 이름. 1~100자 |
| `description` | text, null | 설명 |
| `draft` | jsonb | 초안 정의. 형식은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md) |
| `draft_revision` | integer | 초안을 바꿀 때마다 1씩 오른다. 만들 때 1 |
| `template_key` | varchar(64), null | 기본 템플릿으로 만들었으면 그 키 |
| `shared_template_id` | uuid, null | 공유 템플릿으로 만들었으면 그 템플릿의 ID. FK SET NULL |
| `shared_template_name` | varchar(100), null | 만들 때의 공유 템플릿 이름 |
| `shared_template_publish_version` | integer, null | 만들 때의 게시 버전 |
| `created_by` · `updated_by` | uuid | 만든 사람 · 마지막으로 고친 사람. FK NO ACTION |
| `created_at` · `updated_at` | timestamptz | 만든 시각 · 고친 시각 |

`shared_template_*` 세 컬럼을 채우는 규칙과 인덱스, 공유 템플릿을 담는 테이블은 [SOP 절차집 템플릿 공유 「데이터 모델」](CLE-SOP-TEMPLATE.md#데이터-모델)이 정한다.

## `procedure_book_version`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 승인 버전 ID. 노드 실행과 절차 추적이 기록한다 |
| `procedure_book_id` | uuid | 절차집. DB FK CASCADE 라 절차집을 지우면 함께 지운다 |
| `version` | integer | 1부터. (`procedure_book_id`, `version`) 유일 |
| `definition` | jsonb | 승인한 정의 원본. 옛 버전 보기 · 내보내기 · 불러오기에 쓴다 |
| `compiled` | jsonb | 상속을 풀고 시스템 개념을 더한 실행용 정의. 턴 처리와 도구 실행기는 이것을 읽는다 |
| `services` | text[] | 바인딩이 쓰는 서비스 유형(`cafe24` · `makeshop` · `http` · `email` · `webhook` · `mcp`). 노드 설정이 연결 칸을 그릴 때 쓴다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)). 워크플로우 바인딩은 통합 연결을 쓰지 않아 넣지 않는다. 이름표는 `compiled` 에서 읽는다 |
| `warnings` | jsonb | 승인 때 남은 경고. [승인 검증 결과의 한도](CLE-SOP-BOOK-UI-API.md#승인-검증-결과의-한도)까지만 담는다 |
| `warning_count` | integer, null | 승인 때 남은 경고의 전체 수. `warnings` 에 담지 않은 경고도 센다. 이 컬럼을 더하기 전에 승인한 버전은 비어 있고 그때는 `warnings` 의 길이가 전체 수다 |
| `embedding_config_id` | uuid | 아래 세 임베딩을 계산한 모델 설정. 승인 때의 워크스페이스 기본 임베딩 설정이다. FK 를 걸지 않아 설정을 지워도 값이 남는다 |
| `embedding_model` | varchar(200) | 그 임베딩 모델 ID |
| `concept_embeddings` | jsonb | 개념 ID → 벡터. 시스템 개념 `NONE` 은 분류 후보 끝에 늘 붙으므로 넣지 않는다([LLM 연산](CLE-SOP-TURN-LLM.md#연산)) |
| `procedure_embeddings` | jsonb | 진입 절차 ID → 벡터 |
| `guide_embeddings` | jsonb | 안내 문서 ID → 벡터 |
| `source_revision` | integer | 승인한 초안의 `draft_revision`. 최신 승인 버전의 이 값과 `draft_revision` 이 다르면 승인 뒤 초안이 바뀐 것이다 |
| `note` | varchar(500), null | 승인 메모 |
| `approved_by` · `approved_at` | uuid · timestamptz | 승인한 사람(FK NO ACTION)과 시각 |

- 최신 승인 버전은 그 절차집에서 `version` 이 가장 큰 행이다. 따로 포인터를 두지 않는다.
- `compiled` 의 모양은 runner 가 읽는 형태라 [SOP 턴 처리](CLE-SOP-TURN.md)와 맞춘다. 상속을 푸는 규칙은 [정의 형식 「상속」](CLE-SOP-BOOK-SCHEMA.md#상속)이 정한다.
- 목록 인덱스는 `procedure_book (workspace_id, updated_at DESC)` 다. 임베딩은 jsonb 라 벡터 인덱스를 두지 않는다. FK 와 인덱스는 [FK 삭제 동작](../CLE-PLAT/CLE-PLAT-DATA-FK.md#fk-삭제-동작) · [인덱스 전략](../CLE-PLAT/CLE-PLAT-DATA-INDEX.md) 목록에도 있다.

## 임베딩 저장

승인할 때 워크스페이스 기본 임베딩 설정([모델 설정](../CLE-AI/CLE-AI-MODELS.md)) 하나로 개념 · 진입 절차 · 안내 문서의 임베딩을 계산한다. 결과는 그 설정 ID · 모델 ID 와 함께 승인 버전 행에 둔다. 대상 하나에 벡터가 하나씩이다.

| 대상 | 임베딩할 글 | 저장 컬럼 |
| --- | --- | --- |
| 개념(인스턴스) | `label` 과 `description` 을 줄바꿈으로 이은 글 | `concept_embeddings` |
| 진입 절차(컴파일 결과의 `entry: true`) | `label`, 공백 하나, `semanticCondition` 을 이어 앞뒤 공백을 뗀 글 | `procedure_embeddings` |
| 안내 문서 | `title`, 빈 줄, `body` 를 차례로 이은 글 | `guide_embeddings` |

- 세 대상 모두 문서 쪽 입력 유형(`document`)으로 부른다([LLM 인터페이스](../CLE-AI/CLE-AI-LLM-IFACE.md)).
- 안내 문서의 임베딩할 글은 3,000자(코드 포인트) 이하다. 넘는 문서는 승인 검증이 오류로 막는다([승인 검증](CLE-SOP-BOOK-CHECK.md)). 서버는 글을 자르거나 나누지 않는다.
- 안내 문서는 검색 역할(`acl.roles`)과 상관없이 모두 계산한다. 역할로 거르는 일은 검색할 때 한다([안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)).
- 실행 중에는 고객 발화와 절차집 안의 안내 문서를 찾는 검색어를 버전에 적힌 임베딩 설정으로만 임베딩한다. 지식 저장소에서 찾는 검색어는 [그 저장소의 임베딩 설정](CLE-SOP-TOOL-SERVICE-KB.md#개요)을 쓴다. 그 설정이 지워졌거나 모델이 `embedding_model` 과 다를 때의 동작은 [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)과 [안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)이 정한다.
- 지금 기본 설정과는 [승인](CLE-SOP-BOOK.md#승인) 2단계의 같은 버전 판정과 「다시 승인 필요」 표시([화면과 API](CLE-SOP-BOOK-UI.md#승인-대화상자))만 설정 ID · 모델 ID 로 견준다.

## 남은 결정

- 임베딩을 승인 때 계산해 임베딩 설정 ID 와 함께 승인 버전에 저장하는 방식. 사람 확인 필요. 이 문서는 이 방식으로 적었다(Rationale 「개념 · 안내 문서 임베딩은 승인 때 계산해 버전에 둔다」).

## 구현 위치

- `codebase/backend/migrations/V159__procedure_book.sql`: `procedure_book` · `procedure_book_version` 테이블
- `codebase/backend/migrations/V176__procedure_book_shared_template_source.sql` ~ `codebase/backend/migrations/V178__procedure_book_shared_template_source_index.sql`: 공유 템플릿으로 만든 절차집의 출처 컬럼 셋과 FK · 인덱스. 공유 템플릿 테이블은 [SOP 절차집 템플릿 공유 「구현 위치」](CLE-SOP-TEMPLATE.md#구현-위치)에 있다
- `codebase/backend/src/modules/sop/book/procedure-book-approval-inputs.ts`: 임베딩할 글 · 서비스 유형 · 벡터 검사(「임베딩 저장」)

## Rationale

### 승인 버전에 정의 원본과 컴파일 결과를 함께 둔다

결정일: 2026-12-03

- 컴파일은 승인 때 한 번 한다. 턴마다 상속을 다시 풀지 않는다.
- 내보내기와 불러오기는 상속을 풀기 전 모양으로 돌아와야 해서 원본도 둔다. agent-demo 도 승인한 원본 모델을 스냅샷에 둔다.
- `services` 를 따로 두면 노드 설정 화면이 버전 전체를 읽지 않고 연결 칸을 그린다.

### 개념 · 안내 문서 임베딩은 승인 때 계산해 버전에 둔다

결정일: 2026-12-03

진입 절차 임베딩도 같은 설정으로 함께 계산한다. 사람 확인 전이다(「남은 결정」).

- SOP 골든셋 재생은 같은 승인 버전이면 같은 후보와 같은 검색 결과를 내야 한다. 검색 결과는 절차집 안의 안내 문서에서 찾은 것만 해당한다. 벡터가 버전에 있으면 재생이 문서 쪽 임베딩을 다시 부르지 않는다.
- 승인한 것만 실행한다. 턴 처리나 도구 실행기가 문서 쪽 임베딩을 그때그때 계산하면 임베딩 모델이 바뀔 때 승인 없이 분류와 검색이 달라진다.
- 모든 대상을 한 설정으로 계산하면 다시 승인할지를 설정 ID · 모델 한 쌍으로 판정한다.
- 턴은 고객 발화와 검색어만 임베딩한다. 개념 · 절차 · 문서 수만큼 임베딩을 부르지 않는다.
- 진입 절차의 임베딩할 글은 agent-demo 의 절차 선택과 같은 `label` 과 `semanticCondition` 이다.
- 발화와 절차집 안의 안내 문서 검색어를 버전과 다른 설정으로 임베딩하면 다른 모델의 벡터와 견주게 되어 후보와 검색 결과가 틀린다.
- 설정이 없을 때의 404 `MODEL_CONFIG_NOT_FOUND` 는 워크스페이스 기본 임베딩 설정을 찾는 다른 경로와 같은 코드다([에러 코드 카탈로그](../CLE-API/CLE-API-ERRCODES-SYSVAL.md#64-유효성-검증)). 호출 실패는 외부 제공자의 실패라 502 다([응답 규약](../CLE-API/CLE-API-CONV-RESP.md)).
- 기각: 턴 처리가 처음 쓸 때 계산해 캐시하는 안. 위 첫째 · 둘째 이유로 받지 않는다.
- 기각: 안내 문서 임베딩만 도구 실행기가 처음 검색할 때 (버전 ID, 임베딩 모델) 단위로 만들어 다시 쓰는 안. 도구 실행기 초안이 처음 적은 방식이다. 첫 검색 때 문서 수만큼 임베딩을 부르는 동안 고객이 기다리고 그 호출이 실패하면 승인한 버전이 검색하지 못한다.
- 기각: 워크스페이스 임베딩 설정이 바뀌면 서버가 모든 승인 버전을 다시 계산하는 안. 승인한 사람이 모르는 사이 분류와 검색이 바뀐다. 다시 승인하면 새 버전으로 남는다.
- 기각: 실행 때 지금 기본 설정과 견줘 다르면 임베딩을 쓰지 않는 안. 이 문서의 앞 초안이 그 판단을 턴 처리와 검색에 맡겼다. 기본 설정을 바꾸기만 해도 승인한 모든 버전의 후보 추리기와 검색이 멈춘다.
- 기각: 임베딩 설정이 없으면 벡터 없이 승인하는 안. 그 버전으로는 분류 후보를 고르지 못하고 안내 문서를 찾지 못한다.

### 안내 문서는 3,000자를 넘으면 승인하지 않는다

결정일: 2026-12-03

- 문서 하나가 검색 한 단위다. 잘라서 임베딩하면 뒷부분은 검색에 걸리지 않는다. 그런데 응답에는 문서 전체가 들어가서 운영자는 어느 부분이 검색되지 않는지 알 수 없다.
- 승인 검증은 임베딩 모델을 부르지 않고 결과가 결정적이어야 한다. 그래서 모델마다 다른 토큰 한도 대신 글자 수 하나로 정한다.
- 3,000자는 지식 저장소 기본 청크 크기와 같다. 그 크기는 추정 1,000 토큰이고 추정은 글자 수를 3으로 나눈 값이다([문서 임베딩](../CLE-KB/CLE-KB-EMBED.md)). 지식 저장소가 기본 설정으로 이미 이 크기의 임베딩을 부르므로 새 한도를 따로 재지 않았다.
- 글자 수 추정은 실제 토큰 수와 다르다. 모델의 실제 한도가 더 작아 호출이 실패하면 승인은 502 로 끝나고 버전은 생기지 않는다. 잘린 벡터가 조용히 저장되지는 않는다.
- 본문이 2,000자를 넘을 때 내는 `guide-long` 경고는 검색 품질을 위한 것이다. 이 한도와 따로 둔다.
- 기각: 긴 문서를 조각으로 나눠 조각마다 임베딩하는 안. 검색 결과가 문서가 아니라 조각이 되어 문서 하나를 검색 한 단위로 쓰는 agent-demo 방식과 갈린다. 긴 문서를 청크로 나눠 찾으려면 [지식 저장소](CLE-SOP-TOOL-SERVICE-KB.md)를 쓴다.
- 기각: 모델 한도까지 잘라 임베딩하는 안. 위 첫째 이유로 받지 않는다.

