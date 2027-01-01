# Code Review Agents

역할 기반 sub-agent (디폴트 14개, `.claude.project.json` 의 `agents.reviewers` 로 부분 disable 가능) 가 main Claude(현재 session) 의 `Agent` tool 호출로 코드 리뷰를 수행한다. 사용량 한도에 걸리면 `/loop /ai-review` 와 결합해 ScheduleWakeup 으로 무한 재시도한다.

## 아키텍처 한 줄 요약

```
사용자 → /ai-review → main Claude → orchestrator(--prepare, model 호출 X)
                                  → Agent tool × N (project_config 통과 후 enabled reviewer 수)
                                  → STATUS 파싱 + _retry_state.json 갱신
                                  → 모두 완료 → code-review-summary sub-agent → SUMMARY.md
                                  → 남음 + /loop → ScheduleWakeup → turn 종료
                                  → nerv-recorder 가 역할마다 NERV 에 제출(nerv_review_submit)
                                  → nerv_record_verify.py 로 기록 대조
                                  → 열린 발견 → 자동 후속(resolution-applier)
                                    (분류 → 코드 수정 · 스펙 제안 → e2e → _dispositions.json
                                     → nerv-recorder 가 nerv_finding_resolve 로 처분 → 기록 대조)
```

제출과 자동 후속 흐름은 SKILL.md §4 · §6 참고. 인계 파일 형식은 `.claude/tools/nerv_review_handoff.py` docstring 이 정본이다. 안전 가드(consistency-check `BLOCK: YES`, e2e 누적 3회 실패, DB 마이그레이션·외부 API 계약 변경 등) 가 발화되면 자동 진행 중단 + 사용자 보고.

`claude -p` subprocess 와 Anthropic SDK 직접 호출은 요금제 정책상 사용 불가하므로 제거되었다. 모든 model 호출은 main session 의 `Agent` tool 한 곳을 통한다.

## Reviewer sub-agent (디폴트 14)

`.claude/agents/<role>-reviewer.md` 에 정의. 시스템 prompt + frontmatter(name, description, tools, model).

| # | sub-agent type | 핵심 관점 | 토글 (`agents.reviewers.<key>`) |
|---|----------------|-----------|---|
| 1 | `security-reviewer` | 인젝션, 하드코딩 시크릿, 인증/인가, 입력 검증, OWASP Top 10 | `security` |
| 2 | `performance-reviewer` | 알고리즘 복잡도, N+1 쿼리, 메모리, 캐싱, 블로킹 I/O | `performance` |
| 3 | `architecture-reviewer` | SOLID, 결합도, 레이어 책임, 디자인 패턴, 순환 의존성 | `architecture` |
| 4 | `requirement-reviewer` | 기능 완전성, 엣지 케이스, TODO/FIXME, 의도/구현 괴리, **관련 spec 본문 일치 여부** | `requirement` |
| 5 | `scope-reviewer` | 의도 이상의 변경, 불필요한 리팩토링, 무관 수정 | `scope` |
| 6 | `side-effect-reviewer` | 의도치 않은 상태 변경, 전역 변수, 파일 부작용, 시그니처 | `side_effect` |
| 7 | `maintainability-reviewer` | 가독성, 네이밍, 함수 길이, 중첩, 매직 넘버, 중복 | `maintainability` |
| 8 | `testing-reviewer` | 테스트 존재, 커버리지 갭, 엣지 케이스, mock | `testing` |
| 9 | `documentation-reviewer` | docstring, README, API 문서, 주석 정확성 | `documentation` |
| 10 | `dependency-reviewer` | 새 의존성, 버전 고정, 라이선스, 취약점 | `dependency` |
| 11 | `database-reviewer` | 인덱스, N+1, 트랜잭션, 마이그레이션 안전성 | `database` |
| 12 | `concurrency-reviewer` | 경쟁 조건, 데드락, 동기화, async/await | `concurrency` |
| 13 | `api-contract-reviewer` | 하위 호환성, 버전 관리, 응답/에러 형식 | `api_contract` |
| 14 | `user-guide-sync-reviewer` | PROJECT.md §변경 시 동반 갱신 매트릭스 기반 docs MDX·i18n dict·backend-labels 동반 갱신 누락 검출 | `user_guide_sync` |

요약 sub-agent: `code-review-summary`.

> 11-14 (database, concurrency, api-contract, user_guide_sync) 은 해당 없는 코드면 "해당 없음, 위험도 NONE" 으로 `STATUS=success ISSUES=0` 반환.

### 프로젝트별 reviewer 토글 (`agents.reviewers`)

`.claude.project.json` 에서 reviewer 별 enable 토글. 디폴트는 전부 활성화 (키 누락 / `true` ⇒ enabled, 명시 `false` ⇒ disabled). 일회성 override 는 `REVIEW_AGENTS` env (project_config 보다 우선).

예 — 유저 가이드 매트릭스가 없는 generic 프로젝트:

```json
{
  "agents": {
    "reviewers": {
      "user_guide_sync": false
    }
  }
}
```

## Router safety policy

기본 `--route=auto` 동작에서 `review-router` 가 enabled reviewer 중 일부만 실행하도록 좁히지만, 아래 트리거에 매칭되는 변경은 router 가 끄지 못하도록 강제 포함된다 (`agents_forced[]`). false-negative (router 가 보안·요구사항·DB 등을 놓치는 사고) 를 차단하기 위한 안전망.

| Trigger | Forced reviewers | 근거 |
|---|---|---|
| 소스 파일 (44 확장자) 또는 그 밖의 모든 변경 파일 | **security, requirement, scope, side_effect, maintainability, testing** | 코드 변경의 핵심 6관점은 router 판단 무관하게 항상 점검. NERV 정책 `review_roles.code` 가 변경 종류와 무관하게 코드 라운드마다 이 6역할을 요구한다(하네스 · 문서만 바꾼 Task 도 done 게이트에 passed 라운드가 필요하다). `REVIEW_AGENTS` 로 직접 고른 경우는 그 선택을 따른다 |
| `package.json`/`package-lock.json`/`requirements*.txt`/`Pipfile`/`pyproject.toml`/`go.mod`/`Cargo.toml` 등 | dependency + documentation | dependency 변경은 보통 README 등 문서 갱신 동반 |
| 문서 파일 (`*.md`, `*.txt`, `*.rst`, `*.adoc`, `LICENSE`, `NOTICE`, `AUTHORS`, `CHANGELOG`, `README` 등) | documentation | |
| `**/migrations/*`, `*.sql`, `**/prisma/schema*` | database | 마이그레이션·스키마 안전성 |
| `**/openapi*.{yml,yaml,json}`, `**/swagger*.{yml,yaml,json}` | api_contract | API 계약 변경 |
| `Dockerfile`, `Dockerfile.*`, `docker-compose*.{yml,yaml}` | dependency + security | base image·package install (dependency) + USER·secret·port·privileged (security) |
| `.dockerignore` | security | 잘못된 제외 시 `.env`/`.git`/secret 이 build context 에 포함될 위험 |
| `.env`, `.env.*`, `*.env`, `*.env.example` | security | secret / connection string / API key 누설 |
| **위 어디에도 안 잡힘** | (첫 행의 6역할만) | 다른 규칙이 더하는 reviewer 는 없다 |

소스 코드 확장자: `ts tsx js jsx mjs cjs · py pyi · java kt kts scala groovy · go rs · c cc cpp cxx h hh hpp hxx · swift m mm · rb php lua · cs fs vb · ex exs erl hrl ml mli clj cljs · dart · sh bash zsh`

옛 `spec/**/*.md` → requirement 행은 NERV 정본 전환 4e 에서 걷었다. 첫 행이 모든 변경 파일에 requirement 를 이미 강제하고, 이 행만 `.claude.project.json` 의 코퍼스 경로를 읽었다. 스펙 미러 파일은 문서 규칙으로 documentation 을 강제한다.

> **SSOT**: 본 표는 `lib/router_safety.py` 의 module docstring 을 미러링한다. 정책 변경 시 두 곳을 같이 갱신하라 — 그 파일의 `_RULES` / 패턴 상수가 진실의 기준이다. 표 stale 발견 시 `lib/router_safety.py` 가 정답.

## 빠른 시작

```bash
# 일반 (한 사이클)
/ai-review

# 사용량 한도가 걸려도 자동 재시도
/loop /ai-review

# 특정 커밋 / 범위 / 브랜치
/ai-review --commit HEAD~3
/ai-review --range main..feature
/ai-review --branch main

# 특정 파일·디렉토리
/ai-review src/auth/
```

세부 절차는 `SKILL.md` 의 "실행 절차" 섹션 참고.

## 산출물 디렉토리 구조

```
.review/
└── code/
    └── 2026/
        └── 05/
            └── 15/
                └── 03_00_00/                ← <hh>_<mm>_<ss>[_<n>] (시각은 로컬 시각이고 같은 초에 세션을 또 만들면 `_2` · `_3` 이 붙는다)
                    ├── _prompts/
                    │   ├── security.md      ← orchestrator 가 작성한 reviewer 입력
                    │   ├── performance.md
                    │   └── ...
                    ├── _retry_state.json    ← 재시도/상태 (main 이 갱신)
                    ├── _fatal/              ← fatal 전이 sentinel (에이전트당 파일 1개)
                    │   └── security         ← `/loop` 가 자동 재시도하지 않음. "영구" 는 아니다 —
                    │                           나중에 리포트가 생기면 success 가 이긴다
                    ├── _cleared/            ← fatal 해제 표식 (해제한 적이 있는 에이전트만)
                    ├── _routing_decision.json ← review-router 가 작성한 선별 결과 (--route=auto 시)
                    ├── meta.json            ← 변경 정보 메타
                    ├── security.md          ← sub-agent 가 Write 한 리뷰 결과 (<role>.md)
                    ├── performance.md
                    ├── ...
                    ├── SUMMARY.md           ← summary sub-agent 의 통합 보고서
                    ├── _nerv_findings.json  ← 처리할 NERV 발견(nerv_review_handoff.py fetch)
                    ├── _dispositions.json   ← resolution-applier 의 처분 목록(main 이 NERV 에 기록)
                    └── _spec-proposal-<area>.md ← 스펙 결함 제안(main 이 NERV 초안으로 옮긴다)
```

> 세션 디렉터리의 부모는 `./.review/code` 이고 gitignore 대상이라 커밋하지 않는다. 결과의 정본은 NERV 리뷰 레코드다(NERV 정본 전환 단계 2, `CLAUDE.md` §정보 저장 위치). 일관성 검토(`/consistency-check`) 도 동일하게 `.review/consistency/<YYYY>/<MM>/<DD>/<hh>_<mm>_<ss>[_<n>]/` 로 떨어진다. nested 형식은 누적된 세션 수가 한 디렉토리 안에서 폭주하지 않도록 한 단계 분리하기 위함이다. `REVIEW_OUTPUT_DIR` / `CONSISTENCY_OUTPUT_DIR` 로 prefix(`./.review/code`, `./.review/consistency`) 만 바꾸고 내부 nested 분할은 `.claude/_shared/session.py` 의 `create_session_dir` 가 관리한다.

## `_retry_state.json` 스키마

```jsonc
{
  "session_dir": "/abs/path/to/.review/code/<YYYY>/<MM>/<DD>/<hh>_<mm>_<ss>[_<n>]",
  "summary_subagent_type": "code-review-summary",
  "summary_output_file": "/abs/.../SUMMARY.md",
  "router_subagent_type": "review-router",
  "router_prompt_file": "/abs/.../_prompts/_router.md",  // routing_status==pending 일 때만; orchestrator 작성
  "router_output_file": "/abs/.../_routing_decision.json",
  "routing_status": "pending",            // pending | done | skipped
  "routing_skip_reason": null,            // "REVIEW_AGENTS explicitly set" / "--route=all" / "router fatal: ..." / "router marked forced reviewer(s) selected=false: ... — decision discarded, running all"
  "agents_forced": [                       // router 가 끄지 못하는 reviewer 들 (router_safety 규칙)
    "security", "requirement", "scope", "side_effect", "maintainability", "testing"
  ],
  "agents_forced_reasons": {              // 각 forced reviewer 의 trigger 사유 (여러 규칙이 같은 reviewer 를 강제할 수 있음)
    "security": ["소스 코드 변경 — 코드 변경 시 항상 적용: <code-path>"],
    "requirement": ["소스 코드 변경 — 코드 변경 시 항상 적용: <code-path>"]
  },
  "agents_skipped": [],                   // router 가 이번 세션에서 생략한 reviewer 들
  "subagent_invocations": [
    {
      "name": "security",
      "subagent_type": "security-reviewer",
      "prompt_file": "/abs/.../_prompts/security.md",
      "output_file": "/abs/.../security.md",
      "read_pages": 4,                     // prompt_file 의 쪽 수
      "read_files": 1                      // 프롬프트에 다 못 실어 직접 읽어야 하는 파일 수
    },
    // ... 13 entries
  ],
  "read_checks": {                         // 디스크 판정이 대조하는 값 (reviewer 별)
    "security": {
      "pages": [{"offset": 1, "limit": 900, "code": "1a2b3c4d"}],  // 쪽마다 하나
      "direct_files": ["path/to/big.py"]
    }
  },
  "agents_pending": ["security", "..."],
  "agents_success": [],                   // 디스크의 리포트 파일에서 매번 재도출됨 (다 읽은 리포트만)
  "agents_fatal": [],                     // `_fatal/` · `_cleared/` 표식이 먼저고, 표식이 없으면 이 값을 쓴다
  "agent_history": {
    "security": [
      {"ts": "2026-05-15T03:01:00Z", "status": "rate_limit", "reset_hint_sec": 1800}
    ]
  },
  "rate_limit_episodes": 1,
  "total_wait_sec": 0,
  "wake_history": [],
  "last_reset_hint_sec": 1800,
  "loop_mode": true
}
```

main 은 매 사이클마다 위 JSON 을 Read → 갱신 → Write 한다.

> **디스크가 심판이다.** `--update` 는 잠금 없는 read-modify-write 라 병렬 호출 두 건이
> 겹치면 나중 writer 의 사본만 남는다(`fcntl.flock` 은 모든 훅 경로에 블로킹 프리미티브를
> 놓게 되므로 기각). 그래서 두 종착 버킷은 JSON 밖에도 기록이 있다 — `agents_success` 는
> 리포트 파일, `agents_fatal` 은 `_fatal/<name>` sentinel 과 `_cleared/<name>` 해제 표식.
> `--summary-state` / `--resume` / `--sync-from-disk` 의 재조정이 이 기록으로 버킷을 다시
> 세우므로 유실된 전이는 fatal 이 된 쪽도 해제된 쪽도 복구된다.
> `agent_history` · `rate_limit_episodes` · `last_reset_hint_sec` 는 수렴 대상이 아니다.
>
> sentinel 에는 fatal 이 날 때마다 새 id 를 적고, 해제할 때는 그 id 를 해제 표식에 적는다.
> 두 값이 같을 때만 해제된 것이다. 같은 에이전트의 갱신 둘이 겹쳐도 그사이 새로 난 fatal 은
> id 가 달라 남는다.
>
> **운영 함정 — fatal 을 손으로 해제할 때.** 디스크 표식이 JSON 보다 먼저다. 그래서
> `_retry_state.json` 에서 이름만 지우면 다음 재조정이 sentinel 을 보고 **조용히 되살린다**.
> 에러 없이 "고쳤는데 반영이 안 된다" 로만 관측된다. 해제하는 방법은 둘 중 하나다:
>
> - **권장** — `--update <session_dir> --agent <name> --status rate_limit` 로 정규 경로를
>   태운다. JSON 과 해제 표식을 한 번에 쓴다.
> - 손으로 한다면 **JSON 과 `_fatal/<name>` 파일을 반드시 함께** 지운다.
>
> 표식이 하나도 없는 에이전트는 JSON 을 따른다. 표식이 생기기 전에 만든 세션의 fatal 을
> 잃지 않기 위해서다.

## 읽기 확인

프롬프트는 `Read` 한 번에 들어가는 쪽으로 나뉘고 쪽 끝마다 확인 코드가 있다. 리포트는 끝의 `### 읽기 확인` 절에 쪽별 코드를 옮겨 적고, 직접 읽은 파일마다 `직접 읽음: <경로>` 를 적는다. 덜 읽은 리포트는 파일이 있어도 완료로 세지 않는다(`--verify-coverage`, `--summary-state`, 제출 도구). Workflow 는 덜 읽은 reviewer 를 한 번 더 돌리고 그때도 남으면 `unfinished` · `incomplete_read` 로 돌려준다. Agent tool 로 직접 fan-out 해도 같은 절이 필요하며, 안내는 프롬프트 머리의 「읽기 계획」에 있다. 규칙의 정본은 `.claude/_shared/read_checks.py` 다.

직접 읽어야 하는 파일이 20개를 넘는 reviewer 가 있으면 `--prepare` 가 stderr 로 경고한다. 이때는 changeset 을 나눠 다시 준비한다.

## sub-agent return contract

각 reviewer / checker / summary sub-agent 는 한 줄로 응답한다:

```
STATUS=<success|rate_limit|network|fatal> ISSUES=<n> PATH=<output_file> RESET_HINT=<sec 또는 빈 값>
```

본문은 sub-agent 가 `output_file` 에 Write 한다 — main 에게 본문을 반환하지 않는다 (main 의 context window 부담 최소화).

## /loop 결합 — 무한 재시도

```
/loop /ai-review
```

- 첫 사이클: orchestrator `--prepare` → N개 Agent 호출 (router 통과 + project_config 통과) → 일부 한도 → ScheduleWakeup 으로 turn 종료. main session 은 해제되어 다른 작업 가능.
- wake 시점: 동일 session_dir 의 `_retry_state.json` 으로 재진입 → pending 만 다시 호출.
- 모두 success 가 되면 `code-review-summary` 호출 → SUMMARY.md → /loop 자연 종료.

ScheduleWakeup delay:
- sub-agent 가 RESET_HINT 보고 → 그 값 사용 (보통 한도 reset 시간).
- 없으면 `RETRY_WAKE_DEFAULT_SEC` (1800s) 사용. 상한 `RETRY_WAKE_CAP_SEC` (3600s, ScheduleWakeup runtime cap).

## 환경변수

| 변수 | 기본값 | 의미 |
| --- | --- | --- |
| `REVIEW_AGENTS` | (전체 13) | 실행할 reviewer 쉼표 구분 |
| `REVIEW_OUTPUT_DIR` | `./.review/code` | 세션 디렉토리 부모 (nested ISO 분할은 `_shared/session.py` 가 담당) |
| `REVIEW_SKIP_EXTENSIONS` | (없음) | 건너뛸 확장자 |
| `REVIEW_MAX_FILE_SIZE` | `55296` | 개별 파일 컨텐츠 상한 (자). 라인번호 게이트 도입 전 51200 → 게이트 오버헤드(+8%) 만큼 상향. |
| `REVIEW_MAX_PROMPT_SIZE` | `141557` | reviewer 1명분 prompt body 상한 (자). 게이트 도입 전 131072 → +8%. 게이트는 리뷰 대상 코드가 아니라 메타데이터이므로, 상한을 그대로 두면 reviewer 가 보는 **코드량**이 조용히 줄어든다. |
| `REVIEW_BATCH_SIZE` | `50` | 이 수를 넘으면 stderr 로 대형 changeset 안내. **세션은 분할하지 않는다** (분할된 배치가 미리뷰로 남고 `agents_forced` 를 축소시켜 거짓 PASS 를 냈다 — 2026-08-10) |
| `AI_REVIEW_LOOP` | `0` | `1` → `loop_mode=true` 로 초기화 (slash command 가 자동 설정) |
| `RETRY_WAKE_DEFAULT_SEC` | `1800` | reset-hint 없을 때 ScheduleWakeup 대기 |
| `RETRY_WAKE_CAP_SEC` | `3600` | wake delay 상한 |

> 옛 `REVIEW_MODEL`, `REVIEW_TIMEOUT`, `DISABLE_CODE_REVIEW`, `RETRY_DISABLED`, `RATE_LIMIT_PATTERNS`, `NETWORK_PATTERNS` 는 더 이상 동작하지 않는다 (subprocess 모드의 유산).

## 디버그 로그

orchestrator 가 체크아웃의 `.review/logs/code-review-agents.log` 에 prepare 단계의 이벤트(파일 수집, prompt 사이즈, 대형 changeset 안내) 를 기록한다. 워크트리마다 따로 쌓인다. 환경 변수 `ORCHESTRATOR_LOG_DIR` 가 비어 있지 않으면 그 디렉터리의 `code-review-agents.log` 에 쌓인다(세 orchestrator 가 같이 따른다. 하네스 테스트가 이 변수로 로그를 임시 디렉터리에 돌린다). 예전 경로 `/tmp/code-review-agents-log.txt` 는 쓰지 않는다. model 호출 자체는 main session 의 transcript 에 남는다.

## Ctrl+C 동작

- /loop 가 아닌 단일 사이클이라면 main 의 turn 안에서 일반 Ctrl+C 가 동작한다 (Agent tool 호출 중 cancel).
- /loop 안이라면 ScheduleWakeup 으로 예약된 다음 wake 는 `/loop end` 또는 사용자 명시적 중단으로 끊는다.

## 마이그레이션 노트

이전 버전(`claude -p` 기반) 과의 차이:

| 항목 | 옛 (subprocess) | 새 (sub-agent) |
| --- | --- | --- |
| model 호출 위치 | `subprocess.run(["claude","-p",...])` | main Claude → `Agent` tool |
| 격리 | 별도 CLI 프로세스 | sub-agent 자동 격리 conversation |
| 자동 trigger | `hooks.json` PostToolUse 자동 | 사용 불가 (제거됨), slash command 만 |
| 재시도 | 외부 Python (구현 안 됨) | main session + `/loop` + ScheduleWakeup |
| prompt 출처 | `prompts/agents/<role>.md` | `.claude/agents/<role>-reviewer.md` system prompt |
| 호출 인자 | `--cli ...` | `--prepare ...` (옛 `--cli` 는 deprecated alias) |

결과 디렉토리는 `./.review/code/<YYYY>/<MM>/<DD>/<hh>_<mm>_<ss>[_<n>]/<role>.md` 로 떨어진다. 옛 `review/` 아래 누적 데이터는 NERV 정본 전환 단계 3 에서 지웠다(원문은 git 이력).
