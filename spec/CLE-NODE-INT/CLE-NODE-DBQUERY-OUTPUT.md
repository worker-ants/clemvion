---
id: "CLE-NODE-DBQUERY-OUTPUT"
title: "Database Query 노드 — 출력 구조와 에러 코드"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-DBQUERY"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-DBQUERY"]
area: "CLE-NODE-INT"
content_hash: "d0cf92417c4687add26ff68fe90f78e7ee4cd0a5646baa1cf1772b0cbde634f0"
read_as: "approved_fallback"
task: "CLE-T-652X3A"
source_paths: []
mirror_sha256: "a6cec3870eb5338efa70aeff93394b6eaf65b4a9e6d3534453ed04009db319a4"
etag: "sha256-ac6db5505d6520927cfad6b69cbade68d532c9d1ad7062522ff3ca3a9ff310e2"
---
## 개요

이 문서는 [Database Query 노드](CLE-NODE-DBQUERY.md) 의 하위 문서로 노드 출력 구조(정상 · 런타임 에러)와 에러 코드 분류를 정한다. 설정 · 실행 로직 · 사설망 차단 판정 시점은 부모 문서가 정한다.

## 출력 구조

노드 출력은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) Principle 11 형식을 따른다. JSON 예시는 `undefined` 필드를 생략하고, 다섯 필드 밖의 최상위 키는 두지 않는다. 케이스는 정상(SELECT·0건·INSERT)과 에러(에러 포트 하나. [통합 노드 공통 「핸들러 실패를 에러 포트로 통일」](CLE-NODE-INT-COMMON.md#핸들러-실패를-에러-포트로-통일)) 둘이다. `status` 는 쓰지 않는다(비블로킹).

### 정상 실행 (`success`)

SELECT, 결과 1건 이상(PostgreSQL):

```json
{
  "config": {
    "integrationId": "int_pg_1",
    "query": "SELECT id, name FROM users WHERE id = $1",
    "queryType": "select",
    "parameters": ["{{ $input.userId }}"]
  },
  "output": {
    "rows": [{ "id": "u_1", "name": "Alice" }],
    "rowCount": 1,
    "fields": [
      { "name": "id", "dataTypeID": 25 },
      { "name": "name", "dataTypeID": 25 }
    ]
  },
  "meta": { "durationMs": 12 },
  "port": "success"
}
```

SELECT, 결과 0건. 0건은 에러가 아니다(노드 출력 규약 Principle 3.1 "예상 가능한 비즈니스 실패"). `success` 포트로 흐르며 `rowCount: 0` 이다. 뒤쪽 노드에서 `$node["X"].output.rowCount > 0` 으로 분기한다.

```json
{
  "config": {
    "integrationId": "int_pg_1",
    "query": "SELECT id FROM users WHERE id = $1",
    "queryType": "select",
    "parameters": ["{{ $input.userId }}"]
  },
  "output": {
    "rows": [],
    "rowCount": 0,
    "fields": [{ "name": "id", "dataTypeID": 25 }]
  },
  "meta": { "durationMs": 4 },
  "port": "success"
}
```

INSERT(MySQL `ResultSetHeader`):

```json
{
  "config": {
    "integrationId": "int_mysql_1",
    "query": "INSERT INTO logs (msg) VALUES ($1)",
    "queryType": "insert",
    "parameters": ["{{ $input.message }}"]
  },
  "output": {
    "rows": [],
    "rowCount": 1,
    "insertId": 99,
    "fields": []
  },
  "meta": { "durationMs": 8 },
  "port": "success"
}
```

| 필드 | 타입 | 출처 | 설명 |
|------|------|------|------|
| `config.integrationId` | UUID | 설정 에코 | DB 통합 참조. 자격 증명은 에코하지 않고 id 만 |
| `config.query` | string | 설정 에코 | 사용자가 입력한 원본 SQL. `{{ }}`·`$N` 보존 |
| `config.queryType` | enum | 설정 에코 | `'select'` / `'insert'` / `'update'` / `'delete'` / `'raw'` (기본 `'select'`) |
| `config.parameters` | Array \| string | 설정 에코 | 원본 파라미터. `JSON.parse` 전 형태(배열 또는 문자열) 그대로다. 평가된 배열이 필요하면 뒤쪽 노드에서 다시 파싱하거나 표현식 결과를 직접 참조한다 |
| `output.rows` | Array<Record> | 핸들러 반환 | SELECT 결과 행. INSERT·UPDATE·DELETE 계열은 `[]` (Principle 8.2 1차 명명) |
| `output.rowCount` | number | 핸들러 반환 | 영향받은 행 수(PostgreSQL `rowCount`, MySQL `affectedRows`). SELECT 0건도 `0` |
| `output.fields` | Array<{name, dataTypeID}>? | 핸들러 반환 | 컬럼 메타(PostgreSQL `pg.FieldDef`, MySQL `columnType`). MySQL INSERT 계열은 `[]`. MySQL SELECT 인데 드라이버가 `fields` 를 배열로 주지 않으면 생략(Principle 11) |
| `output.insertId` | number? | 핸들러 반환 | MySQL INSERT 전용 auto-increment id. PostgreSQL 이나 다른 쿼리 유형에는 없다 |
| `meta.durationMs` | number | 핸들러 반환 | 쿼리 실행 시간(ms) |
| `port` | `'success'` | 핸들러 반환 | 정상 분기 |

`rowCount` 는 형식상 메트릭이지만 워크플로우 분기(`rowCount > 0`)의 판단 재료로 쓰이므로 `output` 에 둔다(노드 출력 규약 Principle 1 의 실용적 해석, Principle 8.2 표). 같은 값을 `meta` 에 복제하지 않는다.

표현식 접근 예:

- `$node["X"].output.rows[0].name` → `"Alice"`
- `$node["X"].output.rowCount` → `1`
- `$node["X"].output.insertId` → `99` (MySQL INSERT)
- `$node["X"].meta.durationMs` → `12`
- `$node["X"].port` → `"success"`

### 런타임 에러 (`error`)

런타임 실패는 `output.error.{code, message, details?}`(노드 출력 규약 Principle 3.2)로 `error` 포트에 나간다. `rows`·`rowCount`·`fields`·`insertId` 는 **없다**(Principle 11). 표현식 자동완성에서도 흐리게 보여야 한다.

구문 에러:

```json
{
  "config": { "integrationId": "int_pg_1", "query": "SELEC 1", "queryType": "select", "parameters": [] },
  "output": {
    "error": {
      "code": "DB_QUERY_FAILED",
      "message": "syntax error at or near \"SELEC\"",
      "details": { "driverCode": "42601" }
    }
  },
  "meta": { "durationMs": 5 },
  "port": "error"
}
```

다른 실패도 같은 모양이다(PostgreSQL 예. `config.integrationId` 는 `int_pg_1`, `parameters` 는 표에 없으면 `[]`).

| 경우 | `config.query` | `code` | `message` | `details.driverCode` | `durationMs` |
|------|----------------|--------|-----------|----------------------|--------------|
| 연결 끊김·타임아웃 | `SELECT 1` | `DB_CONNECTION_ERROR` | `Connection terminated unexpectedly` | `ECONNRESET` | 42 |
| 제약 위반(unique·FK·NOT NULL) | `INSERT INTO users(id) VALUES ($1)` (`queryType: insert`, `parameters: ["u_1"]`) | `DB_CONSTRAINT_VIOLATION` | `duplicate key value violates unique constraint "users_pkey"` | `23505` | 9 |
| 권한 부족 | `SELECT * FROM secret_table` | `DB_PERMISSION_DENIED` | `permission denied for table secret_table` | `42501` | 6 |

| 필드 | 타입 | 출처 | 설명 |
|------|------|------|------|
| `config.*` | 정상 케이스와 같음 | 설정 에코 | 자격 증명은 에코하지 않고 `integrationId` 만 |
| `output.error.code` | enum | 핸들러 반환 | `DB_QUERY_FAILED` / `DB_CONNECTION_ERROR` / `DB_CONSTRAINT_VIOLATION` / `DB_PERMISSION_DENIED` / `DB_HOST_BLOCKED`, 또는 [통합 노드 공통](CLE-NODE-INT-COMMON.md)의 `IntegrationError` 코드(예: `INTEGRATION_NOT_CONNECTED`). UPPER_SNAKE_CASE |
| `output.error.message` | string | 핸들러 반환 | 드라이버 원문 메시지. `sanitizeMessage` 로 password·secret 토큰을 가린 뒤 내보낸다. 사설망 차단 가드의 고장은 드라이버 원문이 아니라 고정 문구다([런타임 에러](#런타임-에러-port-error) 표의 `INTEGRATION_CALL_FAILED`) |
| `output.error.details` | object? | 핸들러 반환 | 드라이버 native 코드 등(예: PostgreSQL SQLSTATE `{ driverCode: "23505" }`, MySQL `{ driverCode: "ER_DUP_ENTRY" }`). 매핑할 수 있으면 항상 넣는다 |
| `meta.durationMs` | number | 핸들러 반환 | 실패까지 걸린 시간(ms) |
| `port` | `'error'` | 핸들러 반환 | 런타임 실패 분기 |

표현식 접근 예:

- `$node["X"].output.error.code === "<코드>"` → 코드별 분기. `DB_QUERY_FAILED` 일반 쿼리 실패, `DB_CONNECTION_ERROR` 연결 끊김·타임아웃(재시도 후보), `DB_CONSTRAINT_VIOLATION`·`DB_PERMISSION_DENIED` 영구 에러, `INTEGRATION_NOT_CONNECTED` 통합 상태
- `$node["X"].output.error.details.driverCode` → 드라이버 원본 코드(예: `"23505"`, `"ER_DUP_ENTRY"`)
- `$node["X"].output.rows` → `undefined` (에러 포트에는 없다)

## 에러 코드

### 사전 검증 에러

`handler.validate()` 가 실패하면(설정 형식 자체가 잘못된 경우) 노드 실행이 시작되지 않는다. 경고 규칙과 `evaluateMetadataBlockingErrors` 가 throw 하고 엔진이 실행을 실패로 끝낸다. 예: `integrationId is required`, `query is required and must be a string`, `queryType must be one of: ...`, `parameters must be an array or a JSON array string`.

### 런타임 에러 (`port: 'error'`)

| 코드 | 조건 | 드라이버 힌트 (`details.driverCode`) |
|------|------|--------------------------------------|
| `DB_QUERY_FAILED` (기본) | SQL 구문 에러, 잘못된 컬럼·테이블, 타입 불일치 등 일반 실행 실패. 매핑되지 않는 모든 경우의 fallback | pg `42xxx`(제약·권한 제외), mysql `ER_PARSE_ERROR` 등 |
| `DB_CONNECTION_ERROR` | 실행 중 연결 끊김·타임아웃, handshake 단계 인증 거부, 자원 부족, 운영자 개입 | Node errno `ECONNRESET`·`ECONNREFUSED`·`ETIMEDOUT`·`ENOTFOUND`. pg SQLSTATE class `08xxx`(connection_exception), `28xxx`(invalid_authorization_specification, handshake 인증 실패), `53xxx`(insufficient_resources, 예: too_many_connections), `57xxx`(operator_intervention, admin_shutdown). mysql `PROTOCOL_CONNECTION_LOST`·`ER_ACCESS_DENIED_ERROR`(handshake 인증 실패)·`ER_TOO_MANY_USER_CONNECTIONS` |
| `DB_CONSTRAINT_VIOLATION` | unique·foreign key·not null·check·exclusion 제약 위반 | pg `23xxx`(`23505` unique, `23503` FK, `23502` not null, `23514` check, `23P01` exclusion), mysql `ER_DUP_ENTRY`·`ER_NO_REFERENCED_ROW*`·`ER_ROW_IS_REFERENCED*`·`ER_BAD_NULL_ERROR`·`ER_CHECK_CONSTRAINT_VIOLATED` |
| `DB_PERMISSION_DENIED` | 인증된 세션의 객체 권한 부족(실행 중 발견) | pg `42501`(insufficient_privilege), mysql `ER_TABLEACCESS_DENIED_ERROR`·`ER_COLUMNACCESS_DENIED_ERROR`·`ER_DBACCESS_DENIED_ERROR`·`ER_SPECIFIC_ACCESS_DENIED_ERROR` |
| `DB_HOST_BLOCKED` | 사설망 차단 가드가 연결을 막음. 연결 전 검사(`credentials.host` 를 해석한 주소)와 연결할 때 푼 주소의 판정이 모두 이 코드를 낸다. 막는 대역은 [사설망 차단](CLE-NODE-INT-COMMON-ERROR.md#사설망-차단) 이 정한다. 기본 켜짐, `ALLOW_PRIVATE_HOST_TARGETS=true` 로 해제. 메시지는 호스트·IP 를 담지 않는다. 판정 시점과 처리 상세는 [Database Query 「사설망 차단」](CLE-NODE-DBQUERY.md#사설망-차단) 에 있다 | — (가드 차단. 연결 시점 판정의 차단은 드라이버가 감싼 오류의 `cause` 사슬에서 찾는다) |
| `INTEGRATION_TYPE_MISMATCH` / `INTEGRATION_NOT_CONNECTED` / `INTEGRATION_INCOMPLETE` | 통합 해소·자격 증명 누락 실패 | — |
| `INTEGRATION_CALL_FAILED` | 통합이 없거나 다른 워크스페이스 소속(`requireEntity` 의 `RESOURCE_NOT_FOUND` fallback). 쿼리를 시작하기 전 통합 조회에서 난 그 밖의 예외(`ECONNRESET` 같은 일시 오류)도 드라이버 code 가 붙어 있어도 이 코드다. 사용자 DB 의 실패가 아니기 때문이다(`classifyExecuteError`). 사설망 차단 가드가 차단 판정(`SsrfBlockedError`)이 아닌 오류를 던진 경우(가드 고장)도 이 코드다. 가드 고장의 `output.error.message` 는 고정 문구 `The outbound address check failed.` 이고 원문은 서버 경고 로그에만 남는다. `DB_HOST_BLOCKED` 는 판정에만 쓴다. 위 가드 고장 처리는 연결 전 검사에만 해당한다. 연결할 때 판정하다가 판정이 아닌 오류가 나면 연결을 통과시키지 않고 실패시킨다. 쿼리를 시작한 뒤의 실패라 코드는 드라이버 연결 오류 분류를 따른다 | — |
| `INTEGRATION_SERVICE_UNAVAILABLE` | `IntegrationsService` 가 핸들러에 주입되지 않았거나 실행 컨텍스트에 `__workspaceId` 가 없음(배포 구성 에러) | — |
| `INVALID_PARAMETERS` | `config.parameters` JSON 파싱 실패 또는 배열이 아닌 형태. MySQL 쿼리의 `$N` 이 1 보다 작거나 배열 길이보다 큰 경우와 `$N` 을 `?` 와 섞어 쓴 경우도 이 코드다. 섞어 쓴 `?` 는 mysql2 가 값을 채우는 자리에서 센다. 큰따옴표 리터럴과 `#` 주석 안의 `?` 도 세고, 작은따옴표 · 백틱 · `-- ` · `/* */` 안의 `?` 는 세지 않는다(mysql2 3.24.6 · sql-escaper 1.5.2 동작). `$N` 변환은 통합을 얻은 뒤에 하므로 이 실패는 활동 로그에 `failed` 로 남는다. `config.parameters` 파싱 실패는 통합을 얻기 전에 나서 활동 로그를 남기지 않는다. 쿼리를 보내지 않는다([Database Query 「실행 로직」](CLE-NODE-DBQUERY.md#실행-로직) 4단계) | — |

- 드라이버 간 일관성: pg SQLSTATE class `28` 과 mysql `ER_ACCESS_DENIED_ERROR` 는 모두 handshake 단계 인증 실패다. 두 드라이버 모두 `DB_CONNECTION_ERROR` 로 보내서 워크플로우의 자격 증명 교체 재시도 정책이 양쪽에서 같게 동작한다. 실행 중 권한 거부(`DB_PERMISSION_DENIED`)는 인증된 세션이 객체 접근에 실패한 별도의 영구 에러다.
- 활동 로그에는 `toLogError(err)` 가 같은 방식으로 가린 `code`·`message` 를 기록한다.
- `output.error.details.driverCode` 는 드라이버가 식별 가능한 native 코드(PostgreSQL `DatabaseError.code` SQLSTATE, MySQL `QueryError.code`)를 줄 때 항상 채운다. 드라이버가 코드를 주지 않으면(`Error` 인스턴스만) `details` 자체를 생략한다(Principle 11).
- 현재 구현의 런타임 출력 zod 스키마(`databaseQueryNodeOutputSchema.output.error`)는 `code`·`message` 만 선언하고 `.passthrough()` 로 둔다. 그래서 `details` 는 런타임에 그대로 통과하지만 스키마 타입에는 없다. 표현식 자동완성에 `details.driverCode` 를 보이려면 스키마에 선언을 더해야 한다(보강 후보).

## Rationale

### `DB_HOST_BLOCKED` 전용 차단 코드

결정일: 2026-06-12

이전에는 DB 호스트 차단이 공용 가드의 일반 `Error` 로 던져져 `mapDbError` fallback 인 `INTEGRATION_CALL_FAILED` 로 나왔다. HTTP Request(`HTTP_BLOCKED`)와 Send Email(`EMAIL_HOST_BLOCKED`)은 각자 전용 코드가 있어서 비대칭이었다. 그래서 워크플로우 작성자가 "사설망 차단" 을 다른 통합 실패와 구분해 분기할 수 없었다. 세 노드의 차단 동작을 일관되게 드러내려고 전용 코드 `DB_HOST_BLOCKED` 를 만들었다. 핸들러는 가드가 차단을 판정할 때 던지는 `SsrfBlockedError` 만 `DB_HOST_BLOCKED` 로 올리고, 그 밖의 오류(가드 고장)는 경고 로그를 남긴 뒤 `INTEGRATION_CALL_FAILED` 로 내보낸다([부모 문서 요구사항](CLE-NODE-DBQUERY.md#요구사항)의 가드 고장 항목, [통합 노드 공통 「차단 코드를 판정에만 쓰는 이유」](CLE-NODE-INT-COMMON.md#차단-코드를-판정에만-쓰는-이유)).

- 메시지 일반화: 클라이언트에 나가는 메시지에는 차단된 호스트·IP 를 넣지 않는다(정찰 면 축소). Send Email·HTTP Request 와 같은 원칙이다.
- 해제 플래그 재사용: 별도 플래그를 만들지 않고 `ALLOW_PRIVATE_HOST_TARGETS` 를 재사용한다. 통합 노드 전체의 보안 자세(기본 차단, 셀프 호스팅만 해제)를 일관되게 유지하기 위해서다.
- 채팅 채널 분류: `DB_HOST_BLOCKED` 는 [채팅 채널 어댑터 규약](../CLE-CHAT/CLE-CHAT-ADAPTER.md)의 `DB_*` 매핑에 들어가 `executionFailedInternal` 로 분류된다. 차단은 우리 쪽 정책 결정이므로 내부 실패다.
- 호환성: 차단 케이스의 `output.error.code` 가 `INTEGRATION_CALL_FAILED` 에서 `DB_HOST_BLOCKED` 로 바뀌었다. 이 경우를 일반 코드로 분기하던 저장된 워크플로우에는 breaking 이다. 영향 범위는 "DB 사설망 차단" 이라는 드문 경로에 한정된다.

### 가드 고장은 고정 문구로 알린다

결정일: 2026-11-20

전에는 가드 고장의 `INTEGRATION_CALL_FAILED` 메시지에 가드 원문을 `sanitizeMessage` 로 가려 실었다. 이 함수는 password · 토큰 형태만 가리므로 원문에 든 host 이름이나 IP 가 남을 수 있었다. 이 메시지는 노드 출력과 활동 로그로 워크스페이스 사용자에게 나간다. NERV Task `CLE-T-E991S1` 에서 코드는 그대로 두고 메시지를 HTTP Request 노드와 같은 고정 문구로 바꿨다. 결정의 근거는 [HTTP Request 노드 「가드 고장은 시점과 상관없이 같은 코드와 문구로 낸다」](CLE-NODE-HTTP.md#가드-고장은-시점과-상관없이-같은-코드와-문구로-낸다) 에 있다.

### 차단 코드는 판정 시점과 상관없이 하나다

결정일: 2026-11-20

NERV Task `CLE-T-691T4G` 에서 연결할 때 푼 주소도 판정하게 했다. 이 판정에서 막혀도 연결 전 검사와 같은 `DB_HOST_BLOCKED` 와 같은 고정 문구를 낸다. 워크플로우는 `output.error.code` 로 분기한다. 시점마다 코드가 다르면 같은 차단을 두 갈래로 받아야 하고, 어느 시점에 막혔는지는 워크플로우 작성자가 손쓸 수 있는 차이가 아니다. 그래서 분기가 판정 시점에 따라 갈리지 않게 코드를 하나로 두었다. 차단된 host · IP 원문은 두 시점 모두 서버 경고 로그에만 남는다. 판정 방식과 기각한 대안은 [Database Query 「연결할 때 푼 주소도 판정한다」](CLE-NODE-DBQUERY.md#연결할-때-푼-주소도-판정한다) 에 있다.

### 쿼리를 시작하기 전의 실패는 `INTEGRATION_CALL_FAILED` 로 낸다

결정일: 2026-11-27

전에는 핸들러가 `IntegrationError` 가 아닌 예외를 모두 `mapDbError` 로 보냈다. 그래서 통합 조회 거절(`NotFoundException`, `RESOURCE_NOT_FOUND`)이 `DB_QUERY_FAILED` 로 나왔고 스펙의 `INTEGRATION_CALL_FAILED` 와 달랐다. NERV Task `CLE-T-MWR7C5` 에서 사람이 핸들러를 스펙에 맞추는 안을 골랐다. 쿼리를 시작하기 전에 잡힌 예외는 드라이버 code 가 붙어 있어도 사용자 DB 의 실패가 아니다. 그래서 분류하지 않은 실패인 `INTEGRATION_CALL_FAILED` 로 낸다. 분류하지 않은 실패를 이 코드로 내는 것은 [통합 노드 공통 「공통 에러 코드」](CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드) 와 같다.

### MySQL 의 `$N` · `?` 혼용은 mysql2 가 값을 채우는 자리로 판정한다

결정일: 2026-11-27

MySQL 의 `$N` · `?` 혼용 판정은 mysql2 가 실제로 값을 채우는 자리를 따른다(PR #1833, NERV Task `CLE-T-WR52C8`). 채우지 않는 자리의 `?` 까지 세면 정상 쿼리를 거절한다. 채우는 자리를 빼면 `$N` 과 `?` 가 섞여 바인딩이 어긋난다.
