# CONVENTION: Cafe24 API Catalog — Overview

> 관련 문서: [Cafe24 노드](CLE-NODE-CAFE24) · [Cafe24 operation 메타데이터](CLE-C24-META) · [Cafe24 공식 Admin API 문서](https://developers.cafe24.com/docs/ko/api/admin/)

본 디렉토리(`codebase/api-catalogs/cafe24/`) 는 Cafe24 Admin API 의 **모든 operation** 을 18 resource 단위로 나열한 단일 기준이다. 노드 메타데이터(`codebase/backend/src/nodes/integration/cafe24/metadata/*.ts`) 가 어디까지 구현됐고 어디가 남았는지가 한 화면에서 보이도록 유지한다.

카탈로그는 **두 레이어**로 구성된다.

| 레이어 | 위치 | 내용 | 동기 검사 |
|--------|------|------|------------|
| **Index (operation 목록)** | `<resource>.md` (top-level 18개) | operation 표 (id / method / path / scope / status …). 메타데이터와 양방향 동기. | `catalog-sync.spec.ts` 가 파싱 (§4) |
| **Field-level 상세** | `<resource>/<entity>.md` (하위 폴더, 222개) | 각 sub-resource(entity) 의 **응답 속성(property list) + operation 별 요청 파라미터** — name / 필수 / 제약 / 기본값 / 설명. Cafe24 공식 docs 기준. | 미대상 (§7) |

> Field-level 레이어는 **읽기 참조용**이다. `catalog-sync.spec.ts` 의 `readdirSync(CATALOG_DIR)` 는 top-level `.md` 만 본다 (하위 폴더는 디렉토리 엔트리라 `.endsWith('.md')` 필터에서 제외) — 따라서 하위 폴더 추가는 동기 검사에 영향이 없다. 자세한 정책은 §7.

---

## 1. 디렉토리 구조

```
codebase/api-catalogs/cafe24/
  _overview.md        # 본 문서 — 인덱스 + 컬럼 정의 + 동기 정책 + coverage matrix
  store.md            # Store (상점) — 50+ sub-resource
  product.md          # Product (상품)
  order.md            # Order (주문)
  customer.md         # Customer (회원)
  community.md        # Community (게시판)
  design.md           # Design (디자인)
  promotion.md        # Promotion (프로모션)
  application.md      # Application (앱 관리)
  category.md         # Category (상품분류)
  collection.md       # Collection (판매분류)
  supply.md           # Supply (공급사)
  shipping.md         # Shipping (배송)
  salesreport.md      # Salesreport (매출통계)
  personal.md         # Personal (개인화)
  privacy.md          # Privacy (개인정보)
  mileage.md          # Mileage (적립금)
  notification.md     # Notification (알림)
  translation.md      # Translation (번역)
```

resource 이름은 `Cafe24Resource` enum (`codebase/backend/src/nodes/integration/cafe24/metadata/types.ts`) 와 1:1 일치한다.

## 2. 표 컬럼 정의

각 resource 파일은 다음 컬럼의 표를 가진다.

| 컬럼 | 필수 | 설명 |
|------|------|------|
| `id` | ✓ | 노드 메타데이터의 operation id. `<resource>_<verb>` 또는 `<resource>_<sub>_<verb>` (예: `product_list`, `product_options_create`). 영문 snake_case, resource 내 unique |
| `라벨 (한)` | ✓ | UI 드롭다운에 노출되는 한국어 라벨 (예: "상품 목록 조회") |
| `English title` | ✓ | Cafe24 공식 docs 의 영문 제목 (예: "Retrieve a list of products") |
| `method` | supported 시 ✓ | `GET` / `POST` / `PUT` / `DELETE`. planned 시 `?` 허용 |
| `path` | supported 시 ✓ | path template (예: `products/{product_no}`). `/api/v2/admin/` 접두는 생략. planned 시 `?` 허용 |
| `scope` | supported 시 ✓ | `read` / `write`. `mall.<scope>_<resource>` 의 가운데 토큰. planned 시 `?` 허용 |
| `restricted` | — | `scope` / `operation` / 빈칸. `scope` = 본 scope 자체가 Cafe24 별도 승인 대상이라 같은 resource 의 모든 row 가 영향. `operation` = 본 row 만 단독 승인 대상 (store 안 케이스). 빈칸 = 일반 사용 가능. **이 컬럼은 `status` 와 직교하며 `status` 의 값이 아니다** — `supported` + `restricted: operation` 조합이 정상이다. 컬럼 값은 backend 메타데이터 `restrictedApproval.level` 과 동일 토큰 (`'scope'` / `'operation'`) 으로 통일. 명단의 단일 기준은 [Cafe24 별도 승인 scope](CLE-C24-SCOPES) |
| `paginated` | — | `✓` 또는 빈 칸. `paginated: true` 인 operation 만 표시 |
| `status` | ✓ | §3 의 enum 중 하나 |
| `docs` | ✓ | Cafe24 공식 docs anchor URL — `https://developers.cafe24.com/docs/ko/api/admin/#<anchor>` |

## 3. status enum

| 값 | 의미 | 백엔드 메타데이터 |
|-----|------|------|
| `supported` | 노드/MCP Bridge 에서 호출 가능 | `CAFE24_OPERATIONS_BY_RESOURCE[resource]` 에 row 존재 |
| `planned` | 카탈로그에 등재만, 미구현. UI 의 Operation 드롭다운에 **disabled + "지원 예정" 배지** 로 노출 | `CAFE24_OPERATIONS_BY_RESOURCE` (supported 메타데이터) 에는 row 없음. 단 전용 mirror `CAFE24_PLANNED_BY_RESOURCE` (`metadata/planned.ts`) 에 `{ id, paginated? }` row 가 존재해야 하며, 이 mirror 가 `GET /nodes/definitions` 로 노출돼 프론트 Operation select 의 "지원 예정" 배지를 구동한다. catalog 의 모든 `planned` row ↔ mirror 는 §4 규칙8 로 양방향 강제. 현재 18 resource 전부 planned 0 이므로 mirror (`planned.ts`) 도 모두 빈 배열 |
| `deprecated` | Cafe24 가 제거 또는 deprecate 했고 우리 노드에서도 더 이상 호출 안 함. **본 도메인은 외부 API operation 폐기 상태다. 스펙 문서 자체의 폐기를 뜻하던 옛 스펙 frontmatter `status: archived`(NERV 전환 단계 5 에서 걷었다. [스펙과 구현 근거 규약](CLE-ENG-SPECEVIDENCE-MIGRATION) R-4)와는 별 도메인이다** | row 없으면 정상. 있으면 마이그레이션 대상 |

`planned` 행의 `method`/`path`/`scope` 가 `?` 인 경우, 구현 시점에 공식 docs 를 다시 검증한 뒤 `supported` 로 승격시키며 정확한 값으로 갱신한다.

## 4. 동기 정책 (카탈로그 동기 검사)

본 카탈로그는 `codebase/backend/src/nodes/integration/cafe24/metadata/*.ts` 와 **양방향 동기 테스트**로 보호된다.

**테스트 위치**: `codebase/backend/src/nodes/integration/cafe24/metadata/catalog-sync.spec.ts`

**검증 규칙**:

1. **`supported` row → 메타데이터 존재**: 카탈로그에 `status: supported` 로 적힌 모든 `(resource, id)` 가 `findCafe24Operation(resource, id)` 로 조회되어야 한다. 누락 시 fail.
2. **메타데이터 → `supported` row 존재**: `CAFE24_OPERATIONS_BY_RESOURCE` 의 모든 operation 이 해당 resource 의 카탈로그에 `status: supported` 행으로 적혀 있어야 한다. 누락 시 fail.
3. **`paginated` 일치**: `supported` row 의 `paginated` 컬럼(`✓`/공백)이 메타데이터의 `paginated: boolean` 과 일치해야 한다.
4. **`method`/`path` 일치**: `supported` row 의 `method`·`path` 가 메타데이터와 일치.
5. **`scope` 일치**: `supported` row 의 `scope` 가 메타데이터 `scopeType` 과 일치.
6. **id 의 resource 내 unique**: 한 카탈로그 파일 안에 같은 `id` 가 두 번 나오면 fail.
7. **status 가 enum 중 하나**: `supported` / `planned` / `deprecated` 외의 값이 있으면 fail.
8. **`planned` row ↔ `planned.ts` mirror 양방향 동기**: catalog 의 모든 `status: planned` row 가 `CAFE24_PLANNED_BY_RESOURCE` (`metadata/planned.ts`) 에 매칭돼야 하고 그 역도 동일. (a) catalog→mirror 누락 fail, (b) mirror→catalog 누락 fail, (c) `paginated` 플래그 일치, (d) planned id 가 같은 resource 의 supported id 와 충돌 금지 — 의 4개 `it` 로 검증 (`catalog-sync.spec.ts` `describe('catalog ↔ planned.ts')`). (테스트 헤더 주석은 이를 "규칙7" 로 칭한다 — 본 문서 번호와 1칸 어긋남에 유의.)
9. **`restricted` 컬럼 ↔ 메타데이터 `restrictedApproval` 동기**: catalog row 의 `restricted` 컬럼이 `scope` 또는 `operation` 이면 그 row 에 대응하는 backend 메타데이터에 `restrictedApproval` 필드가 존재해야 하고, 그 역도 동일. 컬럼 값과 메타데이터 `level` 은 동일 토큰 (`'scope'` ↔ `'scope'`, `'operation'` ↔ `'operation'`). `restrictedApproval.approvalGroup` 필드 (UI 메시지·tooltip 묶음 식별자) 는 catalog 컬럼으로 노출하지 않으므로 본 검증 대상이 아니다 — 정의는 [Cafe24 operation 메타데이터 「Operation 메타데이터 형식」](CLE-C24-META#2-operation-메타데이터-형식) 참고. **`level='program'` 인 메타데이터 row 는 catalog 화 대상이 아닌 별도 트랙 (Analytics 등) 이므로 본 검증에서 제외**된다 — catalog 에 대응 row 가 없는 것이 정상. 명단의 진위 검증은 [Cafe24 별도 승인 scope 「명단 갱신 절차」](CLE-C24-SCOPES#5-명단-갱신-절차) 에서 별도로 다룬다. **`status: planned` 행은 backend 메타데이터 row 가 아직 없으므로 본 검증 대상에서 제외**된다 — `planned` 행의 `restricted` 컬럼은 구현 예정 메모용이며 `planned → supported` 승격 시 메타데이터와 함께 동기 검증 대상이 된다.

테스트는 카탈로그 MD 의 표를 파싱한다 — MD 표 구문이 깨지면 곧장 fail. 따라서 본 카탈로그는 **사람이 직접 손으로 수정하는 단일 기준** 이며, 코드 변경 시점에 반드시 카탈로그 동기 갱신을 함께 commit 해야 한다([Cafe24 operation 메타데이터 「새 operation 추가 절차」](CLE-C24-META#6-새-operation-추가-절차) 의 신규 operation 추가 절차에 인용).

> **참고 — `constraints` invariant 는 본 catalog-sync 와 별개 파일에서 수행**: backend 메타데이터의 `constraints?` ([Cafe24 operation 메타데이터 「Operation 메타데이터 형식」](CLE-C24-META#2-operation-메타데이터-형식)) 필드명 부분집합 검증·길이 invariant 는 `metadata.spec.ts` 가 담당한다 — `catalog-sync.spec.ts` 의 검증 대상이 아니다. `constraints` 자체는 backend 메타데이터 row 가 단일 기준이며 catalog 컬럼으로 노출하지 않는다 (`restrictedApproval.approvalGroup` 과 동일 패턴).

## 5. Coverage Matrix

본 매트릭스는 카탈로그 row 수 + 메타데이터 row 수의 한 화면 요약이다 — 위 동기 테스트와 별개의 휴먼 가독성 보조 정보다. row 추가/삭제 시 본 표도 손으로 갱신한다.

| Resource | Supported | Planned | Cafe24 docs sub-resource 수 |
|----------|-----------|---------|---|
| [store](./store.md) | 105 | 1 | 50+ |
| [product](./product.md) | 62 | 0 | 28 |
| [order](./order.md) | 104 | 0 | 47 |
| [customer](./customer.md) | 22 | 0 | 12 |
| [community](./community.md) | 21 | 0 | 9 |
| [design](./design.md) | 9 | 0 | 3 |
| [promotion](./promotion.md) | 33 | 0 | 10 |
| [application](./application.md) | 17 | 0 | 8 |
| [category](./category.md) | 17 | 2 | 5 |
| [collection](./collection.md) | 15 | 0 | 5 |
| [supply](./supply.md) | 20 | 0 | 6 |
| [shipping](./shipping.md) | 15 | 0 | 5 |
| [salesreport](./salesreport.md) | 5 | 0 | 5 |
| [personal](./personal.md) | 5 | 0 | 3 |
| [privacy](./privacy.md) | 6 | 0 | 2 |
| [mileage](./mileage.md) | 8 | 0 | 5 |
| [notification](./notification.md) | 12 | 0 | 7 |
| [translation](./translation.md) | 9 | 0 | 4 |
| **합계** | **485** | **3** | **~250** |

> `planned` 행은 `category` 의 `mains_update` · `mains_delete` 와 `store` 의 `socials_apple_update` 세 개다(아래 Rationale 의 G-3l 정정). `store.md` 의 `privacy_*` id 명명 우려 (별 `privacy` resource 와 prefix 충돌) 는 별 트랙으로 follow-up 가능.

> "Cafe24 docs sub-resource 수" 는 공식 docs 좌측 사이드바에서 본 resource 그룹 아래의 두 번째 레벨 항목 수다. 각 sub-resource 마다 통상 2~5 operation 이 존재하므로 operation 합계는 ~500.

## 6. 신규 operation 등재 절차

1. Cafe24 공식 문서에서 operation 확인.
2. 본 카탈로그 해당 resource 파일에 표 row 추가:
   - 처음 등재 시 `status: planned`, `method`/`path` 는 `?` 허용.
   - 구현 PR 에서 backend 메타데이터 row 1줄 추가 + 카탈로그 row 를 `planned → supported` 로 갱신 + `method`/`path`/`scope`/`paginated` 채움.
3. `_overview.md` §5 의 coverage matrix 카운트도 함께 갱신.
4. `pnpm --filter backend test -- catalog-sync` 통과 확인.
5. 이 디렉토리의 파일을 먼저 고치고, 바뀐 파일의 NERV 사본(`CLE-C24-CATALOG` 과 그 하위 문서)을 뒤따라 고친다. 파일 → 키 대응과 같은 작업에서 고칠 사본의 범위는 [`../README.md`](../README.md) 에 있다.

> [Cafe24 operation 메타데이터 「새 operation 추가 절차」](CLE-C24-META#6-새-operation-추가-절차) 의 신규 operation 추가 절차도 본 카탈로그 row 갱신을 step 으로 포함한다.

## 7. Field-level 상세 레이어 (`<resource>/<entity>.md`)

각 resource 폴더 하위에 sub-resource(entity) 단위로 **field-level 상세 문서**를 둔다 (222개). Index 레이어(`<resource>.md` 의 표)가 "어떤 operation 이 있는가" 를 답한다면, 본 레이어는 "그 operation 이 어떤 field 를 주고받는가" 를 답한다.

### 7.1 파일 1개 = entity 1개

- 경로: `codebase/api-catalogs/cafe24/<resource>/<entity_id>.md` (예: `store/activitylogs.md`, `product/products.md`).
- `<entity_id>` 는 Cafe24 docs 의 sub-resource 식별자 (kebab-case — docs anchor 식별자와 동일 형식, 예: `appstore-orders`). 한 resource 내 unique.
- 중첩 sub-resource 는 `__` 로 부모와 자식을 잇고 각 세그먼트는 kebab-case 로 쓴다 (예: `category/categories__decorationimages.md`, `community/boards__articles__comments.md`). NERV 사본의 키는 `CLE-C24-<RESOURCE>-<ENTITY>` 다. 대문자로 쓰고 `__` 는 `--` 로 바꾼다 (예: `CLE-C24-CATEGORY-CATEGORIES--DECORATIONIMAGES`). `-` 와 `__` 로만 갈리는 이름은 [`../README.md`](../README.md) 의 「카탈로그를 바꿀 때」 4번을 따른다.
- frontmatter: `resource`, `entity`, `cafe24_docs` (공식 docs anchor URL), `source` (추출 출처·일자).
- **frontmatter 검증 범위**: 본 field-level 파일은 생성기 산출물(레퍼런스)이라 frontmatter(`id`/`status`) 검증 대상이 아니다. 카탈로그 최상위 `<resource>.md` 인덱스의 `id` · `status` · `code:` 는 `codebase/backend/src/nodes/integration/api-catalog-index-frontmatter.spec.ts` 가 검증한다. 2026-10-02 `codebase/api-catalogs/` 로 옮기기 전에는 spec frontmatter 가드가 같은 일을 했다(근거 [스펙과 구현 근거 규약](CLE-ENG-SPECEVIDENCE-MIGRATION) R-7).

### 7.2 문서 구성

1. **응답 속성 (Property list)** — entity 의 응답 객체 field. 컬럼: `Attribute` / `제약` / `설명`.
2. **Operations** — 해당 entity 의 각 operation 마다:
   - `method` / `path`, **Scope** (`mall.<read|write>_<resource>`), 호출건수 제한, 1회당 요청건수 제한, **Platform** (`cafe24` / `cafe24,youtube` — youtube shopping 채널 가용 여부), Docs anchor.
   - **요청 파라미터 (Request)** — 컬럼: `Parameter` / `필수` / `제약` / `기본값` / `설명`.
   - **응답 (Response)** — 두 부분으로 구성된다. (1) **응답 파라미터 표** — 컬럼: `Parameter` / `제약` / `설명`. 대표 응답 샘플에 나타난 필드를 요청 파라미터처럼 정리한다(`↳` = 중첩, 배열은 대표 원소). 각 필드의 제약·설명은 HTML 을 대조해 다음 우선순위로 채운다 — ① 같은 entity 의 `## 응답 속성 (Property list)`, ② 같은 entity 의 operation 요청 파라미터(동일 리소스 → 동일 의미), ③ 문서 전체에서 설명이 **유일**한 필드명, ④ 설명 변형이 여러 개지만 가장 짧은 것이 나머지 전부의 **prefix(공통 base)** 인 필드(예: `shipping_fee` 의 "배송비"/"배송비 DEFAULT 0.00"/"배송비 배송비타입.." → base "배송비"). 어디에도 없거나 공통 base 없이 의미가 충돌하는 generic 명은 빈칸으로 둔다(추측 주입 금지). property list 에 없는 wrapper 는 `(응답 객체)`/`(목록)`. (2) **응답 예시 (JSON)** — code 엔드포인트(아래 §7.3)에서 operation 별로 가져온 실제 샘플 원본. 필드 의미·제약의 단일 기준은 `## 응답 속성 (Property list)`, 표는 그 operation-scoped 투영(+HTML 대조 보강), JSON 은 형태·예시값.

### 7.3 출처와 정확성 원칙

- **출처는 Cafe24 공식 Admin API Documentation 의 결정적(deterministic) 파싱**이다. 추측·날조로 field·샘플 을 채우지 않는다 — docs 에 없는 것은 본 문서에도 없다. 두 출처를 합친다:
  - **field (응답 속성·요청 파라미터)**: 렌더링된 전체 페이지 HTML 의 표 파싱.
  - **응답 body 샘플 (Response)**: HTML 의 request/response 예시는 JS 가 런타임에 별도 JSON 에서 주입하므로 정적 저장본엔 빈 `<pre>` 로만 남는다. 실제 샘플은 code 엔드포인트 `https://developers.cafe24.com/docs/code/api/admin/shell/<data-resource>.json` 에 operation 별 `{"<METHOD>_<Title>":{"<Title>":{"REQUEST","RESPONSE"}}}` 형태로 존재하며, 생성기가 entity 별로 fetch 해 `RESPONSE` 를 옮긴다. URL 의 `shell` 은 코드샘플 언어(shell/java/python/node/php/go) 중 하나일 뿐 — RESPONSE 는 언어무관이라 shell 하나만 받는다. `<data-resource>` 는 entity id 의 hyphen 을 underscore 로 치환한 값.
- docs 가 type 컬럼을 별도 제공하지 않으므로(설명문 내 산문 형태) 본 카탈로그도 `제약`(형식·길이·최대값·날짜 등 `<em>` 노트)과 `설명`을 그대로 옮긴다. 정식 type 추론은 backend 메타데이터 작업(`cafe24-api-metadata.md`) 의 몫.
- docs 개정 시 **동일 추출 파이프라인으로 재생성**한다 — 생성기는 [`_generator.py`](./_generator.py) (`python3 _generator.py <docs-full-page.html>` — 응답 fetch 포함, 캐시는 `.resp-cache/` gitignore. `--no-responses` 로 HTML 만 생성 가능). 결정적·멱등이므로 재실행해도 손댄 적 없는 파일은 그대로다. 재생성으로 바뀐 파일의 NERV 사본도 고친다. 어느 사본을 같은 작업에서 고치는지는 [`../README.md`](../README.md) 의 「사본 갱신 범위」 를 따른다. 손으로 행을 추가할 때도 반드시 공식 docs 를 출처로 한다.
- **지금은 생성기가 응답 샘플을 받지 못한다 (2027-01-02 확인)**: 위 code 엔드포인트가 404 를 돌려준다(`mains` · `socials_apple` 두 entity 로 확인). 공식 문서는 operation 마다 페이지가 하나인 `https://apidocs.cafe24.com/docs/guide/intro` 로 옮겼다. 새 페이지는 OpenAPI 문서 형식이고 옛 형식의 JSON 을 주는 주소는 찾지 못했다. 생성기가 읽는 HTML 표와 JSON 구조가 달라 주소만 바꿔서는 돌지 않는다. 지금 있는 필드 파일은 옮기기 전 문서에서 뽑은 것이다. 생성기가 새 문서를 읽도록 고치기 전에는 다시 생성하지 않고, 값을 확인할 때는 새 문서의 operation 페이지를 본다.
- **응답 래퍼 ↔ 요청 파라미터 이름 충돌 회귀 검증(수동)**: 응답 body 의 래퍼 객체/배열 이름이 동일 entity 의 요청 파라미터명과 충돌하는 경우(`order`/`category` 등), `resp_param_rows` 의 cross-map fallback 은 스칼라 필드에만 적용되고 컨테이너(obj/arr)는 `(응답 객체)`/`(목록)` 라벨로 유지돼야 한다. 재생성 후 해당 entity(예: `application/appstore-orders.md`, `order/orders.md`, `store/orders-setting.md`, `store/users.md`)의 응답 표에서 래퍼 행이 정렬 파라미터 설명("정렬 순서 asc…") 등 스칼라 설명을 가져오지 않았는지 확인한다.

### 7.4 동기 검사와의 관계

본 레이어는 `catalog-sync.spec.ts` 의 검증 대상이 **아니다** (§4 의 동기 규칙은 top-level index 표 ↔ 메타데이터 사이만 강제). Field-level 문서와 backend 메타데이터의 field 단위 정합(`constraints` 등)은 `metadata.spec.ts` 트랙에서 별도로 다루며, 본 레이어는 그 작업의 **docs 쪽 참조 기준** 역할이다.

> 본 레이어는 전환 단계 3(`aaa40f2a0`)에서 지운 작업 문서 `plan/in-progress/cafe24-backlog-residual.md` 의 `G-1-remaining` (docs field ↔ metadata 갭 보강) 착수를 위한 선행 데이터 확보로 생성됐다.

## 8. operation 제거 절차

[「신규 operation 등재 절차」](#6-신규-operation-등재-절차)의 역과정이다. operation 을 카탈로그·메타데이터에서 내릴 때:

1. backend 메타데이터 `<resource>.ts` 의 operation row 삭제.
2. 본 카탈로그 index `<resource>.md` 의 표 row + 관련 seed note/footnote 삭제.
3. frontend i18n `cafe24Catalog.ts` (ko/en) 의 대응 라벨 키 삭제.
4. `_overview.md §5` coverage matrix 카운트 갱신.
5. `pnpm --filter backend test -- catalog-sync` + `catalog-docs-drift` 통과 확인 (metadata↔index↔docs 3자 정합).
6. 이 디렉토리의 파일을 먼저 고치고, 바뀐 파일의 NERV 사본(`CLE-C24-CATALOG` 과 그 하위 문서)을 뒤따라 고친다([`../README.md`](../README.md)).

> **`deprecated`(§3) 와 outright 제거의 구분**: `status: deprecated` 는 **Cafe24 공식 문서에 한 번 등재됐다가 폐기된** operation 의 전환 상태에만 쓴다. 반대로 **docs 에 한 번도 등재된 적 없는 미문서화 seed**(과거 Chrome 식별 기반으로 추가됐으나 공식 docs 에 부재 확정된 row)는 `deprecated` 단계 없이 **outright 제거**가 적합하다 — 사용자에게 노출할 폐기 안내 대상이 아니라 처음부터 비동작(404)이던 항목이기 때문이다.

> **필드 문서도 함께 본다**: docs 부재를 근거로 operation 을 내리거나 `KNOWN_DOCS_ABSENT` 에 올릴 때는 그 entity 의 필드 문서(§7)와 공식 문서의 operation 페이지를 먼저 대조한다. 필드 문서에 그 operation 절이 있으면 부재로 정하지 않고 공식 문서를 다시 확인한다.

## Rationale

- **카탈로그 정본을 저장소 codebase 데이터로 둔다 (2026-10-02, NERV 정본 전환)**: 스펙 문서의 정본은 NERV 로 옮겼지만 이 카탈로그의 정본은 저장소 `codebase/api-catalogs/cafe24/` 에 둔다. NERV `CLE-C24-CATALOG` 와 그 하위 문서는 사본이다.
  - 결정 출처: NERV 정본 전환 계획의 결정 D4(2026-09-29 확정)다. `spec/` 트리에서 이 자리로 옮긴 작업은 NERV Task `CLE-T-BD48J3`(2026-10-02)이다.
  - 이유: 생성기(`_generator.py`)는 NERV 문서에 담을 수 없다. backend · frontend 카탈로그 동기 검사와 대조 테스트(`catalog-sync` · `catalog-docs-drift` · `catalog-required-fields` · `cafe24-catalog-sync`)가 이 파일들을 직접 읽는다.
  - 기각한 대안: NERV 를 정본으로 두는 안이다. 생성기는 어차피 저장소에 남아야 하고, 다시 생성할 때마다 필드 파일 수백 편(지금 222편)을 NERV 에 올렸다가 다시 받아야 한다. D4 를 정할 때의 근거이고 2026-11-12 에도 그대로다. 대조 테스트와 생성기는 지금도 이 디렉토리를 읽는다.
  - 사본을 남기는 이유: NERV 문서가 카탈로그를 키 링크(`CLE-C24-CATALOG` · `CLE-C24-<RESOURCE>`)로 가리키고, 에이전트가 NERV 도구로 카탈로그를 찾아 읽는다. 사본을 없애면 그 링크와 조회가 끊긴다.
  - 받아들인 비용: 사본은 초안과 사람 승인을 거쳐 고치므로 정본보다 늦을 수 있다. 사본이 정본과 어긋났는지 확인하는 자동 검사도 없다. 그 사이의 영향은 NERV 에서 카탈로그를 읽는 사람과 에이전트에만 간다. 테스트와 생성기는 정본을 읽는다. 어긋나면 정본이 이긴다. 그래서 카탈로그를 바꾸는 작업이 바뀐 파일의 사본도 함께 고친다(§6 · §8). 생성기를 다시 돌려 바뀐 파일이 많을 때(필드 파일 222편 · 색인 18편이 한꺼번에 바뀔 수 있다)의 범위는 [`../README.md`](../README.md) 의 「사본 갱신 범위」 에 있다.
  - 옮기며 바뀐 가드: 최상위 색인의 frontmatter 검증은 spec 가드에서 `api-catalog-index-frontmatter.spec.ts` 로 넘어갔다. 이 테스트는 색인 `<resource>.md` 마다 `id` 가 `<resource>` 인지, `status: implemented` 이면 `code:` 가 하나 이상 있고 적힌 경로가 모두 실재하는지 본다. 필드 파일(`<resource>/<entity>.md`)은 대상이 아니다(§7.1).
- **미문서화 seed 9개 outright 제거 (G-3l, 2026-06-27)**: `customer_get/update`·`coupon_get/delete`·`applications_list`·`webhooks_list`·`mains_update/delete`·`socials_apple_settings_get` 는 Cafe24 공식 docs(Latest 2026-03-01)에 부재한 backwards-compat seed 였다. 2026-06-02 시점에는 production 검증 전이라 `KNOWN_DOCS_ABSENT` allowlist 면제 + JSDoc ⚠ 로 **현행 유지**하기로 했다(지운 작업 문서의 §G-2. 문서 경로는 이 항목 끝에 있다). 그러나 2026-06-03 공식 docs 전체 HTML(authoritative) 확보로 **최종 API 부재가 확정**됐고, 해당 operation 이 wire 상 이미 비동작(404)이라 호환 영향이 없음을 근거로 **사용자가 전부 제거를 결정**(2026-06-27). 위 §8 의 outright-제거 경로(미문서화 seed)에 해당하며 `deprecated` 전환은 부적합하다. 결정 이력은 전환 단계 3(`aaa40f2a0`)에서 지운 작업 문서 `plan/in-progress/cafe24-backlog-residual.md` §G-3l 에 있었다(git 이력). 제거 후 드리프트 가드 `catalog-docs-drift.spec.ts` 의 `KNOWN_DOCS_ABSENT` 는 빈 set 으로 수렴했다.
  - **정정 (2027-01-02, NERV Task `CLE-T-PJ71CT`)**: 9개 가운데 `mains_update` · `mains_delete` 는 공식 문서에 있다. 2026-06-01 판부터 최신 2026-12-01 판까지 [`PUT /mains/{display_group}`](https://apidocs.cafe24.com/docs/2026-06-01/admin/put-mains-by-display-group) 과 [`DELETE /mains/{display_group}`](https://apidocs.cafe24.com/docs/2026-06-01/admin/delete-mains-by-display-group) 페이지가 있고, 필드 문서 [`category/mains.md`](./category/mains.md) 의 두 절과 맞다. 위에 적은 「부재」 와 「비동작(404)」 은 이 둘에는 맞지 않는다. 나머지 7개는 새 문서에도 없다. 앞선 판정은 필드 문서의 두 절과 대조하지 않아 틀렸다. 삭제한 설정 조회 `socials_apple_settings_get` 은 없는 경로(`socials/apple/settings`)를 가리켰고, 실제로 있는 것은 `GET · PUT /socials/apple` 이다. 지운 seed 는 path 를 `mains/{main_code}` 로 적었고 공식 문서의 표기는 `mains/{display_group}` 이다.
    - 되살린 행: `category` 의 `mains_update` · `mains_delete` 와, 필드 문서에만 있고 색인에 없던 `store` 의 `socials_apple_update`(`PUT /socials/apple`)를 `planned` 로 올렸다. method · path · scope 는 2026-12-01 판에서 확인했다.
    - `planned` 로 둔 이유: 쇼핑몰을 호출해 확인하지 않았다. 호출 경로는 `supported` 만 찾으므로 실행은 달라지지 않는다. Cafe24 노드의 작업 선택 목록에는 고를 수 없는 「지원 예정」 줄로 보인다.
