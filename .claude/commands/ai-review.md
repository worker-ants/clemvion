역할 기반 sub-agent 코드 리뷰.

전체 절차: [`.claude/skills/code-review-agents/SKILL.md`](../skills/code-review-agents/SKILL.md). 본 명령은 진입점 trigger.

## 핵심 흐름 (main Claude 가 따른다)

Route → Review → Summary 는 `Workflow` tool 이 결정적으로 처리한다 (옛 라우터→apply-routing→fan-out→update→summary 수작업 대체). Workflow 의 `agent()` 는 plan-metered harness 경로라 빌링 정책 부합. 절차 SSOT: [`.claude/skills/code-review-agents/SKILL.md`](../skills/code-review-agents/SKILL.md).

0. **사전 점검**: worktree 확인.
1. **세션 준비** (model 호출 없음):
   ```bash
   python3 .claude/skills/code-review-agents/scripts/code_review_orchestrator.py --prepare $ARGUMENTS
   ```
   stdout 마지막 줄 = 세션 디렉토리 (changeset 전체를 담은 **단일** 세션 — 분할 없음).
2. **manifest 로드 + Workflow 실행**: `<session_dir>/_retry_state.json` Read (경로뿐) → `Workflow(name="ai-review", args={invocations, router, routing_status, agents_forced, summary})`. `invocations` 는 `read_pages` · `read_files` 까지 그대로 넘긴다. Workflow 가 router 선별(structured 반환) → 선택 reviewer 병렬(각자 prompt_file Read·output_file Write) → `code-review-summary` 가 통합 SUMMARY 를 `summary.output_file` 에 Write 시도(best-effort)하고 **항상 status 헤더 + 전문**을 반환. Workflow 는 `summary_output`(경로) + `summary_markdown`(전문, 항상) + `summary_written` + `risk`/`critical_count`/`warning_count` 를 반환. 완료 시 task-notification.
3. **SUMMARY 디스크 기록 + 위험도 확인**: **반드시** 반환의 `summary_markdown` 을 `summary_output` 에 Write 한다 (`summary_written` 값과 **무관하게 멱등 persist** — 하네스가 `SUMMARY.md` **basename** Write 를 어떤 sub-agent 에게도 허용하지 않고(terminal 여부와 무관 — `subagent-call-contract.md §7` 실측표) workflow 스크립트는 FS 접근이 없으므로, 로컬 SUMMARY 의 **유일한** 경로가 main 의 이 Write 다. `resolution-applier` 가 이 파일을 읽는다). 그 다음 반환의 `risk`/`critical_count`/`warning_count` 로 위험도 확인. `unfinished[]` 있으면 해당 reviewer 재실행(보고서가 없거나 프롬프트를 덜 읽은 reviewer 다. 읽지 않은 부분은 `incomplete_read[]` 에 있다). `needs_file_check[]` 는 성공이라고 했지만 반환에 보고서가 없는 reviewer 다. `output_file` 을 확인하고 없으면 그 reviewer 만 다시 실행한다.
4. **NERV 제출 · 발견 받기**: 절차의 정본은 SKILL §4 다(`nerv_review_payload.py --out` → `nerv-recorder` 가 역할마다 `nerv_review_submit` → `nerv_record_verify.py submit` 으로 기록 대조 → `nerv_review_handoff.py fetch`). 리뷰 결과의 정본은 NERV 레코드이고 세션 디렉토리(`.review/`)는 커밋하지 않는다.
5. **자동 후속 흐름**: Critical/Warning 이 있으면 `Agent(subagent_type="resolution-applier", prompt="session_dir=<...>")` (비대화형 실행이면 prompt 에 `e2e=foreground` 를 한 줄 더한다. 이 단계는 코드 수정·commit·e2e 라 bespoke Agent — Workflow 부적합). applier 가 돌려준 처분 목록(`DISPOSITIONS`)을 `nerv_review_handoff.py pending --out` 으로 처분 문서로 바꿔 `nerv-recorder` 가 기록하고 main 이 `nerv_record_verify.py resolve` 로 대조한다(SKILL §6). ESCALATE flag 분기:
   - `no` → 처분 기록 + 사용자 1-2문장 보고 + 종료
   - `spec` → 해당 발견 `escalated`(spec) → NERV 스펙 초안 · `/consistency-check --spec` → BLOCK:NO 시 검토 요청 + `spec_change` 처분 + resolution-applier 재호출
   - `user-decision` / `infra` / `e2e-fail-3x` / `sensitive-fix` → AskUserQuestion 으로 escalate. `infra` 인데 `_resolution_state.json` 의 `e2e_running` 에 값이 있으면 앞서 띄운 e2e 가 도는 중이다. 묻지 않고 끝난 뒤 다시 부른다(시점과 비대화형 실행의 예외는 `resolution-applier.md` ESCALATE 매트릭스)
   - `rate_limit` / `network` → ScheduleWakeup 으로 재예약 (idempotency 복구)

세부 절차·etc: SKILL.md.

## 사용 예시

### Git diff 기준 (기본, router 자동)
- `/ai-review`
- `/ai-review --staged`
- `/loop /ai-review` — 한도 풀릴 때까지 무한 재시도

### Git 커밋·범위·브랜치 기준
- `/ai-review --commit abc1234`
- `/ai-review --range HEAD~5..HEAD`
- `/ai-review --branch main`

### 특정 파일·경로 기준
- `/ai-review src/main.py`
- `/ai-review src/components/`

경로를 준 리뷰에는 커밋하지 않은 수정만 diff 로 실린다. 커밋한 뒤에는 `--branch origin/main` 을 쓴다. 범위 옵션(`--staged` · `--commit` · `--range` · `--branch`)과 경로를 함께 주면 종료 코드 2 로 거부한다. 경고가 뜨는 조건은 SKILL §1 에 있다.

### Reviewer 선별 제어
- `/ai-review` — router 자동 선별 (`--route=auto`)
- `/ai-review --route=all` — router skip, 전수 실행 (보안 감사·릴리스 직전 등)
- `REVIEW_AGENTS=security,performance /ai-review` — 사용자 명시 → router skip. 로컬 점검용이다. NERV 에 낼 라운드는 필수 6역할과 변경 종류에 따라 붙는 강제 리뷰어를 넣어야 push 게이트를 지난다(`code-review-agents` SKILL §5)
