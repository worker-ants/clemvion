# PROJECT.md — Clemvion 프로젝트별 매핑·명령

본 저장소의 프로젝트-특이 매핑·명령. `.claude/` 하네스는 generic 화되어 있으므로,
이 저장소에서의 코드베이스 구조, 빌드·테스트 명령, 문서 컨벤션은 본 문서에서 한 곳에 모은다.

다른 저장소에서 본 하네스를 채택할 때는 본 파일만 자기 프로젝트에 맞게 작성하면 된다. 하네스의 generic skeleton (`developer/SKILL.md`, `ai-review.md`, `code-review-agents/SKILL.md`) 은 본 파일을 참조해 동작한다.

## 코드베이스 구조

| 영역 | 위치 | 스택 |
|------|------|------|
| 클라이언트 | `codebase/frontend/` | Next.js 16, React 19, TypeScript, Tailwind CSS, Radix UI, Zustand, TanStack Query, @xyflow/react |
| 서버 | `codebase/backend/` | NestJS 12, TypeScript, TypeORM, Socket.io |
| 공유 패키지 | `codebase/packages/expression-engine/`, `codebase/packages/node-summary/` | TypeScript. `codebase/{frontend,backend}` 가 `workspace:*` (pnpm workspace) 로 참조 |
| API 카탈로그 | `codebase/api-catalogs/` | Cafe24 · MakeShop operation 카탈로그(md · OpenAPI JSON · 생성기). backend · frontend 대조 테스트가 읽는 데이터이고 NERV `CLE-C24-CATALOG` · `CLE-MKS-CATALOG` 와 그 하위 문서의 정본이다(`codebase/api-catalogs/README.md`). 같은 영역의 `CLE-C24-META` · `CLE-C24-SCOPES` · `CLE-MKS-META` 는 NERV 가 정본인 규약 문서다 |
| 공유 테스트 픽스처 | `codebase/shared-fixtures/` | 여러 스택이 같은 규칙을 따로 구현할 때 그 테스트들이 함께 읽는 JSON 기대값. 지금은 차트 색 허용 규칙 · 시리즈 묶음 규칙(`chart/`), 노드의 출력 포트 목록 규칙(`ports/`), SOP 수 표기 규칙(`sop/`)이다. 빌드 산출물에는 들어가지 않는다(`codebase/shared-fixtures/README.md`) |
| 인프라 매니페스트 | `k8s/` | Kubernetes deployment, service, ingress |
| 빌드 helper | `scripts/` | Python 검증 스크립트, setup-githooks.sh |

패키지 매니저: 모두 **pnpm** (workspace 모노레포 — 루트 `pnpm-workspace.yaml` + 단일 `pnpm-lock.yaml`). 내부 패키지는 `workspace:*` 프로토콜로 참조한다. npm / yarn 직접 사용 금지. pnpm 버전은 루트 `package.json` 의 `packageManager` 필드(corepack)로 고정한다. Node 25 부터 corepack 이 Node 배포본에 들어 있지 않아 `npm install -g corepack` 으로 먼저 설치한다(Dockerfile 은 버전을 고정한다). 전역 도구 설치라 위의 npm 직접 사용 금지에 걸리지 않는다. (이전 "npm 전용" 정책에서 전환 — `file:../packages/*` 수동 링크가 유발하던 worktree node_modules/dist 수동 준비·병렬 install 손상을 workspace 가 단일 `pnpm install` 로 해소.)
인프라: PostgreSQL(기본 이미지 18, 최소 15) · Redis 7 (BullMQ) · MinIO · Flyway · Docker Compose.

## 빌드·린트·테스트 명령

| 단계 | wrapper 한 줄 호출 | 내부에서 실행되는 명령 (backend + frontend **양쪽 의무**) |
|------|------|------|
| lint | `.claude/tools/run-test.sh lint` | `pnpm --filter backend lint` **그리고** `pnpm --filter frontend lint` (+ web-chat) |
| unit test (jest/vitest, in-process) | `.claude/tools/run-test.sh unit` | `pnpm --filter backend test` **그리고** `pnpm --filter frontend test` (+ web-chat) |
| build | `.claude/tools/run-test.sh build` | `pnpm --filter backend build` **그리고** `pnpm --filter frontend build` (+ web-chat) |
| e2e (backend supertest + frontend playwright, ~4–5분) | `.claude/tools/run-test.sh e2e` | `make e2e-test-full` |
| e2e (backend supertest 만, ~30–60s) | — | `make e2e-test` |
| e2e 인프라 정리 (중간 종료 시) | — | `make e2e-down` |
| e2e stale project · image 일괄 정리 (worktree 삭제 후, 도는 e2e 가 없을 때) | — | `make e2e-prune` |
| git hook 등록 (clone 후 1회) | — | `make setup-githooks` |

**네 단계를 한 번에**: `.claude/tools/run-test-all.sh` (인자 없으면 `lint unit build e2e`,
`run-test-all.sh lint unit` 처럼 부분집합도 가능). 첫 실패에서 멈추고 **그 단계의 종료 코드를
그대로** 전파한다.

> **왜 별 진입점이 있나 — 파이프가 종료 코드를 먹는다.** 단계를 하나씩 돌리면 출력이 길어
> `| tail` 을 붙이게 되는데, 그러면 **파이프라인의 종료 코드는 `tail` 의 것**(거의 항상 0)이 된다.
> `run-test.sh` 는 실패에 정확히 비-0 을 내지만 그 신호가 호출자에게 닿지 않는다:
> `run-test.sh lint` 는 exit 1 인데 `run-test.sh lint | tail -2` 는 **exit 0** 이다.
> 2026-09-11 에 이 형태로 두 번 속았다(lint 실패가 `&&` 체인을 통과 · 오타의 `NOT_DEFINED`
> exit 2 가 `| tail` 에 먹혀 "4단계 통과" 로 보임).
> 그래서 이 래퍼는 **판정을 stdout 에도 적는다** — 마지막 줄이 `run-test-all: ALL PASS …`
> 또는 `run-test-all: FAILED stage=<name> exit=<n>` 이라 **`| tail -1` 로 읽어도 참이다.**
> 알 수 없는 단계 이름은 **한 단계도 돌기 전에** 거른다.

**순서 근거**: e2e 는 `docker-compose.e2e.yml` 에서 backend 이미지를 빌드해 실행하므로, 로컬 `pnpm --filter backend build` 가 통과해야 e2e 도 의미가 있다. build 실패를 먼저 잡으면 docker 빌드 시간(분 단위) 낭비를 피한다.

**wrapper 4단계 밖의 CI 게이트** — `run-test.sh` 는 lint/unit/build/e2e 고정이라 아래는 포함되지 않는다. push 후 CI 에서 처음 빨간불을 보지 않으려면 해당 영역을 만졌을 때 직접 돌린다:

| 게이트 | 로컬 명령 | 언제 |
| --- | --- | --- |
| 의존성 보안 (`deps-security-checks.yml`) | `python3 scripts/check-pnpm-security-config.py` · `python3 scripts/check-override-floors.py` · `python3 scripts/check-lockfile-platform-fields.py` · `pnpm audit --audit-level=moderate` | `pnpm-workspace.yaml`·lockfile·매니페스트 변경 시 |
| 하네스 (`harness-checks.yml`) | `python3 -m unittest discover -s .claude/tests -p 'test_*.py'` | `.claude/**`·`scripts/**`·워크플로 변경 시 |

> **타입체크 ratchet 둘은 2026-09-08 부터 `build` 단계 안에서 함께 돈다** — 이 표에서 내려왔다.
> `.claude/test-stages.sh` 의 `_cmd_typecheck_ratchets()`.
>
> **왜 옮겼나**: 두 ratchet 이 대조하는 대상이 정확히 *"build 가 exclude 한 자리"* 다.
> `tsconfig.build.json` 은 `*spec.ts`·`src/repo-guards/**`·`src/shared/testing/**`·
> `**/__test-utils__/**` 를 빼고 jest 는 타입을 strip 하며, frontend 는 `tsconfig.json`
> 자신이 테스트 경로를 빼고 `vitest run` 이 타입을 strip 한다. 즉 **그 자리의 타입 오류는
> 4단계가 원리적으로 못 본다.** 실제로 `#1292` 가 14라운드 로컬 검증을 통과하고 CI 에서 처음
> 걸렸다 (`src/shared/testing/pg-error-fixtures.ts`, TS2739).
>
> 두 검사의 성질은 그대로다 — **증가·감소 둘 다 실패**한다(공용 코어
> `scripts/_typecheck_ratchet.py`). 오류를 줄였으면 `--update` 로 baseline 을 낮춰 커밋한다.
> frontend 쪽은 전용 `tsconfig.typecheck.json` 으로 전체 프로그램을 본다.
> 개별 실행이 필요하면 `python3 scripts/check-{backend,frontend}-typecheck-ratchet.py`.

**e2e 도 cross-stack 의무**: `run-test.sh e2e` 는 `make e2e-test-full` 을 호출해 **backend supertest + frontend playwright 를 함께** 돌린다 — CI(`.github/workflows/e2e.yml`)가 `e2e`(backend supertest)·`e2e-frontend`(playwright) 두 잡으로 양쪽을 반드시 돌리므로, 로컬 wrapper 도 같은 커버리지를 가져야 한다. (~2026-07-17 이전에는 `make e2e-test`(backend only)를 불러, 프론트 변경이 로컬에서 `status=PASS` 를 받아도 브라우저 테스트가 한 번도 실행되지 않고 CI 에서야 회귀가 드러났다. 사이드바 `/docs` slug 무한 중첩 회귀가 이 갭에서 나왔다 — frontend 라우팅은 unit 이 `useParams` 를 mock 하므로 실제 라우트 매칭·클라이언트 `notFound()` 동작을 **원리적으로** 검증할 수 없고 playwright 가 유일한 검증 계층이다.) backend 만 빠르게 확인하려면 `make e2e-test` 를 직접 호출하되, **TEST WORKFLOW 의 e2e 단계 통과 근거로는 인정되지 않는다**.

> ⚠️ wrapper 요약줄의 `tests=256` 은 **backend jest 수만** 센다 — `run-test.sh` 의 카운트 정규식이 jest 형식(`Tests: N passed`)만 매칭하고 playwright 형식(`51 passed (52s)`)은 매칭하지 않기 때문이다(범용 wrapper라 두 러너를 한 숫자로 합산하지 않는다). **playwright 실행 여부는 이 숫자로 판단하지 말고** 로그(`_test_logs/e2e-*.log`)의 `N passed (…s)` 줄로 확인한다.

**Cross-stack 의무 — 한쪽 누락 금지**: lint / unit / build 단계의 wrapper 호출은 `.claude/test-stages.sh` 안에서 backend + frontend 를 **순차 AND** 로 실행한다 (한쪽 실패 시 즉시 단계 실패). **반드시 wrapper 를 통해 호출** — `pnpm --filter backend build` 같은 단일 stack 직호출로 단계를 "통과" 처리하면 다른 한쪽 회귀 (대표 사례: PR-E3 의 trigger drawer `t.x.y` 객체 접근 → `t("x.y")` 함수 호출 타입 오류, frontend build 누락으로 main 머지 후 `0f05d3e5` 핫픽스 필요) 가 검출되지 않는다. wrapper 가 한 단계 = 양쪽 stack 묶음이라는 invariant 의 유일한 enforcer.

**Worktree 별 e2e 자동 격리**: `make e2e-*` 는 현재 worktree dir basename 으로 compose project name 을 도출 (main worktree = `clemvion-e2e`, `.claude/worktrees/<task>-<slug>/` = `clemvion-e2e-<task>-<slug>`). 컨테이너·볼륨·network 가 worktree 별로 분리되므로 여러 worktree 에서 e2e 를 **동시에** 돌려도 충돌 없음. 빌드하는 image 의 태그도 project name 이라 다른 worktree 의 코드로 도는 일이 없다. 빌드 cache 는 worktree 간에 공유하고 `make e2e-down` 은 자기 image 를 지운다. `COMPOSE_PROJECT=foo make e2e-test` 로 사용자 override 가능. 자세한 내용은 `docker-compose.e2e.yml` 헤더 주석과 `Makefile` 상단, 운영 정책은 [`.claude/docs/worktree-policy.md`](.claude/docs/worktree-policy.md) (진입 TL;DR 은 [`CLAUDE.md` §0](CLAUDE.md)) 참고.

## 버전·도구 정책

- **테스트 프레임워크 이원화 (정책)**: backend·내부 packages = jest / frontend·channel-web-chat = vitest. 신규 패키지는 소속 스택의 기본값을 따른다 — `.claude/tools/run-test.sh` wrapper 가 양쪽을 묶어 한 단계로 운용한다. packages/* 의 vitest 이행은 jest 가 실제로 막는 ESM 의존이 등장하는 별도 트리거 전까지 보류한다. **그 트리거는 2026-09-24 backend 에서 한 번 발화했고(`@nestjs/typeorm@12` 의 `import.meta.url`), 이행이 아니라 두 줄로 풀렸다** — jest 를 `node --experimental-vm-modules` 로 띄우고 `transformIgnorePatterns` 를 기본값으로 되돌리면 jest 가 ESM 을 네이티브로 로드한다(두 방향 실측과 불변식 가드는 `codebase/backend/src/repo-guards/__tests__/esm-native-load.spec.ts` 헤더에 있다). packages/* 가 같은 벽을 만나면 **이행 판단에 앞서 이 레버를 먼저 검토할 것** — 다만 적용·검증된 것은 backend 뿐이고 packages/* 에서는 아직 재지 않았다.
- **버전 핀 정책**: (a) 기본 caret(`^`) — `pnpm-lock.yaml` 이 재현성의 단일 진실(SoT)이므로 선언 범위는 넓게 둔다. 보안 취약점 등으로 전이 의존성을 강제할 때는 **`pnpm-workspace.yaml` 의 `overrides`** 를 쓴다 (pnpm 10.23 부터 `package.json` 의 `pnpm.overrides` 는 install 시 무시되므로 — `The "pnpm" field ... is no longer read` — pnpm 10 정규 위치인 `pnpm-workspace.yaml` 사용. npm `overrides` 와 달리 workspace-global, 패키지별 충돌 시 버전-레인지 `pkg@range` 로 스코프). native 빌드 lifecycle-script 허용목록도 같은 파일의 `onlyBuiltDependencies` 로 관리한다. (b) exact·tilde 핀은 **사유 주석 필수** — package.json 인접 `"//pin"` 필드에 근거를 명시한다 (예: sanitize 경로 공급망 무결성 = `dompurify`·`marked`, 0.x semver 의 minor-breaking 위험 = `three`(tilde), monorepo 전역 버전 정렬 = `react`·`react-dom`, 상위 패키지가 exact 로 의존하는 버전과 맞춰 한 벌로 두기 = `jsonwebtoken`(`@nestjs/jwt`)·`@radix-ui/react-focus-scope`(`@radix-ui/react-dialog`)). 사유 주석에는 버전 숫자를 적지 않는다. dependabot 은 선언만 올리고 주석은 두므로 숫자가 바로 낡는다. (c) 사유 없는 핀은 caret 으로 완화한다. (b) · (c) 는 `.claude/tests/test_package_pin_reasons.py` 가 루트와 `pnpm-workspace.yaml` 의 패키지 매니페스트에서 본다. 이름은 사유 안에서 한 토큰으로 있어야 한다(`react-dom` 은 `react` 의 사유가 아니다). 이 매니페스트들은 `harness-checks.yml` 의 `changes.pathspecs` 에 등재되어 있어서 매니페스트만 고친 PR 에서도 가드가 돈다. 핀이 상위 패키지와 맞는지는 이 가드가 보지 않으므로 사람이 확인한다.
- **의존성 취약점 audit·핀 거버넌스**: CI(`deps-security-checks.yml`)가 (1) `pnpm audit --audit-level=moderate` 로 신규 moderate+ 취약점을 PR·주간 스케줄에서 차단하고, (2) `scripts/check-pnpm-security-config.py` 로 `pnpm-workspace.yaml` 의 `overrides`(키+**값**)·`onlyBuiltDependencies`·`auditConfig.ignoreCves`·`minimumReleaseAge`·`minimumReleaseAgeExclude` 가 기대 baseline 과 일치하는지(핀 무단 삭제·**값 약화**·허용목록 변경·**무단 CVE 억제** 방지) 검증한다. (3) `scripts/check-override-floors.py` 로 **이미 override 로 관리 중인 패키지가 다시 취약해졌는지**(바닥 침식) 를 좁혀 검출한다 — audit 이 이미 보고하는 것의 부분집합이지만, "판단이 필요한 신규 취약점" 과 "값만 올리면 되는 낡은 핀" 은 조치 성격이 달라 한 목록에 섞이면 후자가 묻힌다(#1038 이 17건 중 4건으로 그 상태였다). 따라서 override 값을 바꿀 때는 이 게이트도 함께 통과해야 한다. (4) `scripts/check-lockfile-platform-fields.py` 로 기준 커밋과 lockfile 에 둘 다 있는 `name@version` 의 `os`·`cpu`·`libc` 가 바뀌었는지 본다. 걸리면 `packageManager` 에 적힌 pnpm 으로 lockfile 을 다시 만든다. (1) 의 audit 에서 검토 후 **수용**하는 취약점은 `pnpm-workspace.yaml` 의 `auditConfig.ignoreCves` 에 **사유·영향경로·해소조건 주석과 함께** 등재한다(무단 억제 금지). 핀을 의도적으로 추가/제거할 때는 `pnpm-workspace.yaml` 과 `check-pnpm-security-config.py` 의 `EXPECTED_*` 를 **함께** 갱신한다(2-place 편집 = 리뷰 게이트). 단 위 audit 은 **pnpm 워크스페이스만** 커버한다 — 워크스페이스 밖 독립 npm 트리(하네스 툴링 `.claude/tools/mermaid-lint` 등)는 `.github/dependabot.yml` 의 `npm` ecosystem 항목이 별도로 커버한다(주간 스케줄·리액티브: 신규 CVE 를 자동 업데이트 PR 화하되, PR 시점 신규 의존성 도입을 능동 차단하진 않는다). 이 트리를 pnpm 워크스페이스로 흡수하기 전까지 두 경로가 병존한다.
- **갓 나온 버전은 하루 뒤에 받는다**: `pnpm-workspace.yaml` 의 `minimumReleaseAge: 1440`(분)이 새로 해소하는 직접 · 전이 의존 모두에 걸린다. `--frozen-lockfile` 설치와 `pnpm deploy` 에는 걸리지 않는다(10.34.5 실측). 하루가 안 된 보안 패치를 급히 받아야 하면 `minimumReleaseAgeExclude` 에 `<패키지>@<버전>` 을 적고 `scripts/check-pnpm-security-config.py` 의 `EXPECTED_RELEASE_AGE_EXCLUDE` 를 함께 고친다. 그 버전이 하루를 넘기면 둘 다 지운다. 근거는 그 설정의 주석에 있다.
- **CI 액션은 버전 태그로 고정한다(커밋 SHA 로 고정하지 않는다)**: GitHub 문서에 따르면 Dependabot 은 SHA 로 고정한 액션도 버전 주석까지 갱신한다. 그러나 취약점 알림은 버전 표기를 쓰는 액션에만 만든다([Secure use reference](https://docs.github.com/en/actions/reference/security/secure-use), 2027-01-02 확인). SHA 로 바꾸면 태그가 바꿔치기되는 위험은 줄지만 취약한 액션을 쓰고 있다는 알림을 잃는다. 이 저장소의 액션은 GitHub 공식(`actions/*`) 밖으로 `pnpm/action-setup` · `docker/setup-buildx-action` 둘뿐이고 워크플로는 필요한 `permissions` 만 선언하므로 알림을 남기는 쪽을 골랐다. CI 의 pip 설치도 해시로 고정하지 않는다. 받는 패키지가 PyYAML 하나이고 dependabot 의 `pip` 대상이 아니라서 고정하면 사람이 직접 올려야 한다. 다른 제3자 액션이나 pip 패키지를 더할 때 다시 판단한다.
- **빌드 툴체인 · 런타임 결속 major 자동 bump 차단**: 툴체인 패키지와 런타임 major 에 묶인 패키지의 **major** 상향은 dependabot 자동 PR 대상에서 뺀다 — 현재 `typescript` · `@types/node` 2건(`.github/dependabot.yml` 의 `ignore` + `update-types: ["version-update:semver-major"]`). **결속**: 이 개수는 `.github/dependabot.yml` 의 해당 `ignore` 블록 항목 수와 항상 같아야 한다 — 항목을 추가/제거할 때는 이 문장의 카운트도 같은 커밋에서 함께 갱신할 것(2-place 편집). 두 곳이 어긋나거나 항목의 `update-types` 가 빠지면 `.claude/tests/test_dependabot_npm_coverage.py` 의 `DependabotIgnoreTest` 가 실패한다. minor/patch 는 계속 받고, 별개 토글인 security update 도 patch 로 오는 한 영향 없다.
  - `typescript` 근거: `#1047` 이 `typescript 5.9.3 → 7.0.2` 를 올려 main 빌드가 전면 실패했다(Jenkins Clemvion/337 — backend `nest build` · frontend `pnpm install` 둘 다). TS7 은 Go 재작성판이라 JS compiler API 를 `typescript/unstable/*` 로 옮겼고, `require('typescript')` 가 `{version, versionMajorMinor}` 스텁만 돌려준다 — nest CLI·ts-jest·fork-ts-checker·typescript-eslint 가 전부 그 API 소비자다. 즉 TS major 는 "의존성 하나" 가 아니라 **툴체인 전체의 계약**이라 사람이 올릴 판단을 해야 한다. 계약 자체의 검사는 버전 상한 하드코딩이 아니라 `codebase/frontend/src/lib/repo-guards/__tests__/typescript-toolchain.test.ts` 가 맡는다(compiler API 실재 + 워크스페이스 major lockstep) — 상한을 박으면 정당한 상향까지 막는 마찰이 되기 때문이다. 지금 이 `ignore` 가 막는 대상은 7 이다(6 은 compiler API 를 그대로 둔 마지막 JS 라인이라 사람이 올렸다, NERV Task `CLE-T-8AY2KZ`). typescript-eslint 의 peer 상한을 넘는 typescript minor 가 그룹 PR 을 깨면 `.github/dependabot.yml` 의 그룹 처리 주석대로 그 의존성만 뺀다.
  - `@types/node` 근거: major 는 Node 런타임 major 를 따라 사람이 올린다(아래 「Node 지원 floor」: 내부 `^26`, 외부 SDK `@workflow/sdk` `^20`). dependabot 은 이 구분 없이 SDK 까지 최신 major 로 올린다. 2026-10-14 의 `#1533` 이 SDK 를 `^20.0.0 → ^26.6.5` 로 올리려 했다. 그대로 받으면 Node 20 소비자에게 없는 API 를 SDK 코드가 써도 타입 검사가 잡지 못한다. 런타임 major 를 올리는 PR 이 앱의 `@types/node` 를 함께 올리므로(2026-10-16 `#1544`) 이 항목에는 해제 조건이 없다(NERV Task `CLE-T-8AHC63`).
  - `eslint-plugin-unicorn` 근거 (역사적 각주, ~~2026-08-28 부로 ignore 항목 제거~~): dependabot `#1049` 가 backend 전용 devDependency 를 `^56.0.1` → `^72.0.0`(16 major) 로 올려 `eslint.config.mjs` 의 pin 근거 주석(v57+ 는 eslint peer floor 가 backend 선언 floor `^9.18` 을 넘는다)을 깨고 unmet peer(`eslint@>=10.4`, 설치본 9.39.4) 를 만들었다 — 값만 바뀌고 주석은 갱신되지 않아 코드-문서가 어긋난 채 머지됐다. `#1058`(TS 롤백) 의 TEST WORKFLOW 로그를 사람이 읽고서야 발견되어 되돌렸다. **2026-08-28 eslint 10 상향으로 전제 소멸**(backend·packages 9개 워크스페이스 `^10.9.1`, unicorn 도 `^73` 으로 동반 상향) — `ignore` 항목은 제거했고, 재발 방지는 상시 가드로 이관됐다: `codebase/backend/src/repo-guards/__tests__/eslint-unicorn-peer.spec.ts`(`unicorn/catch-error-name` 실발화 + 설치본 peer eslint range ↔ backend 선언 eslint range 정합 실측) + CI install 의 `--strict-peer-dependencies`(unmet peer 즉시 실패). 버전별 eslint peer floor 실측 표의 SoT 는 여전히 `codebase/backend/eslint.config.mjs`(`unicorn/catch-error-name` 등록 블록 주석).
- **dependabot 그룹 PR**: 루트 pnpm 워크스페이스(`directory: "/"`)의 minor · patch 버전 업데이트는 그룹 `npm-minor-patch` PR 하나로, minor · patch 보안 업데이트는 그룹 `npm-security` PR 하나로 온다. major 는 버전 · 보안 업데이트 모두 의존성마다 따로 온다. 사유 핀 가운데 `dompurify` · `marked` · `three` 는 두 그룹에서 빼서 개별 PR 로 검토한다(위 §버전 핀 정책 (b)). 상위 패키지와 맞춰 둔 핀(`jsonwebtoken` · `@radix-ui/react-focus-scope`)은 상위 패키지와 같은 그룹 PR 로 함께 올라가도록 그룹에 둔다. 하위 패키지의 새 버전이 먼저 나오면 혼자 올라갈 수 있다. 그 PR 은 lockfile 에 같은 패키지의 사본이 둘 생기는지 확인한다. 그룹이 없애는 것은 한 그룹 안의 lockfile 순차 충돌뿐이고, 그룹 밖 PR 과 두 그룹 PR 사이의 충돌은 dependabot rebase 로 풀린다. 보안 업데이트를 켜는 repo Settings 토글은 그대로 켜 둔다. 그룹 PR 이 CI 를 깼을 때의 처리(그룹마다 다르다)와 근거는 `.github/dependabot.yml` 의 해당 항목 주석에 있고, 그룹 설정은 `.claude/tests/test_dependabot_npm_coverage.py` 가 고정한다.
- **Node 지원 floor**: 내부 앱(backend·frontend·channel-web-chat)·내부 packages = `engines.node >=26` (운영 `node:26`·CI 와 정렬 — 실제 빌드·테스트되는 환경만 약속). 외부 배포 SDK(`@workflow/sdk`·`@workflow/web-chat`) = `>=20` (소비자 호환폭 보존). `@types/node` 도 동일 기준으로 정렬한다(내부 `^26`, 외부 SDK 중 `@types/node` 를 선언한 `@workflow/sdk` 는 `^20`. `@workflow/web-chat` 은 `engines` 만 둔다). dependabot 이 `@types/node` major 를 올리지 않으므로(위 「빌드 툴체인 · 런타임 결속 major 자동 bump 차단」) 런타임 메이저를 올리는 PR 이 앱 세 곳의 `@types/node` 도 함께 올린다. `.claude/tests/test_node_runtime_sync.py` 의 `TypesNodeAgreesTest` 가 앱 세 곳은 `.nvmrc` 와, `@types/node` 를 선언한 매니페스트는 자기 `engines.node` 하한과 같은 메이저인지 대조한다. README "20+" 표기는 "외부 SDK 소비 기준" 을 의미한다. engines 는 engine-strict 미사용 시 advisory 다. **backend floor 를 내릴 때의 숨은 결속**: backend 런타임은 CJS 인데 `@nestjs/*` 12 는 전부 ESM-only(`type: module`)라 Node 의 **`require(esm)`** 로 로드된다. `@nestjs/typeorm@12` 의 `engines` 는 `>=20.19.0` 이고, floor 24 에서 e2e 부팅으로 확인했고(2026-09-24 typeorm, 2026-10-04 Nest 12 전체) floor 26 으로 올릴 때 다시 확인했다(2026-10-16, NERV Task `CLE-T-DC8BY0`). engines 가 advisory 라 floor 를 낮춰도 **설치는 조용히 성공하고 부팅에서야 깨진다** — 낮출 때는 backend 부팅을 먼저 확인할 것. 같은 결속으로 typeorm 1 의 `engines` 는 `^20.19.0 || ^22.13.0 || >=24.11.0` 이다. floor 26 은 이 범위 안이라 설치 경고가 나지 않는다.

## e2e 실행 원칙

코드가 한 줄이라도 바뀌었으면 **e2e 수행이 default**. 면제는 §e2e 면제 화이트리스트 의 부분집합 조건만 인정한다. 자가 판단·후속 단계 떠넘기기·"변경이 작아서" 는 모두 면제 사유가 아니다.

본 절은 자주 발생한 회피 패턴과 실행 사전 점검을 명시한다. 면제 대상 식별 규칙은 §e2e 면제 화이트리스트, 실제 명령은 §빌드·린트·테스트 명령, 작성 패턴은 §e2e 테스트 작성 가이드 참고.

### 회피 안티패턴

다음 사유는 자동(`resolution-applier`) · 수동 흐름 모두에서 회피로 분류된다. Task 증적(`evidence` kind=test)이나 처분 근거에 적어도 그 자체가 차단 신호가 된다:

- **"단위·integration 으로 충분"** — e2e 는 docker compose 의 실 Postgres·Redis·MinIO·Flyway·BullMQ 회귀 안전망이다. unit 으로 절대 검출 못 함
- **"변경이 frontend 만 / backend 만"** — cross-stack 회귀 검출 자체가 e2e 의 본 목적
- **"사용자 가시 동작에 영향 없어 보임"** — 자가 영향 추정은 면제 사유 아님. 영향 추정은 변경자가 아닌 실 인프라가 결정
- **"lint·unit·build 통과했으니 후속 단계(`/ai-review` 등) 가 처리할 것"** — 후속 단계도 동일 wrapper 를 호출한다. 떠넘긴다고 사라지지 않으며, 자동 흐름에서 차단되면 손실만 누적
- **"review 반영 직후 fix 가 1~2 줄"** — 코드 변경이면 변경량 무관 재수행. 마지막 코드 commit 다음에 e2e 통과 줄이 없으면 회피로 본다
- **"docker 가 느려서 다음 turn 에"** — 가용성을 실제 확인하지 않은 보류 금지. 미루기 전에 `docker info` 로 daemon 가용성 먼저 확인

> `[skip-e2e]` 자체 발급 절대 금지. 자동 흐름은 `resolution-applier` sub-agent 가 wrapper 호출을 강제하며, 수동 흐름이라도 `.claude/skills/developer/SKILL.md §처분 기록` 의 e2e 형식 (통과 / 면제 (화이트리스트 인용) / 자동 흐름 환경 차단, 보류는 `nerv_question_create` 로 받은 사용자 답) 외 어떤 표현도 쓰지 않는다. 이 형식을 기계로 검사하는 장치는 없고 리뷰가 잡는다.

### 실행 사전 체크리스트

매 turn TEST WORKFLOW 진입 시 순서대로 자가 점검:

1. `git status --short` 로 **변경 set 확인** — `.md` · `spec/` 만으로 보였어도 `codebase/` 가 한 줄이라도 끼었는지 재확인
2. 변경 set 이 §e2e 면제 화이트리스트 의 **부분집합** 인가? 화이트리스트 밖이 한 줄이라도 있으면 실행
3. `docker info` 로 daemon 가용성 확인 — 없으면 자동 흐름은 "자동 흐름 환경 차단", 수동 흐름은 사용자 보고 후 응답 인용
4. 이전 turn 의 stale 컨테이너가 있다면 `make e2e-down` (worktree 격리되어 있으나 충돌 시 명시 정리)
5. `.claude/tools/run-test.sh e2e` 호출 — raw `make e2e-test*` 직호출 금지 (main ctx 폭주). 특히 `make e2e-test`(backend only) 로는 **e2e 단계를 통과 처리할 수 없다** — wrapper 가 `e2e-test-full` 로 playwright 까지 묶는 것이 e2e 단계의 invariant 다
6. 실패 시 wrapper stdout 의 마지막 30 줄로 원인 분석 → fix → TEST WORKFLOW **1단계부터** 재실행

> "이미 통과했으니 다시 안 돌려도 된다" 는 검증 시점과 commit 시점의 불일치를 만들 뿐. **마지막 코드 commit 다음에 e2e 통과 줄이 있어야 한다.**

### 자주 누락되는 turn 패턴

- 한 줄짜리 핫픽스 ("typo", "변수명 한 글자") — 짧은 변경이 곧 짧은 e2e 가 아님. 실 인프라 회귀 가능성은 변경량 무관
- "spec·문서만 손댔다" 인데 실은 `codebase/` 한 줄이 같이 간 경우 — 1번 체크 누락
- review 이슈 fix 완료 직후 — review 가 코드 수정을 동반했으면 다시 e2e
- 이미 e2e 가 통과한 직후의 추가 작은 fix — fix 도 코드면 다시 e2e
- merge·rebase 후 본인 변경이 아닌 줄이 섞여 들어왔을 때 — 변경 set 의 *전체* 가 화이트리스트 부분집합인지 재판정

## e2e 면제 화이트리스트

코드 변경 (`.ts` / `.tsx` / `.sql` / 런타임 `.json` / `Dockerfile` / `Makefile` / 빌드 설정 등) 이 한 줄이라도 포함되면 **e2e 는 default 로 수행**. 변경 set 이 다음 목록의 **부분집합** 일 때에 한해 e2e 면제:

- `*.md` · `*.mdx` 본문 (frontmatter 포함)
- `spec/**` · `CLAUDE.md` · `AGENTS.md` · `README.md` · `PROJECT.md`
- `.claude/**` (skills, hooks, agents 정의)
- `codebase/frontend/src/content/docs/**` (유저 가이드 본문)
- `codebase/frontend/src/lib/i18n/dict/**` (사전 키만; 호출 코드 변경 없음)
- 주석 전용 변경 (코드 라인 0줄, 주석/공백/포맷만)
- `.github/**` (CI 정의는 e2e 가 검증 대상 아님)
- 이미지·로고·폰트 등 정적 자산

위 목록 밖이 한 항목이라도 포함되면 면제 불가. 회색 지대(예: `*.test.ts` 만 변경, configuration JSON, helper 한 줄) 도 화이트리스트가 아니므로 e2e 수행. 화이트리스트 추가가 필요하면 본 문서를 PR 로 갱신 후 적용 — 임의 확대 금지.

### 화이트리스트 밖인데 보류가 정당한 경우 — 사용자 명시 승인 필수

다음과 같이 보류가 합리적인 상황이 있다:

- 사전 결함이 e2e 를 막고 있고 본 변경과 무관함이 명확 (commit hash 로 입증 가능)
- outbound third-party API stub 인프라 부재 등 구조적 한계
- 환경상 docker 실행 불가 (디스크/메모리/daemon)

이 경우에도 **`[skip-e2e]` 자체 발급 금지**. 멈추고 사용자 보고(`nerv_question_create`) → 명시 응답 받은 뒤에만 보류. 사유와 응답을 Task 증적(`evidence` kind=test)에 인용 기록.

## 변경 유형 → 갱신 위치 매핑

코드 변경 후 함께 갱신해야 할 문서·번역 자산의 white list. 누락 시 `fix(i18n):` · `docs(user-guide):` 사후 보정 PR 패턴을 차단.

> **machine-readable companion**: 본 표의 구조적 spine(`change_type → trigger → targets → verify → guard_test → convention_ref`)은 [`.claude/config/doc-sync-matrix.json`](.claude/config/doc-sync-matrix.json) 에 SSOT 로 정리돼 있다 — `user-guide-sync-reviewer` 가 안정적 색인으로 읽고, [`.claude/tests/test_doc_sync_matrix.py`](.claude/tests/test_doc_sync_matrix.py) 가 본 표와의 행 수 1:1 · 참조 실존을 검증한다(divergence 시 빌드 fail). 본 표는 사람용 뷰 — 한 행 추가/삭제 시 JSON 도 같이 고친다. 의미 기반 trigger(glob 없는 행)는 JSON 에서 `match:"semantic"` 로 표기되며 reviewer 가 판단으로 매칭한다.
>
> 표의 `spec/<영역 키>/<KEY>.md` 는 NERV 스펙의 읽기 전용 미러다. 스펙 쪽을 갱신할 때는 그 문서의 NERV 초안(`/nerv:spec edit <KEY>`)을 쓴다(「spec 자체에 누락·오류가 있다고 판단됨」 행 · `CLAUDE.md` §Skill 체계). 절은 옛 `§N.N` 대신 미러 문서의 「제목」 으로 인용한다. 제목에 번호가 붙어 있어도 번호를 빼고 제목 글자만 쓴다(코드 주석과 같은 규칙. `spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md` 규칙 18).

| 변경 유형 | 필수 갱신 위치 | 검증 명령 |
| --- | --- | --- |
| 새 노드 추가 (`codebase/backend/src/nodes/<cat>/<name>/`) | (a) `codebase/frontend/src/content/docs/02-nodes/<cat>.mdx` + `.en.mdx` 의 노드 항목<br>(b) `codebase/frontend/src/lib/i18n/dict/{ko,en}/<section>.ts` 의 노드명·필드명·placeholder·도움말<br>(c) `codebase/frontend/src/lib/i18n/backend-labels.ts` — 에러 코드·label 번역 | `pnpm --filter frontend test -- i18n docs` |
| 노드 schema 변경 (필드 추가·라벨 변경) | (a) `codebase/frontend/src/content/docs/02-nodes/<cat>.mdx` 의 FieldTable<br>(b) `codebase/frontend/src/lib/i18n/dict/{ko,en}/<section>.ts` 의 해당 키<br>(c) `codebase/frontend/src/lib/i18n/backend-labels.ts` 의 label/errorCode | 동일 |
| 신규 UI 문자열 (TSX) | `codebase/frontend/src/lib/i18n/dict/{ko,en}/<section>.ts` **양쪽** — 한쪽만 추가 금지 (parity 가드 fail) | `pnpm --filter frontend test -- i18n` |
| 신규 위젯 chrome 문자열 (`codebase/channel-web-chat/src/**/*.tsx`) | `codebase/channel-web-chat/src/lib/i18n/catalog.ts` 의 `WIDGET_STRINGS` **{ko,en} 양쪽** — 위젯 로컬 catalog 키 경유(운영 콘솔 dict 아님, parity 가드 fail). SoT: `spec/CLE-WEBCHAT/CLE-WEBCHAT-WIDGET.md` 「위젯 고유 문구 다국어」 | `pnpm --filter channel-web-chat test -- i18n` |
| 통합 신규/제공자 변경 | `codebase/frontend/src/content/docs/06-integrations-and-config/<provider>.{mdx,en.mdx}` + dict 키 | `pnpm --filter frontend test -- i18n docs` |
| API 카탈로그 변경 (`codebase/api-catalogs/**` — 생성기 재실행 · 행 추가) | (a) `codebase/backend/src/nodes/integration/{cafe24,makeshop}/metadata/<resource>.ts` 의 operation 행<br>(b) `codebase/frontend/src/lib/i18n/dict/{ko,en}/{cafe24,makeshop}Catalog.ts` 의 라벨 키 — ko/en 양쪽<br>(c) 바뀐 파일의 NERV 사본(`CLE-C24-CATALOG` · `CLE-MKS-CATALOG` 와 그 하위 문서) 초안(`/nerv:spec edit <KEY>`). 같은 작업에서 고칠 범위와 파일 → 키 대응은 [`codebase/api-catalogs/README.md`](codebase/api-catalogs/README.md) | `pnpm --filter backend test -- integration/.*catalog` · `pnpm --filter frontend test -- catalog-sync` |
| 유저 가이드 신규 섹션 디렉토리 (`codebase/frontend/src/content/docs/<NN>-<name>/`) | `codebase/frontend/src/lib/docs/locale.ts` 의 `SECTION_LABELS_BY_LOCALE` **양쪽 로케일 등록** (KO/EN 모두) | `pnpm --filter frontend test -- locale` |
| 백엔드 API 추가·변경 | (a) controller·DTO 의 swagger jsdoc<br>(b) API 노출 변경이 사용자 안내에 영향 → 관련 user-guide 페이지 | swagger 단위 테스트 / 빌드 |
| **신규 BullMQ 큐 추가** (`@Processor` 신설 + `MONITORED_QUEUES` 등록) | (a) `codebase/backend/src/modules/system-status/system-status.constants.ts` 의 `MONITORED_QUEUES` 등록<br>(b) `codebase/backend/test/system-status.e2e-spec.ts` 의 `EXPECTED_QUEUE_NAMES`<br>(c) `spec/CLE-OBS/CLE-OBS-STATUS.md` 「모니터링 대상 큐」 표<br>(d) `spec/CLE-PLAT/CLE-PLAT-ARCH.md` 「핵심 사실」 큐 개수 + `spec/CLE-PLAT/CLE-PLAT-QUEUE.md` 「BullMQ 큐 목록」 | `make e2e-test` (system-status e2e) |
| 신규 warningCode 발행 (backend warningRules) | `codebase/frontend/src/lib/i18n/backend-labels.ts` 의 `WARNING_KO` 에 한국어 매핑 등록. 영문 SoT 원칙 — 백엔드는 영문 코드/메시지, frontend 가 매핑 | `pnpm --filter frontend test -- backend-labels` |
| 신규 errorCode 발행 (`codebase/backend/src/nodes/core/error-codes.ts` 의 `ErrorCode` enum 추가) | (a) `codebase/frontend/src/lib/i18n/backend-labels.ts` 의 `ERROR_KO` 에 한국어 문구 등록. 실행 화면은 노드 에러를 `translateNodeError` 로 보이고, 매핑이 없는 코드는 영문 message 를 그대로 보인다<br>(b) `codebase/frontend/src/lib/i18n/__tests__/backend-labels.test.ts` 의 P3-C-2 목록에 코드 추가 (목록에 있는 코드만 매핑 누락이 실패한다) | `pnpm --filter frontend test -- backend-labels` |
| **신규 cross-cutting enum 값 추가** (`WaitingInteractionType` / `ConversationTurnSource` / `PresentationType` 등) | (a) `spec/CLE-IX/CLE-IX-TYPES.md` 「처리 분기 매트릭스」에 행 추가<br>(b) 매트릭스가 가리키는 모든 코드 분기 위치를 동시 갱신 (TS `assertNever` 패턴 사용)<br>(c) AST 가드 (`interaction-type-exhaustiveness.test.ts`) 통과 | `pnpm --filter frontend test -- interaction-type-exhaustiveness` |
| **신규 backend zod `ui.label` / `hint` / `group` / `itemLabel` 값** | `codebase/frontend/src/lib/i18n/backend-labels.ts` 의 `LABEL_KO` / `HINT_KO` / `GROUP_KO` / `ITEM_LABEL_KO` / `OPTION_LABEL_KO` 중 적절한 매핑에 동일 PR 안에서 한국어 등록. SoT: `spec/CLE-UI/CLE-UI-I18N.md` 「규칙」 4(원본 Principle 3-B) | `pnpm --filter frontend test -- ui-label-parity` |
| **신규 handler output field** (`output.result.*` 의 신규 키) | (a) `spec/CLE-EXEC/CLE-EXEC-HYDRATION.md` 「출력 필드별 복원 매트릭스」에 행 추가<br>(b) 표가 가리키는 모든 frontend hydration 함수 (parseHistoryMessages / threadTurnsToConversationItems / applyExecutionSnapshot 등) 에 처리 추가<br>(c) backend handler 의 모든 종결 분기 (single-turn out / multi-turn user_ended / max_turns / condition / error) 에 동일 field 동시 echo | `pnpm --filter frontend test -- hydration-coverage` |
| 인증·권한·세션 흐름 변경 | `codebase/frontend/src/content/docs/07-workspace-and-team/` 의 관련 페이지 + e2e | `make e2e-test` |
| **AuthConfig type enum 변경** (`api_key` / `bearer_token` / `basic_auth` / `hmac`) | (a) `spec/CLE-TRIG/CLE-TRIG-DATA.md` 「AuthConfig」 + 「config JSONB 스키마」<br>(b) `spec/CLE-TRIG/CLE-TRIG-AUTHCFG.md` 「인증 방식별 입력 항목」<br>(c) `codebase/frontend/src/lib/i18n/dict/{ko,en}/authentication.ts` 의 type 라벨 + 폼 helper text<br>(d) `codebase/frontend/src/content/docs/06-integrations-and-config/` 의 인증 설정 안내 페이지<br>(e) DB migration (CHECK 제약) | `pnpm --filter frontend test -- i18n docs` |
| 표현식 언어 변경 | `codebase/frontend/src/content/docs/04-expression-language/{basics,variables-and-context,cheatsheet}.mdx` + `.en.mdx` | 수동 (registry 테스트로 frontmatter 검증) |
| 실행·디버깅 흐름 변경 | `codebase/frontend/src/content/docs/05-run-and-debug/` | 동일 |
| 환경 변수·기동 방법·런타임 변경 (제품 최종 상태) | `README.md` | 수동 |
| **spec 신규/대규모 변경** (`pull.py --task` 로 받은 미러 `spec/CLE-*`, `## 구현 위치` 가 가리키는 코드 경로의 이동 · 삭제) | (a) 구현이 있는 스펙은 `## 구현 위치` 에 구현 경로를 적는다<br>(b) 그 경로가 실재한다(글로브는 파일 하나 이상)<br>(c) 코드가 그 경로를 옮기거나 지우면 같은 PR 에서 NERV 초안을 고쳐 승인받고 `pull.py --task` 로 받는다<br>(d) 미구현 surface 는 후속 NERV Task 로 올린다(`nerv_task_create`). SoT: `spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md` 「규칙」 | `pnpm --filter frontend test -- spec-impl-locations` |
| **user-guide GUI 흐름 절 신규/변경** (`02-nodes/**.mdx`, `06-integrations-and-config/**.mdx` 의 GUI 안내 절) | `<ImplAnchor kind="ui-entry">` 동반 작성 — `file`/`symbol` 실존 의무. SoT: `spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md` | `pnpm --filter frontend test -- impl-anchor-existence integrations-coverage triggers-coverage` |
| spec 자체에 누락·오류가 있다고 판단됨 | NERV 스펙 초안(`/nerv:spec edit`)을 쓰거나 리뷰 발견(`area=spec`)으로 올린다. 승인은 사람이 한다(`CLAUDE.md` §Skill 체계) | — |

### 사후 보정 PR 패턴 금지 — 같은 turn 원칙

문서·번역 갱신은 코드 변경과 **같은 PR · 같은 turn · 같은 단계 commit** 안에서 끝낸다. 별 commit/PR 로 분리되는 `fix(i18n):` · `fix(docs):` · `docs(user-guide):` 패턴은 다음 이유로 금지:

- 코드 머지와 가이드 머지 사이에 *사용자 가시 동작은 바뀌었는데 가이드는 안 바뀐 기간* 이 생긴다
- 코드 PR 의 reviewer 가 사용자 가시 영향까지 보지 못한 채 머지된다
- 사후 보정 commit 이 NERV Task·spec 추적에서 단절된다
- git history 상 사용자 가시 변경의 정확한 commit 이 흩어진다

> developer workflow 의 **§4 DOCUMENTATION** 단계는 §5–7 (테스트 선작성·구현) **직전** 에 끝낸다. 단계 종료 후의 `fix(i18n):` · `fix(docs):` 별 commit 은 *그 시점 발견 누락의 신호* 이지 정상 워크플로가 아니다.

#### 자주 누락되는 항목 (git history 기반)

위 표 외에도 다음 항목은 사후 보정 commit 으로 반복해 잡힌 누락 패턴이다. 코드 변경 시 표 매핑과 함께 한 번 더 자가 검토:

- **i18n key parity** — dict 신규 키 `ko` / `en` 한쪽 누락. build-time 가드가 잡지만 *추가하는 같은 commit 안* 양쪽 동시 추가가 default. parity fail 로 빌드 깨고 별 commit 으로 메우는 패턴 금지
- **backend warning/error code → ko 매핑** — 백엔드가 새 warning/error 코드를 발행하면 `codebase/frontend/src/lib/i18n/backend-labels.ts` 의 `WARNING_KO` 매핑을 같은 commit 에. 누락 시 사용자에게 영문 그대로 노출
- **노드 schema 변경 vs 가이드 본문** — dict 키만 갱신하고 `02-nodes/<cat>.mdx` 의 FieldTable 미갱신. 가이드 본문이 spec 과 어긋남
- **cross-cutting enum 값 추가 vs N개 분기 위치** (PR #269 → #270 → #271 회귀 시리즈의 공통 원인) — 새 enum 값을 한 곳에 추가하고 N개 처리 분기 (`use-execution-events` / `apply-execution-snapshot` / drawer / page.tsx / SchemaForm 의 isXxx flag) 중 일부를 빠뜨림. `assertNever` exhaustive switch + `interaction-type-exhaustiveness.test.ts` AST 가드가 동시 동작해야 차단됨. SoT: `spec/CLE-IX/CLE-IX-TYPES.md`
- **새 backend ui.label/hint/group 영문 노출** — backend 의 `ui.*` 값을 추가하고 frontend `backend-labels.ts` 매핑을 빠뜨림. ui-label-parity.test.ts 가드가 차단. SoT: `spec/CLE-UI/CLE-UI-I18N.md` 「규칙」 4(원본 Principle 3-B)
- **handler output 신규 field 가 실행 내역 surface 에서 안 보임** — backend 가 thread snapshot 에만 push 하고 `output.result.*` echo 를 빠뜨려 NodeExecution.outputData 만 읽는 실행 내역 페이지에서 누락. hydration-coverage.test.ts 가드. SoT: `spec/CLE-EXEC/CLE-EXEC-HYDRATION.md`
- **새 노드 추가** — `.mdx` (KO) 만 갱신 + `.en.mdx` 누락. EN 로케일이 KO 폴백으로 노출되어 사용자 신뢰 저하
- **새 섹션 디렉토리** — `<NN>-<name>/` 만 만들고 `codebase/frontend/src/lib/docs/locale.ts` 의 `SECTION_LABELS_BY_LOCALE` 양쪽 로케일 등록 누락
- **TSX 안 한국어 직접 작성** — ratchet 가드가 baseline 초과 차단하지만, *작성하는 그 순간에* dict 키 추출이 default. ratchet 가 잡은 뒤 별 commit 으로 빼는 패턴 금지
- **인증·권한·세션 흐름 변경 vs 워크스페이스 가이드 (`07-workspace-and-team/`) 미갱신** — 흐름 변경 + 가이드 갱신 + e2e 가 한 묶음
- **API 추가 vs swagger jsdoc 누락** — controller·DTO 의 swagger jsdoc 동반 필수. 빌드 단위 테스트가 일부만 잡음
- **스펙 `## 구현 위치` 누락 · stale** — backend 경로만 적고 frontend 경로를 빠뜨린다. 텔레그램 chat-channel UI 영구 누락 사례(2026-05-23 발견)의 재현 패턴이다. `spec-impl-locations.test.ts` 는 적힌 경로가 실재하는지만 본다. 빠진 경로는 잡지 못하니 구현 PR 에서 그 스펙의 NERV 초안으로 함께 적는다. SoT: `spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md`
- **부분 구현의 나머지 surface 미등록** — 미구현 surface 가 어떤 작업에도 책임지지 않은 채 영구 누락. 본 PR 머지 전 후속 NERV Task 를 만든다(`nerv_task_create`, developer/SKILL.md §4 partial-implementation 분리). 옛 `pending_plans:` 와 그 실존 가드는 NERV 정본 전환 단계 3 에서 `plan/` 과 함께 지웠다

#### DOCUMENTATION 단계 종료 사전 체크리스트

developer workflow §4 종료 직전, 5단계로 진행하기 전 자가 점검:

- [ ] 변경 set 의 각 파일에 대해 위 표의 "변경 유형" 매칭이 모두 식별됐는가? 회색 지대는 보수적으로 "갱신 필요" 로 분류
- [ ] 표가 가리키는 모든 위치를 **동일 turn 안에** 갱신했는가? 한 위치라도 별 turn 으로 미루지 않았는가
- [ ] 표의 "검증 명령" 을 실제로 실행했는가? (i18n parity / locale / backend-labels / docs registry)
- [ ] 사용자 가시면 (UI 라벨·에러 메시지·노드 카드·가이드 본문) 이 코드 변경의 의미를 정확히 반영하는가? 단순 동기화가 아닌 *의미 갱신*
- [ ] 본 turn 안에서 spec 자체에 변경이 필요한 것을 발견했으면 NERV 스펙 초안(`/nerv:spec edit`)을 쓰거나 리뷰 발견(`area=spec`)으로 올린다. 승인은 사람이 한다(CLAUDE.md §Skill 체계). 저장소 `spec/` 미러는 손으로 고치지 않는다
- [ ] **partial-implementation 분리** — 본 PR 이 구현하는 spec 섹션의 *나머지 surface* 가 있다면 (Phase 분리, 후속 UI, 미구현 enum 값) 후속 NERV Task 를 만들었는가(`nerv_task_create`)? 스펙 본문의 구현 상태 표시를 바꿔야 하면 NERV 초안으로 고쳤는가? (절차: developer SKILL §4 「partial-implementation 분리」. 구현 경로는 같은 초안의 `## 구현 위치` 에 적는다. `spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md` 「규칙」)

> 한 항목이라도 미충족이면 §5 (테스트 선작성) 로 진행하지 말고 §4 안에서 마무리. `fix(i18n):` · `fix(docs):` commit 빈도가 워크플로 건강 지표 — 본 PR/turn 안에서 0건이 default.

### 유저 가이드 파일 컨벤션

#### SoT 문서 인덱스 (user-guide-writer 가 매 호출 적재)

`codebase/frontend/src/content/docs/**/*.{mdx,en.mdx}` 의 신규 작성·기존 갱신은 [`user-guide-writer`](.claude/agents/user-guide-writer.md) sub-agent 가 담당한다. 본 sub-agent 의 **첫 행동** 은 아래 5문서를 Read 하여 컨벤션을 컨텍스트에 적재하는 것이다. 컨벤션을 agent 정의에 inline 하지 않는 이유: 살아있는 문서로 자주 갱신되므로 agent 정의에 박으면 stale 된다.

| 문서 | 역할 |
|---|---|
| `PROJECT.md` (본 절) | SoT 문서 인덱스 + 자주 누락 패턴 + 동반 갱신 매트릭스 (§변경 유형 → 갱신 위치 매핑) |
| [`spec/CLE-UI/CLE-UI-GUIDE.md`](spec/CLE-UI/CLE-UI-GUIDE.md) | IA · 라우트 · 프론트매터 스키마 · 섹션 순서 · 딥링크 규약 · 공용 MDX 컴포넌트 · 품질 체크 |
| [`spec/CLE-UI/CLE-UI-I18N.md`](spec/CLE-UI/CLE-UI-I18N.md) | i18n 7 Principle (TSX 하드코딩 금지·ko/en parity·backend-labels 매핑·노드 MDX 의무·sibling 규약·글로서리·page stale) |
| [`codebase/frontend/src/content/docs/_i18n-conventions.md`](codebase/frontend/src/content/docs/_i18n-conventions.md) | 파일 구조 · 프론트매터 필드 · 내부 docs 링크 규약 · 섹션 레이블 번역 |
| [`codebase/frontend/src/content/docs/_glossary.md`](codebase/frontend/src/content/docs/_glossary.md) | 해요체 · 용어 표기 · 문장 스타일 · 금지어·지양어 |
| [`spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md`](spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md) | 스펙 `## 구현 위치` 와 build-time 가드 SoT |
| [`spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md`](spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md) | `<ImplAnchor>` MDX 컴포넌트 + 3개 reverse-coverage 가드 (`impl-anchor-existence` / `integrations-coverage` / `triggers-coverage`) SoT. `user-guide-writer` 가 GUI 흐름 절 작성 시 동반 의무 |

#### 파일 구조 요약

- 한국어 canonical: `<slug>.mdx` — frontmatter 는 여기에만
- 영어 번역: `<slug>.en.mdx` — frontmatter 없이 본문만. 없으면 EN 로케일은 KO + 안내 배너로 폴백 (의도된 동작)

#### 자주 누락되는 작성 패턴 (사후 보정 PR 회수 이력 기반)

`fix(docs):` · `docs(user-guide):` 패턴으로 사후 보정됐던 사례를 작성 시점에 차단:

- **in-app 라우트 코드스팬 미링크화** — `/profile/security`·`/integrations`·`/llm-configs`·`/knowledge-bases`·`/login` 같은 클릭 가능한 인앱 라우트가 백틱 코드스팬으로만 노출. `[서술형 텍스트](/<route>)` 로 작성. (PR #262 회수 패턴)
- **의도된 코드스팬과 라우트 링크 구분 누락** — 다음은 코드스팬으로 유지: 봇 명령(`/start`·`/cancel`·`/help`·`/newbot`), 외부 API endpoint(`/v1/chat/completions`·`/oauth/authorize`), HTTP 노드 상대경로 예시(`/users/123`), placeholder 포함 경로(`/integrations/new?service=...`)
- **외부 URL 의 bare 노출** — `https://...` 가 백틱·markdown link·autolink 어느 형태도 없이 plain text 로 노출. 반드시 `[서비스명](https://...)` 으로 wrap. 예시 URL(`https://example.com`·`https://api.example.com/...`) 은 코드스팬으로
- **Callout off-spec type** — `<Callout type="...">` 의 `type` 은 `note|tip|warn` 세 값만. `info` 같은 spec 밖 값은 런타임 fallback 발동 (commit `5d981a23` 회수 패턴). spec: `spec/CLE-UI/CLE-UI-GUIDE.md` 「공용 MDX 컴포넌트」
- **KO/EN sibling 한쪽만 갱신** — `.mdx` 갱신 시 `.en.mdx` 동시 갱신 default. 한쪽 누락은 사후 보정 패턴. (단 `.en.mdx` 신규 생성 누락은 위반 아님 — `spec/CLE-UI/CLE-UI-I18N-GUARD.md` 「영어 형제 파일 누락을 위반으로 보지 않는 이유」)
- **frontmatter `spec:` 키 / `code:` 경로 stale** — `registry.test.ts` 가 hard fail 가드. `spec:` 은 NERV 스펙 키 목록이라 미러 `spec/<영역 키>/<KEY>.md` 로, `code:` 는 Glob 으로 작성 시점에 실존을 확인한다. 영어 형제 파일(`<slug>.en.mdx`)에는 프론트매터를 두지 않는다. 미러에 넣지 않는 카탈로그 영역(`CLE-C24` · `CLE-MKS`) 키는 미러 파일이 없어서 `spec-keys.ts` 의 `UNMIRRORED_GUIDE_KEYS` 에 이름을 더해야 통과한다
- **내부 `/docs/<section>/<slug>` 링크 slug 미실존** — 다른 `.mdx` 의 path 와 매치 필요. 로케일 프리픽스 없이 작성 (`mdx-components.tsx` 의 DocsLink 가 주입)
- **내부 SoT(`spec/`·`plan/`·내부 식별자·매핑 테이블) 본문 노출** — 사용자가 열람할 수 없는 `spec/<area>/...`·`/spec/...` 경로, `plan/in-progress/`·`plan/complete/` 경로, "별 plan `<name>`"·"separate plan" 표현, `CCH-XX-NN`·`R-XX-N` 같은 내부 anchor id, NERV 스펙 키(`CLE-...`)·요구사항 ID(`REQ-...-NNN`), `ERROR_KO`·`WARNING_KO`·`LABEL_KO`·`HINT_KO`·`GROUP_KO`·`ITEM_LABEL_KO`·`OPTION_LABEL_KO` 같은 i18n 매핑 테이블 이름, `backend-labels.ts` 같은 내부 파일명을 본문에 적지 않는다. frontmatter 의 `spec:`/`code:` 필드는 빌드 검증용 metadata 라 렌더링되지 않으므로 별개 — 본문에는 같은 사실을 사용자 가시 표현으로 다시 적는다. (PR #332 회수 패턴, 가드: `no-internal-refs.test.ts`)
- **향후 진행 예정 사항 언급** — "v2 (후속)"·"v2 (planned)"·"향후 ~ 예정"·"별 plan 진입 후" 같은 로드맵성 문구를 사용자 가이드에 적지 않는다. 사용자 가이드는 **현재 동작하는 상태** 만 서술한다. 변경이 합쳐지면 그 시점에 같은 PR 에서 가이드 본문을 갱신한다. (PR #332 회수 패턴, 자동 검출 어려움 — `user-guide-writer` agent 가 작성 시점에 차단)

#### user-guide-writer 자가 검증 체크리스트 (배포 전)

`spec/CLE-UI/CLE-UI-GUIDE.md` 「빌드와 품질 점검」 의 6항목 + 본 절의 자주 누락 패턴을 합한 8항목 자가 점검:

- [ ] 프론트매터의 `spec:` 키(미러 파일)와 `code:` 경로(Glob)가 실제로 존재하는가
- [ ] `_glossary.md §5` 금지어가 본문에 등장하지 않는가
- [ ] 내부 `/docs/<section>/<slug>` 링크의 slug 가 실존하는가
- [ ] in-app 라우트가 코드스팬 대신 링크로 작성됐는가 (의도된 코드스팬 예외 처리됨)
- [ ] 3층 구조(도입 → 상세 → 팁/참고) 가 갖춰졌는가
- [ ] 해요체로 통일됐는가 (`~합니다` / `~한다` 어미가 본문에 없는가)
- [ ] KO/EN 변경 set 의 파일 쌍 대응이 맞는가
- [ ] Callout `type` ∈ `{note, tip, warn}` 인가
- [ ] **GUI 흐름 절 (예: "1. 좌측 메뉴 → Triggers 클릭")** 에 `<ImplAnchor kind="ui-entry">` 가 동반 작성됐는가? `file`/`symbol` 이 코드에 실존하는가? (SoT: [`spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md`](spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md). 가드: `impl-anchor-existence.test.ts` / `integrations-coverage.test.ts` / `triggers-coverage.test.ts`)
- [ ] 본문에 내부 SoT (`spec/`·`plan/in-progress|complete/` 경로, `CCH-XX-NN`·`R-XX-N`·`CLE-...`·`REQ-...` 같은 내부 식별자, `ERROR_KO`·`backend-labels.ts` 같은 매핑 테이블·파일 이름) 가 노출되지 않는가? (가드: `no-internal-refs.test.ts`)
- [ ] "v2 (후속)"·"향후 ~ 예정"·"별 plan ..." 같은 향후 진행 예정 표현이 본문에 없는가? 현재 동작 상태 서술로 통일됐는가?

### i18n dict 파일 컨벤션

- 22 개 top-level 섹션은 각각 `dict/ko/<section>.ts` · `dict/en/<section>.ts` 한 쌍 (예: `dict/ko/editor.ts`, `dict/en/editor.ts`). 단일 거대 파일이 아닌 섹션 단위 split 으로 병렬 PR 충돌을 최소화한다
- 신규 키 추가 시 ko/en 양쪽의 같은 섹션 파일만 손댄다. 다른 섹션 파일과는 무관
- `dict/ko/index.ts` 와 `dict/en/index.ts` 는 22 섹션 composite export — 신규 섹션 추가가 아닌 한 일반적으로 손대지 않음
- 외부 import 경로는 `from ".../dict/ko"`, `from ".../dict/en"` 그대로 (Node module 해석이 index.ts 로 자동 매핑)

### 자동 가드 (build-time 차단)

위 표의 검증 명령은 가능한 한 결정적 단위 테스트로 받아둔다:

- `codebase/frontend/src/lib/i18n/__tests__/i18n.test.ts` — `ko` ↔ `en` 사전 leaf key parity 강제. 한쪽 누락 fail
- `codebase/frontend/src/lib/i18n/__tests__/backend-labels.test.ts` — backend 발행 warning/error code 가 `WARNING_KO` / `ERROR_KO` 에 매핑됐는지 검증 (영문 SoT 가드)
- `codebase/frontend/src/lib/i18n/__tests__/hardcoded-korean-ratchet.test.ts` — TSX 안 하드코딩 한국어 카운트가 baseline 이상으로 증가하지 않도록 ratchet
- `codebase/frontend/src/lib/docs/__tests__/locale.test.ts` — 모든 (숨김 아닌) 섹션이 `SECTION_LABELS_BY_LOCALE` 양쪽 로케일 등록 검증
- `codebase/frontend/src/lib/docs/__tests__/nodes-coverage.test.ts` — backend 의 모든 노드가 `02-nodes/<cat>.mdx` 본문 안에 카드/항목으로 등장하는지 검증
- `codebase/frontend/src/lib/docs/__tests__/registry.test.ts` — MDX frontmatter 의 `spec:` 키(NERV 미러 파일, 도우미 `spec-keys.ts`)·`code:` 경로 실존과 영어 형제 파일 프론트매터 부재 검증
- `codebase/frontend/src/lib/docs/__tests__/spec-impl-locations.test.ts` — 미러 문서의 `## 구현 위치` 절이 적은 저장소 경로(`codebase/` · `.claude/` · `.github/` · `scripts/` 로 시작하는 코드 스팬)가 실재하는지 검증. 글로브는 파일 하나 이상에 맞아야 하고 중괄호는 펼친 갈래가 모두 있어야 한다. 대괄호는 Next.js 동적 세그먼트라 글자 그대로 읽는다. 끝 세그먼트 `V<n>` 은 마이그레이션 파일 `V<n>__*` 로 읽는다. SoT: `spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md` 「빌드 가드 — 구현 위치 근거」
- `codebase/frontend/src/lib/docs/__tests__/impl-anchor-existence.test.ts` — 모든 `<ImplAnchor>` 의 `file` 실존 + `symbol` grep ≥1 매치. SoT: `spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md` 「빌드 가드」
- `codebase/frontend/src/lib/docs/__tests__/guide-identifier-existence.test.ts` — 유저 가이드가 이름 붙인 UPPER_SNAKE **식별자**(에러 코드 + 환경변수)가 실재하는지 검증. 기준집합 = backend·packages 소스 토큰 **∪ env 선언처**(`.env.example`·compose). 3축: `<FieldTable>` 의 `name` · `code:` 값 · **백틱 전수**. 베이스라인 0. **외부 어휘 허용목록**(`GUIDE_EXTERNAL_VOCABULARY`)이 있고 테스트가 4가지를 강제한다 — 외부 시스템 이름 의무 · 상한 · 여전히 인용될 것 · 기준집합에 없을 것. **발행 축**(2026-09-13 추가): *"소스에 **메시지 접두로만** 등장하고 `CLE-API-ERRCODES` 「카탈로그」 절(미러 `spec/CLE-API/CLE-API-ERRCODES.md`)에도 없는"* 인용은 `GUIDE_NON_EMITTED_VOCABULARY` 에 **사유와 함께 등록**해야 통과한다 — 카탈로그는 요구 조건이 아니라 **탈출구**다(요구 조건으로 쓰면 카탈로그 미등재 통합 코드에 거짓 RED 가 난다. 2026-09-13 옛 트리 기준 25종, 등재는 NERV Task `CLE-T-DM3AXQ`). **잔여 한계**: 여전히 *존재* 검사에 가깝다 — 소비자·분류기 목록이 토큰을 따옴표로 인용하면 접두-전용 판정이 풀려 통과한다(`spec/CLE-API/CLE-API-ERRCODES.md` 「워크플로우 실행: 엔진 수준」 이 그 구분을 명시). 아무도 읽지 않는 env 변수도 통과한다. SoT: `spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md` 「빌드 가드」 의 「가이드 → 코드 대조 가드」 표(소유 결정은 같은 문서 R-6). 카탈로그는 `spec/CLE-API/CLE-API-ERRCODES.md` 「카탈로그」 와 하위 문서를 탈출구로만 읽는다
- `codebase/frontend/src/lib/docs/__tests__/guide-sanitized-message-parity.test.ts` — `models{,.en}.mdx` 의 연결 테스트 실패 문장표가 `sanitize-error.util.ts` 의 반환 리터럴 8갈래와 **양방향**(표→SoT · SoT→표) 일치하는지 검증. 부분집합만 보면 행 삭제가 조용히 통과하므로 누락 방향을 함께 본다. SoT: `spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md` 「빌드 가드」
- `codebase/frontend/src/lib/docs/__tests__/guide-error-code-parity.test.ts` — `run-results{,.en}.mdx` 「노드 종류 \| 코드」 표가 카탈로그 미러 `spec/CLE-API/CLE-API-ERRCODES-EXEC.md` 「6.6」 절의 노드 종류별 코드와 **양방향** 일치하는지, 통합 가이드가 옮긴 `MAKESHOP_UNRESOLVED_PATH_PARAM` 메시지가 `makeshop.handler.ts` 템플릿과 같은지 검증. 절 제목(`## 6.6 `)으로 표를 찾으므로 그 제목을 바꾸면 가드 상수도 고친다. SoT: `spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md` 「빌드 가드」
- `codebase/frontend/src/lib/docs/__tests__/integrations-coverage.test.ts` — `06-integrations-and-config/<provider>.mdx` 의 GUI 흐름 절에 `<ImplAnchor kind="ui-entry">` ≥1 의무
- `codebase/frontend/src/lib/docs/__tests__/triggers-coverage.test.ts` — `02-nodes/triggers.mdx` 의 provider 별 절에 `<ImplAnchor kind="ui-entry">` ≥1 의무
- `codebase/frontend/src/lib/docs/__tests__/no-internal-refs.test.ts` — 사용자 가이드 MDX 본문(frontmatter / HTML·MDX 주석 / `<ImplAnchor>` 제거 후)에 내부 SoT (`spec/`·`plan/in-progress|complete/`·`별 plan`/`separate plan`·`CCH-XX-NN`·`R-XX-N`·`CLE-...`·`REQ-...-NNN`·`ERROR_KO` 등 i18n 매핑 테이블·`backend-labels.ts`) 가 노출되지 않는지 검증. SoT invariant: 본 절 §자주 누락되는 작성 패턴 + [`spec/CLE-UI/CLE-UI-I18N.md`](spec/CLE-UI/CLE-UI-I18N.md) 「규칙」 8(원본 Principle 6-B)
- `codebase/frontend/src/lib/docs/__tests__/spec-link-integrity.test.ts` — in-repo 링크/heading 앵커 실존 검증 (slug = `rehype-slug`=`mdast`+`github-slugger`). 스코프 2가지 — **(2)** codebase `.ts`/`.tsx` 주석의 키 링크 `[글](CLE-KEY#앵커)`(키 · 앵커를 미러 파일로 확인, `spec/**.md` 경로 링크는 위반), **(3)** 거버넌스 문서(루트 `*.md` 비재귀 + `.claude/**.md`, `worktrees`/`node_modules` 제외, 2026-08-27 추가). 범위 1(옛 트리 `spec/**.md` 본문)은 옛 트리와 함께 걷었고 범위 번호는 그대로 쓴다. SoT: `spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md` 「빌드 가드 — 스펙 문서 저장소 무결성」
- `codebase/frontend/src/lib/docs/__tests__/legacy-path-ratchet.test.ts` — `codebase/**` 텍스트 파일(확장자 목록 · `Dockerfile`)이 옛 스펙 트리(`spec/<번호>-<영역>/`, `spec/conventions/`, `spec/data-flow/`, 루트 `spec/<번호>-<이름>.md`. 확장자 없는 인용 포함, NERV 미러 제외)와 지운 `plan/` 경로를 적은 줄 수를 파일별 기준값(`legacy-path-ratchet.baseline.json`)과 견준다. 늘어도 줄어도 실패한다. 줄였으면 `LEGACY_PATH_RATCHET_UPDATE=1` 로 기준값을 다시 쓴다(늘어난 파일이 있으면 쓰지 않는다. 파일을 옮겨 언급이 넘어간 경우만 `=grow`. CI 에서는 갱신을 거부한다). 늘어난 언급은 NERV 키와 절 제목으로 바꾼다(옛 § 번호는 옮기지 않는다). 공용 순회 `codebase-mentions.ts`. 결정 D12 · NERV Task `CLE-T-M7K35H`
- `codebase/frontend/src/lib/docs/__tests__/spec-key-mentions.test.ts` — `codebase/**` 가 링크 없이 적은 스펙 키(`CLE-…`, Task 키 `CLE-T-…` 제외)가 미러에 있는지 검증. 미러하지 않는 카탈로그 영역(`CLE-C24` · `CLE-MKS`) 키는 확인하지 않고, 다른 docs 가드 대조군의 가짜 키는 파일별 허용 목록에 둔다. 키 링크는 위 `spec-link-integrity` 범위 2 가 본다
- `codebase/frontend/src/lib/docs/__tests__/review-citation-form.test.ts` — `codebase/**` 에 줄인 NERV 발견 ID(`finding` 바로 뒤 소문자 16진 8자)와 로컬 리뷰 산출물 경로(`.review/` 아래 code · consistency · merge · spec-coverage)가 0 인지 검증. 리뷰 인용 규약(`spec/CLE-ENG/CLE-ENG-REVIEWCITE.md`) 규칙 9 · 10. 금지 형태를 일부러 담은 다른 가드의 대조군은 파일별 허용 목록에 둔다. 응답 DTO JSDoc 의 인용(발견 인용 포함)은 백엔드 `dto-jsdoc-citation.spec.ts` 가 본다
- `codebase/backend/src/repo-guards/__tests__/openapi-internal-ref.spec.ts` — 공개 OpenAPI 로 나가는 `*.dto.ts` · `*.controller.ts` 의 `/** */` 블록 전부와 데코레이터 `description` · `summary` 문자열에 저장소 내부 참조(`spec/` 경로 · 번호로 시작하는 옛 스펙 파일 이름 · `CLE-...` · `REQ-...-NNN` · `WH-SC-01` 같은 옛 요구사항 ID · `plan/in-progress|complete/`)가 없는지 검증. 베이스라인 0. 근거는 바로 위 `//` 주석에 키 링크로 적는다. SoT: [`spec/CLE-API/CLE-API-SWAGGER.md`](spec/CLE-API/CLE-API-SWAGGER.md) 「규칙」 17
- `codebase/frontend/src/lib/__tests__/public-surface-internal-refs.test.ts` — 사용자가 내려받는 SVG(`public/**` · `src/app/*.svg`)와 외부 통합용 SDK(`@workflow/sdk` · `@workflow/web-chat`)의 README · `package.json` 에 위와 같은 내부 참조가 없는지 검증
- `codebase/frontend/src/__tests__/e2e-no-sub-global-timeout.test.ts` — `e2e/**` 스펙의 bare-numeric `timeout: N`(N < `playwright.config.ts` 의 `expect.timeout`) sub-global override 차단(전역값은 config 파싱=SoT 동기). 위 doc-sync 계열과 달리 invariant 홈은 §Frontend e2e 패턴 절의 timeout 항목

이들은 코드 리뷰가 검출하지 못한 누락도 빌드 단계에서 차단한다 (마이그레이션 V번호 가드와 동일 패턴). 위반의 invariant 자체는 [`spec/CLE-UI/CLE-UI-I18N.md`](spec/CLE-UI/CLE-UI-I18N.md) · [`spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md`](spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md) · [`spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md`](spec/CLE-ENG/CLE-ENG-GUIDEEVIDENCE.md) 에 정식 등록되어 있어 `convention-compliance-checker` 가 sub-agent 단에서도 점검한다.

> **매트릭스 참조 무결성 가드**: 위 표·목록이 이름으로 참조하는 `*.test.ts` 가드와 `spec/...md` 문서가 rename·삭제로 stale 되지 않았는지 [`.claude/tests/test_doc_sync_matrix.py`](.claude/tests/test_doc_sync_matrix.py) 가 검증한다 (harness-checks CI, PROJECT.md 변경 시 실행). dangling 참조 시 빌드 fail. 미러 경로(`spec/<영역 키>/<KEY>.md`)는 웹에서 문서의 부모를 옮기면 다음 pull 때 바뀐다. 그런데 harness-checks 의 `changes.pathspecs` 에 `spec/**` 는 없다(제품 경로 변경이 이 스위트를 돌리지 않게 하려는 설계이고 `test_harness_checks_paths_coverage.py` 규칙 3 이 고정한다). 그래서 pull 로 미러 파일만 바뀐 PR 에서는 이 가드가 돌지 않고 PROJECT.md · `.claude/**` 를 바꾸는 다음 PR 에서 실패한다. pull 로 미러 파일이 옮겨지면 같은 PR 에서 `python3 -m pytest .claude/tests/test_doc_sync_matrix.py -q` 를 직접 돌려 경로를 고친다. 검사하는 것은 파일 존재뿐이고 경로 뒤의 「제목」 은 검사하지 않는다. `doc-sync-matrix.json` 의 `convention_ref` 는 미러 경로만 받는다(미러 밖 `spec/` 경로를 가리키면 fail).

## e2e 테스트 작성 가이드

e2e 는 **인프라 의존성과 multi-actor 흐름** 을 보장하는 회귀 안전망이다. unit · integration 으로 이미 보호되는 단일 핸들러 로직은 침범하지 않는다.

### 언제 e2e 를 작성하는가

- 멀티 액터 · 동시성 · 트랜잭션 일관성 (race condition, 트랜잭션 격리)
- 권한 경계 (RBAC, workspace 격리, 토큰 만료)
- 실 인프라 의존 (Postgres, Redis, MinIO, Flyway 마이그레이션, BullMQ)
- 다단계 흐름 (가입 → 인증 → 로그인 → … 등 cross-endpoint 시나리오)
- 외부 인입 (webhook 수신, OAuth callback)

### 파일 위치·명명

- backend: `codebase/backend/test/<scope>.e2e-spec.ts` — `codebase/backend/test/jest-e2e.json` 의 `.e2e-spec.ts$` regex 가 자동 discovery
- frontend: `codebase/frontend/e2e/<area>/<name>.spec.ts` — `codebase/frontend/playwright.config.ts` 의 testMatch `**/*.spec.ts` 가 자동 discovery
- 신규 헬퍼: `codebase/backend/test/helpers/<name>.ts`
  - **예외 — self-spec(`*.spec.ts`)을 동반하는 헬퍼는 `codebase/backend/src/shared/testing/<name>.ts`.**
    `test/helpers/` 에 두면 그 self-spec 이 **어느 러너에도 안 걸린다** — unit jest 는 `rootDir: 'src'` 라 `test/` 를 스캔하지 않고,
    `test/jest-e2e.json` 은 `testRegex: '.e2e-spec.ts$'` 라 평범한 `*.spec.ts` 를 안 잡는다. 즉 **존재하지만 영구히 돌지 않는다.**
    그 자리는 `tsconfig.build.json` 이 exclude 하므로 `dist/` 로도 나가지 않는다 (`production-build-devdep` 가드가 디렉터리 세그먼트로 고정).

### Backend e2e 패턴 (supertest)

- DB 직접 접근: `helpers/db.ts` 의 `createDbClient()` / `uniqueEmail(prefix)` / `uniqueName(prefix)` 사용. 매 spec 의 `beforeAll` 에서 connect, `afterAll` 에서 `db.end()`
- 인증 setup: `helpers/auth.ts` 의 `registerAndLogin` · `createTeamWorkspace` · `inviteAndAccept` · `extractRefreshCookie` 사용으로 boilerplate 4–5 줄로 축소
- **동시성 · race condition**: `helpers/concurrency.ts` 의 `raceUnderHeldLock(locker, lock, fires)` 를 쓴다 — **손으로 쓰지 말 것**.
  겹침을 우연에 맡기지 않고 **테스트가 락을 쥐어** 만든 뒤, **공허성 가드**(겹침을 실제로 만들었는가)까지 헬퍼가 건다.
  그 가드가 없으면 두 요청이 우연히 순차 처리돼도 테스트가 통과해 **고치기 전 코드까지 초록으로 만든다** — 조용히 거짓 초록이 되는 부분이라 복제하면 위험하다.
  락 전용 커넥션(`locker`)은 검증용 `db` 와 **달라야** 한다(같은 커넥션이면 락을 쥔 채 자기를 기다린다).
  선례 9파일: `*-delete-concurrency.e2e-spec.ts` · `member-remove-concurrency.e2e-spec.ts`.
  삭제 경합이 아니라 **갱신 경합**(요청 하나 + 락 안 UPDATE)은 구조가 달라 이 헬퍼를 쓰지 않는다 — `integration-rotate-concurrency.e2e-spec.ts` 참고
- 워크스페이스 컨텍스트: 자기 워크스페이스 외 자원을 만질 땐 항상 `X-Workspace-Id` 헤더로 명시
- **응답 shape 규칙** (`TransformInterceptor` 동작):
  - 일반 객체 반환 → `body.data.<field>` (예: `body.data.executionId`)
  - `PaginatedResponseDto` (이미 `data` 키 보유) → passthrough, `body.data` 가 곧 배열
  - 에러 → `body.error.code`
- Cookie 추출: `extractRefreshCookie(res.headers['set-cookie'])`. 쿠키 이름은 `refreshToken` (snake_case 아님)

### Frontend e2e 패턴 (playwright, mock-based)

- backend 와 분리 — `page.route('**/api/...', ...)` 로 mock. 실 backend 호출은 backend e2e 가 책임
- `(main)` 레이아웃 진입 페이지는 AuthProvider 가 `/api/auth/refresh` + `/api/users/me` 를 호출하므로 함께 mock 해야 인증 통과
- 한국어/영어 i18n 둘 다 매칭: `getByText(/한글|English/i)`
- 날짜 표기: `codebase/frontend/AGENTS.md` 의 `formatDate` / `timeAgo` 컨벤션 위반 금지
- **timeout**: positive wait(`toBeVisible`·`waitForURL` 등)에 전역 기본(`playwright.config.ts` 의 `expect.timeout`, 현재 10s) **미만의 하드코딩 timeout 을 지정하지 않는다** — 개별 `{ timeout: N }` 이 전역보다 항상 우선하므로 sub-global 은 전역 상향의 slack 을 차단해 부하 시 flake 를 유발한다(PR #872). 명시 timeout 을 빼 전역에 위임하고, 더 필요하면 전역 초과값·명명 상수(`PAGE_READY_TIMEOUT` 등)를 쓴다. 가드: `src/__tests__/e2e-no-sub-global-timeout.test.ts`(unit, CI 차단)

### 알려진 우회 (백엔드 quirk)

- **초대 가입 사용자의 JWT 가 모든 요청에서 401**: `JwtStrategy.validate()` 가 personal workspace 존재를 강제. 초대 가입 흐름은 personal workspace 미생성 → `helpers/auth.ts` 의 `inviteAndAccept` 가 DB INSERT 로 personal workspace 를 fast-track 생성해 우회
- **invite 엔드포인트 throttle (60s 당 10건)**: 누적 invite 가 한도를 넘으면 429. 헬퍼가 3·8·20s backoff 로 3회 재시도. 그래도 부족한 케이스(suite 마지막 차례)는 DB INSERT 로 멤버십 직접 추가 (`workflow-assistant.e2e-spec.ts E` 참고)

### 금지·주의

- LLM 호출 흐름 (workflow-assistant SSE, KB embedding pipeline) — e2e 대상 아님. unit 위임
- `app.e2e-spec.ts` 무한 누적 금지 — 신규 시나리오는 영역별 파일로 분할
- `jest-e2e.json` 의 `maxWorkers: 1` 유지 — 병렬 suite 가 throttler · DB 격리에 지장
- e2e 에서 DB row 를 강제로 만들 때는 항상 unique 식별자 사용. 정리(truncation)는 ephemeral schema 가 자동 처리

## 보조 스크립트 (검증·운영)

### 문서 링크 검증

**CI 가 강제한다** — `spec-link-checks` 워크플로가 `src/lib/docs/__tests__/` 의 **docs 가드 전체**를
돌린다(2026-09-24 부터 — 그 전엔 `spec-link-integrity` 하나만 돌았다). `spec/**`·거버넌스
문서·`codebase/**` 어느 쪽을 바꿔도 트리거되므로, `frontend-checks` 가 안 도는 **spec·문서만 바꾼
PR** 에서도 `spec-impl-locations`·`spec-link-integrity` 같은 가드가 돈다. 수동 확인이 필요하면
같은 명령을 직접 실행한다.

```bash
pnpm --filter frontend test src/lib/docs/__tests__/
```

이 절의 나머지(스코프 2가지)는 그중 `spec-link-integrity` 가드의 검사 범위다.

검사 스코프 2가지 (SoT: [`spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md`](spec/CLE-ENG/CLE-ENG-SPECEVIDENCE.md) 「빌드 가드 — 스펙 문서 저장소 무결성」).
번호는 범위 1(옛 트리 `spec/**.md` 본문)을 걷기 전의 번호를 그대로 쓴다. 미러 본문의 링크는 `pull.py` 가 고쳐 쓰고
`.claude/tools/nerv-mirror/pull.py --check` 가 본다.

2. `codebase/{backend,frontend,channel-web-chat}/src` · `codebase/backend/test` · `codebase/frontend/e2e` ·
   `codebase/packages` 의 `.ts`/`.tsx` 주석.
   스펙은 키 링크 `[글](CLE-KEY#앵커)` 로 가리킨다(예: `// 근거: [채팅 채널 「실행 실패 안내」](CLE-CHAT-CORE#실행-실패-안내)`).
   키는 미러 파일(`spec/<영역 키>/<KEY>.md`)이 있어야 하고(`KEY`), 앵커는 그 파일의 제목을
   github-slugger 로 만든 값이어야 한다(`ANCHOR`. 같은 제목이 또 나오면 `-1` · `-2` 가 붙는다). `spec/**.md` 를 경로로
   링크하면 대상이 있어도 위반이다(`PATH`, 단계 4c). 공개 OpenAPI 로 나가는 DTO · 컨트롤러의
   `/** */` 와 `description` · `summary` 에는 키도 쓰지 않는다. 바로 위 `//` 주석에 적는다
   (`openapi-internal-ref` 가드)
3. **거버넌스 문서** — 루트 `*.md`(`CLAUDE.md`·`PROJECT.md` 등, 비재귀) + `.claude/**.md`
   (`.claude/worktrees/` 는 저장소 사본이라 제외, `node_modules` 도 제외). 상대 경로 링크와 키 링크를
   함께 본다

MDX frontmatter `spec:` 키·`code:` 경로 실재는 별도 가드가 본다 —
`src/lib/docs/__tests__/registry.test.ts`.

> **2026-08-27 변경**: 종전의 `scripts/check-doc-links.py` 를 **삭제**하고 위 가드로 합쳤다.
> 그 스크립트는 (a) 어떤 CI·hook 도 호출하지 않아 실제로는 아무것도 지키지 못했고,
> (b) `origin/main` 에서 이미 `exit 1` 이었으며, (c) 그 2건은 산문 속 링크 문법 예시
> (`` `[..](path)` ``·ASCII 상태도의 `[panel](transient)`)를 링크로 오파싱한 **오탐**이었다.
> 같은 스코프를 보는 가드가 둘이고 판정이 갈리는 상태 자체가 결함이었다.

### NERV 스펙 미러

NERV 정본 전환 단계 1 부터 `spec/CLE-*` 와 `spec/README.md` 는 NERV 스펙의 읽기 전용 미러다.
영역 문서와 그 아래 문서는 `spec/<영역 키>/<KEY>.md`, 영역 밖 문서(`CLE-VISION` 등)는
`spec/<KEY>.md` 에 둔다. 쓰는 것은 `.claude/tools/nerv-mirror/pull.py` 하나다. `spec-link-checks`
워크플로의 잡 `spec-mirror-integrity` 가 아래 `--check` 를 돌린다.

```bash
python3 .claude/tools/nerv-mirror/pull.py --check
```

```bash
python3 .claude/tools/nerv-mirror/pull.py --task CLE-T-XXXXXX
```

- `--check` 는 네트워크 없이 돈다. 무엇을 잡고 무엇을 못 잡는지는 `pull.py` docstring 의 "보장
  범위" 가 정본이다.
- `--task` 는 클레임한 Task 의 scope 스펙을 작업 기준 버전으로 받는다(구현 PR 에 함께 커밋).
  `--all` 은 전체를 다시 받는다. 둘 다 `NERV_SERVER` · `NERV_TOKEN` 이 필요하다. `NERV_PROJECT` 는
  선택이고 기본값은 `clemvion` 이다. 값은 `.claude/settings.local.json` 의 `env` 가 준다.

### NERV 리뷰 게이트

NERV 정본 전환 단계 2 부터 `codebase/**` 를 바꾼 브랜치의 push 와 PR 머지는 NERV 코드 리뷰 라운드로
판정한다. 판정 규칙의 정본은 `.claude/hooks/_lib/review_guard.py` docstring 이다. 제출 · 처분 절차는
`code-review-agents` SKILL §4 · §6 이다.

```bash
python3 scripts/check-review-gate.py
```

- 로컬 push 훅(`guard_review_before_push.py`)은 `NERV_SERVER` · `NERV_TOKEN` · `NERV_PROJECT`(선택,
  기본 `clemvion`)를 `.claude/settings.local.json` 의 `env` 에서 읽는다. 위 명령은 같은 판정을 미리
  돌린다(막힐 사유를 내고 exit 0).
- CI `review-gate` 는 저장소 secret `NERV_CI_TOKEN`(읽기 전용 토큰)과 저장소 변수 `NERV_SERVER` 를 쓴다.
  둘이 없거나 NERV 가 401 · 403 · 404 로 거절하면 `--enforce` 에서 실패한다. 포크나 새 저장소는 이
  설정부터 만든다. 없으면 `codebase/**` PR 이 모두 이 잡에서 실패한다.
- 실패 모드: 설정 문제는 CI 에서 실패, 일시 장애(시간 초과 · 5xx · 429)는 통과(fail-open)와 경고다.
  로컬 훅은 설정이 없거나 NERV 가 응답하지 않으면 통과시키고 배너로 센다.
- 강제 리뷰어(전환 4e): 라운드가 본 파일이 `router_safety` 규칙으로 강제하는 리뷰어 중 NERV 필수 6역할 밖의
  것(documentation · dependency · database · api_contract)이 라운드의 역할 리포트에 없으면 막는다.
  라운드가 본 파일은 라운드 head 와 base 의 merge-base 부터 라운드 head 까지다. 리뷰 뒤 main 을 merge 해도
  main 쪽 파일은 세지 않는다. `.claude.project.json` 에서 끈 리뷰어는 요구하지 않는다. `REVIEW_AGENTS` 로
  좁힌 라운드는 막힌다. 그 리뷰어를 돌려 같은 head 로 제출하면 풀린다.
- CI `review-gate` 는 게이트를 `env -i` 로 띄우고 `PATH` · `HOME` · `LD_LIBRARY_PATH` · NERV 접속 정보만
  넘긴다(`.github/workflows/review-gate.yml`). 게이트가 CI 에서만 다르게 판정할 환경 변수가 없다.
- 의식적 우회: `BYPASS_REVIEW_GUARD=1`(로컬 push 훅만).

### Playwright flaky surfacing

`retries` 로 통과한 flaky 테스트(exit 0=green 이라 그냥 묻힘)를 Playwright JSON 리포트에서 추출해 GitHub step summary + `::warning::` 어노테이션으로 노출한다.

```bash
python3 scripts/report_playwright_flaky.py [<results.json 경로>]
```

- 의존성 없음 (Python 3 표준 라이브러리만). 로직은 `.claude/tests/test_report_playwright_flaky.py` 가 검증(harness-checks)
- **항상 exit 0** — flaky 는 비차단 관측 신호(리포트 부재·파싱 실패·예상 밖 스키마에도 CI 무영향)
- `.github/workflows/e2e.yml` 의 `e2e-frontend` job 이 `make e2e-test-full` 뒤 `if: always()` 로 호출. 리포트 경로 SoT=스크립트 `DEFAULT_REPORT`(= e2e.yml 인자 = `playwright.config.ts` json `outputFile`, cross-file 가드로 정합 강제)
- 배경: 옛 plan `e2e-retry-visibility-followup`(git 이력), PR #872(retries 도입)

### 운영 스크립트 (`codebase/backend/scripts`)

NestJS 앱을 부팅하지 않고 단발성 도구만 실행하는 스크립트들. 개발 환경에서는 `ts-node`(devDependencies)로, 운영 이미지에서는 컴파일된 `dist/scripts/*.js` 를 `node` 로 실행한다.

#### BullMQ 손상 job 정리

`document-embedding` · `graph-extraction` 큐에 누적된 손상 job (payload 에 `documentId` 가 비어있는 레거시·외부 inject) 을 1회 청소한다. 정상 producer 는 항상 DB UUID 를 채워 enqueue 하므로 false-positive 가 없다.

```bash
# 운영 환경 (컴파일된 dist 산출물, 컨테이너 안에서 실행)
# 운영 이미지에는 npm · pnpm 이 없다. node 로 바로 부른다.
docker compose exec backend node dist/scripts/cleanup-invalid-queue-jobs.js                                 # dry-run: 후보만 출력
docker compose exec backend node dist/scripts/cleanup-invalid-queue-jobs.js --apply --pause-during-sweep    # apply

# 개발 환경 (ts-node, devDependencies 필요)
npx ts-node codebase/backend/src/scripts/cleanup-invalid-queue-jobs.ts                              # dry-run
npx ts-node codebase/backend/src/scripts/cleanup-invalid-queue-jobs.ts --apply --pause-during-sweep # apply
```

운영 절차: ① dry-run 결과 검토 (jobId / name / timestamp / payloadKeys) → ② `:apply` 실행. `--pause-during-sweep` 가 sweep 직전 `queue.pause()`, 종료 시 `queue.resume()` 을 자동 수행해 워커가 같은 페이지를 동시에 집어가는 TOCTOU 를 차단하므로 워커 인스턴스를 별도로 정지할 필요는 없다. BullMQ Queue 만 `REDIS_HOST` / `REDIS_PORT` 환경변수로 직접 인스턴스화하므로 `@Processor` 워커가 활성화되지 않고 DB 자격증명도 로드되지 않는다.

## 도메인 어휘

- **노드 카테고리**: logic / flow / ai / integration / data / presentation / trigger (총 7 카테고리, 28 종)
- **표현식 언어**: `{{ ... }}` 템플릿. tokenizer / parser / AST evaluator 는 `codebase/packages/expression-engine` SSOT. 평가 의미는 백엔드·프론트엔드 공유
- **노드 출력 컨벤션**: `spec/CLE-NODE/CLE-NODE-OUTPUT.md` 의 11 Principle (5필드 invariant: `{config, output, meta?, port?, status?}`, config↔output 직교, meta=메트릭, 에러 컨트랙트 `port:'error'` + `output.error.{code,message,details?}` 등)
- **인프라 의존**: PostgreSQL (DB) · Redis/BullMQ (캐시·큐) · MinIO (오브젝트 스토리지) · Flyway (DB 마이그레이션) · Socket.io (실시간)
- **정식 규약**: NERV `convention` 타입 스펙 — `CLE-NODE-OUTPUT`, `CLE-API-SWAGGER`, `CLE-ENG-MIGRATION`, `CLE-IX-THREAD`, `CLE-C24-META` 등. 미러 경로는 `spec/<영역 키>/<KEY>.md` 다(카탈로그 영역 `CLE-C24` · `CLE-MKS` 는 미러에 넣지 않는다. 카탈로그는 `codebase/api-catalogs/` 가 정본이다(전환 4a 에서 옮겼다. 파일 → 키 대응은 `codebase/api-catalogs/README.md`). `CLE-C24-META` 같은 카탈로그 영역 규약은 NERV 에서 읽는다)
