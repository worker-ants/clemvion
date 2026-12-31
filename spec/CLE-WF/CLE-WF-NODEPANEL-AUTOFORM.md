---
id: "CLE-WF-NODEPANEL-AUTOFORM"
title: "노드 포트와 설정 패널 — auto-form"
type: "design"
version: 5
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-WF-NODEPANEL"
ancestors: ["CLE-VISION", "CLE-WF", "CLE-WF-NODEPANEL"]
area: "CLE-WF"
content_hash: "f0e5b2db6dd0144f6bd80a3a21a1c880b265df82a31bb9509e5aaeec7d50395f"
read_as: "approved_fallback"
task: "CLE-T-SEFFPS"
source_paths: []
mirror_sha256: "8af06064e7fd94a03003dd9181a426d077cd09ea42c4695c100297f76ee98a7f"
etag: "sha256-6dcde9134e3b39648645d76fc64ba2092264c9110a13091f005f78b7ac66d2fa"
---
## 개요

이 문서는 [노드 포트와 설정 패널](CLE-WF-NODEPANEL.md) 의 하위 문서로 설정 패널 Settings 탭의 노드별 설정 폼을 그리는 방식을 정한다. 수작업 폼과 스키마 기반 auto-form(`SchemaForm`, `UiHint`) 두 트랙, UiHint 어휘, 위젯 어휘, 숫자 칸의 저장 규칙, 트랙 배정 현황을 다룬다. 패널 구성 · 공통 필드 · 에러 처리 정책 설정은 부모 문서가 정한다.

## 두 트랙

Settings 탭의 노드별 설정 폼은 두 트랙으로 그린다(`node-configs/index.tsx` 의 `NodeConfigRenderer`).

1. **수작업 폼 트랙**: `node-configs/override-registry.ts` 의 `OVERRIDE_REGISTRY` 에 등록한 노드는 직접 만든 폼 컴포넌트(`node-configs/*-configs.tsx`)로 그린다.
2. **auto-form 트랙(기본 경로)**: 등록하지 않은 노드는 백엔드 zod 스키마의 `.meta({ ui: UiHint })` 힌트를 읽어 `SchemaForm`(`auto-form/schema-form.tsx`)이 폼을 자동으로 만든다. 스키마는 `GET /api/nodes/definitions` 로 불러온다([노드 시스템 구조와 카탈로그](../CLE-NODE/CLE-NODE-ARCH.md) 의 메타데이터 API).

이 문서 본문(두 트랙 배정 · `visibleWhen` · `clearFields` 예약 키 · 수작업 폼 강제 위젯)에 대응하는 요구사항은 부모 문서의 [요구사항](CLE-WF-NODEPANEL.md#요구사항) 과 [하위 문서](CLE-WF-NODEPANEL.md#하위-문서) 절에 있다.

노드를 수작업 폼에서 auto-form 으로 옮기려면 레지스트리에서 항목을 빼고 백엔드 스키마에 충분한 `ui` 힌트를 더한다.

## UiHint 어휘

기준은 백엔드 `nodes/core/node-component.interface.ts` 의 `UiHint` 다.

| 키 | 뜻 |
| --- | --- |
| `widget` | 그릴 위젯 id([위젯 어휘](#위젯-어휘)) |
| `label` / `placeholder` / `hint` | 라벨, 플레이스홀더, 항상 보이는 캡션. `hint` 는 필드 도움말과 함께 쓸 수 있다. |
| `order` | 폼 안 정렬 순서. 작을수록 먼저 나온다. |
| `hidden` | auto-form 에서 숨긴다. 스키마 검증은 그대로 한다. |
| `visibleWhen` | 조건부 표시. `{ field, equals }`, `{ field, notEquals }`, `{ field, oneOf }` 세 형태다. `equals` 는 단일 값 엄격 비교 전용이고 배열 허용 목록은 `oneOf` 를 쓴다. |
| `required` / `requiredWhen` | UI 필수 표시(별표). `requiredWhen` 은 `{ field, equals }` 한 형태이고 `equals` 는 단일 값(`===`)이나 배열(허용 목록)이다. 실행 시 강제는 `NodeHandler.validate()` 가 맡는다. |
| `clearFields` | 이 필드 값이 바뀌면 함께 비울 설정 키 목록(모드 전환 등). 예약 키(`__proto__` 등)는 prototype pollution 을 막으려고 비우지 못한다. |
| `group` / `collapsible` | 섹션 묶음과 접기 토글 여부 |
| `options` / `language` / `multiline` / `rows` / `itemLabel` / `itemDefault` | 위젯별 보조 옵션 |

## 위젯 어휘

위젯 id 와 컴포넌트의 대응은 프론트엔드 `auto-form/widget-registry.ts` 가 기준이다. 모두 21종이다.

| 분류 | widget id |
| --- | --- |
| 기본 입력(10) | `text`, `textarea`, `number`, `select`, `multiselect`, `checkbox`, `expression`(표현식 에디터), `kv`, `kv-expression`, `code` |
| 공용 선택기(4) | `llm-config-selector`, `kb-selector`, `mcp-server-selector`, `workflow-selector`(`auto-form/selector-widgets.tsx`). AI 어시스턴트가 후보를 조회하는 계약은 [AI 어시스턴트 도구](CLE-WF-ASSIST-TOOLS.md) 가 정한다. |
| 모델 설정 선택기(2) | `chat-config-selector`, `embedding-config-selector`. `/models` 에 등록한 Chat·Embedding 모델 설정(ModelConfig)을 고른다. 저장 형태는 `config.id` 로 `llm-config-selector` 와 같다. 후보는 워크스페이스 모델 설정을 종류별로 조회한다(`modelConfigsApi.list("chat"\|"embedding")`). 노드의 `llmConfigId` 와 **독립**이고, 실행 시 고른 설정의 provider·자격 증명·기본 모델로 바로 해석한다(`auto-form/config-selector-widgets.tsx`). AI 어시스턴트 후보 선택기 대상이 아니다(`UserActionWidget` 에 없다). 모델 설정은 [모델 설정](../CLE-AI/CLE-AI-MODELS.md) 이 정한다. |
| 배열 편집(2) | `field-array`, `button-list` |
| 수작업 폼 강제(3) | `integration-selector`, `condition-builder`, `table-grid`. `UnsupportedWidget` 으로 대응돼 auto-form 만으로는 그릴 수 없다. 이 위젯을 쓰는 노드는 수작업 폼 트랙에 남아야 한다. |

## 숫자 칸

두 트랙의 숫자 칸은 같은 규칙을 쓴다. 화면에 보이는 값과 저장되는 값이 같아야 한다.

| 상황 | 기본값이 있는 칸 | 기본값이 없는 칸 |
| --- | --- | --- |
| 저장된 값이 없음 | 기본값을 보인다 | 빈 칸으로 보인다 |
| 칸을 비움 | 기본값을 저장한다. 칸을 벗어날 때까지는 빈 칸이고 벗어나면 기본값이 보인다 | 저장된 값을 지운다. 벗어나도 빈 칸이다 |
| 0 을 입력함 | 0 을 저장한다 | 0 을 저장한다 |

- 기본값은 auto-form 에서는 백엔드 스키마의 `default` 이고 수작업 폼에서는 그 폼이 값이 없을 때 보이는 값이다.
- 화면을 열기만 해서는 저장된 값을 바꾸지 않는다.
- 숫자가 아닌 글자는 저장하지 않는다.
- SOP 에이전트 노드의 유사도 임계값은 비우면 값을 지운다. 값이 없을 때 실행이 쓰는 값과 화면에 보이는 기본값이 0.7 로 같아서 결과는 다른 칸과 같다.
- AI 에이전트 노드는 유사도 임계값 0 을 실행할 때 기본값 0.7 로 읽는다. 저장과 표시는 위 표를 따른다. 이유는 [RAG 검색 — 유사도 검색 · 리랭킹 · 점수 컷](../CLE-KB/CLE-KB-SEARCH-RANK.md) 의 Rationale 「노드 설정의 유사도 임계값 `0` 을 기본값으로 읽는 이유」에 있다.

## 트랙 배정 현황

- **auto-form 으로 옮긴 노드**: `split`, `map`, `foreach`, `merge`, `carousel`, `ai_agent`, `text_classifier`, `information_extractor`
- **수작업 폼에 남은 노드**(`OVERRIDE_REGISTRY` 기준): `manual_trigger`, `if_else`, `switch`, `loop`, `variable_declaration`, `variable_modification`, `parallel`, `filter`, `workflow`, `http_request`, `database_query`, `send_email`, `cafe24`, `makeshop`, `transform`, `code`, `table`, `chart`, `form`, `template`, `sop_agent`. 필드 사이 부수 효과(예: table 의 열·행 동기화)처럼 auto-form 이 표현하지 못하는 요구가 남은 노드들이다. `sop_agent` 는 연결 칸이 `integration-selector` 위젯이라 수작업 폼으로 그린다. 절차집을 고르면 비어 있는 연결 칸을 채우는 부수 효과도 있다.

## 구현 위치

- `codebase/frontend/src/components/editor/settings-panel/node-configs/**` (수작업 폼, `override-registry.ts`)
- `codebase/frontend/src/components/editor/settings-panel/auto-form/**` (`schema-form.tsx`, `widget-registry.ts`, 선택기 위젯)
- `codebase/backend/src/nodes/**/*.schema.ts`

## Rationale

번호는 부모 문서 [노드 포트와 설정 패널](CLE-WF-NODEPANEL.md#rationale) 의 Rationale 번호를 이어 쓴다.

### R-2. 설정 폼은 수작업 폼과 auto-form 두 트랙으로 그린다

결정일: 2026-06-10

auto-form(SchemaForm, UiHint DSL, 위젯 레지스트리, override 레지스트리)은 구현이 먼저였고 여러 명세가 조각조각 인용해 왔다(Switch 의 `requiredWhen`, AI 에이전트 노드의 `visibleWhen`, AI 어시스턴트의 선택기 위젯 등). 이 문서를 시스템 전체의 기준으로 두고 두 트랙 전략, UiHint 어휘, 위젯 21종, 트랙 배정 현황을 한곳에서 관리한다. 노드 명세마다 프론트엔드 설정 UI 경로를 따로 적지 않고 이 문서의 구현 위치 한곳에 모은다. 유지 부담을 줄이려는 결정이다.

- 이력: 2026-12-10 에 `sop_agent` 를 수작업 폼 트랙에 더했다. 연결 칸이 `integration-selector` 위젯이고 절차집을 고르면 빈 연결 칸을 채우는 필드 사이 부수 효과가 있어서다.

### R-3. 텍스트 분류기·정보 추출기 노드를 auto-form 으로 옮겼다

결정일: 2026-06-11

두 AI 노드의 수작업 폼(`ai-configs.tsx`)은 zod 스키마가 드러낸 필드(대화 맥락 5개, 에이전트 메모리 7개, 시스템 맥락 2개, few-shot `examples`, `enumValues`, `maxCollectionRetries`)를 그리지 못해 사용자는 Code 탭 JSON 으로만 설정할 수 있었다. 두 스키마는 이미 이 필드 전부를 auto-form 위젯(`field-array`, `llm-config-selector`, `multiselect`, `expression`, `visibleWhen` 조건 등)으로 표현할 UI 힌트를 내보내고 있었다. 그래서 `ai_agent` 처럼 `OVERRIDE_REGISTRY` 에서 빼 auto-form 으로 옮기고 수작업 컴포넌트는 없앴다. 백엔드 스키마는 바꾸지 않았다. 누락은 수작업 폼이 스키마 힌트를 무시해서 생긴 것이었다.

### R-9. 숫자 칸을 비우면 0 이 아니라 기본값을 저장한다

결정일: 2026-12-26

전에는 칸을 비우면 0 을 저장했다. 턴 수나 시한처럼 0 이 제한 없음을 뜻하는 칸은 비우기만 해도 제한이 풀렸다. auto-form 은 저장된 값이 없는 칸에도 0 을 보여 실제로 쓰는 값과 달랐다.

- **비우면 모든 칸의 값을 지우는 안**: 재시도 횟수, 표의 쪽 크기, 캐러셀의 최대 개수, MakeShop 의 Limit 은 값이 없을 때의 동작이 화면의 기본값과 다르다. 값을 지우면 실행이 실패하거나 제한이 사라진다.
- **빈 칸을 오류로 막는 안**: 기본값이 있는데도 사용자가 값을 찾아 다시 넣어야 한다.
- 새 노드는 만들 때 기본값을 모두 저장하므로 기본값을 저장하는 것은 이미 있는 저장 방식과 같다.
