// Canonical report-return contract for the fan-out workflows
// (`ai-review.js` · `consistency-check.js` · `merge-coordinate.js`).
//
// ## This module is NOT imported by the workflows — it cannot be
//
// The workflow sandbox rejects both forms of module loading (measured 2026-07-17):
//   static  `import {x} from '...'`  → SyntaxError: import call expects one or two arguments
//   dynamic `await import('...')`    → Error: import() is not available in workflow scripts.
//
// So the three workflows must each carry their own copy. This file exists to make that
// duplication safe rather than pretend it away:
//   1. it is the **canonical text** — the copies are mirrors of the marked block below;
//   2. it is **unit-testable** (`node --test .claude/tests/test_agent_return.mjs`), which
//      the workflows are not (top-level `return` makes them unloadable outside the VM);
//   3. `.claude/tests/test_workflow_scripts.py` fails the build if any copy drifts.
//
// Editing rule: change this file, then paste the marked block verbatim into all three
// workflows. The guard test tells you if you miss one. (The defect this whole contract
// fixes was itself born of a duplicated comment that drifted out of sync with reality —
// so the duplication gets a mechanical check, not a promise.)
//
// ## Why sub-agents must return their report, not just write it
//
// The harness refuses sub-agent Writes to a small set of report-like basenames. Measured
// 2026-07-17 in an `EnterWorktree`-isolated interactive session (probe workflows
// `wf_61290a15-aec` / `wf_45d76e40-507`):
//
//   BLOCKED : SUMMARY.md · summary.md · REPORT.md · findings.md
//   ALLOWED : RESOLUTION.md · cross_spec.md · notes.md · SUMMARY.txt · my-SUMMARY.md
//
// The rule is **exact basename**, independent of terminal position (a non-terminal agent
// writing SUMMARY.md is blocked; the terminal agent writing cross_spec.md succeeds).
// Refusal text: "Subagents should return findings as text, not write report files.
// Include this content in your final response instead."
//
// ⚠ Two guards exist — do not conflate them. A **bgIsolation** guard blocks *all*
// sub-agent writes when a background session's parent never isolated via the
// `EnterWorktree` tool; measuring under it hides the basename rule entirely (that
// confound produced the 2026-05-30 "filename is irrelevant" conclusion). See
// `.claude/docs/subagent-call-contract.md §7` and `orchestrator-workflow-migration.md`.
//
// Consequence: per-agent files ARE writable, but the sub-agent system prompt also tells
// agents to return findings as text — so they often skip the Write and return prose
// instead (measured: 4 of 5 checkers in one run called Write zero times). Treating the
// return as authoritative is what stops a skipped Write from silently deleting an
// agent's [CRITICAL] from the verdict.

// >>> SHARED-BLOCK: agent-return (mirrored verbatim into the 3 workflows — guard: .claude/tests/test_workflow_scripts.py)
const DELIM = '===REPORT_MARKDOWN_BELOW==='

// Appended to every fan-out agent prompt. Overrides `prompt_file`'s "STATUS 한 줄만
// 반환" instruction, which predates the harness's return-findings-as-text behaviour.
//
// **파일과 반환 메시지는 내용이 다르다.** 초판은 1) 에 "결과를 Write" 라고만 적고 2·3) 이
// 어느 쪽을 규정하는지 말하지 않아, agent 들이 반환할 것을 그대로 파일에도 썼다 — 산출물
// 536개가 `STATUS=…` 로 시작해 실제 제목이 2~3행부터 나온다(2026-08-30 실측; 그중 271개는
// 구분자까지 포함, 나머지는 구분자 도입 이전 형태). 아래에서 두 대상을 갈라 적는다.
const REPORT_RETURN_CONTRACT = [
  '',
  '출력 규약 (prompt_file 의 지시보다 **이 규약이 우선**):',
  '1) **output_file 에는 보고서 마크다운 본문만** Write 하세요 — `STATUS=` 헤더도,',
  `   \`${DELIM}\` 구분자도 파일에 넣지 마세요. 파일은 \`#\` 제목으로 시작해야 합니다.`,
  '   (best-effort — Write 가 실패해도 아래 2·3 은 반드시 수행.)',
  '2) **반환 메시지**의 첫 줄에 `STATUS=<success|fatal> ...` 헤더.',
  `3) **반환 메시지**의 둘째 줄에 정확히 \`${DELIM}\` 한 줄, 그 다음부터 보고서`,
  '   **마크다운 전문**.',
  '   (Write 성공 여부와 무관하게 항상 포함 — 전문이 없으면 통합 SUMMARY 가 이 agent 의',
  '    Critical 을 누락해 판정이 거짓 음성이 됩니다.)',
].join('\n')

// `STATUS=x` and `STATUS: x` are both accepted — sub-agent definitions use both spellings,
// and a parser that only knew `=` fell through to the default without anyone noticing.
// No STATUS at all ⇒ the agent answered in prose instead of honouring the contract, so
// `output_file` is probably absent: that is `no_status`, NOT success. The old
// `: 'success'` default is what produced runs reporting "5/5 success" with four files
// missing — and SUMMARYs that dropped those findings from the BLOCK decision (measured
// 2026-07-10: `BLOCK: NO` while a [CRITICAL] sat unread, 3× in one task).
//
// **The body is whatever surrounds the STATUS line, delimiter or not.** Agents also return
// `# 제목 / STATUS=success / ## 발견사항 …` with no delimiter. Until 2026-12-24 a STATUS with no
// delimiter meant "nothing but a header", so the whole report was thrown away: on 2026-12-19
// a side_effect [WARNING] vanished that way and its run counted 0 warnings (NERV Task
// `CLE-T-X53Z59`). Journals held about 260 such returns, 200 of them with severity markers.
// Others put the report BEFORE the delimiter and only "(위 보고서와 동일)" after it, so when
// both sides carry text the one with more report structure wins, and a tie goes to the
// contract's side (after the delimiter).
//
// The delimiter counts only on a line of its own: a report about this file quotes it inline.
const DELIM_LINE = new RegExp(`^[ \\t\`*]*${DELIM}[ \\t\`*]*$`, 'm')
const STATUS_LINE = /^[ \t>*`#-]*STATUS[ \t]*[=:][ \t]*([A-Za-z_]+).*$/m
const LAST_STATUS_LINE = /(?:^|\n)[ \t>*`#-]*STATUS[ \t]*[=:][^\n]*$/
// Report structure: headings and `[SEVERITY]` markers. 0 ⇒ a bare note such as "파일에 저장했습니다".
const reportWeight = md => (md.match(/^ {0,3}#{1,6}[ \t]|\[(?:CRITICAL|WARNING|INFO)\]/gim) || []).length
function parseAgentReturn(text) {
  const raw = text || ''
  const d = DELIM_LINE.exec(raw)
  const lead = d ? raw.slice(0, d.index) : raw
  const m = STATUS_LINE.exec(lead) || /STATUS\s*[=:]\s*([A-Za-z_]+)/.exec(lead)
  const status = m ? m[1].toLowerCase() : 'no_status'
  const around = lead.replace(STATUS_LINE, '').trim().replace(LAST_STATUS_LINE, '').trim()
  const after = d ? raw.slice(d.index + d[0].length).trim() : ''
  const markdown = after && reportWeight(after) >= reportWeight(around) ? after : around || after
  return { status, markdown }
}

// True when we hold this agent's findings — it reported success (file on disk) or handed us
// a report. An agent that failed and only said why (`STATUS=fatal` + a sentence) holds none:
// calling that text a report would drop the agent from `unfinished`.
const usable = r => r.status === 'success' || reportWeight(r.markdown) > 0

// Success claimed, but no report came back — only a header, or a note without report
// structure. `usable` counts these on the agent's word, so the file has to be looked at.
const needsFileCheck = r => r.status === 'success' && !reportWeight(r.markdown)

// Findings travel to the summary agent INLINE, never by path alone: a workflow script has
// no filesystem access, so handing over only paths makes an agent that skipped its Write
// invisible to the summary — precisely how a gate reports clean while a [CRITICAL] goes
// unread. Per-agent files ARE writable, so the summary persists any that are missing.
const inlineReports = rs => rs
  .filter(r => r.markdown)
  .map(r => [`----- BEGIN ${r.name} (${r.output_file}) -----`, r.markdown, `----- END ${r.name} -----`].join('\n'))
  .join('\n\n')
// Only real reports: a failure note written to a role file would read as a clean report.
const needPersistList = rs => rs.filter(r => reportWeight(r.markdown)).map(r => `${r.name}\t${r.output_file}`).join('\n')
const needReadList = rs => rs.filter(needsFileCheck).map(r => r.output_file)
// <<< SHARED-BLOCK: agent-return

// Test-only surface. The workflows do not (and cannot) import this file; they mirror the
// block above. Exporting here is what lets `node --test` exercise the real logic.
export {
  DELIM,
  REPORT_RETURN_CONTRACT,
  parseAgentReturn,
  reportWeight,
  usable,
  needsFileCheck,
  inlineReports,
  needPersistList,
  needReadList,
}
