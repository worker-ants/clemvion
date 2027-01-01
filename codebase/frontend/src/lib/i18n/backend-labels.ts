/**
 * Translation table for UI strings shipped in backend Zod schemas
 * (`z.meta({ ui: { label, hint, placeholder, itemLabel, group, options } })`).
 *
 * The backend authors these in English. When the current locale is Korean we
 * look up a Korean rendering here; otherwise the original English is returned
 * so new backend labels degrade gracefully without blocking the UI.
 *
 * Keep entries grouped by category — labels / hints / placeholders / itemLabels
 * / groups / option labels — to mirror the auto-form rendering code that calls
 * `translateBackendLabel`.
 *
 * i18n Principle 3 — synchronization on **both** add and remove. When a backend
 * label / warningRule message is removed (e.g. dead-rule deletion), its
 * corresponding entry in `LABEL_KO` / `WARNING_KO` etc. MUST be removed in the
 * same commit. The i18n guard CI check verifies both directions.
 */

import type { Locale } from "./types";
import { interpolate } from "./core";

const LABEL_KO: Record<string, string> = {
  Aggregation: "집계",
  "Approval Handling": "승인 처리",
  "Approval Time Limit (hours)": "승인 시한(시간)",
  "Approver Role": "결정할 역할",
  "Array Field": "배열 필드",
  Authentication: "인증",
  Body: "본문",
  "Body Type": "본문 형식",
  "Branch Count": "분기 수",
  "Break Condition": "중단 조건",
  Buttons: "버튼",
  "Cafe24 Connection": "Cafe24 연결",
  Cases: "케이스",
  Categories: "카테고리",
  "Chart Type": "차트 유형",
  Code: "코드",
  "Combine Mode": "결합 방식",
  Color: "색상",
  Columns: "열",
  Condition: "조건",
  Conditions: "조건",
  "Content / URL": "내용 / URL",
  "Conversation Context": "대화 컨텍스트",
  Count: "개수",
  "Data Field": "데이터 필드",
  "Data Source": "데이터 소스",
  "Default Sort Column": "기본 정렬 열",
  "Default Value": "기본값",
  "Defaults overlay": "기본값 덮어쓰기",
  Description: "설명",
  "Description Field": "설명 필드",
  "Description override": "설명 재정의",
  "Extraction Model": "추출 모델",
  "Enable Built-in Helpers": "기본 헬퍼 사용",
  "Enable Pagination": "페이지네이션 사용",
  "Enabled Tools": "활성 도구",
  "Enum Values": "열거형 값",
  "Error Policy": "오류 정책",
  Examples: "예시",
  "Exclude This Node from Thread": "이 노드를 스레드에서 제외",
  "Expose Prompts": "프롬프트 노출",
  "Expose Resources": "리소스 노출",
  Field: "필드",
  "Field Path": "필드 경로",
  Fields: "필드",
  Filename: "파일 이름",
  "Follow Redirects": "리다이렉트 따라가기",
  "Group By": "그룹 기준",
  "Has Default": "기본값 여부",
  Headers: "헤더",
  "History Count": "히스토리 개수",
  "HTTP Connection": "HTTP 연결",
  ID: "ID",
  "Image Field": "이미지 필드",
  "Image URL": "이미지 URL",
  "Include Confidence": "신뢰도 포함",
  "Include System Context": "시스템 컨텍스트 포함",
  "Include Tool Calls in Thread": "스레드에 도구 호출 포함",
  "Context Sections": "컨텍스트 섹션",
  "Injection Mode": "주입 방식",
  "Input Field": "입력 필드",
  "Input Mapping": "입력 매핑",
  Input: "입력",
  Instructions: "지침",
  Integration: "통합",
  Items: "항목",
  "JSON Schema": "JSON 스키마",
  Key: "키",
  "Knowledge Base": "지식 저장소",
  "Knowledge Bases": "지식 베이스",
  Label: "라벨",
  Language: "언어",
  "Last N": "최근 N개",
  Layout: "레이아웃",
  "LLM Provider": "LLM 제공자",
  "MakeShop Connection": "MakeShop 연결",
  "Email Connection": "이메일 연결",
  "Webhook Connection": "웹훅 연결",
  "MCP Connection": "MCP 연결",
  "Max Collection Retries": "최대 수집 재시도 횟수",
  "Max Concurrency": "최대 동시 실행 수",
  "Max Duration (ms)": "최대 지속 시간(ms)",
  "Max Items": "최대 항목 수",
  "Max Iterations": "최대 반복 횟수",
  "Max Tokens": "최대 토큰 수",
  "Max Tool Calls": "최대 도구 호출 수",
  "Max Transitions per Turn": "턴당 최대 이동 수",
  "Max Turns": "최대 턴 수",
  "MCP Servers": "MCP 서버",
  Method: "메서드",
  "Memory Key": "메모리 키",
  "Memory Strategy": "메모리 전략",
  "Memory Threshold": "메모리 임계값",
  "Memory Top-K": "메모리 Top-K",
  "Memory TTL (days)": "메모리 TTL(일)",
  "Embedding Model": "임베딩 모델",
  Mode: "모드",
  Model: "모델",
  "Model Override": "모델 재정의",
  "Summary Model": "요약 모델",
  Modifications: "변경 사항",
  "Multi-label Classification": "다중 라벨 분류",
  Name: "이름",
  "Notify on failure": "실패 시 알림",
  Notes: "메모",
  Operation: "작업",
  Operations: "작업",
  Options: "옵션",
  "Output Format": "출력 형식",
  Output: "출력",
  "Page Size": "페이지 크기",
  Pagination: "페이지네이션",
  "Pass Out-of-Scope Inquiries": "범위 밖 문의를 다른 노드로 넘기기",
  Parameters: "매개변수",
  "Presentation Tools": "프레젠테이션 도구",
  "Partial on Timeout": "타임아웃 시 부분 병합",
  "Procedure Book": "절차집",
  Prompt: "프롬프트",
  "Query Params": "쿼리 매개변수",
  "Query Type": "쿼리 유형",
  "RAG Threshold": "RAG 임계값",
  "RAG Threshold (default)": "RAG 임계값 (기본값)",
  "RAG Top-K": "RAG Top-K",
  "RAG Top-K (cap)": "RAG Top-K (상한)",
  "Reply LLM Provider": "응답용 LLM 제공자",
  "Reply Model": "응답용 모델",
  Required: "필수",
  Resource: "리소스",
  "Response Format": "응답 형식",
  "Response Type": "응답 유형",
  Rows: "행",
  SQL: "SQL",
  "Sort Order": "정렬 순서",
  Source: "소스",
  "Start with Passed Message": "앞 노드가 넘긴 메시지로 바로 시작하기",
  "Strict Comparison": "엄격한 비교",
  Strategy: "전략",
  "Submit Label": "제출 버튼 라벨",
  "Switch Value": "스위치 값",
  "System Prompt": "시스템 프롬프트",
  "Target Workflow": "대상 워크플로우",
  Template: "템플릿",
  "Timeout (ms)": "타임아웃(ms)",
  "Timeout (sec)": "타임아웃(초)",
  "Timeout (seconds)": "타임아웃(초)",
  Title: "제목",
  "Title Field": "제목 필드",
  "Token Budget": "토큰 예산",
  "Tool Description": "도구 설명",
  "Tool Name": "도구 이름",
  "Tool Node IDs": "도구 노드 ID",
  "Tool Overrides": "도구 재정의",
  "Tool Timeout (sec)": "도구 타임아웃(초)",
  Type: "유형",
  URL: "URL",
  "User Message": "사용자 메시지",
  "User Prompt": "사용자 프롬프트",
  Value: "값",
  Variables: "변수",
  "Verify SSL": "SSL 검증",
  "Wait for All Branches": "모든 분기 대기",
  Width: "너비",
};

const HINT_KO: Record<string, string> = {
  "0 = deterministic, 2 = creative. Not applied to Anthropic models":
    "0 = 결정적, 2 = 창의적. Anthropic 모델에는 적용되지 않아요",
  "stop: wait for all branches, then fail the Parallel node with the error of the lowest-numbered failed branch (other branches are not stopped). continue: wait for all branches; a failed branch leaves null in output.branches[i] and its error is collected in output.skipped. cancel-others-on-fail: on first failure, abort other in-flight branches via AbortSignal (signal-aware nodes cleanup early; best-effort).":
    "stop: 모든 분기가 끝나기를 기다린 뒤 실패한 분기 가운데 번호가 가장 작은 분기의 에러로 Parallel 노드를 실패시켜요(다른 분기는 멈추지 않아요). continue: 모든 분기가 끝나기를 기다려요. 실패한 분기 자리는 output.branches[i] 에 null 로 남고 에러는 output.skipped 에 모여요. cancel-others-on-fail: 첫 실패가 나면 AbortSignal 로 실행 중인 다른 분기를 중단해요(signal 을 따르는 노드만 일찍 정리되며 best-effort 예요).",
  "Brand/style fixed values that override LLM payload on deep-merge":
    "brand/style 고정값. LLM 페이로드와 deep-merge 시 이 값이 우선 적용돼요.",
  "Let the LLM render tables / charts / carousels / templates / forms in chat by calling render_* tools.":
    "LLM 이 채팅 안에서 render_* 도구를 호출해 표·차트·캐러셀·템플릿·폼을 직접 렌더하도록 허용해요.",
  "Override the default LLM-facing description for this tool":
    "LLM 에게 표시할 도구 설명을 재정의해요. 미설정 시 type 별 기본 설명을 사용해요.",
  "Counts only the time the sub-workflow actually runs, not the time it waits for user input. Raise the limit or set 0 (no limit) for long conversations.":
    "서브 워크플로우가 실제로 실행된 시간만 세고 사용자 입력을 기다린 시간은 세지 않아요. 대화가 길면 한도를 늘리거나 0(한도 없음)으로 두세요.",
  "0 = unlimited": "0 = 무제한",
  "If an earlier node passed a customer message without replying, the agent handles it right away. The customer doesn't have to type it again.":
    "앞 노드가 답하지 않고 넘긴 고객 메시지가 있으면 고객이 다시 적지 않아도 바로 처리해요.",
  "1-16 parallel branches": "1~16개의 병렬 분기",
  "Add a workspace-registered MCP server to let the LLM autonomously call its tools.":
    "워크스페이스에 등록된 MCP 서버를 추가하면 LLM 이 해당 서버의 도구를 능동적으로 호출합니다.",
  "Array data source (leave empty for previous node input)":
    "배열 데이터 소스 (비우면 이전 노드의 입력 사용)",
  "Compare without type coercion": "타입 변환 없이 비교",
  "Optional cap on chunks injected per KB tool call. If unset, a dynamic token-budget cut decides the count. The LLM can override via call arguments.":
    "KB tool 호출당 주입할 청크 수 상한(선택)이에요. 미설정 시 동적 컷이 개수를 정해요. LLM 이 호출 인자로 조정할 수 있어요.",
  "Default minimum similarity threshold (0-1) (LLM can override via call arguments)":
    "최소 유사도 임계값 (0-1) 의 기본값 (LLM 이 호출 인자로 override 가능)",
  "Describe the background task's purpose or caveats — handy for teammates collaborating later.":
    "백그라운드에서 수행할 작업의 목적·주의사항을 적어두면 협업할 때 편해요.",
  "Dot-path (e.g. \"name\", \"address.city\") or expression (\"{{ $item.name }}\"). Leave empty or use \"$item\" to compare against the item itself.":
    "도트 경로(예: \"name\", \"address.city\") 또는 표현식(\"{{ $item.name }}\"). 비워두거나 \"$item\" 으로 두면 item 자체와 비교합니다.",
  "Dot-path or inline expression returning an array":
    "배열을 반환하는 점 경로 또는 인라인 표현식",
  "Optional registered chat model config for the rolling-summary LLM call (a cheaper one cuts cost). Empty = reuse the node Model.":
    "롤링 요약 LLM 호출에 사용할 선택적 chat 모델 설정이에요(더 저렴한 모델을 고르면 비용을 줄일 수 있어요). 비우면 노드 모델을 재사용해요.",
  "Optional registered chat model config for the turn-boundary memory extraction LLM call (a cheaper one cuts cost). Empty = reuse the node Model.":
    "턴 경계 메모리 추출 LLM 호출에 사용할 선택적 chat 모델 설정이에요(더 저렴한 모델을 고르면 비용을 줄일 수 있어요). 비우면 노드 모델을 재사용해요.",
  "Exit loop when condition is met": "조건이 충족되면 루프를 종료",
  "Expose list/get meta-tools when the server reports prompts capability":
    "서버가 prompts capability 를 보고할 때 list/get 메타도구를 노출",
  "Expose list/read meta-tools when the server reports resources capability":
    "서버가 resources capability 를 보고할 때 list/read 메타도구를 노출",
  "Expression that returns the array to display":
    "표시할 배열을 반환하는 표현식",
  "Expression to build the user message":
    "사용자 메시지를 구성하는 표현식",
  "Field path for slide title": "슬라이드 제목에 사용할 필드 경로",
  "Force-stop the body when it exceeds this duration. 0 = unlimited. Default 5 minutes (300000).":
    "본문이 이 시간을 넘기면 강제 종료해요. 0을 입력하면 무제한이에요. 기본 5분(300000).",
  "How many times to re-prompt the LLM when it reports completion but required fields are still missing. 0 = unlimited.":
    "LLM이 완료를 보고했지만 필수 필드가 누락된 경우 재프롬프트할 횟수입니다. 0 = 무제한.",
  "Integer literal or expression": "정수 리터럴 또는 표현식",
  "JSON array of values bound to $1, $2, ...":
    "$1, $2, ...에 바인딩되는 JSON 배열",
  "Leave empty for provider default":
    "비워두면 제공자 기본값을 사용합니다",
  "Leave empty to expose all of the server's regular tools to the LLM.":
    "비워두면 서버의 모든 일반 도구를 LLM 에 노출합니다.",
  "Max branches running concurrently (0 = same as branchCount, unlimited). When smaller than branchCount, the rest wait until a slot frees up.":
    "동시에 실행할 분기의 최대 개수 (0 = branchCount와 동일, 제한 없음). 값이 branchCount보다 작으면 나머지는 슬롯이 빌 때까지 대기합니다.",
  "manual = manage context with the fields below. summary_buffer = rolling token-budget summary. persistent = summary buffer + cross-session recall.":
    "manual = 아래 대화 컨텍스트 필드로 맥락을 직접 관리해요. summary_buffer = 토큰 예산을 넘는 오래된 턴을 자동 요약하는 롤링 방식이에요. persistent = 요약 버퍼에 더해 세션을 넘어 사용자 정보를 기억해요.",
  // information_extractor memoryStrategy (summary_buffer 미지원 — manual|persistent 만).
  "manual = manage context with the fields below. persistent = cross-session recall + extraction.":
    "manual = 아래 대화 컨텍스트 필드로 맥락을 직접 관리해요. persistent = 세션을 넘어 사용자 정보를 회수하고 추출해요.",
  "Working-memory token budget. Older turns are rolled into a summary once exceeded.":
    "워킹 메모리 토큰 예산이에요. 예산을 넘으면 오래된 턴이 요약으로 말려 들어가요.",
  "Persistent memory scope key. Same key recalls the same memory across runs. Empty = isolated per execution.":
    "지속 메모리 범위 키예요. 같은 키는 실행을 넘어 같은 기억을 불러와요. 비우면 실행 단위로 격리돼요.",
  "Number of memory chunks recalled per turn (independent of KB RAG Top-K).":
    "턴마다 회수할 메모리 청크 수예요 (KB RAG Top-K 와 독립).",
  "Minimum similarity (0-1) for memory recall (independent of KB RAG Threshold).":
    "메모리 회수에 필요한 최소 유사도(0~1)예요 (KB RAG 임계값과 독립).",
  "Persistent memories expire after this many days. Empty = never expire.":
    "지속 메모리가 이 일수가 지나면 만료돼요. 비우면 만료되지 않아요.",
  "Registered embedding model config used for memory recall/extraction (its provider/model). Recall and storage use the same config so dimensions match. Empty = workspace default embedding config.":
    "메모리 회수/추출에 쓰는 등록된 임베딩 모델 설정이에요(그 설정의 제공자/모델로 임베딩해요). 회수와 저장이 같은 설정을 써서 차원이 일치해요. 비우면 워크스페이스 기본 임베딩 설정을 써요.",
  "No effect — Merge runs after every input has finished. Keep it 0.":
    "동작하지 않아요. Merge 는 입력이 모두 끝난 뒤에 실행돼요. 0 으로 두세요.",
  "No effect — Merge never times out. Keep it off.":
    "동작하지 않아요. Merge 에는 타임아웃이 없어요. 꺼 두세요.",
  "Minimum similarity score (0-1)": "최소 유사도 점수 (0~1)",
  "No operations defined": "정의된 작업이 없습니다",
  "Number of chunks to retrieve": "가져올 청크 수",
  "Number of parallel branches (2-16). branch_0 ~ branch_{N-1} output ports are generated dynamically.":
    "병렬 실행할 분기 수 (2~16). branch_0 ~ branch_{N-1} 출력 포트가 동적으로 생성됩니다.",
  "Optional field to sort by": "정렬에 사용할 선택 필드",
  "Prepend current time + timezone to the system prompt so the LLM avoids KST/UTC drift.":
    "시스템 프롬프트 앞에 현재 시각·타임존을 자동 prepend 합니다. LLM 의 시각 추론이 KST/UTC 9시간 어긋나는 회귀를 차단합니다.",
  'Selecting "Workspace" or "Node" sends internal ids and labels to the LLM provider as plain text. Use with care for confidential workspaces.':
    '"Workspace" 또는 "Node" 섹션을 선택하면 워크스페이스 / 노드의 내부 ID·라벨이 LLM 공급자에게 평문으로 전송됩니다. 기밀 워크스페이스에서는 신중하게 사용하세요.',
  "Push KB / MCP / condition tool turns to the thread (default: only the final assistant response).":
    "KB / MCP / 조건 도구 호출도 스레드에 함께 푸시합니다 (기본: 최종 어시스턴트 응답만).",
  "Safety cap on loop iterations": "루프 반복 횟수 안전 상한",
  "Selected KBs are exposed to the LLM as search tools. The LLM calls them autonomously based on user intent.":
    "선택한 KB 가 LLM 에 검색 도구로 노출됩니다. LLM 이 사용자 의도를 보고 능동적으로 호출합니다.",
  "Send an in-app notification to workspace admins when the background body errors.":
    "백그라운드 본문에서 오류가 발생하면 워크스페이스 Admin에게 인앱 알림을 보내요.",
  "Skip pushing this node’s user / assistant turns to the workflow thread (opt-out).":
    "이 노드의 사용자 / 어시스턴트 턴을 워크플로우 스레드에 푸시하지 않습니다 (옵트아웃).",
  "Supports markdown and expressions":
    "마크다운과 표현식을 지원합니다",
  "Switch value not set": "스위치 값이 설정되지 않았습니다",
  "Transform operations applied in order":
    "변환 작업이 순서대로 적용됩니다",
  "URL not set": "URL이 설정되지 않았습니다",
  "Use {{ $item.* }} to reference the current array item":
    "현재 배열 항목을 참조하려면 {{ $item.* }}을(를) 사용하세요",
  "Use return to produce output. $input, $vars, $execution, $node, $helpers are injected.":
    "return으로 출력값을 만드세요. $input, $vars, $execution, $node, $helpers가 주입됩니다.",
  "true: continue to the next node only after all branches finish. Phase P1 hardcodes true; false is not supported yet.":
    "true: 모든 분기 완료 후 다음 노드로 진행. Phase P1에서는 항상 true로 동작하며 false는 미지원입니다.",
};

const PLACEHOLDER_KO: Record<string, string> = {
  "Slide description (optional)": "슬라이드 설명 (선택 사항)",
  "Slide title": "슬라이드 제목",
  "https://... (optional)": "https://... (선택 사항)",
  "Leave empty for provider default": "비워두면 제공자 기본값을 사용합니다",
  "Label (e.g. Refund Request)": "라벨 (예: 환불 요청)",
  Model: "모델",
  "Optional field to sort by": "정렬에 사용할 선택 필드",
  "Prompt (when to trigger this condition)":
    "프롬프트 (이 조건을 언제 트리거할지)",
  "Select a workflow or enter UUID":
    "워크플로우를 선택하거나 UUID를 입력하세요",
  "You are a helpful assistant...": "당신은 유용한 어시스턴트입니다...",
  description: "설명",
  "imageUrl (optional)": "imageUrl (선택 사항)",
  title: "제목",
  variableName: "변수 이름",
};

const ITEM_LABEL_KO: Record<string, string> = {
  Attachment: "첨부 파일",
  Button: "버튼",
  Case: "케이스",
  Category: "카테고리",
  Color: "색상",
  Column: "열",
  Condition: "조건",
  Example: "예시",
  Field: "필드",
  Item: "항목",
  "MCP Server": "MCP 서버",
  Modification: "변경 사항",
  Option: "옵션",
  Parameter: "매개변수",
  Recipient: "수신자",
  Row: "행",
  Tool: "도구",
  Variable: "변수",
};

const GROUP_KO: Record<string, string> = {
  Advanced: "고급",
  Buttons: "버튼",
  Columns: "열",
  Conditions: "조건",
  "Conversation Context": "대화 컨텍스트",
  Items: "항목",
  "Knowledge Base (RAG)": "지식 베이스 (RAG)",
  "MCP Servers": "MCP 서버",
  Memory: "메모리",
  "Multi Turn Settings": "멀티턴 설정",
  "Presentation Tools": "프레젠테이션 도구",
  "Retry Settings": "재시도 설정",
  Rows: "행",
  "System Context": "시스템 컨텍스트",
};

const OPTION_LABEL_KO: Record<string, string> = {
  "Admin or Above": "관리자 이상",
  Ascending: "오름차순",
  Card: "카드",
  Continue: "계속",
  Danger: "위험",
  Descending: "내림차순",
  "Dynamic (from data)": "동적 (데이터 기반)",
  "Dynamic (from input)": "동적 (입력 기반)",
  "Editor or Above": "편집자 이상",
  "Full History": "전체 히스토리",
  "Hand Off to Staff": "담당자에게 넘기기",
  Image: "이미지",
  "Last N — inject most recent N turns":
    "최근 N — 가장 최근 N개 턴 주입",
  "Last N Messages": "최근 N개 메시지",
  "Manual — use Conversation Context fields":
    "Manual — 대화 컨텍스트 필드 사용",
  "Messages — prepend to LLM messages":
    "메시지 — LLM 메시지 앞쪽에 주입",
  Minimal: "최소",
  "Persistent — summary buffer + cross-session memory":
    "Persistent — 요약 버퍼 + 세션 간 메모리",
  "Persistent — cross-session memory recall + extraction":
    "Persistent — 세션 간 메모리 회수 + 추출",
  "Summary Buffer — rolling token-budget summary":
    "Summary Buffer — 토큰 예산 기반 롤링 요약",
  "Multi Turn (Conversation)": "멀티턴 (대화)",
  None: "없음",
  "None — system + user prompt only":
    "없음 — 시스템 + 사용자 프롬프트만 사용",
  Outline: "외곽선",
  Primary: "기본",
  Secondary: "보조",
  "Single Turn": "싱글턴",
  "Static (manual)": "정적 (수동)",
  "Static Items": "정적 항목",
  "System Text — append to system prompt":
    "시스템 텍스트 — 시스템 프롬프트에 덧붙임",
  "Thread — inject full thread": "스레드 — 전체 스레드 주입",
  "Wait for Approval": "승인을 받아 이어서 처리",
  "Current time (ISO 8601 with offset)":
    "현재 시각 (ISO 8601, 오프셋 포함)",
  "Timezone (IANA + UTC offset)": "타임존 (IANA + UTC 오프셋)",
  "Workspace id / name": "워크스페이스 ID / 이름",
  "Node id / label / type": "노드 ID / 라벨 / 유형",
};

/**
 * Backend `warningRules` / `validateConfig` 가 반환하는 검증 메시지의 ko 매핑.
 * 캔버스 노드 배지(`getConfigSummary`)와 어시스턴트 review 출력에서 영문 SoT
 * 를 ko 로 표시할 때 사용한다. 신규 검증 메시지를 추가할 때마다 영문 원문 →
 * 한국어 매핑을 함께 등록한다.
 */
/** @internal — exported for parity guard (`__tests__/backend-labels.test.ts`). */
export const WARNING_KO: Record<string, string> = {
  "At least one case must be added.": "최소 1개 이상의 case 를 추가해야 합니다.",
  "At least one category must be added.": "하나 이상의 카테고리를 추가해야 합니다.",
  "At least one column must be defined.": "컬럼을 1개 이상 정의해야 합니다.",
  "At least one condition must be added.": "최소 1개 이상의 조건을 추가해야 합니다.",
  "At least one extraction field must be defined.": "하나 이상의 추출 필드를 정의해야 합니다.",
  "At least one field must be defined.": "최소 1개 이상의 필드를 정의해야 합니다.",
  "At least one modification must be added.": "최소 1개 이상의 변경을 추가해야 합니다.",
  "At least one transform operation must be added.": "하나 이상의 변환 작업을 추가해야 합니다.",
  "At least one variable must be defined.": "최소 1개 이상의 변수를 정의해야 합니다.",
  "Array field must be entered.": "배열 필드를 입력해야 합니다.",
  "Body must be entered.": "본문을 입력해야 합니다.",
  "Body of the code to run must be entered.": "실행할 코드를 입력해야 합니다.",
  "Chart type must be selected.": "차트 타입을 선택해야 합니다.",
  "Conditions are limited to 20 entries.": "Conditions 는 최대 20개까지 추가할 수 있습니다.",
  "Database integration must be selected.": "Database integration 을 선택해야 합니다.",
  "Email integration must be selected.": "Email integration 을 선택해야 합니다.",
  "Either System Prompt or User Prompt must be entered.": "System Prompt 또는 User Prompt 중 하나는 입력해야 합니다.",
  "Fan-out input to N branches. Each branch runs concurrently when PARALLEL_ENGINE=v1, otherwise sequentially in topological order.":
    "N 개의 분기로 입력을 fan-out 합니다. PARALLEL_ENGINE=v1 일 때 각 분기가 동시 실행되며, 그렇지 않으면 토폴로지 순서로 순차 진행됩니다.",
  "Field path must be entered.": "Field path 를 입력해야 합니다.",
  "First condition's field must be entered.": "첫 번째 조건의 필드를 입력해야 합니다.",
  "First modification's target variable must be selected.": "첫 번째 변경의 대상 변수를 선택해야 합니다.",
  "First variable's name must be entered.": "첫 번째 변수의 이름을 입력해야 합니다.",
  "In Dynamic mode, a Title field must be entered.": "Dynamic 모드에서는 Title 필드를 입력해야 합니다.",
  "In Single Turn mode, Input Field must be entered.": "Single Turn 모드에서는 Input Field 를 입력해야 합니다.",
  "In Static mode, at least one slide must be added.": "Static 모드에서는 최소 1개 이상의 슬라이드를 추가해야 합니다.",
  "In Value mode, Switch Value must be entered.": "Value 모드에서는 Switch Value 를 입력해야 합니다.",
  "Input field must be entered.": "Input 필드를 입력해야 합니다.",
  "Input Field must be entered.": "Input Field 를 입력해야 합니다.",
  "Integration must be selected.": "Integration 을 선택해야 합니다.",
  "Integration must be selected when using Integration auth.": "Integration 인증을 사용하려면 integration 을 선택해야 합니다.",
  "LLM provider or model must be selected (auto-handled by the canvas when a workspace default provider is configured).":
    "LLM provider 또는 model 을 선택해야 합니다 (workspace 기본 provider 가 설정된 경우 캔버스에서 자동 처리).",
  "Merge strategy must be selected.": "Merge strategy 를 선택해 주세요.",
  "Merge partialOnTimeout has no effect — Merge never times out, so there are no partial inputs to merge. Turn it off.":
    "Merge partialOnTimeout 은 동작하지 않아요. Merge 에는 타임아웃이 없어서 일부만 병합할 입력도 없어요. 이 설정을 꺼 주세요.",
  "Merge timeout has no effect — Merge runs only after every connected input has finished, so there is nothing to wait for. Set it to 0.":
    "Merge timeout 은 동작하지 않아요. Merge 는 연결된 입력이 모두 끝난 뒤에 실행돼서 기다릴 대상이 없어요. 0 으로 설정해 주세요.",
  "Merge strategy 'first' does not pick the first input to arrive. It keeps the input from the connected node whose ID sorts first, which can change when nodes are copied.":
    "Merge strategy 'first' 는 먼저 도착한 입력을 고르지 않아요. 연결된 노드 가운데 ID 가 가장 앞서는 노드의 입력을 남겨요. 노드를 복사하면 이 순서가 바뀔 수 있어요.",
  "Merge strategy 'append' works the same as 'wait_all': it keeps every input.":
    "Merge strategy 'append' 는 'wait_all' 과 똑같이 동작해요. 입력을 모두 남겨요.",
  "Mode must be either static or dynamic.": "Mode 는 static 또는 dynamic 이어야 합니다.",
  "Multi Turn mode requires System Prompt.": "Multi Turn 모드에서는 System Prompt 가 필요합니다.",
  "Operation must be selected.": "Operation 을 선택해야 합니다.",
  "Procedure book must be selected.": "절차집을 선택해야 합니다.",
  "Recipient (To) must include at least one address.": "수신자 (To) 를 한 명 이상 입력해야 합니다.",
  "Resource must be selected.": "Resource 를 선택해야 합니다.",
  "Resource / operation not selected": "Resource / operation 미선택",
  "SQL query must be entered.": "SQL query 를 입력해야 합니다.",
  "Subject must be entered.": "제목을 입력해야 합니다.",
  "Target workflow must be selected.": "실행할 워크플로우를 선택해야 합니다.",
  "Template body must be 50,000 characters or fewer.": "Template 본문은 50,000자를 넘을 수 없습니다.",
  "Template body must be entered.": "Template 본문을 입력해야 합니다.",
  "URL must be entered.": "URL 을 입력해야 합니다.",
  "X-axis field must be entered.": "X축 필드를 입력해야 합니다.",
  // send-email validator 메시지 (2026-05-19 array-only 정준화 — spec
  // 4-nodes/4-integration/3-send-email.md §8.1).
  "bcc must be an array of email addresses": "BCC 는 이메일 주소 배열이어야 합니다.",
  "cc must be an array of email addresses": "CC 는 이메일 주소 배열이어야 합니다.",
  "to is required and must be a non-empty array of email addresses": "수신자(To) 는 최소 1명 이상의 이메일 주소 배열이어야 합니다.",
  "Y-axis field must be entered.": "Y축 필드를 입력해야 합니다.",
  "branchCount must be a value between 2 and 16.": "branchCount는 2 이상 16 이하의 값이어야 합니다.",
  "branchCount must be an integer.": "branchCount는 정수여야 합니다.",
  "branchCount must be a number.": "branchCount는 숫자여야 해요.",
  "maxConcurrency must be a number.": "maxConcurrency는 숫자여야 합니다.",
  "maxConcurrency must be a value between 0 and 16 (0 = unlimited).":
    "maxConcurrency는 0 이상 16 이하의 값이어야 합니다 (0 = 제한 없음).",
  "maxConcurrency must be an integer.": "maxConcurrency는 정수여야 합니다.",
  "waitAll must be a boolean.": "waitAll는 boolean이어야 합니다.",
  // 캔버스 저장을 거부하는 고정 문구(CLE-WF-EDITOR 「저장이 거부되거나 실패할 때」). 저장 실패 토스트가 보인다.
  // `backend-labels.test.ts` 가 서버 소스와 대조하는 목록에도 함께 올린다.
  "Container node not found in this canvas": "이 노드가 들어 있던 컨테이너 노드가 캔버스에 없어요.",
  "Tool owner node not found in this canvas": "이 노드를 도구로 쓰던 노드가 캔버스에 없어요.",
  "Source node not found in this canvas": "연결선이 시작하는 노드가 캔버스에 없어요.",
  "Target node not found in this canvas": "연결선이 끝나는 노드가 캔버스에 없어요.",
  "Node id is already used by another workflow":
    "다른 워크플로우의 노드와 ID 가 겹쳐요. 이 노드를 지우고 다시 추가해 주세요.",
  "Integration not found": "쓸 수 없는 통합이에요. 통합을 다시 골라 주세요.",
  "Procedure book not found": "절차집을 찾을 수 없어요. 절차집을 다시 골라 주세요.",
  "Select an HTTP integration for this connection.": "HTTP 통합을 골라 주세요.",
  "Select a Cafe24 integration for this connection.": "Cafe24 통합을 골라 주세요.",
  "Select a MakeShop integration for this connection.": "MakeShop 통합을 골라 주세요.",
  "Select an email integration for this connection.": "이메일 통합을 골라 주세요.",
  "Select a webhook integration for this connection.": "웹훅 통합을 골라 주세요.",
  "Select an MCP integration for this connection.": "MCP 통합을 골라 주세요.",
  "Select an HTTP integration that has a base URL.": "기준 URL 이 있는 HTTP 통합을 골라 주세요.",
  "Expressions are not allowed here. Only the two model ID fields accept expressions.":
    "표현식을 쓸 수 없는 항목이에요. 표현식은 모델 ID 두 항목에만 쓸 수 있어요.",
  "Unknown connection key. Use http, cafe24, makeshop, email, webhook or mcp.":
    "알 수 없는 연결 키예요. http, cafe24, makeshop, email, webhook, mcp 중 하나를 써 주세요.",
  "Not a workflow label. Use 1 to 40 letters, digits, spaces, _ or -, starting and ending with a letter or digit.":
    "워크플로우 이름표 형식이 아니에요. 글자 · 숫자 · 빈칸 · _ · - 로 40자까지 쓰고 글자나 숫자로 시작하고 끝나야 해요.",
  "Must be a UUID.": "UUID 형식이어야 해요.",
  'Parameter name "identity" is reserved. Use a different name.':
    '"identity" 는 쓸 수 없는 파라미터 이름이에요. 다른 이름을 써 주세요.',
  "Workflow must contain a Manual Trigger node": "수동 트리거 노드가 있어야 해요.",
  "Workflow cannot contain more than one Manual Trigger node":
    "수동 트리거 노드는 하나만 둘 수 있어요.",
};

// Accepts both the display label (Trigger / Logic / ...) emitted by
// `NODE_CATEGORIES` and the lowercase id (trigger / logic / ...) stored on
// `NodeDefinition.category` so either rendering shape works.
const NODE_CATEGORY_KO: Record<string, string> = {
  AI: "AI",
  Data: "데이터",
  Flow: "플로우",
  Integration: "통합",
  Logic: "로직",
  Presentation: "표시",
  Trigger: "트리거",
  ai: "AI",
  data: "데이터",
  flow: "플로우",
  integration: "통합",
  logic: "로직",
  presentation: "표시",
  trigger: "트리거",
};

const NODE_PORT_LABEL_KO: Record<string, string> = {
  Background: "백그라운드",
  Body: "본문",
  Default: "기본",
  Done: "완료",
  Emit: "방출",
  Error: "오류",
  False: "False",
  Input: "입력",
  Main: "메인",
  Match: "일치",
  Output: "출력",
  Success: "성공",
  True: "True",
  Unmatched: "미일치",
};

/** @internal — exported for parity guard (`__tests__/backend-labels.test.ts`). */
export const NODE_LABEL_KO: Record<string, string> = {
  "AI Agent": "AI 에이전트",
  Background: "백그라운드",
  Cafe24: "Cafe24",
  Carousel: "캐러셀",
  Chart: "차트",
  Code: "코드",
  Database: "데이터베이스",
  Filter: "필터",
  ForEach: "ForEach",
  Form: "폼",
  "HTTP Request": "HTTP 요청",
  "If/Else": "If/Else",
  "Information Extractor": "정보 추출기",
  Loop: "반복",
  MakeShop: "MakeShop",
  "Manual Trigger": "수동 트리거",
  Map: "Map",
  Merge: "병합",
  Parallel: "병렬",
  "Send Email": "이메일 발송",
  "SOP Agent": "SOP 에이전트",
  Split: "분할",
  "Sub-Workflow": "서브 워크플로우",
  Switch: "분기",
  Table: "테이블",
  Template: "템플릿",
  "Text Classifier": "텍스트 분류기",
  Transform: "변환",
  Variable: "변수",
  "Set Variable": "변수 설정",
};

/** @internal — exported for parity guard (`__tests__/backend-labels.test.ts`). */
export const NODE_DESCRIPTION_KO: Record<string, string> = {
  "Chat with LLM using KB search and MCP server tools":
    "KB 검색과 MCP 서버 도구를 활용해 LLM과 대화",
  "Run downstream branch in background without blocking the main flow":
    "메인 플로우를 막지 않고 하위 분기를 백그라운드로 실행",
  "Call any Cafe24 Admin API endpoint via resource/operation":
    "Cafe24 Admin API 엔드포인트를 resource/operation 으로 호출",
  "Call any MakeShop Shop API endpoint via resource/operation":
    "MakeShop Shop API 엔드포인트를 resource/operation 으로 호출",
  "Display as slides": "슬라이드로 표시",
  "Visualize as chart": "차트로 시각화",
  "Run JavaScript code": "JavaScript 코드 실행",
  "Execute SQL queries": "SQL 쿼리 실행",
  "Filter array by conditions": "조건으로 배열 필터링",
  "Iterate over array": "배열을 순회",
  "User input form": "사용자 입력 폼",
  "Make HTTP requests": "HTTP 요청 보내기",
  "Conditional branching": "조건 분기",
  "Extract structured data from text": "텍스트에서 구조화된 데이터 추출",
  "Repeat N times": "N번 반복",
  "Start point for manual workflow execution": "수동 워크플로우 실행 시작점",
  "Transform array items via body subgraph":
    "본문 서브그래프로 배열 항목 변환",
  "Combine inputs": "입력 병합",
  "Fan-out input to N branches. Each branch runs concurrently when PARALLEL_ENGINE=v1, otherwise sequentially in topological order.":
    "입력을 N 개 분기로 fan-out. PARALLEL_ENGINE=v1 일 때 각 분기가 동시 실행되며, 그렇지 않으면 토폴로지 순서로 순차 진행됩니다.",
  "Send emails via SMTP": "SMTP 로 이메일 발송",
  "Split array items": "배열 항목 분할",
  "Multi-path branching": "다중 경로 분기",
  "Display as table": "테이블로 표시",
  "Render templates": "템플릿 렌더링",
  "Classify text into categories": "텍스트를 카테고리로 분류",
  "Handles requests by your approved procedures":
    "정해 둔 절차대로 응대하고 처리합니다",
  "Transform data": "데이터 변환",
  "Declare variables": "변수 선언",
  "Modify variables": "변수 변경",
  "Call another workflow": "다른 워크플로우 호출",
};

/**
 * Backend error 코드 → 한국어 메시지 (i18n Principle 3-C). 키 = UPPER_SNAKE
 * 에러 코드 (메시지가 throw-site 별로 달라 코드를 안정 키로 사용). 값은 `{{name}}`
 * 보간 placeholder 를 가질 수 있다. 등록 안 된 코드는 영문 fallback (graceful).
 *
 * P3-C-2 가드(`backend-labels.test.ts`)가 user-facing 등록 코드의 매핑 존재를
 * 강제한다. `ErrorCode` enum 전체가 아니라 사용자 노출 빈도순 점진 확장.
 */
export const ERROR_KO: Record<string, string> = {
  GRAPH_VALIDATION_FAILED:
    "워크플로우 그래프 검증에 실패했어요. 캔버스의 오류 배지를 확인해 주세요.",
  // 공용 @WorkspaceId() 데코레이터 — X-Workspace-Id 헤더·JWT workspaceId 둘 다 없을 때
  // (canonical, spec/5-system/3-error-handling.md §1.3). 다수 엔드포인트 공통.
  WORKSPACE_ID_REQUIRED:
    "요청에 워크스페이스 정보가 없어요. 다시 로그인하거나 워크스페이스를 선택해 주세요.",
  // PR2a — §8 active-running 누적 타임아웃 에러코드 (spec/5-system/4-execution-engine.md §8).
  // wall-clock 이 아닌 active 세그먼트 누적 시간(waiting_for_input 제외) 기준.
  EXECUTION_TIME_LIMIT_EXCEEDED:
    "실행 시간 한도(최대 active 실행 누적 시간)를 초과했어요.",
  // Background 본문에서 입력을 기다려야 하는 노드의 사유(CLE-EXEC-CONTAINER-BG 「본문의 입력 대기」).
  // 실패가 아니다. 본문 카드가 `skipped` 행 아래에 보인다. 노드 라벨은 백엔드 영문 `message` 에만 있다.
  BACKGROUND_BODY_INPUT_WAIT:
    "사용자 입력을 기다려야 하는 노드를 만나 본문을 여기서 끝냈어요. Background 본문에서는 입력을 기다릴 수 없어요.",
  // 서버가 멈춰 끝나지 못한 노드 실행의 사유(CLE-EXEC-RECOVERY-RESTORE 「Background 본문의 행」, 안전 종료).
  SERVER_INTERRUPTED: "실행하던 서버가 멈춰서 끝나지 못했어요.",
  // 결과를 기다리며 부른 자식 실행의 코드 넷(CLE-EXEC-AWAIT). 실행 상세와 노드 행에 보인다.
  CALLED_EXECUTION_INPUT_WAIT:
    "다른 실행이 결과를 기다리는 실행에서는 사용자 입력을 받을 수 없어요. 입력을 기다리는 노드를 만나 여기서 끝냈어요.",
  CALLER_WAIT_TIMEOUT: "이 실행을 부른 쪽의 제한 시간이 지나서 멈췄어요.",
  CALLER_ENDED: "이 실행을 부른 실행이 먼저 끝나서 멈췄어요.",
  CALLER_LOST: "이 실행의 결과를 기다리던 서버가 멈춰서 실행을 끝냈어요.",
  // PR1 — 통합 모델 설정(ModelConfig) 에러 코드 (spec/2-navigation/6-config.md).
  MODEL_CONFIG_INVALID:
    "모델 설정 값이 올바르지 않아요. 입력 내용을 확인해 주세요.",
  MODEL_CONFIG_NOT_FOUND:
    "해당 모델 설정을 찾을 수 없어요.",
  ENCRYPTION_KEY_MISSING:
    "암호화 키가 설정되어 있지 않아요. 관리자에게 문의해 주세요.",
  // CLE-NODE-INT-COMMON-ERROR — SSRF 가드(전 인증 방식 공통). 내부망·클라우드 메타데이터
  // 주소 차단. self-host 가 사설망에 정당 접근해야 하면 ALLOW_PRIVATE_HOST_TARGETS.
  HTTP_BLOCKED:
    "보안 정책(SSRF 방지)에 의해 해당 주소로의 요청이 차단됐어요. 내부망·loopback·클라우드 메타데이터 주소는 기본 차단되며, 자체 호스팅 환경에서 사설망 접근이 필요하면 관리자가 ALLOW_PRIVATE_HOST_TARGETS 를 설정해야 해요.",
  // CLE-NODE-INT-COMMON-ERROR — DB Query SSRF 가드(HTTP_BLOCKED 대칭). DB host 가
  // 사설/loopback 으로 해석되면 차단. self-host RDS 등은 ALLOW_PRIVATE_HOST_TARGETS.
  DB_HOST_BLOCKED:
    "보안 정책(SSRF 방지)에 의해 해당 데이터베이스 호스트로의 연결이 차단됐어요. 내부망·loopback 주소는 기본 차단되며, 자체 호스팅 DB 에 사설망으로 접근해야 하면 관리자가 ALLOW_PRIVATE_HOST_TARGETS 를 설정해야 해요.",
  // code 노드 실행 에러 코드 (SUMMARY#1 — isolated-vm 전환으로 신규/변경).
  CODE_TIMEOUT:
    "설정된 타임아웃을 초과했어요. 코드 실행 시간을 줄이거나 타임아웃 값을 늘려보세요.",
  CODE_EXECUTION_FAILED:
    "코드 실행 중 오류가 발생했어요. 에러 메시지와 스택을 확인해 주세요.",
  CODE_MEMORY_LIMIT:
    "코드 실행 중 메모리 한도를 초과했어요.",
  // chat-channel API 에러 코드 (spec/5-system/15-chat-channel.md §5.4 실패 응답).
  // 사용자가 채팅 채널 트리거 설정·봇 토큰 회전 시 노출. 영문 SoT 는 각 throw-site.
  INVALID_BOT_TOKEN:
    "봇 토큰이 올바르지 않아요. 새 봇 토큰을 입력해 주세요.",
  // **`TRIGGER_NOT_FOUND` 는 chat-channel API 의 코드가 아니다** — 위 주석 블록 안에 섞여
  // 있었지만, 이 코드의 유일한 발신처는 `hooks.service.ts` 의 **인입 webhook** 경로다
  // (`spec/data-flow/10-triggers.md`). 트리거 REST API 의 404 는 `RESOURCE_NOT_FOUND` 이고
  // `triggers.controller.ts` 의 `@ApiNotFoundResponse` 가 그렇게 선언한다. 메시지 문면이
  // "웹훅 엔드포인트" 인 것이 원래 귀속을 이미 말하고 있었다.
  // 형제 테스트(`backend-labels.test.ts` 의 `CHAT_CHANNEL_CODES` 위 주석)는 처음부터 맞게
  // 적고 있어서, 한 축의 두 주석이 서로를 반증하는 상태였다.
  TRIGGER_NOT_FOUND:
    "해당 웹훅 엔드포인트를 찾을 수 없어요.",
  // 아래부터 다시 chat-channel API 코드 (spec §5.4).
  CHAT_CHANNEL_NOT_CONFIGURED:
    "이 트리거에는 채팅 채널이 설정되어 있지 않아요.",
  CHAT_CHANNEL_PROVIDER_UNKNOWN:
    "알 수 없는 채팅 채널 제공자예요. 지원되는 제공자를 선택해 주세요.",
  CHAT_CHANNEL_ENDPOINT_REQUIRED:
    "채팅 채널 트리거에는 콜백 URL(엔드포인트 경로)이 필요해요.",
  // setupChannel(봇 토큰 회전 등) 실패 — provider 가 **자격 증명을 거부** (spec §5.4).
  // 401/403 을 문구에서 뺀 이유: 분류 기준이 transport 가 아니다 (R-CC-23). Slack 은 이 거부를
  // HTTP 200 + `{ok:false,error:'invalid_auth'}` 로, Discord 는 verify_key 불일치로 알린다 —
  // 그 사용자에게 "401/403" 은 화면에도 로그에도 없는 숫자다.
  BOT_TOKEN_INVALID:
    "봇 토큰이 제공자에게 거부됐어요. 토큰을 확인해 주세요.",
  // setupChannel 의 기타 실패(5xx·네트워크 등) → 502 (spec §5.4).
  CHAT_CHANNEL_SETUP_FAILED:
    "채팅 채널 설정에 실패했어요. 잠시 후 다시 시도하거나 토큰·설정을 확인해 주세요.",
  // A-1 typed-error — continuation ack generic fallback (§7.5.2 spec). defense-in-depth:
  // frontend localizes via execution-error-codes.ts map, but ERROR_KO provides a fallback
  // path for any consumer that routes errorCode through translateBackendError.
  EXECUTION_INTERNAL_ERROR:
    "요청을 처리하는 중 문제가 발생했어요. 잠시 후 다시 시도해 주세요.",
  // A-1 typed-error — submit_message 길이 초과 (MessageTooLongError §7.5.2).
  EXECUTION_MESSAGE_TOO_LONG:
    "메시지가 너무 길어요. 더 짧게 작성해 주세요.",
  // AI 에이전트의 막힌 빈 답(CLE-NODE-AGENT-ERROR 「막힌 빈 답」) · 정보 추출기의 형식 오류와 불완전한 답 · 텍스트
  // 분류기의 불완전한 답 · SOP 에이전트의 빈 답이 함께 쓰는 코드다. 원인이 서로 달라 하나로 단정하지 않는다. 원인은 백엔드 영문 `message` 에 있다.
  LLM_RESPONSE_INVALID:
    "모델이 쓸 수 있는 답을 돌려주지 않았어요. 입력이나 프롬프트를 바꾸거나 다른 모델을 골라 다시 실행해 주세요.",
  // SOP 에이전트 노드의 error 포트 코드 다섯 (CLE-NODE-SOP-EXEC 「에러 코드」). 모두 retryable: false.
  SOP_BOOK_NOT_FOUND:
    "절차집을 찾을 수 없어요. 지워졌거나 이 워크스페이스에 없는 절차집이에요. 설정 패널에서 절차집을 다시 골라 주세요.",
  SOP_BOOK_NOT_APPROVED:
    "절차집에 승인된 버전이 없어요. 절차집을 승인한 뒤 다시 실행해 주세요.",
  // 보간 없는 고정 문구다. 보간 값은 백엔드가 `params` 로 보낸 것만 쓰는데(CLE-UI-I18N-BACKEND
  // 규칙 5 「끼워 넣기 계약」) 이 코드는 빠진 서비스를 `details.service` · `details.cause` 로만 싣는다.
  SOP_CONNECTION_MISSING:
    "절차집이 쓰는 서비스의 연결이 없거나 쓸 수 없어요. 설정 패널의 연결 묶음에서 고른 통합을 확인해 주세요.",
  // 이름표와 까닭은 `details` 에만 있어서 위와 같이 보간하지 않는다.
  SOP_WORKFLOW_MISSING:
    "절차집이 부르는 워크플로우를 고르지 않았거나 찾을 수 없어요. 설정 패널의 워크플로우 묶음에서 이름표마다 고른 워크플로우를 확인해 주세요.",
  SOP_TURN_FAILED:
    "대화 턴을 처리하다 예상하지 못한 문제가 생겼어요. 문제가 계속되면 관리자에게 문의해 주세요.",
  // SOP 도구 실행기 코드 23개 (CLE-SOP-TOOL-OWNER 「실행기 코드」, 카탈로그 CLE-API-ERRCODES-SOP §6.27).
  // 노드 error 포트가 아니라 처리 넘김 출력 `detail.code` 와 추적 이벤트 `tool_call` 에 실린다.
  // 백엔드가 `params` 를 보내지 않으므로 보간 없는 고정 문장이다. 분류 7개와 코드별 짧은 표기는
  // 「절차 추적」 탭 사전(`editor.sopTrace.errorClass` · `editor.sopTrace.toolCode`)에 있다.
  // 백엔드 `sop/tool/sop-tool-codes.ts` 와 키가 어긋나면 `backend-labels.test.ts` 대조가 잡는다.
  SOP_TOOL_NOT_FOUND: "요청한 대상을 찾을 수 없어요.",
  SOP_TOOL_INVALID_INPUT:
    "도구에 넘긴 값이 도구 계약의 입력 규격과 맞지 않아요.",
  SOP_TOOL_REJECTED: "연결된 서비스가 요청을 거절했어요.",
  SOP_TOOL_ALREADY_APPLIED:
    "대상이 이미 접수된 상태라 요청을 보내지 않았어요.",
  SOP_TOOL_AUTH_FAILED:
    "연결이나 설정에 문제가 있어 도구를 쓸 수 없어요. 통합 연결과 도구 설정을 확인해 주세요.",
  SOP_TOOL_SCOPE_MISSING:
    "연결에 이 도구가 쓰는 권한 범위가 없어요. 연결 설정에서 권한 범위를 확인해 주세요.",
  SOP_TOOL_ROLE_DENIED: "호출한 쪽의 역할로는 이 도구를 쓸 수 없어요.",
  SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH:
    "고객이 연결된 쇼핑몰의 회원인지 확인할 수 없어요. 고객 식별 정보와 통합 연결의 쇼핑몰 ID 를 확인해 주세요.",
  SOP_TOOL_CONTRACT_NOT_FOUND:
    "승인된 절차집 버전이나 그 안의 도구 계약을 찾을 수 없어요.",
  SOP_TOOL_NO_CONNECTION:
    "이 도구가 쓰는 서비스의 연결이 없어요. 설정 패널의 연결 묶음에서 그 서비스의 통합을 골라 주세요.",
  SOP_TOOL_NO_WORKFLOW:
    "이 도구가 부를 워크플로우를 고르지 않았거나 찾을 수 없어요. 설정 패널의 워크플로우 묶음에서 골라 주세요.",
  SOP_TOOL_WORKFLOW_NOT_CALLABLE:
    "고른 워크플로우를 도구로 부를 수 없어요. 입력을 기다리는 노드가 있거나 워크플로우끼리 부르는 단계가 너무 깊지 않은지 확인해 주세요.",
  SOP_TOOL_BINDING_INVALID:
    "도구 바인딩이 올바르지 않거나 쓸 수 없는 조합이에요. 절차집의 도구 바인딩을 고친 뒤 다시 승인해 주세요.",
  SOP_TOOL_CALL_INVALID:
    "쓰기 도구 계약에 실행 키가 없어 요청을 보내지 않았어요.",
  SOP_TOOL_SEARCH_NOT_CONFIGURED:
    "안내 문서 검색을 쓸 수 없어요. 절차집의 임베딩 설정이나 이 노드가 고른 지식 저장소를 확인해 주세요.",
  SOP_TOOL_UNAVAILABLE:
    "연결된 서비스를 잠시 쓸 수 없어요. 잠시 뒤 다시 시도해 주세요.",
  SOP_TOOL_TIMEOUT: "도구 호출이 제한 시간 안에 끝나지 않았어요.",
  SOP_TOOL_TARGET_BUSY:
    "다른 요청이 같은 대상을 처리하는 중이에요. 잠시 뒤 다시 시도해 주세요.",
  SOP_TOOL_LEDGER_UNAVAILABLE:
    "호출 기록을 남기지 못해 요청을 보내지 않았어요. 잠시 뒤 다시 시도해 주세요.",
  SOP_TOOL_SEARCH_UNAVAILABLE: "안내 문서 검색을 잠시 쓸 수 없어요.",
  SOP_TOOL_UNKNOWN_OUTCOME:
    "요청이 처리됐는지 알 수 없어요. 다시 보내기 전에 서비스에서 실제 상태를 확인해 주세요.",
  SOP_TOOL_ALREADY_STARTED:
    "같은 실행 키의 요청이 이미 시작됐고 결과를 알 수 없어요. 서비스에서 실제 상태를 확인해 주세요.",
  SOP_TOOL_OUTPUT_MISMATCH:
    "서비스 응답이 도구 계약의 출력 규격과 맞지 않아요.",
};

/**
 * 지식 저장소 문서의 처리 에러 문구 → 한국어(CLE-KB-EMBED-REPROC 「실패 문구」). 서버는 정해진 영문 문구만 저장한다.
 * 모델 호출 에러의 문구는 LLM 서비스의 것이고 `Connection test failed…` 는 앞선 버전이 저장한 문서에 남아 있다.
 */
export const DOCUMENT_ERROR_KO: Record<string, string> = {
  "This PDF is password-protected. Remove the password and upload it again.":
    "암호가 걸린 PDF 예요. 암호를 풀어 다시 올려 주세요.",
  "This PDF could not be read. The file may be damaged.":
    "PDF 를 읽지 못했어요. 파일이 깨졌을 수 있어요.",
  "This PDF has more than 2,000 pages. Split it into smaller files and upload them again.":
    "PDF 가 2,000쪽을 넘어요. 파일을 나눠 다시 올려 주세요.",
  "This PDF took too long to read. Split it into smaller files and upload them again.":
    "PDF 를 읽는 데 너무 오래 걸려요. 파일을 나눠 다시 올려 주세요.",
  "This PDF needs too much memory to read. Split it into smaller files and upload them again.":
    "PDF 를 읽는 데 메모리가 너무 많이 들어요. 파일을 나눠 다시 올려 주세요.",
  "The embedding size does not match this knowledge base. Re-embed the whole knowledge base.":
    "임베딩 차원이 이 지식 저장소와 맞지 않아요. 지식 저장소 전체를 재임베딩해 주세요.",
  "The embedding model returned an empty vector. Check the model settings.":
    "임베딩 모델이 빈 벡터를 돌려줬어요. 모델 설정을 확인해 주세요.",
  "Recovered from stuck processing state at boot":
    "처리하다 멈춘 문서라서 서버가 다시 시작할 때 처음부터 처리해요.",
  "Document processing failed. Try again later or check the model settings.":
    "문서를 처리하지 못했어요. 잠시 뒤 다시 시도하거나 모델 설정을 확인해 주세요.",
  "Authentication failed. Please check your API key.":
    "모델 서비스가 API 키를 받아들이지 않았어요. API 키를 확인해 주세요.",
  "Access denied. Please check your API key permissions.":
    "모델 서비스가 접근을 거부했어요. API 키의 권한을 확인해 주세요.",
  "Model or endpoint not found. Please check your configuration.":
    "모델이나 접속 주소를 찾을 수 없어요. 모델 설정을 확인해 주세요.",
  "Rate limit exceeded. Please try again later.":
    "모델 서비스의 요청 한도를 넘었어요. 잠시 뒤 다시 시도해 주세요.",
  "Connection timed out. Please check your network or endpoint URL.":
    "모델 서비스가 제한 시간 안에 응답하지 않았어요. 네트워크나 접속 주소를 확인해 주세요.",
  "Connection refused. Please check your endpoint URL.":
    "모델 서비스에 연결하지 못했어요. 접속 주소를 확인해 주세요.",
  "Could not resolve hostname. Please check your endpoint URL.":
    "모델 서비스의 접속 주소를 찾을 수 없어요. 접속 주소를 확인해 주세요.",
  "Connection test failed. Please check your configuration.":
    "문서를 처리하지 못했어요. 잠시 뒤 다시 시도하거나 모델 설정을 확인해 주세요.",
};

/**
 * graphWarningRule ruleId → 한국어 메시지 템플릿 (i18n Principle 3-C). 동적 보간
 * 값은 `GraphWarningRuleResult.params` 로 전달되어 `{{name}}` 에 대응한다. 영문
 * `message` 는 SoT/fallback. P3-C-1 가드가 등재된 모든 ruleId 의 매핑을 강제한다.
 */
export const GRAPH_WARNING_KO: Record<string, string> = {
  "parallel:nested-depth-exceeded":
    '병렬 노드 "{{node}}" 의 분기 안에 중첩된 병렬 "{{child}}" 가 있고, 그 분기 안에 또 다른 병렬 "{{grand}}" 가 있어요. 병렬 중첩은 2단계까지만 지원해요.',
  "parallel:nested-concurrency-cap":
    '병렬 "{{node}}"(동시 실행 {{outerEffective}}) 안의 중첩 병렬 "{{child}}"(동시 실행 {{innerEffective}}) 를 곱하면 {{product}} 으로 한도 {{cap}} 을 넘어요. 실행 시 안쪽 동시 실행 수가 자동으로 줄어들어요.',
  "graph:unescapable-cycle":
    "이 순환에는 정상 경로로 빠져나갈 길이 없어서 실행이 끝나지 않을 수 있어요. 순환 안에 조건 분기처럼 포트를 골라 내보내는 노드를 두고 포트 하나를 순환 밖으로 이어 주세요.",
  // backend-only graph warning (GRAPH_WARNING_RULES_BY_TYPE 밖 — cross-node-warning
  // -rules §5 예외). P3-C-1 가드가 backend-only ruleId 목록으로 이 매핑을 강제한다.
  "ai_agent:tool-payload-budget":
    'AI 에이전트 "{{node}}" 에 연결된 도구 정의가 {{bytes}} bytes, 도구 {{toolCount}}개로 기준({{budget}} bytes 또는 도구 {{toolCountMax}}개)을 넘어요. 프롬프트가 너무 커지면 모델이 응답하지 못할 수 있어요 — MCP 서버의 enabledTools 로 노출 도구를 줄이거나 서버를 꺼 주세요.',
  // SOP 에이전트 노드 backend-only graph warning (CLE-NODE-SOP-CONFIG 「그래프 경고」).
  // params: book-not-approved → procedureBookId, connection-missing → service,
  // connection-permission → service · operations(문자열), workflow-* → workflow(이름표), workflow-params → params(문자열),
  // member-source-mismatch · knowledge-base-missing → 없음.
  "sop_agent:book-not-approved":
    "고른 절차집이 지워졌거나 아직 승인된 버전이 없어요. 절차집을 승인하거나 다른 절차집을 골라 주세요.",
  "sop_agent:connection-missing":
    "절차집이 쓰는 {{service}} 연결이 없거나 고른 통합이 지워졌어요. 설정 패널의 연결 묶음에서 {{service}} 통합을 골라 주세요.",
  "sop_agent:connection-permission":
    "{{service}} 연결에 절차집이 쓰는 operation 의 권한이 없어요: {{operations}}. 권한이 없는 operation 은 실행할 때 호출하지 않아요. 통합에 권한을 더해 다시 연결해 주세요.",
  "sop_agent:knowledge-base-missing":
    "이 노드가 찾아볼 지식 저장소를 골라 주세요. 고르지 않았거나 지워졌으면 검색 결과 없이 답해요.",
  "sop_agent:workflow-missing":
    "「{{workflow}}」에 연결할 워크플로우를 골라 주세요. 고르지 않았거나 지워졌으면 이 노드에서 대화를 시작할 수 없어요.",
  "sop_agent:workflow-waits-input":
    "「{{workflow}}」에 고른 워크플로우에 입력을 기다리는 노드가 있어서 부를 수 없어요. 그 노드를 빼 주세요.",
  "sop_agent:workflow-params":
    "「{{workflow}}」에 고른 워크플로우의 파라미터가 절차집과 맞지 않아요: {{params}}",
  // 공유 패키지 규칙(편집기가 그래프를 고칠 때마다 판정한다)
  "sop_agent:out-of-scope-not-connected":
    "범위 밖 포트를 다른 노드에 연결해 주세요. 연결하기 전에는 범위 밖 문의를 넘기지 않고 고객에게 계속 되물어요.",
  "sop_agent:member-source-mismatch":
    "웹채팅 트리거의 회원 ID 출처를 이 노드의 Cafe24 연결로 설정해 주세요. 출처가 이 쇼핑몰이 아니면 본인 확인이 필요한 도구를 쓸 수 없어요.",
};

function pickKo(
  table: Record<string, string>,
  value: string | undefined,
): string | undefined {
  if (value == null) return value;
  return table[value] ?? value;
}

export function translateBackendLabel(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(LABEL_KO, value);
}

export function translateBackendHint(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(HINT_KO, value);
}

export function translateBackendPlaceholder(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(PLACEHOLDER_KO, value);
}

export function translateBackendItemLabel(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(ITEM_LABEL_KO, value);
}

export function translateBackendGroup(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(GROUP_KO, value);
}

export function translateBackendOptionLabel(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(OPTION_LABEL_KO, value);
}

export function translateBackendWarning(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(WARNING_KO, value);
}

/** 문서 처리 에러를 화면 문구로 바꾼다. 매핑에 없는 값과 ko 가 아닌 로케일에는 저장된 문구를 그대로 돌려준다. */
export function translateDocumentError(message: string, locale: Locale): string {
  if (locale !== "ko" || !Object.hasOwn(DOCUMENT_ERROR_KO, message)) return message;
  return DOCUMENT_ERROR_KO[message];
}

/**
 * Backend error 코드 → 한국어 메시지 (i18n Principle 3-C). ko 로케일에서
 * `ERROR_KO[code]` 템플릿에 `params` 를 `{{name}}` 보간; 매핑 없거나 비-ko 면
 * `fallback`(영문 message) 을 그대로 반환 (graceful).
 */
export function translateBackendError(
  code: string,
  params: Record<string, string | number> | undefined,
  locale: Locale,
  fallback: string,
): string {
  if (locale !== "ko") return fallback;
  // 코드는 서버가 준 문자열이라 `constructor` 처럼 객체의 기본 속성 이름일 수 있다.
  if (!Object.hasOwn(ERROR_KO, code)) return fallback;
  return interpolate(ERROR_KO[code], params);
}

/**
 * 노드 에러 · 실행 에러를 화면에 보일 문구로 바꾼다. 에러 코드가 `ERROR_KO` 에 있으면 ko 로케일에서 한국어
 * 문구를, 그 밖에는 백엔드가 보낸 영문 `message` 를 돌려준다(CLE-UI-I18N-BACKEND 규칙 5). 백엔드가 노드
 * 에러에 문구에 넣을 값(`params`)을 보내지 않으므로 보간하지 않는다.
 */
export function translateNodeError(
  code: string | undefined,
  message: string,
  locale: Locale,
): string {
  return code ? translateBackendError(code, undefined, locale, message) : message;
}

/**
 * graphWarningRule 결과 → 한국어 표시 메시지 (i18n Principle 3-C). ko 로케일에서
 * `GRAPH_WARNING_KO[ruleId]` 템플릿에 `result.params` 를 `{{name}}` 보간; 매핑
 * 없거나 비-ko 면 영문 `result.message`(SoT/fallback) 반환.
 */
export function translateGraphWarning(
  result: {
    ruleId: string;
    message: string;
    params?: Record<string, string | number>;
  },
  locale: Locale,
): string {
  if (locale !== "ko") return result.message;
  const template = GRAPH_WARNING_KO[result.ruleId];
  if (template == null) return result.message;
  return interpolate(template, result.params);
}

export function translateNodeCategory(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(NODE_CATEGORY_KO, value);
}

export function translateNodeLabel(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(NODE_LABEL_KO, value);
}

export function translateNodeDescription(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(NODE_DESCRIPTION_KO, value);
}

export function translateNodePortLabel(
  value: string | undefined,
  locale: Locale,
): string | undefined {
  if (locale !== "ko") return value;
  return pickKo(NODE_PORT_LABEL_KO, value);
}
