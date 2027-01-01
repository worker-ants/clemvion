---
id: "CLE-NODE-TEMPLATE"
title: "Template 노드"
type: "feature"
version: 8
status: "approved"
requirements: ["REQ-TEMPLATE-001", "REQ-TEMPLATE-002", "REQ-TEMPLATE-003", "REQ-TEMPLATE-004", "REQ-TEMPLATE-005", "REQ-TEMPLATE-006", "REQ-TEMPLATE-007", "REQ-TEMPLATE-008", "REQ-TEMPLATE-009", "REQ-TEMPLATE-010", "REQ-TEMPLATE-011", "REQ-TEMPLATE-012", "REQ-TEMPLATE-013", "REQ-TEMPLATE-014", "REQ-TEMPLATE-015", "REQ-TEMPLATE-016", "REQ-TEMPLATE-017", "REQ-TEMPLATE-018", "REQ-TEMPLATE-019", "REQ-TEMPLATE-020"]
basis_superseded: false
parent: "CLE-NODE-PRES"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-PRES"]
area: "CLE-NODE-PRES"
content_hash: "46e785cb2e97a5ad1e391c32c907a2dfeada5cbedba24c58ec3d23c6e18b0d5b"
read_as: "approved"
task: null
source_paths: ["spec/4-nodes/6-presentation/5-template.md", "spec/4-nodes/_product-overview.md"]
mirror_sha256: "b79d556ef9816fdb23f805f09c8218ff136e9690ea7d4df980ce2a90561066ec"
etag: "sha256-a8b4b551205e75761ad00f085f198f788b3ab683d1656b73749a1efb79ffa576"
---
> 구현 상태: 구현됨 (Handlebars 블록 구문·내장 헬퍼 지원 여부는 [미결 사항](#미결-사항)) · 원문: `spec/4-nodes/6-presentation/5-template.md`, `spec/4-nodes/_product-overview.md` (§9.5) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

Template 노드(Template, `template`)는 사용자가 적은 템플릿 문자열에 표현식(`{{ }}`)을 채워 HTML·Markdown·Text 내용을 만드는 노드다. 핸들러는 **아무것도 바꾸지 않는 렌더러(no-op renderer)** 다. 표현식 해석은 엔진 표현식 해석기가 핸들러를 부르기 **전에** 한다. 설정 에코의 `config.template` 에는 원래 템플릿 문자열을, 출력 값의 `output.rendered` 에는 평가 결과를 싣는다.

`buttons` 가 1개 이상이면 블로킹 모드로 들어간다. Presentation 노드 가운데 백엔드가 만든 문자열(`rendered`)을 출력 값에 싣는 노드는 Template 뿐이다.

범위 밖:

- 버튼 정의·버튼 편집기·포트 구성·블로킹 모드 흐름·재개 출력 규격: [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md)
- 실행 결과 드로어의 Template 표시(HTML 은 정화한 뒤 표시, Markdown 은 HTML 로 바꾸고 정화한 뒤 표시, Text 는 `<pre>`): [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#실행-결과-드로어-표시)
- 표시 도구 `render_template`: [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#표시-도구-모드)
- 표현식 문법·내장 변수: [표현식 언어](../CLE-WF/CLE-WF-EXPR.md)

## 요구사항

- REQ-TEMPLATE-001 WHEN 템플릿 본문에 표현식(`{{ }}`)이 있으면 THE SYSTEM SHALL 핸들러를 부르기 전에 엔진 표현식 해석기가 현재 실행 컨텍스트로 치환한다. (원본: ND-TP-01)
- REQ-TEMPLATE-002 WHEN 사용자가 출력 포맷을 고르면 THE SYSTEM SHALL `html`·`markdown`·`text` 가운데 하나를 받는다. (원본: ND-TP-02)
- REQ-TEMPLATE-003 WHEN 노드가 결과를 내면 THE SYSTEM SHALL 치환이 끝난 문자열을 `output.rendered` 로 다운스트림에 전달한다. (원본: ND-TP-04)
- REQ-TEMPLATE-004 WHEN 사용자가 버튼을 설정하면 THE SYSTEM SHALL 링크 버튼과 포트 버튼을 노드당 최대 5개까지 라벨·스타일·URL(링크 버튼)과 함께 받는다. (원본: ND-TP-05)
- REQ-TEMPLATE-005 WHEN 버튼이 1개 이상 있으면 THE SYSTEM SHALL 실행을 입력 대기로 멈추고 사용자가 누른 버튼의 포트로 실행을 재개한다. (원본: ND-TP-06)
- REQ-TEMPLATE-006 WHEN 입력 데이터가 배열이 아닌 객체이면 THE SYSTEM SHALL 그 최상위 키를 표현식 컨텍스트의 최상위 변수로 펼쳐 `{{ name }}` 이 `{{ $input.name }}` 과 같게 동작하게 한다.
- REQ-TEMPLATE-007 IF 펼칠 키가 `$` 내장 변수 같은 기존 컨텍스트 키와 이름이 같으면 THE SYSTEM SHALL 기존 키를 덮어쓰지 않는다.
- REQ-TEMPLATE-008 IF 입력 데이터가 배열이나 원시값이면 THE SYSTEM SHALL 최상위 변수로 펼치지 않는다.
- REQ-TEMPLATE-009 WHEN 핸들러가 실행되면 THE SYSTEM SHALL `config.template` 을 `String()` 으로 바꿔 `output.rendered` 에 담고 별도 템플릿 엔진은 돌리지 않는다.
- REQ-TEMPLATE-010 WHEN 설정 에코를 만들면 THE SYSTEM SHALL `config.template` 에 `{{ }}` 를 보존한 원래 문자열을 싣는다.
- REQ-TEMPLATE-011 WHEN 캔버스에서 노드를 만들거나 워크플로우를 가져올 때 `outputFormat` 이 비어 있으면 THE SYSTEM SHALL 스키마 기본값 `html` 을 설정에 저장한다.
- REQ-TEMPLATE-012 WHEN 재개 출력을 만들면 THE SYSTEM SHALL 입력 대기 시점의 `output.rendered` 를 그대로 두고 `output.interaction` 을 더한다.
- REQ-TEMPLATE-013 IF 표현식 평가가 실패하면 THE SYSTEM SHALL 엔진 수준 에러로 던져 실행 전체를 실패 처리한다.
- REQ-TEMPLATE-014 IF `template` 이 비어 있거나 없으면 THE SYSTEM SHALL 노드 경고 규칙으로 캔버스에 알리고 설정 검증에서 거부한다.
- REQ-TEMPLATE-015 IF 설정 검증에 실패하면 THE SYSTEM SHALL 실행 전 검증 단계에서 에러를 던지고 `output.error` 나 `port: 'error'` 는 쓰지 않는다.
- REQ-TEMPLATE-016 WHEN 링크 버튼과 포트 버튼이 섞여 있고 사용자가 링크 버튼을 누르면 THE SYSTEM SHALL 새 탭에서 URL 만 열고 실행 상태는 바꾸지 않는다.
- REQ-TEMPLATE-017 IF 실행할 때 저장된 설정에 `outputFormat` 이 없으면 THE SYSTEM SHALL 스키마 기본값과 같은 `html` 로 처리하고 설정 에코에도 `html` 을 싣는다.
- REQ-TEMPLATE-018 WHEN 노드가 `output.rendered` 를 만들면 THE SYSTEM SHALL 치환 결과를 정화하거나 escape 하지 않고 그대로 싣는다.
- REQ-TEMPLATE-019 WHEN 실행 결과 드로어가 `html` 이나 `markdown` 출력을 그리면 THE SYSTEM SHALL 허용 목록으로 정화한 뒤 그린다.
- REQ-TEMPLATE-020 IF 저장된 `template` 원문이 50,000자를 넘으면 THE SYSTEM SHALL 노드 경고 규칙으로 캔버스에 알리고 설정 검증에서 거부한다.

Handlebars 블록 구문과 내장 헬퍼는 정의가 갈린다. [미결 사항](#미결-사항) 참조.

입력 대기에는 기한이 없다. 버튼이 있으면 사용자가 버튼을 누르거나 외부에서 실행을 취소할 때까지 기다린다([Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#규칙) 규칙 10).

옛 제품 요구사항의 우선순위는 모두 필수다. 다만 버튼 대기 요구사항의 타임아웃 부분은 옮기지 않았다([Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#입력-대기에-기한을-두지-않는다)).

## 설정

| 필드 | 타입 | 필수 | 기본값 | 설명 |
|------|------|------|--------|------|
| `template` | String | ✓ | `""` | 템플릿 본문 문자열. 표현식을 쓸 수 있고 엔진 표현식 해석기가 핸들러를 부르기 전에 치환한다. 최대 50,000자(`TEMPLATE_MAX_LENGTH`) |
| `outputFormat` | Enum | ✗ | `html` | `html` / `markdown` / `text` |
| `helpers` | Boolean | ✗ | `true` | 내장 헬퍼 사용(UI 에 보임). 원문은 "표현식 해석기의 헬퍼 등록 토글" 로 적는다. 실제 효과는 [미결 사항](#미결-사항) 참조 |
| `buttons` | ButtonDef[] | ✗ | `[]` | 전역 버튼 정의. 1개 이상이면 블로킹 모드. 구조는 [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#버튼-정의) |

**`outputFormat` 기본값**: 스키마(`templateNodeConfigSchema`) 기본값은 `html` 이다. 이 기본값은 캔버스에서 노드를 만들 때와 워크플로우를 가져올 때 설정에 저장된다. 실행 엔진은 스키마 기본값을 채우지 않는다. 그래서 저장된 설정에 `outputFormat` 이 없으면 핸들러가 같은 상수(`TEMPLATE_DEFAULT_OUTPUT_FORMAT`)로 `html` 을 쓰고 설정 에코에도 싣는다.

**본문 길이 상한**: 상한은 표현식을 치환하기 전 원문에 적용한다. 치환 결과의 길이는 재지 않는다. 상한을 넘겨 저장된 값은 자르지 않고 실행이 설정 검증에서 실패한다. 표시 도구 `render_template` 의 본문 `content` 에도 같은 상한을 쓴다. 키가 `template` 이 아니어서 이 스키마로는 검사되지 않으므로 [도구 의미 검사](CLE-NODE-PRES-COMMON-TOOLS.md#스키마-위반-처리와-정규화)가 같은 상수로 길이를 본다.

**HTML 정화 책임**: 백엔드와 표현식 해석기는 본문과 `{{ }}` 자리에 넣는 값을 정화하거나 escape 하지 않는다. 그래서 신뢰할 수 없는 입력이 `output.rendered` 에 그대로 남는다. 본문을 HTML 로 그리는 표면이 그리기 전에 정화한다. 소비처별 처리와 허용 목록은 [Presentation 노드 공통 — 표시 표면](CLE-NODE-PRES-COMMON-DISPLAY.md#template-본문-정화-책임) 이 정한다.

스키마 단일 기준은 `codebase/backend/src/nodes/presentation/template/template.schema.ts` 의 `templateNodeConfigSchema` 다.

## 설정 화면

| 영역 | 위치 | 들어가는 요소 | 동작 |
|------|------|---------------|------|
| 옵션 | 맨 위 | Output Format 드롭다운, "Enable Built-in Helpers" 체크 | 출력 포맷과 헬퍼 사용을 정한다 |
| Template | 옵션 아래 | 줄 번호가 있는 코드 에디터 | Handlebars 구문 강조. `{{` 를 입력하면 입력 데이터 필드를 자동완성한다 |
| Rendered Preview | Template 아래 | 렌더링 미리보기 | 마지막 실행 데이터로 결과를 미리 보여 준다 |
| Buttons 섹션 | 맨 아래 | 전역 버튼 편집기 | [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#버튼-편집기) 의 버튼 편집기를 쓴다 |

원문 화면 예시의 템플릿은 `<h1>{{title}}</h1>`, `<p>Generated: {{date}}</p>` 와 `{{#each items}} <div>{{this.name}}</div> {{/each}}` 블록을 담는다. `{{title}}`·`{{date}}` 는 [입력 펼치기](#실행-로직) 규칙으로 동작한다. `{{#each}}` 블록이 동작하는지는 [미결 사항](#미결-사항) 참조.

## 포트

**입력 포트:**

| id | label | type | dynamic | 설명 |
|------|-------|------|---------|------|
| `in` | Input | data | false | 입력 데이터. `{{ $input.* }}` 표현식 컨텍스트로 쓴다 |

**출력 포트:**

포트 구성의 공통 규칙은 [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#포트-구성) 이 정한다.

| 경우 | 포트 구성 |
|------|-----------|
| `buttons === []`(표시 전용) | `out`(단일 출력) |
| `buttons` 에 포트 버튼 1개 이상 | 전역 동적 포트 `<button.id>`. `out` 은 없다 |
| `buttons` 가 링크 버튼뿐 | `continue`(자동 생성). `out` 은 없다 |

Template 에는 항목 버튼이 없다. `itemButtons` 같은 동적 포트 변형도 없다.

## 실행 로직

1. **(엔진)** 표현식 해석기가 `config.template` 안의 `{{ }}` 토큰을 현재 실행 컨텍스트(`$input`, `$node[*]`, `$var` 등)로 치환해 핸들러에 넘긴다. 원래 문자열은 `context.rawConfig.template` 에 남긴다.
   - **입력 펼치기(Template 전용)**: 입력 데이터(nodeInput)가 **배열이 아닌 객체**이면 엔진이 그 최상위 키를 표현식 컨텍스트의 최상위 변수로 펼친다. 그래서 `{{ name }}` 이 `{{ $input.name }}` 과 같게 동작한다. 화면 예시의 `{{title}}`·`{{date}}` 가 이 규칙에 기댄다. `$` 내장 변수 같은 **기존 컨텍스트 키와 이름이 같으면 기존 키가 이긴다**(덮어쓰지 않음, `Object.hasOwn` 검사). 입력이 배열이나 원시값이면 펼치지 않는다. 이 동작은 `NODE_TYPES.TEMPLATE` 분기에서만 하고 다른 노드에는 적용하지 않는다.
2. **(핸들러)** `config.template` 을 `String()` 으로 바꿔 `output.rendered` 에 담는다. Handlebars·Mustache 같은 별도 템플릿 엔진은 돌리지 않는다.
3. `outputFormat` 을 정한다: `rawConfig.outputFormat ?? config.outputFormat ?? 'html'`. 대체값은 스키마 기본값과 같다.
4. `config.buttons` 를 처리한다.
   - `Array.isArray(buttons) && buttons.length > 0` 이면 **블로킹 모드**로 들어간다([Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#블로킹-모드-실행-흐름)). 설정 에코에 `buttonConfig: { buttons }` 를 넣고 `status: 'waiting_for_input'`, `meta: { interactionType: 'buttons', durationMs: 0 }` 을 돌려준다.
   - 그 밖에는 **표시 전용**이다. `status` 를 두지 않고 `out` 포트로 출력한다.
5. (블로킹) 사용자가 버튼을 누르면 `status: 'resumed'` 와 `output.interaction.{type, data, receivedAt}` 이 더해지고 입력 대기 시점의 `output.rendered` 는 바뀌지 않는 스냅샷으로 남는다.

## 출력 구조

JSON 예시는 `undefined` 필드를 생략한다. 노드 출력의 다섯 필드 밖의 최상위 키는 쓰지 않는다. `config.template` 은 `{{ }}` 를 보존한 원문이고 `output.rendered` 는 표현식 해석기가 평가한 결과다. 경우는 표시 전용, 입력 대기, 재개 세 가지다. 에러 포트는 없고 모든 검증 실패는 실행 전에 던진다.

### 표시 전용(버튼 없음)

```json
{
  "config": {
    "outputFormat": "html",
    "template": "<h1>Hello {{ $var.name }}</h1>",
    "buttons": []
  },
  "output": {
    "rendered": "<h1>Hello Alice</h1>"
  }
}
```

| 필드 | 타입 | 출처 | 설명 |
|------|------|------|------|
| `config.outputFormat` | `'html'` / `'markdown'` / `'text'` | 설정 에코 | 사용자가 정한 출력 포맷. 설정하지 않았으면 핸들러가 `html` 을 채운다(`rawConfig.outputFormat ?? outputFormat`). 출력 값에 싣지 않는다 |
| `config.template` | string | 설정 에코 | `{{ }}` 를 보존한 **원래** 템플릿. `context.rawConfig.template` 그대로 |
| `config.helpers?` | boolean | 설정 에코 | 내장 헬퍼 토글 원문. 실행 동작에는 쓰이지 않아 설정하지 않아도 동작이 같다([미결 사항](#미결-사항)) |
| `config.buttons?` | ButtonDef[] | 설정 에코 | 전역 버튼 정의 원문. 표시 전용에서도 싣는다([노드 출력 규약 Principle 7](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-7-설정-에코-원칙) 규칙 4). 캔버스에서 만든 노드는 스키마 기본값 `[]` 를 저장하므로 보통 `[]` 가 실린다. 설정하지 않으면 버튼이 없을 때와 같다. 입력 대기 여부는 이 필드가 아니라 `status` 와 `config.buttonConfig` 로 판단한다 |
| `output.rendered` | string | 런타임(표현식 해석기) | `{{ }}` 치환이 끝난 최종 문자열 |

`config.*` 행은 [설정 에코 표의 범례](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#설정-에코-표의-범례)를 따른다. 표시 전용은 `meta` 를 싣지 않는다. 노드 전체 실행 시간은 노드 실행 기록 `node_execution.duration_ms` 에 있다([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md#metadurationms-는-핸들러가-넣는다)). `port`·`status` 는 두지 않고 `out` 포트 하나로 출력한다.

표현식 접근 예:

- `$node["Tpl"].config.template` → `"<h1>Hello {{ $var.name }}</h1>"`(원문)
- `$node["Tpl"].config.outputFormat` → `"html"`
- `$node["Tpl"].output.rendered` → `"<h1>Hello Alice</h1>"`(평가 결과)

### 입력 대기(버튼이 있을 때)

```json
{
  "config": {
    "outputFormat": "html",
    "template": "<h1>Hello {{ $var.name }}</h1>",
    "buttons": [
      { "id": "approve", "label": "Approve", "type": "port" }
    ],
    "buttonConfig": {
      "buttons": [
        { "id": "approve", "label": "Approve", "type": "port" }
      ]
    }
  },
  "output": {
    "rendered": "<h1>Hello Alice</h1>"
  },
  "meta": {
    "interactionType": "buttons",
    "durationMs": 0
  },
  "status": "waiting_for_input"
}
```

| 필드 | 타입 | 출처 | 설명 |
|------|------|------|------|
| `config.outputFormat` | enum | 설정 에코 | 표시 전용과 같다 |
| `config.template` | string | 설정 에코 | 표시 전용과 같다. `{{ }}` 원문 보존 |
| `config.helpers?` | boolean | 설정 에코 | 표시 전용과 같다 |
| `config.buttons` | ButtonDef[] | 설정 에코 | 사용자 정의 버튼 배열 |
| `config.buttonConfig.buttons` | ButtonDef[] | 핸들러 생성 | 블로킹 모드 흐름의 `buttonConfig` 페이로드(`NodeExecution` 보존용) |
| `output.rendered` | string | 런타임 | 평가한 최종 문자열. 재개 때도 바뀌지 않는다 |
| `meta.interactionType` | `'buttons'` | 핸들러 반환 | 대기 표면 |
| `meta.durationMs` | `0` | 핸들러 반환 | 핸들러가 늘 `0` 을 싣는다 |
| `status` | `'waiting_for_input'` | 핸들러 반환 | 입력 대기 상태 |

`port` 는 두지 않는다. 사용자가 어느 버튼을 누를지 정해질 때까지 라우팅을 미룬다. 누르면 재개로 넘어간다.

### 재개(사용자 입력 후)

입력 대기 시점의 `output.rendered` 를 그대로 두고 `output.interaction` 을 더한다.

**포트 버튼 클릭:**

```json
{
  "config": {
    "outputFormat": "html",
    "template": "<h1>Hello {{ $var.name }}</h1>",
    "buttons": [
      { "id": "approve", "label": "Approve", "type": "port" }
    ],
    "buttonConfig": {
      "buttons": [
        { "id": "approve", "label": "Approve", "type": "port" }
      ]
    }
  },
  "output": {
    "rendered": "<h1>Hello Alice</h1>",
    "interaction": {
      "type": "button_click",
      "data": {
        "buttonId": "approve",
        "buttonLabel": "Approve"
      },
      "receivedAt": "2026-04-19T12:34:56.000Z"
    }
  },
  "meta": {
    "interactionType": "buttons",
    "durationMs": 0
  },
  "port": "approve",
  "status": "resumed"
}
```

| 필드 | 타입 | 출처 | 설명 |
|------|------|------|------|
| `config.*` | 입력 대기와 같다 | 설정 에코 | |
| `output.rendered` | string | 런타임, 바뀌지 않는 스냅샷 | 입력 대기 시점 값 그대로 |
| `output.interaction.type` | `'button_click'` | 엔진 재개 | 포트 버튼 클릭 |
| `output.interaction.data.buttonId` | string | 엔진 재개 | 누른 버튼의 `config.buttons[i].id` |
| `output.interaction.data.buttonLabel` | string | 엔진 재개 | 누른 버튼의 `config.buttons[i].label`(평가 후) |
| `output.interaction.receivedAt` | ISO8601 | 엔진 재개 | 클릭 수신 시각 |
| `meta.durationMs` | `0` | 핸들러 반환 | 버튼 재개는 입력 대기 때 값 `0` 을 바꾸지 않는다. 대기 시간을 포함한 실행 시간은 `node_execution.duration_ms` 에 있다 |
| `port` | `<button.id>` | 엔진 | 누른 포트 버튼의 ID 로 라우팅 |
| `status` | `'resumed'` | 엔진 | 재개 상태. `'button_click'` 같은 옛 상태 값은 쓰지 않는다 |

표현식 접근 예:

- `$node["Tpl"].output.rendered` → `"<h1>Hello Alice</h1>"`(입력 대기와 재개가 같다)
- `$node["Tpl"].output.interaction.data.buttonId` → `"approve"`
- `$node["Tpl"].port` → `"approve"`
- `$node["Tpl"].status` → `"resumed"`

**링크 버튼만 있을 때 Continue 클릭:**

```json
{
  "config": {
    "outputFormat": "html",
    "template": "<h1>Hello {{ $var.name }}</h1>",
    "buttons": [
      { "id": "docs", "label": "Docs", "type": "link", "url": "https://docs.example.com/guide" }
    ],
    "buttonConfig": {
      "buttons": [
        { "id": "docs", "label": "Docs", "type": "link", "url": "https://docs.example.com/guide" }
      ]
    }
  },
  "output": {
    "rendered": "<h1>Hello Alice</h1>",
    "interaction": {
      "type": "button_continue",
      "data": {
        "buttonId": "docs",
        "buttonLabel": "Docs",
        "url": "https://docs.example.com/guide"
      },
      "receivedAt": "2026-04-19T12:34:56.000Z"
    }
  },
  "meta": {
    "interactionType": "buttons",
    "durationMs": 0
  },
  "port": "continue",
  "status": "resumed"
}
```

| 필드 | 타입 | 출처 | 설명 |
|------|------|------|------|
| `output.interaction.type` | `'button_continue'` | 엔진 재개 | 링크 버튼만 있을 때 Continue 클릭 |
| `output.interaction.data.url` | string | 엔진 재개 | 누른 링크 버튼의 평가한 URL |
| `port` | `'continue'` | 엔진 | 링크 버튼 전용 자동 포트 |

링크 버튼과 포트 버튼이 섞여 있으면 링크 버튼은 새 탭에서 URL 을 열고 실행 상태를 바꾸지 않는다. 계속 포트(`continue`)는 **링크 버튼만 있을 때** 자동으로 생기고 그때만 켜진다.

## 에러 코드

Template 은 **런타임 에러 포트가 없다**. 모든 검증 실패는 실행 전 설정 검증 단계에서 던진다.

| 발생 조건 | 메시지 | 시점 |
|-----------|--------|------|
| `template` 이 없거나 빈 문자열 | `Template body must be entered.`(화면 한국어: "Template 본문을 입력해야 합니다.") | 노드 경고 규칙(캔버스 배지) + `handler.validate`(`evaluateMetadataBlockingErrors`) |
| `template` 이 50,000자를 넘음 | `Template body must be 50,000 characters or fewer.`(화면 한국어: "Template 본문은 50,000자를 넘을 수 없습니다.") | 노드 경고 규칙(캔버스 배지) + `handler.validate` |
| `template` 이 문자열이 아님 | `template must be a string` | `handler.validate` |
| `outputFormat` 이 enum 에 없음 | `outputFormat must be one of: html, markdown, text` | `handler.validate` |
| `buttons[*]` 검증 실패(label·url·id) | `buttons[i].id is required` 등(`validateButtons` 위임) | `handler.validate`(`validateTemplateConfig`) |
| 전역 버튼 ID 중복, 시스템 예약어 충돌 | [Presentation 노드 공통](CLE-NODE-PRES-COMMON.md#유효성-검증) 규칙 | 프런트엔드 거부 + `validateButtons` |

Template 핸들러는 `output.error` 나 `port: 'error'` 를 돌려주지 않는다. 표현식 해석 단계의 평가 실패는 엔진 수준 에러로 던져져 실행 전체가 실패한다.

## 설정 요약

| 설정 요약 포맷 | 예시 |
|----------------|------|
| `{{outputFormat}} · {{buttons.length}} buttons`(`summaryTemplate`) | `html · 2 buttons` |

버튼 유무와 관계없이 한 포맷을 쓴다. 버튼이 없으면 `html · 0 buttons` 로 보인다. 템플릿 줄 수(`N lines`)는 `summaryTemplate` 문법이 줄바꿈 세기를 지원하지 않아 보여 주지 않는다([Rationale](#설정-요약을-한-포맷으로-통일한다)).

## 미결 사항

- **Handlebars 를 지원하는가**: 옛 제품 요구사항은 "Handlebars 스타일 템플릿으로 입력 데이터 바인딩" 과 "내장 Handlebars 헬퍼 제공(if, each, formatDate, formatNumber 등)" 을 구현됨으로 적었다. 설정 화면 예시도 `{{#each items}}` 블록과 Handlebars 구문 강조를 보여 준다. 그런데 실행 로직은 엔진 표현식 해석만 하는 no-op 렌더러이고 Handlebars·Mustache 를 돌리지 않는다고 적는다. 현재 구현(`template.handler.ts`)에서 `helpers` 플래그는 설정 에코 말고 어디서도 쓰이지 않는다. 지금 동작(표현식만)에 맞춰 이 두 요구사항, 화면 예시, `helpers` 설명을 고칠지, Handlebars 를 새로 들일지 결정 필요.
- **버튼 있는 Template 의 채팅 채널 전달**: Template 도 버튼이 있으면 입력 대기에 들어간다. 그런데 [채팅 채널 어댑터 규약](../CLE-CHAT/CLE-CHAT-ADAPTER.md) 은 입력 대기 이벤트 앞에 보내는 시각 메시지 규칙에 carousel·table·chart 만 적고 [Telegram 어댑터](../CLE-CHAT/CLE-CHAT-TELEGRAM.md) 의 template 행은 표시 전용과 AI 경로만 적는다. 현재 구현의 Telegram 렌더러는 template 도 처리한다. 문서만 보면 버튼 달린 Template 본문이 채널로 나가는지 알 수 없다. 어댑터 규약의 버튼 대기 규칙에 template 을 더할지 결정 필요.

## 구현 위치

- `codebase/backend/src/nodes/presentation/template/template.component.ts`
- `codebase/backend/src/nodes/presentation/template/template.handler.ts` (no-op 렌더러, `validateTemplateConfig`)
- `codebase/backend/src/nodes/presentation/template/template.schema.ts` (`templateNodeConfigSchema`, `warningRules`)
- `codebase/frontend/src/components/editor/run-results/renderers/presentation-renderers.tsx` (드로어 표시, 정화 `SANITIZE_CONFIG` · `sanitizeHtml`)
- `codebase/channel-web-chat/src/lib/safe-html.ts` (웹채팅 위젯 정화 `renderTemplateHtml`)
- `codebase/frontend/src/lib/utils/node-config-summary.ts` (설정 요약)

## Rationale

### 설정 요약을 한 포맷으로 통일한다

결정일: 2026-06-03

처음 명세는 버튼 유무에 따라 `{outputFormat} · {N} lines`(버튼 없음)와 `{outputFormat} · {N} buttons`(버튼 있음) 두 포맷을 적었다. 그런데 `summaryTemplate` 은 정적 문자열 하나라 설정(버튼 유무)으로 나눌 수 없다. "N lines"(템플릿 줄 수)는 `summaryTemplate` 문법이 줄바꿈 세기를 지원하지 않는다. 그래서 `{{outputFormat}} · {{buttons.length}} buttons` 한 포맷으로 통일했다. 버튼이 0개일 때 `html · 0 buttons` 로 보이는 것은 차선이지만 일관된다.

2027-01-01 에 조건으로 포맷을 고르는 [`variants`](../CLE-NODE/CLE-NODE-ARCH.md#템플릿-문법) 가 생겨 "나눌 수 없다" 는 이유는 없어졌다(NERV Task `CLE-T-92YDY0`). 조건은 경고 규칙의 문법을 다시 써서 파이프 문법을 넓히지 않았다. 줄 수는 여전히 셀 수 없어 버튼이 없을 때 대신 보일 값이 없으므로 한 포맷을 유지한다.

### `outputFormat` 기본값은 저장할 때만 채워진다고 고쳐 적는다

결정일: 2026-11-12

이전 판은 "정상 실행 경로는 스키마를 거치므로 `html` 이 쓰이고 단위 테스트처럼 핸들러를 직접 부를 때만 `text` 가 보인다" 고 적었고 REQ-TEMPLATE-011 도 미설정이면 `html` 을 쓴다고 정했다. 코드와 대조하니 실행 엔진은 스키마 기본값을 채우지 않는다. 스키마 기본값은 캔버스에서 노드를 만들 때(`node-component.registry.ts` 의 `resolveDefaultConfig`)와 워크플로우를 가져올 때(`applyConfigDefaults`)만 설정에 저장된다. 그래서 `outputFormat` 없이 저장된 노드는 실행 때 핸들러 대체값 `text` 로 나온다. REQ-TEMPLATE-011 은 저장 동작으로 좁히고 실행 때 대체는 REQ-TEMPLATE-017 로 따로 적었다(NERV Task `CLE-T-W0377J`). 핸들러 대체값을 `html` 로 바꾸는 안은 고르지 않았다. 이미 `outputFormat` 없이 저장된 노드의 설정 에코와 실행 결과 화면 표시 방식이 바뀌는 동작 변경이라 문서를 실제 동작에 맞추는 이 Task 의 범위 밖이다.

### `outputFormat` 대체값을 `html` 로 맞춘다

결정일: 2027-01-01

바로 위 결정에서 미룬 동작 변경을 사용자가 고르기로 정했다(NERV Task `CLE-T-N4BH2Y`). 같은 노드가 저장 경로에 따라 `html` 과 `text` 로 갈리지 않게 대체값을 스키마 기본값에 맞춘다. 새로 만들거나 가져온 노드에는 이미 `html` 이 저장되어 있어서 값이 없는 옛 노드만 바뀐다. 그 노드의 새 실행은 결과 화면에서 정화한 HTML 로 보인다. 이미 저장된 실행 내역은 에코에 실린 값대로 그린다.

### 본문을 50,000자로 제한하고 넘으면 실행을 막는다

결정일: 2027-01-01

본문 길이에 상한이 없었다. 사용자가 50,000자와 차단을 골랐다(NERV Task `CLE-T-N4BH2Y`). 워크플로우 저장 요청 본문이 100KB 로 제한되므로 상한을 넘는 저장값은 드물 것으로 봤다. 운영 데이터로 확인하지는 않았다. 이미 상한을 넘은 저장값은 실행이 실패하는 것을 알고 골랐다. `render_template` 이 만든 본문도 같은 화면에 그리므로 같은 상한을 쓴다. 100,000자 안은 더 늦게 막고, 경고만 보이는 안은 큰 본문의 실행을 그대로 두므로 고르지 않았다.

### HTML 정화는 그리는 쪽이 맡는다

결정일: 2026-11-12

이전 판은 "sanitize 는 별도 보안 과제로 다룬다" 며 정화 책임을 미뤄 두고 실행 결과 드로어가 HTML 을 샌드박스 iframe 안에서 그린다고 적었다. 코드와 대조하니 드로어는 iframe 을 쓰지 않고 DOMPurify 허용 목록으로 정화한 뒤 그린다. 웹채팅 위젯도 따로 정화한다. 사용자가 2026-11-12 에 정화 책임을 소비 쪽에 두기로 정했다(NERV 질문 `01a1cd71-0bab-70ba-9168-49e83c564256`, NERV Task `CLE-T-MBGDA4`). 그래서 `output.rendered` 는 정화하지 않은 데이터로 정하고 위 문단과 REQ-TEMPLATE-018 · 019 를 적었다. 백엔드에서 정화하는 안과 백엔드 · 소비처 양쪽에서 정화하는 안을 기각한 이유는 [Presentation 노드 공통 — 표시 표면](CLE-NODE-PRES-COMMON-DISPLAY.md#template-본문은-그리는-쪽이-정화한다) 에 있다.
