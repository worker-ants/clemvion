---
id: "CLE-SOP-BOOK-UI-API"
title: "절차집 — API 요청 · 응답 · 에러"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK-UI"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK", "CLE-SOP-BOOK-UI"]
area: "CLE-SOP"
content_hash: "3c576eaa485e414f1db4a35a2b08dc05951d6764715849c8febe971486d80045"
read_as: "approved_fallback"
task: "CLE-T-S56K6B"
source_paths: []
mirror_sha256: "803d4fc4f977d2bb9b72a9ac48e0725039833754b079858787b769a9c9b351b2"
etag: "sha256-77b751a74a353d958016aab657a611484bd9ff6aebd28a21ef4e9897c9044825"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 1단계 REST API 를 정한다. 경로와 역할, 요청 본문, 응답 모양, 에러 코드, YAML 가져오기 한도를 다룬다. 상위 문서는 [화면과 API](CLE-SOP-BOOK-UI.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-BOOK-UI.md#하위-문서) 절에 있다.

정의 필드의 뜻은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md), 검증 결과의 모양은 [승인 검증](CLE-SOP-BOOK-CHECK.md)에 있다.

## API

워크스페이스는 규약대로 정한다([워크스페이스 스코핑](../CLE-API/CLE-API-CONV-URL.md#23-워크스페이스-스코핑)). 응답 봉투와 에러 형식은 [응답 규약](../CLE-API/CLE-API-CONV-RESP.md)을 따른다.

| 메서드 | 경로 | 역할 | 하는 일 |
| --- | --- | --- | --- |
| GET | `/api/procedure-books` | 멤버 | 목록 |
| POST | `/api/procedure-books` | 편집자 | 만들기. 201 과 상세 |
| GET | `/api/procedure-books/:id` | 멤버 | 상세(초안 포함) |
| PATCH | `/api/procedure-books/:id` | 편집자 | 이름 · 설명 · 초안 저장 |
| DELETE | `/api/procedure-books/:id` | 편집자 | 삭제. 204 |
| POST | `/api/procedure-books/:id/import` | 편집자 | YAML 가져오기. 200 과 상세 · 검증 결과 |
| POST | `/api/procedure-books/:id/check` | 편집자 | 승인 검증만. 200 과 검증 결과 |
| POST | `/api/procedure-books/:id/approve` | 편집자 | 승인. 새 버전이면 201. 최신 승인 버전이 그 revision 을 승인했고 임베딩 설정 · 모델이 같으면 그 버전을 돌려주고 200 |
| GET | `/api/procedure-books/:id/versions` | 멤버 | 승인 버전 목록 |
| GET | `/api/procedure-books/:id/versions/:version` | 멤버 | 승인 버전 하나(정의 원본 포함) |
| POST | `/api/procedure-books/:id/versions/:version/restore` | 편집자 | 그 버전을 초안으로 불러오기. 200 과 상세 · 검증 결과 |
| GET | `/api/procedure-books/:id/export?version=<n>\|draft` | 멤버 | YAML 파일 내려받기 |
| GET | `/api/procedure-books/:id/usages` | 멤버 | 사용처 |
| GET | `/api/procedure-book-templates` | 멤버 | 템플릿 목록 |

- 가져오기 · 검증 · 불러오기는 새 자원을 만들지 않으므로 200 이다([응답 규약 §6](../CLE-API/CLE-API-CONV-RESP.md#6-http-상태-코드)).
- `:id` 는 UUID 이고 `:version` 은 1 이상의 정수다([경로 id 파라미터](../CLE-API/CLE-API-CONV-URL.md#43-경로-id-파라미터)).

### 요청

| 요청 | 본문 |
| --- | --- |
| 만들기 | `{ name, description?, templateKey?, files? }`. `templateKey` 와 `files` 는 함께 줄 수 없다. 둘 다 없으면 빈 정의다 |
| 저장 | `{ name?, description?, definition?, expectedRevision? }`. `definition` 을 주면 `expectedRevision` 이 필요하다 |
| 가져오기 | `{ files: [{ name, content }], expectedRevision }` |
| 검증 | `{ definition? }`. 없으면 지금 초안을 검증한다 |
| 승인 | `{ expectedRevision, note? }` |
| 불러오기 | `{ expectedRevision }` |

저장의 `description` 은 키를 빼면 그대로 두고 `null` 을 주면 지운다([PATCH 의 `null`](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략)).

`files[].content` 는 YAML 문자열이다. `files` 는 20개까지 받는다. 처리 시간과 대기 한도는 아래 [가져오기 한도](#가져오기-한도)가 정한다. 만들기 · 저장 · 가져오기 · 검증의 본문 한도는 1MB 다. 절차집 경로에만 body-parser 한도를 올린 것이다. 나머지 요청은 서버 기본 한도(100KB)를 따른다. 한도를 넘으면 전역 413 `PAYLOAD_TOO_LARGE` 다([시스템 · 유효성 검증 에러 코드](../CLE-API/CLE-API-ERRCODES-SYSVAL.md)).

### 응답

상세 · 버전 하나 · 검증 결과는 응답 봉투의 `data` 안에 싣는다([단일 리소스](../CLE-API/CLE-API-CONV-RESP.md#51-단일-리소스)). 상세는 아래 모양이다.

```json
{
  "id": "…", "name": "CS 절차", "description": null, "templateKey": "cafe24-cs-standard",
  "draft": { "definition": { "formatVersion": 1 }, "revision": 7 },
  "latestVersion": { "version": 3, "versionId": "…", "approvedAt": "…", "approvedBy": { "id": "…", "name": "…" }, "services": ["cafe24"], "warningCount": 2, "embeddingModel": "…", "needsReapproval": false },
  "hasUnapprovedChanges": true,
  "embeddingConfigured": true,
  "createdAt": "…", "updatedAt": "…", "updatedBy": { "id": "…", "name": "…" }
}
```

- 승인 버전이 없으면 `latestVersion` 은 `null` 이다.
- `embeddingConfigured` 는 워크스페이스에 기본 임베딩 설정이 있으면 `true` 다.
- `latestVersion.needsReapproval` 은 그 버전의 임베딩 설정 ID · 모델이 지금 기본 임베딩 설정과 다르면 `true` 다. 기본 임베딩 설정이 없으면 `false` 다. 그때 화면은 승인 대화상자의 설정 안내로 알린다.
- 저장 · 가져오기 · 불러오기 응답은 상세에 `check`(검증 결과)를 더한다. 검증 응답은 검증 결과 하나다([승인 검증 「결과 형식」](CLE-SOP-BOOK-CHECK.md#결과-형식)).
- 절차집 목록은 [페이지 목록](../CLE-API/CLE-API-CONV-RESP.md#52-목록-응답) `{ data: [...], pagination }` 이고 [offset 방식](../CLE-API/CLE-API-CONV-RESP.md#81-offset-방식-기본)으로 나눈다. 항목은 상세에서 `draft` 와 `embeddingConfigured` 를 뺀 모양이다.
- 버전 목록도 페이지 목록이다. 정렬 허용 목록과 기본 정렬 컬럼은 `version` 이다. 항목은 `{ version, versionId, approvedAt, approvedBy, note, services, warningCount, embeddingModel }` 다. 버전 하나는 여기에 `definition` · `warnings` 를 더한다. 실행용 컴파일 결과와 개념 · 진입 절차 · 안내 문서 임베딩 벡터는 API 로 내보내지 않는다.
- 사용처와 템플릿 목록은 [고정 목록](../CLE-API/CLE-API-CONV-RESP.md#53-고정-목록-응답) `{ data: { items } }` 다. 사용처 항목은 `{ workflowId, workflowName, nodes: [{ nodeId, nodeName }] }`, 템플릿 항목은 `{ key, name, services }` 다.
- 내보내기는 [파일 내려받기](../CLE-API/CLE-API-CONV-RESP.md#56-파일-내려받기-응답) 응답이다. `Content-Type` 은 `application/yaml` 이다.

### 에러

| 코드 | HTTP | 언제 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 요청 본문 · 경로 · 쿼리 값이 틀렸다. 이름 길이, `templateKey` 와 `files` 를 함께 줌, `files` 가 20개를 넘음, `definition` 만 주고 `expectedRevision` 이 없음, `:id` 가 UUID 가 아님, `:version` 이 양의 정수가 아님, `version` 쿼리가 숫자도 `draft` 도 아님, 형식이 틀린 `sort` · `order` |
| `PROCEDURE_BOOK_DEFINITION_INVALID` | 400 | 정의가 YAML 로 읽히지 않거나 구조가 틀렸다. `details.errors[{ file, line, column, path, message }]` |
| `EDITOR_REQUIRED` | 403 | 뷰어가 쓰기를 요청했다 |
| `NOT_A_MEMBER` | 403 | 워크스페이스 멤버가 아니다 |
| `RESOURCE_NOT_FOUND` | 404 | 절차집 · 버전 · 템플릿이 없다 |
| `MODEL_CONFIG_NOT_FOUND` | 404 | 승인할 때 워크스페이스에 기본 임베딩 설정이 없다 |
| `PROCEDURE_BOOK_REVISION_CONFLICT` | 409 | `expectedRevision` 이 지금 값과 다르다. `details.currentRevision` |
| `PROCEDURE_BOOK_IN_USE` | 409 | 쓰는 워크플로우가 있어 지우지 못한다. `details.usages` |
| `PAYLOAD_TOO_LARGE` | 413 | 본문이 한도를 넘었다 |
| `PROCEDURE_BOOK_CHECK_FAILED` | 422 | 승인 검증에 「오류」가 있다. `details.check` 에 검증 결과 |
| `PROCEDURE_BOOK_IMPORT_TIMEOUT` | 422 | 만들기 · 가져오기의 YAML 처리가 10초를 넘었다. 초안은 그대로다 |
| `INTERNAL_ERROR` | 500 | 만들기 · 가져오기의 YAML 을 처리하던 워커가 죽었거나 서버가 꺼지는 중이다. 초안은 그대로다 |
| `PROCEDURE_BOOK_EMBEDDING_FAILED` | 502 | 승인할 때 개념 · 진입 절차 · 안내 문서 임베딩 호출이 실패했다. 같은 요청을 다시 보낼 수 있다 |
| `SERVICE_UNAVAILABLE` | 503 | 기다리는 가져오기가 한도만큼 있어 만들기 · 가져오기를 받지 못했다. 같은 요청을 다시 보낼 수 있다 |

새 `PROCEDURE_BOOK_*` 코드는 [에러 코드 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에 올린다. 나머지는 공용 코드다.

## 가져오기 한도

서버는 YAML 을 워커 스레드 하나에서 한 건씩 읽는다. 절차집 가져오기와 `files` 로 만들기가 이 워커를 함께 쓴다. 한도는 서버 프로세스마다 따로 센다.

| 한도 | 값 | 넘었을 때 |
| --- | --- | --- |
| 파일 수 | 20개 | 400 `VALIDATION_ERROR` |
| 처리 시간 | 10초 | 처리를 멈추고 422 `PROCEDURE_BOOK_IMPORT_TIMEOUT` |
| 기다리는 가져오기 | 4건 | 기다리게 하지 않고 503 `SERVICE_UNAVAILABLE` |

- 본문 크기 한도 1MB 는 위 [요청](#요청)이 정한다.
- 처리 시간은 워커가 그 가져오기를 맡은 때부터 잰다. 앞 가져오기를 기다린 시간은 넣지 않는다.
- 시간을 넘기면 워커를 멈추고 새로 띄운다. 거절하는 것은 시간을 넘긴 한 건뿐이고 기다리던 가져오기는 새 워커가 이어서 처리한다.
- 워커가 죽으면 맡고 있던 한 건만 500 `INTERNAL_ERROR` 로 끝난다. 기다리던 가져오기는 마찬가지로 이어서 처리한다. 서버가 꺼지면 맡긴 것과 기다리던 것이 모두 500 `INTERNAL_ERROR` 로 끝난다.
- 거절하거나 실패한 가져오기는 초안을 바꾸지 않고 절차집도 만들지 않는다.

## 구현 위치

- `codebase/backend/src/modules/sop/procedure-books/**`: 저장 · 조회 · 가져오기 · 내보내기 · 검증 · 승인 API
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-yaml-importer.ts` · `procedure-book-yaml-import.worker.ts` · `procedure-book-yaml-import.protocol.ts` · `procedure-book-import-limits.ts`: YAML 가져오기를 돌리는 워커 스레드, 처리 시간과 대기 한도, 한도 값
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-templates.controller.ts`: 템플릿 목록 API
- `codebase/backend/src/bootstrap/procedure-book-body-parser.ts`: 만들기 · 초안 저장 · 가져오기 · 검증 본문의 1MB 한도
- `codebase/backend/src/modules/sop/book/procedure-book-errors.ts`: 절차집 에러 코드 상수
- 서버 구현 위치의 전체 목록과 e2e 는 [절차집 「구현 위치」](CLE-SOP-BOOK.md#구현-위치)에, 화면의 API 클라이언트는 [화면과 API 「구현 위치」](CLE-SOP-BOOK-UI.md#구현-위치)에 있다.

## Rationale

### 본문 한도는 1MB 다

결정일: 2026-12-03

- 서버 기본 한도(100KB)로는 절차 수십 개와 안내 문서를 담은 정의가 들어가지 않는다. agent-demo 의 87개 절차 정의도 기본 한도를 넘었다.
- 1MB 는 시작값이다. Cafe24 쇼핑몰 CS 표준 템플릿의 크기를 잰 뒤 다시 정한다.
- 한도를 절차집 경로에만 둔다. 서버 전체 한도를 올리면 다른 API 의 남용 방어가 약해진다.
- 기각: 16MB 처럼 크게 두는 안. 정의 하나를 매 저장마다 통째로 검증하므로 큰 본문은 저장 지연으로 바로 이어진다.

### 승인 검증 실패는 422 다

결정일: 2026-12-03

- 요청 형식은 맞고 정의 내용이 승인 규칙을 어긴 경우다. 형식 에러(400)와 나눠야 화면이 검증 결과를 보여 줄지 필드 에러를 보여 줄지 가른다.
- 응답에 검증 결과 전체를 싣는다. 화면이 검증을 다시 부르지 않는다.
- 기각: 409 를 쓰는 안. 409 는 revision 충돌에 쓰고 있어 둘을 가를 수 없다.

### 자원을 만들지 않는 POST 는 200 이다

결정일: 2026-12-04

- 가져오기 · 검증 · 불러오기는 있는 절차집의 초안을 바꾸거나 결과만 돌려준다. 이 문서가 먼저 정했고 2026-12-18 에 [HTTP API 규약](../CLE-API/CLE-API-CONV.md#규칙) 규칙 9 가 모든 API 의 규칙으로 올렸다.
- 승인은 새 버전을 만들 때만 201 이다. 이미 있는 버전을 돌려주면 200 이다.

### 가져오기는 워커 스레드 하나에서 한 건씩 처리한다

결정일: 2026-12-18

NERV Task `CLE-T-11MVZX` 가 워커로 옮겼고 `CLE-T-17CZN9` 가 근거를 여기에 적었다. YAML 파싱 · 병합 · 정규화는 중간에 쉬지 않는 계산이다. 요청을 받는 스레드에서 돌리면 끝날 때까지 다른 요청이 모두 멈춘다. 1MB 본문의 가져오기는 길면 0.6초쯤 걸리고 같은 키가 되풀이되는 맵은 수십 초가 걸린다.

- 대가: 동시에 들어온 가져오기는 줄을 선다. 워커를 새로 띄우면 0.1초쯤 더 걸린다. 본문과 결과를 스레드 사이에서 복제하는 비용은 요청을 받는 스레드에 남는다.
- 기각: 요청을 받는 스레드에서 동시에 처리하는 수만 제한하는 안. 한 건이 그 스레드를 막는 시간은 그대로다.
- 기각: 본문 한도를 줄이는 안. 1MB 는 절차 수십 개와 안내 문서를 담으려고 정한 값이다([본문 한도는 1MB 다](#본문-한도는-1mb-다)). 같은 키가 되풀이되는 맵은 280KB 로도 2초를 넘겨서 한도를 줄여도 막지 못한다.
- 기각: 가져올 때마다 워커를 띄우는 안. 매번 띄우는 시간이 더해지고 동시에 뜨는 워커 수를 따로 막아야 한다.
- 기각: 워커를 여러 개 두는 안. 가져오기는 편집자가 가끔 하는 일이고 보통 0.1초 안에 끝난다. 워커를 늘리면 무거운 입력이 CPU 를 그만큼 더 쓴다.

### 가져오기 한도의 값을 이렇게 정했다

결정일: 2026-12-19

NERV Task `CLE-T-17CZN9` 다. 2026-12-19 에 Apple M3 Pro(부하 평균 4)에서 가져오기 한 건을 5번씩 쟀다.

| 입력 | 걸린 시간 |
| --- | --- |
| 안내 문서로 채운 1MB 파일 | 67 ~ 91ms |
| 틀린 값이 가득해 에러가 6만 건쯤 나는 1MB 파일 | 453 ~ 567ms |
| 작은 파일 2만여 개 | 224 ~ 255ms |
| 같은 키가 되풀이되는 맵 60KB · 280KB · 1MB | 0.15초 · 2.3초 · 28.8초 |

- **처리 시간 10초**: 같은 키가 되풀이되는 맵을 빼면 가장 느린 입력이 0.6초다. 다른 작업으로 장비가 바쁠 때는 이 시간이 3배까지 늘었다. 10초면 그보다 다섯 배 넘게 느린 서버에서도 올바른 파일이 걸리지 않는다.
- **기다리는 가져오기 4건**: 받아 준 다섯 건이 모두 10초를 다 써도 마지막 요청이 50초쯤이면 답을 받는다. 흔히 쓰는 프록시의 응답 대기 기본값 60초를 넘지 않는다. 보통 파일이면 다섯 건이 1초 안에 끝나서 이 한도에 닿지 않는다.
- **파일 20개**: 최상위 키는 다섯 개이고 두 파일에 같은 키가 있으면 에러라서 내용이 있는 파일은 다섯 개를 넘을 수 없다. 20개는 빈 파일이나 주석만 있는 파일이 섞여도 남는 값이다. 작은 파일이 2만 개면 요청 검증에만 40 ~ 70ms 가 들고 이 비용은 워커로 옮길 수 없다.
- **같은 키가 되풀이되는 맵은 시간 한도로 끊는다.** 느린 까닭은 YAML 라이브러리의 중복 키 검사가 키마다 앞 키를 모두 견주기 때문이다. 직접 검사해 에러를 만들면 에러의 위치 · 문구 · 순서가 라이브러리와 달라질 수 있다.
- **시간 초과는 맡은 때부터 잰다.** 요청이 들어온 때부터 재면 남의 무거운 파일을 기다리다가 올바른 파일이 시간 초과로 거절된다.
- **워커가 죽거나 서버가 꺼질 때는 500 이다.** 예상하지 못한 서버 오류라서 기본 코드 `INTERNAL_ERROR` 를 쓴다. 503 `SERVER_SHUTTING_DOWN` 은 종료 신호를 받은 뒤 수동 실행을 새로 받지 않을 때의 코드라서 이미 받은 가져오기에는 쓰지 않는다.
- 기각: 대기 한도를 두지 않는 안. 무거운 파일이 몇 건만 쌓여도 뒤 요청이 몇 분씩 기다린다.
- 기각: 워크스페이스마다 대기열을 나누는 안. 편집자 한 명이 무거운 파일을 잇달아 보내면 그동안 다른 사람의 가져오기가 503 을 받을 수 있다. 편집자 이상만 부를 수 있고 한 건이 10초를 넘지 않아서 지금은 받아들인다.

응답 코드를 고른 근거는 [시간 초과의 새 코드](../CLE-API/CLE-API-ERRCODES-SOP.md#가져오기-시간-초과에-새-코드를-만들었다)와 [대기 한도의 `SERVICE_UNAVAILABLE`](../CLE-API/CLE-API-ERRCODES-SYSVAL.md#가져오기-대기-한도-초과에도-service_unavailable-을-쓴다)에 있다.
