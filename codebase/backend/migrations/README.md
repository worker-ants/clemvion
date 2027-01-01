# DB Migrations (Flyway)

PostgreSQL 스키마 마이그레이션은 [Flyway](https://flywaydb.org/) 네이밍 규약을 따른 순수 SQL 파일로 관리됩니다.

**최소 PostgreSQL 15** — V141~V146 의 복합 FK 가 `ON DELETE SET NULL (컬럼 목록)` 을 씁니다. 이 문법은 PostgreSQL 15 부터 있어 그 아래 버전이면 V134 가 스키마를 바꾸기 전에 멈춥니다. 근거는 NERV `CLE-PLAT-DATA` Rationale 「워크스페이스 범위 참조를 복합 FK 로도 막는다 (2026-10-05)」 입니다.

## 파일 네이밍

```
V<번호>__<설명>.sql
```

- `V001__initial_schema.sql`, `V002__indexes.sql`, ... 처럼 단조 증가하는 정수 번호 + 더블 언더스코어 + 설명.
- 새 마이그레이션 추가 시 마지막 번호 +1.
- **이미 적용된 파일은 절대 수정하지 않습니다.** 변경이 필요하면 새 마이그레이션 파일을 추가하세요.
- ⚠️ **alphanumeric suffix 금지** — `V035a`, `V035_1` 처럼 정수가 아닌 접미사를 붙이면 Flyway 의 기본 version 파서가 매치에 실패해 **silent skip** 됩니다 (schema_history 미등록). 한 작업을 두 트랜잭션으로 분리해야 한다면 `V035` / `V036` 처럼 별도 정수 prefix 두 파일로 작성하세요. 본 컨벤션은 `codebase/backend/src/migrations.spec.ts` 가드가 매 빌드/CI 마다 자동 검증합니다.
- ⚠️ **V번호 중복 금지** — 같은 V<N>__*.sql 이 둘 이상이면 Flyway 가 silent skip / 비결정적 적용을 할 수 있어 세 단계로 차단합니다: `codebase/backend/src/migrations.spec.ts` (유닛테스트), `scripts/check-migration-versions.py` (PR CI), `check-duplicate-versions.sh` (Docker 이미지 빌드 시점). 정책 본문: NERV `CLE-ENG-MIGRATION` 「충돌 검출과 머지 race 안전망」(미러 `spec/CLE-ENG/CLE-ENG-MIGRATION.md`).

## 적용 방법

전용 Docker 이미지(`codebase/backend/migrations/Dockerfile`)를 통해 적용합니다.

```bash
# 빌드 (repo 루트에서)
docker build -f codebase/backend/migrations/Dockerfile -t clemvion/migrate .

# 적용
docker run --rm clemvion/migrate \
  migrate \
  -url=jdbc:postgresql://<host>:5432/<db> \
  -user=<user> \
  -password=<password> \
  -baselineOnMigrate=true \
  -connectRetries=10
```

Kubernetes에서는 동일 이미지를 Job(또는 Deployment의 init container)으로 실행해 backend Pod 기동 전에 스키마를 적용합니다.

## 현재 상태 확인

```bash
docker run --rm clemvion/migrate info -url=... -user=... -password=...
```

`flyway_schema_history` 테이블에서 적용 이력을 추적합니다.

## 작성 가이드 (필수 컨벤션)

### 1. 운영 무중단 배포 — `NOT VALID` + `VALIDATE CONSTRAINT`

`ALTER TABLE ... ADD CONSTRAINT (CHECK | FOREIGN KEY)` 는 PostgreSQL 에서 기본적으로 `ACCESS EXCLUSIVE LOCK` 을 잡고 기존 행을 모두 검증합니다. 운영 트래픽이 큰 테이블에서는 수 초 ~ 수 분 동안 INSERT/UPDATE/SELECT 가 모두 멈출 수 있어 위험합니다. 신규 마이그레이션부터는 다음 두 단계 패턴을 사용하세요.

> **예외 인정 조건** — 다음 *모두* 충족 시 단일 statement 도 허용:
> - 테이블이 INSERT-only append-only (UPDATE/DELETE 거의 없음, e.g. `login_history` ≤ 1M row)
> - 신규 enum 값을 CHECK 에 추가하는 케이스처럼 기존 row 위배가 0건임이 schema 적으로 보장
> - 락 영향 평가 + DBA review 완료
>
> 위 조건이 깨지거나 의심스러우면 NOT VALID 2-step 으로 분리. Rationale 은 마이그레이션 헤더 + 관련 spec 의 Rationale 절에 함께 기록 (예: V058 → NERV `CLE-ACCT-DATA-MODEL` 「로그인 이력 CHECK 변경을 한 문장 마이그레이션으로 했다」).

```sql
-- 1) NOT VALID 로 추가 — 신규 row 만 검증, 기존 row 는 미검증 (락 짧음)
ALTER TABLE document
  ADD CONSTRAINT chk_doc_graph_extraction_status
    CHECK (graph_extraction_status IS NULL
           OR graph_extraction_status IN ('pending','processing','completed','error'))
  NOT VALID;

-- 2) 별도 마이그레이션 파일에서 VALIDATE — SHARE UPDATE EXCLUSIVE 만 잡고
--    기존 row 를 백그라운드에서 검증 (DML 영향 적음)
ALTER TABLE document
  VALIDATE CONSTRAINT chk_doc_graph_extraction_status;
```

> **트랜잭션 경계** — Flyway 는 파일 하나를 트랜잭션 하나로 실행합니다.
>
> - 1) 의 `ADD ... NOT VALID` 가 잡은 `ACCESS EXCLUSIVE` 는 커밋까지 남습니다.
> - 같은 파일에서 2) 를 돌리면 전체 스캔 내내 테이블이 막혀 `NOT VALID` 로 나눈 이점이 없습니다.
> - 그래서 2) 는 다음 번호 파일로 나눕니다(예: V149 → V150).

`UNIQUE` 제약은 `CREATE UNIQUE INDEX CONCURRENTLY` 후 `ALTER TABLE ... ADD CONSTRAINT ... UNIQUE USING INDEX` 패턴을 사용합니다. `CREATE INDEX CONCURRENTLY` 는 트랜잭션 안에서 실행할 수 없지만 Flyway 가 이 문장을 알아보고 그 파일을 트랜잭션 밖에서 돌리므로 설정 파일은 필요 없습니다(§4).

### 2. 롤백 절차 주석 (`-- DOWN:`)

마이그레이션은 forward-only 가 원칙이지만, 운영 사고 시 빠르게 되돌릴 수 있도록 파일 하단에 롤백 SQL 을 주석으로 남깁니다.

```sql
-- V0xx: ...
ALTER TABLE foo ADD COLUMN bar INTEGER;
CREATE INDEX idx_foo_bar ON foo(bar);

-- DOWN:
-- DROP INDEX IF EXISTS idx_foo_bar;
-- ALTER TABLE foo DROP COLUMN IF EXISTS bar;
```

복원이 데이터 손실을 동반하면(예: 컬럼/테이블 DROP) 이를 명시:

```sql
-- DOWN: (DESTRUCTIVE — 데이터 손실 동반)
-- DROP TABLE foo;
```

### 3. PostgreSQL extension 의존성

`pgvector` (V005, V022, V023), `pg_trgm` (V028) 처럼 extension 에 의존하는 마이그레이션은 파일 상단에 의존 버전을 명시합니다.

```sql
-- requires pgvector >= 0.7 (halfvec)
```

운영 환경에 extension 이 미리 설치되어 있어야 마이그레이션이 통과합니다. K8s / Docker 이미지에 `postgres-15-pgvector` 같이 extension 포함 이미지를 사용하거나, DBA 가 `CREATE EXTENSION` 을 사전 실행하세요.

### 4. 비-트랜잭션 모드 (`.sql.conf`)

Flyway 는 PostgreSQL 의 일부 문장을 알아보고, 그 문장만 든 파일을 설정 없이 트랜잭션 밖에서 돌립니다. 로그에 `[non-transactional]` 이 찍힙니다.

| 파일 내용 | 설정 파일 없이 |
| --- | --- |
| `CREATE [UNIQUE] INDEX CONCURRENTLY`, `DROP INDEX CONCURRENTLY` | 통과. **설정 파일을 두지 않습니다** |
| `REINDEX ... CONCURRENTLY` | 실패(`cannot run inside a transaction block`). Flyway 가 알아보지 못하므로 설정 파일이 필요합니다 |
| 위 문장과 다른 문장(`ALTER TABLE`, `SET`, `DO` 등)을 섞은 파일 | 실패(mixed 판정, §5). 파일을 나눕니다 |

설정 파일이 필요하면 이름은 **마이그레이션 파일 이름 전체에 `.conf` 를 붙인 것**입니다.

```
codebase/backend/migrations/
├── V0xx__reindex_foo.sql
└── V0xx__reindex_foo.sql.conf   # executeInTransaction=false
```

- **`V0xx__reindex_foo.conf` 처럼 `.sql` 을 빼면 Flyway 가 오류 없이 무시합니다.** `codebase/backend/src/migrations.spec.ts` 와 `scripts/check-migration-versions.py` 가 이 이름을 막습니다.
- 주석은 `#` 로 씁니다. SQL 처럼 `--` 로 쓰면 알 수 없는 속성으로 읽혀 그 파일 하나 때문에 **전체 마이그레이션이 시작 전에 멈춥니다**(`Unknown configuration property: --`).
- `executeInTransaction=false` 를 켜면 중간에 실패했을 때 앞 문장이 커밋된 채 남고 이력에 실패 행이 생깁니다. `repair` 뒤 다시 돌려도 되게 문장을 씁니다.
- 이 설정을 켠 파일에는 mixed 판정이 걸리지 않습니다(§5).

> **2027-01-01 이전의 `V*.conf`** — V022 ~ V178 에는 `.sql` 을 뺀 이름의 설정 파일이 67개 있었고 한 번도 적용되지 않았습니다. 62개는 `CONCURRENTLY` 만 든 파일이라 설정 없이도 트랜잭션 밖에서 돌았습니다. 나머지 5개(V035 · V036 · V037 · V052 · V070)는 트랜잭션 안에서 돌았습니다. 실제 동작을 그대로 두려고 이름을 바꾸지 않고 지웠습니다. 적용된 SQL 의 주석에 남은 `.conf` 언급은 checksum 때문에 고치지 않습니다. 결정 근거: NERV `CLE-ENG-MIGRATION` Rationale 「효과 없던 설정 파일을 지웠다」.

> **중요 — `FLYWAY_POSTGRESQL_TRANSACTIONAL_LOCK=false`**
>
> 마이그 이미지 (`codebase/backend/migrations/Dockerfile`) 에 `ENV FLYWAY_POSTGRESQL_TRANSACTIONAL_LOCK=false` 가 박혀 있다. Flyway 9.1.2 부터 schema-history 추적 락이 **transactional advisory lock** (`pg_try_advisory_xact_lock`) 으로 바뀌었는데, 이 락이 잡힌 트랜잭션은 마이그레이션이 끝날 때까지 열려 있어 **transaction snapshot 이 advance 하지 않는다**. `CREATE INDEX CONCURRENTLY` 는 두 차례의 scan 사이에 *해당 백엔드의 모든 transaction snapshot 이 advance 해야* 진행되므로, 추적 트랜잭션 snapshot 에 막혀 무한 hang 한다.
>
> 이 옵션은 락을 9.0.4 이전과 동일한 **session-level** (`pg_advisory_lock`) 로 폴백시킨다. session lock 은 트랜잭션이 아니므로 snapshot 을 잡지 않고, CONCURRENTLY 가 정상 진행한다. 직접 PostgreSQL 또는 session-pool 환경에서는 안전하다.
>
> **PgBouncer transaction-pool 환경에서만** 주의 — session lock 이 statement 사이에 유실될 수 있다. 그 경우 `-e FLYWAY_POSTGRESQL_TRANSACTIONAL_LOCK=true` 로 다시 켜고, 마이그레이션은 직접 PostgreSQL 또는 session-pool 로 돌려야 한다.

### 5. 트랜잭션 밖에서 도는 파일은 한 statement 만 (컨벤션)

트랜잭션 밖에서 도는 인덱스 마이그레이션 파일에는 **`CREATE INDEX CONCURRENTLY` 를 정확히 한 개만** 두는 것을 컨벤션으로 둡니다. 제한 대상은 **`CREATE` 의 개수**입니다 — 인덱스를 교체할 때 짝지어지는 `DROP INDEX CONCURRENTLY` 와, 교체·신규 추가 모두 `CREATE` 앞에 두는 invalid 잔재 정리 `DROP` 은 이 제한 밖이며, 그 패턴은 같은 절(§5) 아래 **인덱스 교체는 DROP-먼저** 와 **신규 추가에도 0) 을 둡니다** 에 있습니다.

> **근본 원인은 §4 의 `FLYWAY_POSTGRESQL_TRANSACTIONAL_LOCK=false` 로 해결되어 있습니다.** 과거에는 같은 파일에 두 개 이상이면 두 번째부터 hang 하던 이슈 (V022 / V030 split 의 배경) 가 있었으나, transactional advisory lock 이 session lock 으로 폴백되어 더 이상 발생하지 않습니다.
>
> 그럼에도 한 파일 한 statement 컨벤션을 유지하는 이유:
> - **롤백 단위가 명확**합니다 — 파일 = atomic forward step.
> - **checksum / 적용 추적이 단순**합니다 — 차원·인덱스별 분리가 history 에 그대로 드러납니다.
> - 같은 파일에 *transactional* statement (예: `ALTER TABLE`, `DO $$ ... $$`) 와 `CONCURRENTLY` 를 섞으면 **Flyway 의 mixed 판정**에 걸립니다 — `Detected both transactional and non-transactional statements within the same migration (even though mixed is false)`. 근본 이유는 PostgreSQL 제약(`CONCURRENTLY` 는 트랜잭션 안에서 실행 불가) 이지만, **거부를 내는 주체는 Flyway 가드**입니다. 그 파일에 `.sql.conf` 로 `executeInTransaction=false` 를 켜거나 `-mixed=true` 를 주면 통과합니다 (2027-01-01 실측). 2026-09-05 에 「설정을 둬도 면제되지 않는다」고 적었던 것은 Flyway 가 읽지 않는 이름(`.conf`)으로 잰 결과였습니다.

**규칙**:
- 한 차원당 한 마이그레이션 파일 (예: V0xx_dim_768.sql, V0yy_dim_1024.sql).
- 설정 파일은 두지 않습니다(§4).
- 같은 파일 안에 *transactional* statement (예: `ALTER TABLE`, `DO $$ ... $$`) 와 `CONCURRENTLY` 를 섞지 않습니다. `.sql.conf` 로 mixed 판정을 피해 섞지도 않습니다.

**인덱스 교체는 DROP-먼저** (2026-09-05 규약화):

옛 인덱스를 새 것으로 갈아 끼우는 파일은 아래 **세 문장 순서**를 씁니다.

```sql
DROP INDEX CONCURRENTLY IF EXISTS <새 인덱스 이름>;   -- 0) 앞선 실패의 invalid 잔재 정리
CREATE INDEX CONCURRENTLY IF NOT EXISTS <새 인덱스 이름> ON ...;
DROP INDEX CONCURRENTLY IF EXISTS <옛 인덱스 이름>;
```

**0) 이 없으면 재실행이 인덱스를 0개로 만듭니다.** `CREATE INDEX CONCURRENTLY` 가 중간에 실패하면 `indisvalid = false` 인 인덱스가 **이름을 점유한 채** 남는데, `IF NOT EXISTS` 는 이름만 보고 유효성은 보지 않습니다. 그대로 재실행하면 `CREATE` 가 건너뛰고 뒤이은 `DROP` 이 옛 인덱스를 지워 **쓸 수 있는 인덱스가 하나도 없는 상태**로 끝납니다 — PostgreSQL 은 invalid 인덱스를 쿼리에 쓰지 않으므로 조용히 seq scan 으로 회귀하면서 쓰기 비용만 냅니다. (실증: `CREATE UNIQUE INDEX CONCURRENTLY` 를 중복 데이터에 걸어 결정적으로 실패시킨 뒤 재현.)

**감수하는 비대칭**: 0) 은 대상이 invalid 잔재인지 **정상 인덱스인지 구분하지 않습니다.** 그래서 이 파일이 다시 돌면 살아 있는 인덱스를 지우고 재빌드합니다(그 구간 seq scan).

재실행이 일어나는 경로는 두 가지이고, **둘째는 이 문서가 지시하는 정상 절차 안에 있습니다**:

| 경로 | 재빌드 | |
| --- | --- | --- |
| 이미 성공한 마이그레이션을 Flyway 흐름 **밖에서** 수동 재실행 | 발생 | Flyway 는 성공한 마이그레이션을 다시 돌리지 않으므로 운영자가 일부러 돌린 경우 |
| **CREATE 성공 후 2) DROP(old) 이 실패** → 마이그레이션 전체가 실패로 기록 → `repair` + 재실행 | **발생** | `repair` + 재실행(`docker compose up migrate-repair` → `migrate`, §6 말미)이 그 경로 — "정상 흐름 밖" 이 아닙니다 |

그래도 이 순서를 택하는 이유는 반대편이 훨씬 나쁘기 때문입니다 — 재빌드는 끝나면 스스로 정상으로 돌아오지만, 0) 이 없을 때의 결과(**쓸 수 있는 인덱스 0개**)는 다음 재실행에서도 스스로 낫지 않습니다.

> **`indisvalid` 로 분기하면 양쪽을 다 피할 수 있지만 mixed 판정을 풀어야 합니다.** `DO $$ ... IF NOT indisvalid THEN DROP INDEX ... $$` 는 정상 인덱스를 건드리지 않아 성공 후 재실행도 완전 no-op 입니다 (실측: 재실행 전후 인덱스 oid 불변). 그러나 `DO` 는 transactional statement 라 같은 파일의 `CONCURRENTLY` 와 섞이는 순간 위 mixed 판정에 걸립니다. `-mixed=true` 는 혼합 금지 가드를 **모든 마이그레이션에 대해** 풉니다. 그 파일에만 `.sql.conf` 로 `executeInTransaction=false` 를 켜면 그 파일의 가드만 풀립니다 (2027-01-01 실측). 위 「섞지 않습니다」 규칙의 예외가 되므로 도입 여부는 별도 결정 항목입니다.
>
> 파일을 둘로 쪼개는 우회는 성립하지 않습니다 — Flyway 는 **실패한 마이그레이션만** 재실행하므로, 앞 파일에 정리 코드를 두면 그 코드가 돌 기회가 없습니다. 정리와 생성은 같은 파일에 있어야 합니다.

선례: `V110__schedule_workspace_next_run_index.sql`. 그 이전 파일들은 0) 이 없어 같은 위험을 갖지만 **양상이 갈립니다** (실물 대조):

| 파일 | 형태 | 재실행 시 |
| --- | --- | --- |
| `V056` | CREATE + DROP — **진짜 교체** | 새 인덱스가 invalid 인 채 **옛 인덱스가 삭제**돼 쓸 수 있는 인덱스가 0개 |
| `V106` | CREATE 만 — **신규 추가**(짝이 되는 DROP 없음) | 잃을 옛 인덱스가 없는 대신, invalid 인덱스가 **영영 유효해지지 않습니다** |

append-only 라 둘 다 소급 수정 대상은 아니고, 재실행이 필요해지면 `SELECT indisvalid FROM pg_index ...` 확인을 **수동 절차**로 선행합니다 — 처방은 양쪽 같습니다.

**신규 추가에도 0) 을 둡니다** (2026-09-18, `V111__trigger_workflow_id_index.sql` 부터). 교체가 아니라 새 인덱스를 더하는 파일도 `CREATE` 앞에 `DROP INDEX CONCURRENTLY IF EXISTS <새 인덱스 이름>` 을 둡니다 — 위 표의 V106 행이 그것을 빠뜨린 결과입니다. 새 인덱스에는 잃을 옛 인덱스가 없으므로 «감수하는 비대칭» 의 비용은 성공 뒤 재실행 시 **재빌드 동안의 seq scan** 뿐이고, 얻는 것은 실패 뒤 재실행이 invalid 인덱스를 스스로 치운다는 점입니다.

```sql
DROP INDEX CONCURRENTLY IF EXISTS <새 인덱스 이름>;   -- 0) 앞선 실패의 invalid 잔재 정리
CREATE INDEX CONCURRENTLY IF NOT EXISTS <새 인덱스 이름> ON ...;
```

| 형태 | 문장 | 선례 |
| --- | --- | --- |
| 교체 | 0) DROP(새 이름) → CREATE(새 이름) → DROP(옛 이름) | V110 |
| 신규 추가 | 0) DROP(새 이름) → CREATE(새 이름) | V111 |

두 형태 모두 위 «한 statement» 컨벤션의 제한 대상(`CREATE` 개수 = 1)을 지킵니다.

### 6. 테이블-rewrite 형 `ALTER COLUMN TYPE`

`ALTER TABLE ... ALTER COLUMN ... TYPE ...` 는 PostgreSQL 에서 `ACCESS EXCLUSIVE LOCK` 을 잡으며, **새 타입이 기존 타입과 binary-coercible 하지 않으면 테이블 전체를 rewrite** 합니다. 대형 테이블에서 rewrite + 락이 결합되면 수 분 단위로 DML 이 멈출 수 있습니다 (vector·jsonb·text 등 가변폭 컬럼에서 특히 위험). 신규 타입 변경은 아래 절차로 분류해 작성합니다.

**(a) 먼저 binary-coercible 여부를 판별한다.** rewrite 가 발생하지 않는 변경(예: `varchar(n)` → `text`, typed `vector(N)` → untyped `vector` 처럼 storage layout 이 동일한 메타데이터성 변경)은 락만 짧게 잡으면 충분합니다. **`SET lock_timeout` 을 선행**해 운영 중 무한 대기를 막습니다 (V021 의 typed→untyped vector 변경이 이 부류 — 당시 ad-hoc 으로 처리했던 것을 정식 규칙으로 승격).

```sql
-- (a) rewrite 없음(메타데이터성) — lock_timeout 선행으로 운영 보호
SET lock_timeout = '3s';
ALTER TABLE document ALTER COLUMN embedding TYPE vector;  -- typed→untyped, binary-coercible
RESET lock_timeout;
```

**(b) 실제 rewrite 가 발생하는 변경은 shadow column 3-step 으로 분리한다.** 단일 `ALTER COLUMN TYPE` 로 전체 rewrite 를 한 트랜잭션에 거는 대신:

1. **ADD** — 새 타입의 shadow 컬럼을 추가 (`ALTER TABLE ... ADD COLUMN <new> <type>`, nullable, lock 짧음).
2. **backfill** — *별도 V 번호* 마이그레이션에서 배치로 채운다 (`UPDATE ... WHERE <new> IS NULL ... LIMIT` 반복 또는 애플리케이션 배치). 단일 대량 UPDATE 는 그 자체가 장기 락/WAL 폭증이므로 금지.
3. **switch & drop** — 코드가 새 컬럼을 읽도록 배포한 *뒤*, 별도 마이그레이션에서 `DROP COLUMN <old>` + `RENAME COLUMN <new> TO <old>`. 각 단계는 `SET lock_timeout` 선행.

이렇게 하면 rewrite 가 한 번의 긴 락이 아니라 무중단 배치로 분산됩니다.

**(c) rewrite 대상 컬럼의 인덱스(HNSW·partial 등)는 rewrite 후 `CONCURRENTLY` 로 별도 파일에서 만든다.** ALTER TYPE / shadow-switch 가 끝난 뒤, §4·§5 규약(설정 파일 없이, 파일당 `CREATE INDEX CONCURRENTLY` 한 개)을 따라 인덱스를 재생성합니다. ALTER 와 같은 트랜잭션에 인덱스 생성을 섞지 않습니다.

> **기배포 V021 소급 수정 금지** — 위 규칙은 신규 마이그레이션부터 적용합니다. 이미 적용된 V021 은 그대로 둡니다(checksum·history 보존).

**과거 적용된 V022 / V030 split 작업 (현재 repo 상태)**: V022 는 768 만, V030 은 384 만 남기고 나머지는 V031 (1536), V032 (512), V033 (1024) 로 분리되었다. 차원당 한 파일.

이미 V022 / V030 (멀티-statement 형태) 이 적용된 환경은 마이그 적용 전 **`flyway repair`** 가 필요하다 — 파일 내용이 바뀌어 checksum 이 어긋나기 때문. 같은 증상(`Migration checksum mismatch for migration version NNN`) 은 다른 버전에서도 동일하게 발생하며, 처리 절차는 동일하다.

로컬(`docker compose`) — `.env` 변수가 compose 보간으로 자동 주입됨:

```bash
# 1) checksum 보정
docker compose up migrate-repair

# 2) 정상 마이그 재개
docker compose up migrate
```

K8s/CI (이미 빌드된 이미지 사용):

```bash
# 1) 현재 적용된 마이그레이션과 새 파일 checksum 일치시키기
docker run --rm clemvion/migrate repair -url=... -user=... -password=...

# 2) 일반 마이그 실행 — V031/V032/V033 가 새로 적용됨.
#    이전 V022/V030 가 만든 인덱스가 이미 존재하므로 IF NOT EXISTS 로 no-op.
docker run --rm clemvion/migrate migrate -url=... -user=... -password=...
```

신규 환경은 `repair` 불필요 — 처음부터 split 형태로 적용된다.
