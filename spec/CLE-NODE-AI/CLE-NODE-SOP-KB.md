---
id: "CLE-NODE-SOP-KB"
title: "SOP 에이전트 노드 — 지식 저장소"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "3680701f2cf1123c7ba902f530108912d3f61469559844d9380f140c807d9fc2"
read_as: "approved_fallback"
task: "CLE-T-J6SZC1"
source_paths: []
mirror_sha256: "82c72e0a7141f803f57d78340a3bc9d7d781259e0766761da6e48ee8aafe4ec6"
etag: "sha256-f0b21c33e0389c3d6f42f5397501e8cc18f974a2d1d9e5a82e8e3a638d1141f8"
---
## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서다. 안내 문서를 찾을 [지식 저장소](../CLE-KB/CLE-KB-MANAGE.md)를 노드에서 고르는 설정과 검증, 화면, 그래프 경고를 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

절차집의 안내 문서 검색 계약에 `source: knowledge_base` 를 적으면 절차집 안의 문서 대신 노드가 고른 지식 저장소에서 찾는다([절차집 — 정의 형식](../CLE-SOP/CLE-SOP-BOOK-SCHEMA.md#안내-문서-검색-계약의-출처-source)). 찾는 법과 실패는 [지식 저장소 검색](../CLE-SOP/CLE-SOP-TOOL-SERVICE-KB.md)이 정한다.

## 설정 필드

| 필드 | 타입 · 범위 | 필수 | 기본값 | 표현식 | 설명 |
| --- | --- | --- | --- | --- | --- |
| `knowledgeBaseId` | UUID | 아니요 | 없음 | 아니요 | 안내 문서를 찾을 지식 저장소. 노드마다 하나다 |
| `ragThreshold` | 수 0~1 | 아니요 | 0.7 | 아니요 | 유사도 임계값. 이 점수보다 낮은 청크는 답변에 쓰지 않는다([점수 하한](../CLE-SOP/CLE-SOP-TOOL-SERVICE-KB.md#점수-하한)) |

- 최신 승인 버전에 `source: knowledge_base` 계약이 하나라도 있으면 저장소가 필요하다. 없으면 값이 있어도 쓰지 않는다.
- 가져올 수는 노드에서 정하지 않는다. 절차의 `guides.search.topK` 가 정한다.
- `ragThreshold` 의 이름과 기본값은 [AI 에이전트 노드](CLE-NODE-AI-COMMON.md#지식-저장소-연결-ai-에이전트-전용)와 같다. AI 에이전트 노드는 0 을 비운 값으로 보고 0.7 을 쓰지만 이 노드는 0 을 그대로 쓴다.
- 노드는 두 값을 턴마다 다시 읽는다. 대화 도중에 저장소를 바꾸면 다음 턴부터 새 저장소에서 찾는다.

## 검증

- 저장할 때는 값의 모양만 본다. `knowledgeBaseId` 는 UUID 모양이어야 하고 `ragThreshold` 는 0 이상 1 이하여야 한다. 어긋나면 [저장 검증](CLE-NODE-SOP-CONFIG.md#저장-검증)대로 400 이다.
- 저장소가 이 워크스페이스에 있는지는 저장할 때 보지 않는다. 복제 · 가져오기 · 복원 때 비우지도 않는다. `knowledgeBaseId` 는 [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)의 위치 목록에 없다. AI 에이전트 노드의 `knowledgeBases` 와 같다.
- 다른 워크스페이스의 저장소는 실행과 그래프 경고에서 없는 것으로 본다. 두 곳 모두 실행의 워크스페이스와 ID 를 함께 견주어 찾는다.
- 저장소가 없거나 고르지 않았어도 노드에 들어올 때와 턴을 시작할 때 막지 않는다. 실행기가 검색을 실패로 돌려주고 턴 처리는 검색 결과 없이 답한다([실패](../CLE-SOP/CLE-SOP-TOOL-SERVICE-KB.md#실패)).

## 그래프 경고

| 규칙 ID | 조건 | 심각도 | params |
| --- | --- | --- | --- |
| `sop_agent:knowledge-base-missing` | 최신 승인 버전에 `source: knowledge_base` 계약이 있는데 `knowledgeBaseId` 가 비었거나 그 저장소가 이 워크스페이스에 없다 | `warning` | 없음 |

- 백엔드 전용 규칙이다. 언제 판정하고 어디에 보이는지, 조회에 실패하면 어떻게 하는지는 [설정과 포트 「그래프 경고」](CLE-NODE-SOP-CONFIG.md#그래프-경고)와 같다.
- 저장소는 최신 승인 버전에 이 계약이 있는 노드가 고른 ID 만 모아 한 번에 읽는다. UUID 모양이 아닌 값은 조회하지 않고 없는 것으로 본다.
- 다른 워크스페이스의 저장소와 지워진 저장소는 같은 경고다. 둘을 가르는 값을 싣지 않는다.
- 저장소를 다시 임베딩하는 중에는 경고를 내지 않는다. 임베딩이 끝나면 저절로 풀리는 상태이고 저장소 화면에 이미 보인다.
- 다시 임베딩해야 하는 저장소에도 경고를 내지 않는다. 이 상태는 저장소를 다시 임베딩해야 풀린다. 노드에서는 실행할 때 검색 실패(`SOP_TOOL_SEARCH_NOT_CONFIGURED`)로만 드러난다.
- 경고 원문(영문)은 「Choose a knowledge base for this node to search. If none is chosen or the chosen one was deleted, the agent replies without search results.」다. 한국어 문구는 「이 노드가 찾아볼 지식 저장소를 골라 주세요. 고르지 않았거나 지워졌으면 검색 결과 없이 답해요.」다.

## 설정 화면

최신 승인 버전에 `source: knowledge_base` 계약이 있을 때만 「연결」 묶음 아래에 「지식 저장소」 묶음을 보인다. 있는지는 절차집 응답의 `latestVersion.usesKnowledgeBase` 로 안다([API](../CLE-SOP/CLE-SOP-BOOK-UI-API.md#응답)).

| 칸 | 내용 |
| --- | --- |
| 지식 저장소 | 이 워크스페이스의 저장소 가운데 하나를 고른다. 비울 수 있다. 아래에 「고른 저장소의 모든 문서가 답변에 쓰일 수 있어요. 고객에게 보여도 되는 문서만 넣어 주세요.」를 보인다 |
| 유사도 임계값 | 0~1 사이의 수. 아래에 「점수가 이보다 낮은 문서는 답변에 쓰지 않아요. 리랭킹을 켠 저장소에서는 리랭킹 점수와 견주고 저장소에 점수 컷이 있으면 그 값을 써요.」를 보인다 |

- 저장소는 목록 전체에서 고른다. 한 페이지에 다 들지 않아도 모두 보인다.
- 저장된 저장소가 목록에 없으면 선택 칸에 「{ID 앞 8자} (찾을 수 없음)」을 보인다. 저장된 값은 지우지 않는다.
- 저장소가 하나뿐이어도 저절로 채우지 않는다([근거](#저장소를-저절로-고르지-않는다)).
- 저장소가 하나도 없으면 「아직 지식 저장소가 없어요」와 지식 저장소 화면으로 가는 링크를 보인다.
- 절차집을 바꿔 묶음이 사라져도 저장된 두 값은 지우지 않는다. 연결 칸과 같은 규칙이다.

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent.schema.ts` 설정 필드와 모양 검증
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-state.ts` · `codebase/backend/src/nodes/ai/sop-agent/sop-agent.handler.ts` 두 값을 턴 맥락으로 옮기기
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-graph-warnings.ts` 그래프 경고 판정
- `codebase/backend/src/modules/workflows/sop-agent-graph-warning-facts.ts` 저장소가 있는지 읽기
- `codebase/frontend/src/components/editor/settings-panel/node-configs/sop-agent-config.tsx` 설정 화면

## Rationale

### 저장소가 없어도 대화를 막지 않는다

결정일: 2026-12-26

- 연결이 없으면 절차가 조회 · 접수를 하지 못하므로 노드가 `error` 포트로 나간다. 안내 문서는 답변을 돕는 재료라서 없어도 절차가 진행된다.
- 저장소는 다시 임베딩하는 동안 잠시 찾을 수 없다. 그때마다 대화를 끊으면 저장소를 고칠 때마다 고객 응대가 멈춘다.
- 대신 저장할 때 그래프 경고로 알리고 실행할 때 추적에 실패를 남긴다.
- 기각: 첫 진입에서 `SOP_CONNECTION_MISSING` 으로 막는 안. 위 두 이유로 받지 않는다.

### 저장할 때 소속을 검사하지 않는다

결정일: 2026-12-26

- 지식 저장소를 가리키는 노드 설정은 AI 에이전트 노드에 이미 있고 저장 검사 · 복제 때 비우기를 하지 않는다. 같은 자원을 가리키는 두 노드의 규칙을 다르게 두지 않는다.
- 다른 워크스페이스의 ID 를 적어도 실행과 경고가 워크스페이스로 걸러 아무것도 읽지 못한다.
- [절차집 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#절차집-참조도-이-목록에-둔다)는 통합이 아니어도 그 목록에 두었다. 없는 절차집을 남기면 노드가 실행할 때마다 실패하기 때문이다. 없는 저장소를 남겨도 노드는 검색 결과 없이 답하고 경고가 남는다.
- 기각: 이 필드만 통합 참조의 위치 목록에 넣는 안. AI 에이전트 노드와 갈린다. 자리가 늘면 [해석기를 더한다](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#참조-판정은-자원마다-해석기로-나눈다)는 결정에 맞추려면 두 노드의 저장소 참조를 함께 넣어야 하고 이미 저장된 AI 에이전트 노드의 저장 결과가 바뀐다. 남은 과제로 둔다.

### 저장소를 저절로 고르지 않는다

결정일: 2026-12-26

- 통합 연결은 그 유형의 통합이 하나뿐이면 절차집을 고를 때 채운다. 지식 저장소는 고르는 순간 모든 문서가 고객 답변에 쓰일 수 있다. 사내용 문서만 든 저장소가 하나 있는 워크스페이스에서 저절로 채우면 그 내용이 고객에게 나간다.
- 기각: 하나뿐일 때 채우고 안내만 보이는 안. 안내를 읽지 않고 저장하면 되돌릴 수 없다.
