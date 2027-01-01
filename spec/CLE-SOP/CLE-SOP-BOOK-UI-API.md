---
id: "CLE-SOP-BOOK-UI-API"
title: "절차집 — API 요청 · 응답 · 에러"
type: "design"
version: 15
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK-UI"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK", "CLE-SOP-BOOK-UI"]
area: "CLE-SOP"
content_hash: "e1b15287853cfeea3e1172d80e75b8db9c46f443860f516e31d2231992540589"
read_as: "approved_fallback"
task: "CLE-T-3EXKX8"
source_paths: []
mirror_sha256: "6f189df019cd02a9491d6224a2b62d491310970515b1910652df75f70d29f2a5"
etag: "sha256-6992aa3c232588114a72e1a9a288547e684906f67e24b8ce53cc6951365f9e98"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 1단계 REST API 를 정한다. 경로와 역할, 요청 본문, 응답 모양, 에러 코드, 응답에 싣는 양의 한도, YAML 가져오기 한도를 다룬다. 상위 문서는 [화면과 API](CLE-SOP-BOOK-UI.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-BOOK-UI.md#하위-문서) 절에 있다.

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
| GET | `/api/procedure-book-templates` | 멤버 | 기본 템플릿 목록 |

- 가져오기 · 검증 · 불러오기는 새 자원을 만들지 않으므로 200 이다([응답 규약 §6](../CLE-API/CLE-API-CONV-RESP.md#6-http-상태-코드)).
- `:id` 는 UUID 이고 `:version` 은 1 이상의 정수다([경로 id 파라미터](../CLE-API/CLE-API-CONV-URL.md#43-경로-id-파라미터)).
- `/api/procedure-books/:id/inbox` 아래 경로는 [SOP 보강함](CLE-SOP-INBOX.md#api)이, `/scenarios` · `/scenario-runs` · `/scenario-results` 아래 경로는 [SOP 시나리오 테스트](CLE-SOP-SCENARIO.md#api)가, `/authoring-runs` 아래 경로는 [SOP 작성 어시스턴트](CLE-SOP-AUTHOR.md#api)가, `/approval-requests` 아래 경로는 [SOP 승인 요청 — 데이터 모델과 API](CLE-SOP-APPROVAL-DATA.md#api)가 정한다.
- 템플릿을 게시하는 `/publish-review-items` · `/publish` 경로와 `/api/shared-procedure-book-templates` 경로는 [SOP 절차집 템플릿 공유](CLE-SOP-TEMPLATE.md#api)가 정한다.

### 요청

| 요청 | 본문 |
| --- | --- |
| 만들기 | `{ name, description?, templateKey?, sharedTemplateId?, files? }`. `templateKey` · `sharedTemplateId` · `files` 는 하나만 줄 수 있다. 모두 없으면 빈 정의다 |
| 저장 | `{ name?, description?, definition?, expectedRevision? }`. `definition` 을 주면 `expectedRevision` 이 필요하다 |
| 가져오기 | `{ files: [{ name, content }], expectedRevision }` |
| 검증 | `{ definition? }`. 없으면 지금 초안을 검증한다 |
| 승인 | `{ expectedRevision, note? }` |
| 불러오기 | `{ expectedRevision }` |

`sharedTemplateId` 는 지금 워크스페이스가 게시했거나 공유받은 템플릿의 ID 다. 검사와 거절은 [다른 워크스페이스를 가리키는 두 필드](CLE-SOP-TEMPLATE.md#다른-워크스페이스를-가리키는-두-필드)가 정한다.

저장의 `description` 은 키를 빼면 그대로 두고 `null` 을 주면 지운다([PATCH 의 `null`](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략)).

`files[].content` 는 YAML 문자열이다. `files` 는 20개까지 받는다. 처리 시간과 대기 한도는 아래 [가져오기 한도](#가져오기-한도)가 정한다. 만들기 · 저장 · 가져오기 · 검증의 본문 한도는 1MB 다. 절차집 경로에만 body-parser 한도를 올린 것이다. 나머지 요청은 서버 기본 한도(100KB)를 따른다. 한도를 넘으면 전역 413 `PAYLOAD_TOO_LARGE` 다([시스템 · 유효성 검증 에러 코드](../CLE-API/CLE-API-ERRCODES-SYSVAL.md)).

### 응답

상세 · 버전 하나 · 검증 결과는 응답 봉투의 `data` 안에 싣는다([단일 리소스](../CLE-API/CLE-API-CONV-RESP.md#51-단일-리소스)). 상세는 아래 모양이다.

```json
{
  "id": "…", "name": "CS 절차", "description": null, "templateKey": "cafe24-cs-standard",
  "draft": { "definition": { "formatVersion": 1 }, "revision": 7 },
  "latestVersion": { "version": 3, "versionId": "…", "approvedAt": "…", "approvedBy": { "id": "…", "name": "…" }, "services": ["cafe24"], "warningCount": 2, "embeddingModel": "…", "needsReapproval": false, "usesKnowledgeBase": false, "workflowLabels": [] },
  "hasUnapprovedChanges": true,
  "embeddingConfigured": true,
  "createdAt": "…", "updatedAt": "…", "updatedBy": { "id": "…", "name": "…" }
}
```

- 승인 버전이 없으면 `latestVersion` 은 `null` 이다.
- `embeddingConfigured` 는 워크스페이스에 기본 임베딩 설정이 있으면 `true` 다.
- `latestVersion.needsReapproval` 은 그 버전의 임베딩 설정 ID · 모델이 지금 기본 임베딩 설정과 다르면 `true` 다. 기본 임베딩 설정이 없으면 `false` 다. 그때 화면은 승인 대화상자의 설정 안내로 알린다.
- `latestVersion.usesKnowledgeBase` 는 그 버전에 [지식 저장소에서 찾는 계약](CLE-SOP-BOOK-SCHEMA.md#안내-문서-검색-계약의-출처-source)이 있으면 `true` 다. 노드 설정 화면이 [지식 저장소 묶음](../CLE-NODE-AI/CLE-NODE-SOP-KB.md#설정-화면)을 보일지 정할 때 쓴다.
- `latestVersion.workflowLabels` 는 그 버전의 [워크플로우 바인딩](CLE-SOP-BOOK-SCHEMA-BINDING.md#워크플로우)에 나오는 이름표다. 절차집에 나오는 순서이고 같은 이름표는 한 번만 싣는다. 노드 설정 화면이 [워크플로우 묶음](../CLE-NODE-AI/CLE-NODE-SOP-WF.md#설정-화면)의 칸을 그릴 때 쓴다.
- `sharedTemplate` 은 공유 템플릿으로 만든 절차집에 `{ name, publishVersion, currentPublishVersion }` 으로 싣고 나머지는 `null` 이다. 값의 뜻은 [SOP 절차집 템플릿 공유 「API」](CLE-SOP-TEMPLATE.md#api)에 있다. 기본 템플릿의 키는 지금처럼 `templateKey` 에 싣는다.
- 저장 · 가져오기 · 불러오기 응답은 상세에 `check`(검증 결과)를 더한다. 검증 응답은 검증 결과 하나다([승인 검증 「결과 형식」](CLE-SOP-BOOK-CHECK.md#결과-형식)). 싣는 문제의 양은 [승인 검증 결과의 한도](#승인-검증-결과의-한도)를 따른다.
- 절차집 목록은 [페이지 목록](../CLE-API/CLE-API-CONV-RESP.md#52-목록-응답) `{ data: [...], pagination }` 이고 [offset 방식](../CLE-API/CLE-API-CONV-RESP.md#81-offset-방식-기본)으로 나눈다. 항목은 상세에서 `draft` 와 `embeddingConfigured` 를 뺀 모양이다.
- 버전 목록도 페이지 목록이다. 정렬 허용 목록과 기본 정렬 컬럼은 `version` 이다. 항목은 `{ version, versionId, approvedAt, approvedBy, note, services, warningCount, embeddingModel }` 다. 버전 하나는 여기에 `definition` · `warnings` 를 더한다. `warnings` 가 `warningCount` 보다 짧으면 [한도](#승인-검증-결과의-한도) 때문에 일부를 뺀 것이다. 실행용 컴파일 결과와 개념 · 진입 절차 · 안내 문서 임베딩 벡터는 API 로 내보내지 않는다.
- 사용처와 기본 템플릿 목록은 [고정 목록](../CLE-API/CLE-API-CONV-RESP.md#53-고정-목록-응답) `{ data: { items } }` 다. 사용처 항목은 `{ workflowId, workflowName, nodes: [{ nodeId, nodeName }] }`, 템플릿 항목은 `{ key, name, services }` 다.
- 내보내기는 [파일 내려받기](../CLE-API/CLE-API-CONV-RESP.md#56-파일-내려받기-응답) 응답이다. `Content-Type` 은 `application/yaml` 이다.

#### 승인 검증 결과의 한도

[승인 검증 결과](CLE-SOP-BOOK-CHECK.md#결과-형식)에 싣는 문제의 양에 한도를 둔다. 검증 결과를 싣는 모든 응답과 버전에 저장하는 `warnings` 에 적용한다. 무엇을 검사하는지와 승인할 수 있는지를 정하는 기준은 한도와 무관하다.

| 한도 | 값 | 넘었을 때 |
| --- | --- | --- |
| 싣는 문제 수 | 200건 | 오류를 먼저 담고 남은 자리에 경고를 담는다 |
| `issues` 전체 | JSON 으로 900,000바이트 | 경고부터 뺀다. 오류만으로 넘으면 오류도 뒤에서부터 뺀다 |
| `target` · `path` | 1,000자 | 999자까지 자르고 끝에 `…` 를 붙인다. 그 항목에 `targetTruncated` · `pathTruncated` 를 `true` 로 싣는다 |
| 끼우는 값 하나(`params`) | 300자 | 299자까지 자르고 끝에 `…` 를 붙인다. `message` 에도 자른 값을 끼운다 |
| `message` | 2,000자 | 1,999자까지 자르고 끝에 `…` 를 붙인다 |

- 오류끼리, 경고끼리는 정의 검사와 바인딩 검사를 이은 순서의 앞에서부터 담는다. 담은 문제는 [결과 형식](CLE-SOP-BOOK-CHECK.md#결과-형식)의 순서로 싣는다.
- `errorCount` · `warningCount` 는 자르기 전의 전체 수다. 둘의 합이 `issues` 의 길이보다 크면 문제를 일부 뺀 것이다.
- ID 는 100자까지라 `target` 이 1,000자를 넘는 것은 여러 ID 를 이은 순환뿐이다. 받는 쪽은 잘린 `target` 의 마지막 ID 와 잘린 `path` 로 편집 위치를 찾거나 표시를 붙이지 않는다.
- 새로 만드는 `message` 는 끼우는 값이 잘려 있어 2,000자에 닿지 않는다. 이 한도는 한도를 두기 전에 저장한 경고에 쓴다.
- 한도를 두기 전에 저장한 `warnings` 는 고치지 않는다. 응답에 실을 때 같은 한도를 적용한다. 버전의 `warningCount` 는 [저장한 전체 수](CLE-SOP-BOOK-DATA.md#procedure_book_version)이고 저장한 수가 없으면 저장된 `warnings` 의 길이다.
- 한도 안의 결과는 한도가 없을 때와 같다.

### 에러

| 코드 | HTTP | 언제 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 요청 본문 · 경로 · 쿼리 값이 틀렸다. 이름 길이, `templateKey` · `sharedTemplateId` · `files` 가운데 둘 이상을 함께 줌, `files` 가 20개를 넘음, `definition` 만 주고 `expectedRevision` 이 없음, `:id` 가 UUID 가 아님, `:version` 이 양의 정수가 아님, `version` 쿼리가 숫자도 `draft` 도 아님, 형식이 틀린 `sort` · `order` |
| `PROCEDURE_BOOK_DEFINITION_INVALID` | 400 | 정의가 YAML 로 읽히지 않거나 구조가 틀렸다. `details.errors[{ file, line, column, path, pathTruncated, code, message, params }]` · `details.totalErrors` · `details.totalErrorsExact`([정의 형식 에러 항목](#정의-형식-에러-항목), [정의 형식 에러의 한도](#정의-형식-에러의-한도)) |
| `EDITOR_REQUIRED` | 403 | 뷰어가 쓰기를 요청했다 |
| `NOT_A_MEMBER` | 403 | 워크스페이스 멤버가 아니다 |
| `RESOURCE_NOT_FOUND` | 404 | 절차집 · 버전 · 템플릿이 없다. 공유받지 않은 공유 템플릿도 같다 |
| `MODEL_CONFIG_NOT_FOUND` | 404 | 승인할 때 워크스페이스에 기본 임베딩 설정이 없다 |
| `PROCEDURE_BOOK_REVISION_CONFLICT` | 409 | `expectedRevision` 이 지금 값과 다르다. `details.currentRevision` |
| `PROCEDURE_BOOK_IN_USE` | 409 | 쓰는 워크플로우가 있어 지우지 못한다. `details.usages` |
| `PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN` | 409 | 결정을 기다리거나 아직 반영하지 않은 승인 요청이 있어 지우지 못한다. `details.openApprovalRequests` 에 그 수를 싣는다([SOP 승인 요청 — 데이터 모델과 API 「API」](CLE-SOP-APPROVAL-DATA.md#api)) |
| `PAYLOAD_TOO_LARGE` | 413 | 본문이 한도를 넘었다 |
| `PROCEDURE_BOOK_CHECK_FAILED` | 422 | 승인 검증에 「오류」가 있다. `details.check` 에 검증 결과([한도](#승인-검증-결과의-한도)) |
| `PROCEDURE_BOOK_IMPORT_TIMEOUT` | 422 | 만들기 · 가져오기의 YAML 처리가 10초를 넘었다. 초안은 그대로다 |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID` | 422 | 만들기에 고른 공유 템플릿의 정의가 지금 형식에 맞지 않는다. 절차집을 만들지 않는다. 공유 템플릿의 다른 코드는 [SOP 절차집 템플릿 공유 「API」](CLE-SOP-TEMPLATE.md#api)에 있다 |
| `INTERNAL_ERROR` | 500 | 만들기 · 가져오기의 YAML 을 처리하던 워커가 죽었거나 서버가 꺼지는 중이다. 초안은 그대로다 |
| `PROCEDURE_BOOK_EMBEDDING_FAILED` | 502 | 승인할 때 개념 · 진입 절차 · 안내 문서 임베딩 호출이 실패했다. 같은 요청을 다시 보낼 수 있다 |
| `SERVICE_UNAVAILABLE` | 503 | 기다리는 가져오기가 한도만큼 있어 만들기 · 가져오기를 받지 못했다. 같은 요청을 다시 보낼 수 있다 |

새 `PROCEDURE_BOOK_*` 코드는 [에러 코드 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에 올린다. 나머지는 공용 코드다.

#### 정의 형식 에러 항목

400 `PROCEDURE_BOOK_DEFINITION_INVALID` 의 `details.errors[]` 항목이다. 만들기 · 저장 · 가져오기 · 검증이 같은 모양을 쓴다.

```json
{ "file": "tools.yaml", "line": 12, "column": 9, "path": "tools[0].access", "code": "unlisted-value", "message": "The value must be one of: \"public\", \"owner\", \"role\".", "params": { "allowed": "\"public\", \"owner\", \"role\"" } }
```

| 필드 | 뜻 |
| --- | --- |
| `file` · `line` · `column` | 틀린 자리의 파일 이름 · 줄 · 열. 줄과 열은 1부터 센다. YAML 파일에서 자리를 찾았을 때만 싣는다 |
| `path` | 정의 안 경로. 최상위면 빈 문자열이다 |
| `pathTruncated` | `path` 를 잘랐으면 `true`. 자르지 않았으면 싣지 않는다 |
| `code` | 설명 문장을 가르는 이름. 문장 하나에 코드 하나다 |
| `message` | 영문 설명. 끼울 값을 넣어 완성한 문장이다 |
| `params` | 설명에 끼운 값. 이름마다 문자열이나 숫자 하나다. 끼운 값이 없으면 싣지 않는다 |

- `file` · `line` · `column` · `pathTruncated` · `params` 는 값이 없으면 키를 생략한다. 자리를 찾지 못했거나 끼울 값이 없는 문장이 정상 경로라서 [부재 표현 규약](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략)의 (b) 를 따른다.
- `duplicate-top-level-key` 는 파일 이름이 둘이다. 항목의 `file` 은 에러가 난 파일이고 `params.file` 은 같은 최상위 키가 먼저 나온 파일이다.
- 한국어 화면은 `code` 와 `params` 로 한국어 문장을 고르고 다른 언어의 화면은 `message` 를 보인다. `code` 가 없거나 고를 문장이 없거나 끼울 값이 빠졌으면 한국어 화면에도 `message` 가 보인다([백엔드 문구 매핑](../CLE-UI/CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5)).
- 값의 종류(`string` · `number` 등)는 영문 이름으로 싣고 한국어 화면이 한국어 이름으로 바꾼다. 정의나 파일에서 온 이름 · 키 · 태그는 번역하지 않는다. YAML 라이브러리가 낸 문구도 영문 그대로 싣는다.
- 값이 여럿이면 `, ` 로 이은 문자열 하나로 싣는다.
- 코드 · 문장 · 끼우는 값의 정본은 백엔드 영문 표(`procedure-book-definition-messages.ts`)다. 표기와 카탈로그 등재는 [절차집 항목 코드](../CLE-API/CLE-API-ERRCODES.md#절차집-항목-코드)가 정한다.

#### 정의 형식 에러의 한도

응답에 싣는 에러의 양에 한도를 둔다. 정의가 형식에 맞는지 판정하는 기준은 한도와 무관하다.

| 한도 | 값 | 넘었을 때 |
| --- | --- | --- |
| 싣는 에러 수 | 200건 | 앞에서부터 200건만 싣는다 |
| 끼우는 값 하나(`params`) | 300자 | 299자까지 자르고 끝에 `…` 를 붙인다. `message` 에도 자른 값을 끼운다 |
| `path` | 1,000자 | 999자까지 자르고 끝에 `…` 를 붙인다. 그 항목에 `pathTruncated: true` 를 싣는다 |
| `errors` 전체 | JSON 으로 900,000바이트 | 넘기 전 항목까지만 싣는다 |

- `details.totalErrors` 는 찾은 에러의 수이고 `details.totalErrorsExact` 는 그 수가 전부인지다. 둘은 늘 싣는다. `errors` 의 길이가 `totalErrors` 보다 작으면 뒤쪽 에러를 뺀 것이다.
- YAML 문법 · 노드 검사와 구조 검사 앞에 값의 모양(순환 참조 · 중첩 깊이 · 금지 키)을 보는 검사는 200건을 넘으면 그 자리에서 멈춘다. 끝까지 세지 않았으므로 `totalErrorsExact` 는 `false` 이고 `totalErrors` 는 「그 수 이상」이라는 뜻이다. YAML 검사가 멈추면 뒤 파일도 읽지 않는다. 값의 모양을 보는 검사는 정의의 값이 1,000,000개를 넘어도 멈춘다(코드 `too-many-values`). 이때도 `totalErrorsExact` 는 `false` 다.
- `path` 는 틀린 자리를 가리키는 값이라 자른 것을 온전한 경로처럼 쓰지 않게 표시를 붙인다. 받는 쪽은 `pathTruncated` 가 있는 경로로 정의 안의 자리를 찾지 않는다. 자리를 찾는 데는 `file` · `line` · `column` 을 쓴다.
- 한도 안의 에러는 위치 · 순서 · 문장이 한도가 없을 때와 같다.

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
- `codebase/backend/src/modules/sop/procedure-books/{procedure-book-yaml-importer,procedure-book-yaml-import.worker,procedure-book-yaml-import.protocol,procedure-book-import-limits}.ts`: YAML 가져오기를 돌리는 워커 스레드, 처리 시간과 대기 한도, 한도 값
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-templates.controller.ts`: 기본 템플릿 목록 API
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-publish.service.ts`: 게시와 확인할 자리 조회. 공유 템플릿의 나머지는 [SOP 절차집 템플릿 공유 「구현 위치」](CLE-SOP-TEMPLATE.md#구현-위치)에 있다
- `codebase/backend/src/bootstrap/procedure-book-body-parser.ts`: 만들기 · 초안 저장 · 가져오기 · 검증 본문의 1MB 한도
- `codebase/backend/src/modules/sop/book/procedure-book-errors.ts`: 절차집 에러 코드 상수, 정의 형식 에러 항목의 모양
- `codebase/backend/src/modules/sop/book/{procedure-book-definition-messages,message-template}.ts`: 정의 형식 에러의 코드와 영문 문장 표, 문장에 값을 끼우는 함수(승인 검증 문장도 쓴다)
- `codebase/backend/src/modules/sop/book/procedure-book-error-limits.ts`: 정의 형식 에러와 승인 검증 결과의 한도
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
- 응답에 검증 결과를 싣는다. 화면이 검증을 다시 부르지 않는다. 싣는 양에는 나중에 [한도](#승인-검증-결과에-한도를-둔다)를 두었다.
- 기각: 409 를 쓰는 안. 409 는 revision 충돌에 쓰고 있어 둘을 가를 수 없다.

### 정의 형식 에러도 영문으로 보내고 한국어 문장은 화면이 고른다

결정일: 2026-12-25

NERV Task `CLE-T-6B5T4H` 다.

- 앞 버전은 `message` 를 한국어로 보내서 영어 화면에도 한국어가 보였다. [승인 검증의 설명](CLE-SOP-BOOK-CHECK.md#설명은-영문으로-보내고-한국어-문장은-화면이-고른다)과 같은 방식으로 맞춘다. 형식 검사의 기준과 에러의 위치 · 순서 · 개수는 바꾸지 않는다. 응답에 싣는 건수는 나중에 [한도](#정의-형식-에러-응답에-한도를-둔다)를 두었다.
- 문장마다 코드를 하나씩 둔다. 승인 검증의 코드는 판정의 이름이라 문장이 여럿이면 `params.reason` 으로 가른다. 형식 에러에는 전에 코드가 없었고 저장해 둔 결과도 없어서 코드가 문장의 이름을 겸할 수 있다.
- 항목의 `code` 는 화면이 문장을 고르는 키라서 승인 검증의 코드와 같은 표기를 쓴다. 에러 코드 규약과의 관계는 [절차집 항목 코드](../CLE-API/CLE-API-ERRCODES.md#절차집-항목-코드)에 있다.
- 기각: 봉투의 `code` 를 문장마다 나누는 안. 한 응답에 에러가 여럿 실려서 코드 하나로 나타낼 수 없다.
- 기각: YAML 라이브러리의 문구를 한국어로 옮기는 안. 라이브러리 버전에 따라 문구가 바뀌어 대응표가 어긋난다.

### 정의 형식 에러 응답에 한도를 둔다

결정일: 2026-12-25

NERV Task `CLE-T-XS0DC9` 다. 에러 응답의 크기를 막는 한도가 없었다. 2026-12-25 에 세 경우의 `errors` 를 JSON 크기로 쟀더니 20.2MB · 200.3MB · 78.8MB 였고 한도를 두면 0.15MB · 0.15MB · 0.03MB 다.

- **200건**: 한 번에 고칠 수 있는 양보다 많다. 고치고 다시 저장하면 다음 에러가 보인다.
- **값 300자**: 문장에 끼우는 값은 이름과 허용값 목록이다. 형식 에러의 기대표에서 가장 긴 값이 80자다.
- **경로 1,000자**: 기대표에 310자짜리 경로가 있어 값과 같은 300자로는 지금 온전히 실리는 경로가 잘린다. 고칠 자리를 찾는 값이라 보통 정의에서 잘리지 않게 넉넉히 둔다.
- **전체 900,000바이트**: 글자마다 바이트 수가 달라서 건수와 길이만으로는 1MB 를 보장하지 못한다. 봉투까지 더해 1MB 안에 들게 한다.
- **워커 안에서 자른다**: 응답을 만들 때 자르면 워커가 큰 목록을 만들고 요청을 받는 스레드로 복제하는 비용이 그대로 남는다. 저장과 검증은 워커를 쓰지 않으므로 요청을 받는 스레드에서 같은 함수로 자른다.
- **전체 수를 늘 싣는다**: 에러가 200건인 것과 200건만 보인 것은 다르다. 다 고쳤는데 새 에러가 나온 것처럼 보이지 않게 한다. 끝까지 세느라 시간을 쓰지 않으려고 셀 수 없을 때는 「이상」으로 알린다.
- **`pathTruncated` 를 따로 둔다**: 줄임표만으로는 이름에 원래 `…` 가 든 경로와 가를 수 없다.
- 기각: 에러가 많으면 목록 없이 거절하는 안. 어디부터 고칠지 알 수 없다.
- 기각: 긴 경로를 가진 에러를 빼는 안. 틀린 곳이 있는데 알리지 않게 된다.
- 기각: 본문 한도를 줄이는 안. 응답 크기를 직접 막지 못하고 큰 정상 정의가 들어가지 않는다([본문 한도는 1MB 다](#본문-한도는-1mb-다)).

### 승인 검증 결과에 한도를 둔다

결정일: 2027-01-01

NERV Task `CLE-T-3EXKX8` 다. 승인 검증 결과에는 싣는 양의 한도가 없었다.

- **값은 정의 형식 에러와 같다**: 같은 화면에서 같은 방식으로 읽는 목록이다. 상수와 자르는 함수도 함께 쓴다. 바이트 한도는 `issues` 만 잰다. 정의를 함께 싣는 저장 · 불러오기 · 버전 조회 응답은 전체가 1MB 를 넘을 수 있다.
- **오류를 먼저 담는다**: 정의 순서의 앞 200건만 실으면 경고가 자리를 채워서 승인을 막은 오류가 보이지 않을 수 있다.
- **전체 수에 새 필드를 두지 않는다**: `errorCount` · `warningCount` 가 이미 전체 수다. 검사를 중간에 멈추지 않으므로 수가 늘 정확하고 `totalErrorsExact` 같은 표시도 필요 없다.
- **전체 경고 수를 버전에 저장한다**: 저장한 배열의 길이로 세면 잘린 뒤의 수가 나온다.
- **모으면서 센다**: 담을 문제만 만들고 나머지는 수만 센다. 모두 만든 뒤 자르면 요청 하나가 쓰는 메모리가 줄지 않는다.
- **`targetTruncated` 를 둔다**: 화면은 `target` 으로 편집 위치를 찾는다. 잘린 ID 가 다른 항목의 ID 와 같을 수 있다.
- **버전에 저장하는 경고에도 같은 한도를 둔다**: 전부 저장하면 버전 행이 커지고 승인할 때 경고를 모두 만들어 들고 있어야 한다. 대신 담지 않은 경고는 기록에 남지 않는다. 그 버전의 정의를 불러와 앞의 경고를 고치면 다음 경고가 실린다.
- **고칠 수 없는 경고가 뒤의 경고를 가릴 수 있다**: MCP 읽기 계약과 MakeShop 경로의 경고는 정의를 바르게 적어도 남는다([MCP 읽기 계약은 경고로 둔다](CLE-SOP-BOOK-CHECK.md#mcp-읽기-계약은-경고로-둔다), [Cafe24 · MakeShop 경로는 경고로 둔다](CLE-SOP-BOOK-CHECK.md#cafe24--makeshop-경로는-경고로-둔다)). 이런 경고가 200건을 넘으면 뒤의 경고는 검증을 다시 돌려도 실리지 않는다. 두 경고는 작성자가 직접 확인하라고 내는 것이라 빠진 경고는 확인하지 못하고 지나갈 수 있다. 경고는 승인을 막지 않고 화면에 전체 수와 일부만 보인다는 안내가 있으므로 이 대가를 받아들인다.
- **화면이 모든 문제를 보이지 않을 수 있다**: 오류가 200건을 넘는 초안에서는 편집 중인 바인딩의 오류가 실리지 않을 수 있다. 화면은 전체 수와 함께 일부만 보인다고 알린다. 앞의 오류를 고치면 다음 오류가 실린다.
- 기각: 저장된 경고를 잘라 고치고 전체 수를 채우는 안. 승인한 버전은 고치지 않는 기록이다.
- 기각: 결과를 쪽으로 나눠 주는 안. 결과를 저장하지 않으므로 쪽마다 검증을 다시 돌려야 한다.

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

### YAML 을 읽기 전에는 본문 크기만 본다

결정일: 2027-01-01

에러 수 한도를 둔 뒤에도 YAML 라이브러리(`yaml` 2.9.1)가 파일을 읽는 시간과 메모리는 줄지 않았다. 읽기 전에 줄일 방법이 있는지 확인했다(NERV Task `CLE-T-46Z95R`).

- 라이브러리는 글 전체를 받아 문서를 끝까지 만든 뒤 결과를 준다. 크기나 값의 수로 도중에 멈추는 옵션이 없다. 별칭 수의 한도는 문서를 다 읽은 뒤 값으로 바꿀 때 쓰인다.
- 에러가 없는 1MB 안팎의 파일은 읽고 바꾸는 데 38ms ~ 1.1초가 걸리고 읽은 문서가 차지하는 메모리는 30 ~ 72MB 다(2027-01-01, Apple M3 Pro, 부하 평균 3, 5번씩 잰 중앙값). 처리 시간 한도 안에서 끝난다.
- 그래서 읽기 전에는 [본문 한도 1MB](#본문-한도는-1mb-다)만 보고 오래 걸리는 파일은 처리 시간 한도로 끊는다.
- 기각: 낱말(token) 수를 먼저 세어 막는 안. 세는 데만 읽는 시간의 3분의 1 가까이가 더 든다. 형식에 맞는 큰 정의도 낱말이 많아서 수로 가를 수 없다. 저장한 초안을 내보낸 파일을 다시 가져오지 못할 수 있다.
- 기각: 본문 한도를 줄이는 안. 큰 정상 정의가 들어가지 않는다.

응답 코드를 고른 근거는 [시간 초과의 새 코드](../CLE-API/CLE-API-ERRCODES-SOP.md#가져오기-시간-초과에-새-코드를-만들었다)와 [대기 한도의 `SERVICE_UNAVAILABLE`](../CLE-API/CLE-API-ERRCODES-SYSVAL.md#가져오기-대기-한도-초과에도-service_unavailable-을-쓴다)에 있다.
