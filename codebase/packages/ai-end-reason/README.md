# @workflow/ai-end-reason

AI 노드(AI Agent · Information Extractor · SOP 에이전트)가 생산하는 `output.result.endReason`
**값 도메인**의 단일 진실.

## 왜 있나

이 목록은 backend 가 선언하고 frontend 가 소비한다. 예전엔 frontend 가 손으로
베낀 사본을 들고 있었고, 그 사본이 backend 와 어긋날 때마다 **대화 미리보기 탭이
통째로 사라졌다** (`error`·`condition` 누락 — PR #959). 사본을 없애 drift 를
**구조적으로 불가능**하게 만든다.

## 무엇을 소유하나

| | |
|---|---|
| **소유** | endReason **값 도메인** (`AiAgentEndReason` / `InformationExtractorEndReason` / `SopAgentEndReason` / 파생 `ConversationEndReason` + 런타임 배열) |
| **소유하지 않음** | 값의 **의미·port 매핑** → `spec/4-nodes/3-ai/{1-ai-agent,3-information-extractor}.md`, SOP 에이전트는 NERV `CLE-NODE-SOP-OUTPUT` · 출력 **봉투 구조** → `spec/conventions/node-output.md` |

## 왜 노드마다 유니온이 다른가

의도적이다. IE 는 `condition` 라우팅이 없고 대신 `completed`·`max_retries` 를
갖는다. SOP 에이전트에는 사람에게 넘기는 `handoff` 와 절차집에 없는 문의를 다음 노드로
넘기는 `out_of_scope` 가 있다. 합치면 각 노드의 종결 의미가 흐려지므로 **파생 유니온**만 만든다.

## 값 추가 시

각 노드 유니온에 추가하면 `CONVERSATION_END_REASONS` 의 exhaustiveness 검사가
**컴파일 타임에** 배열 갱신을 강제한다. 배열만 고치면 `satisfies` 가 막는다.

## 빌드

```bash
npm run build
npm test
```

`codebase/backend` / `codebase/frontend` 가 workspace dep 로 import 하므로 두 앱 실행 전 build 가 선행되어야 한다.

## 사용(Exports)

```ts
import {
  AiAgentEndReason,
  InformationExtractorEndReason,
  SopAgentEndReason,
  ConversationEndReason,
  UniversalEndReason,
  CONVERSATION_END_REASONS,
} from '@workflow/ai-end-reason';
```

- `AiAgentEndReason` — AI Agent multi-turn 종결 사유 4값 (`user_ended` / `max_turns` / `condition` / `error`)
- `InformationExtractorEndReason` — Information Extractor 종결 사유 6값 (`completed` / `max_turns` / `user_ended` / `timeout` / `max_retries` / `error`)
- `SopAgentEndReason` — SOP 에이전트 종결 사유 6값 (`completed` / `handoff` / `user_ended` / `max_turns` / `out_of_scope` / `error`)
- `ConversationEndReason` — 위 세 유니온의 파생 **합집합** (손으로 유지하지 않음)
- `UniversalEndReason` — 위 세 유니온의 파생 **교집합** (`user_ended` / `max_turns` / `error`). 노드 타입을 모르는 범용 호출부(`ResumableNodeHandler` 기본 타입 인자·`isResumableNodeHandler` 가드)가 안전하게 넘길 수 있는 값만 담는다 — 손으로 유지하지 않음
- `CONVERSATION_END_REASONS` — `ConversationEndReason` 의 런타임 값 배열. frontend 가 이 배열로 `Set` 을 만들어 대화 종결 판정에 쓴다 (`output-shape.ts`)
