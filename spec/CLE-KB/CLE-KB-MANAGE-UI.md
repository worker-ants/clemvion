---
id: "CLE-KB-MANAGE-UI"
title: "지식 저장소 관리 — 화면"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-KB-MANAGE"
ancestors: ["CLE-VISION", "CLE-KB", "CLE-KB-MANAGE"]
area: "CLE-KB"
content_hash: "4a8fc4f2965060c8a736c6f13a5ccbc77571526ddf31ebbbebc73395fc408f14"
read_as: "approved_fallback"
task: "CLE-T-ED6366"
source_paths: ["spec/2-navigation/5-knowledge-base.md", "spec/2-navigation/_product-overview.md", "spec/4-nodes/3-ai/_product-overview.md", "spec/4-nodes/4-integration/_product-overview.md"]
mirror_sha256: "fec2e74b8e422aaf9c4ae31ea5dfea76bf23c82466ceab410bfc8ae547e5314d"
etag: "sha256-cdfe278dca25fe00127dc607fe2c3a3b353ea5a7a2368d05e8d7dca1eb27f38e"
---
> 구현 상태: 부분 구현 (화면은 구현됨, PRD 요구사항 일부 미구현) · 원문: `spec/2-navigation/5-knowledge-base.md`, `spec/2-navigation/_product-overview.md` (§3.5), `spec/4-nodes/4-integration/_product-overview.md` (§3), `spec/4-nodes/3-ai/_product-overview.md` (§3.5) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 문서는 [지식 저장소 관리](CLE-KB-MANAGE.md) 의 하위 문서로 지식 저장소 메뉴의 화면을 정한다. 목록, 생성·설정 폼, 상세 화면의 문서 관리, 업로드, 미리보기, 진행 상태, 검색 불가 경고, Graph RAG 패널이 여기 있다. 화면이 부르는 API 의 목록과 권한 · 속도 제한은 [지식 저장소 관리의 API](CLE-KB-MANAGE.md#api) 에서 정한다. 이 화면이 구현하는 요구사항은 [지식 저장소 관리의 요구사항](CLE-KB-MANAGE.md#요구사항) 절에 있다.

## 목록

| 영역 | 위치 | 들어가는 요소 | 동작 |
|---|---|---|---|
| 헤더 | 위 | 화면 제목, 새로 만들기 버튼("+ New Collection") | 버튼을 누르면 생성 폼이 열린다 |
| 지식 저장소 카드 목록 | 본문 | 카드마다 이름, 문서 수, 청크 수, 임베딩 상태, 더보기(⋮) | 이름이나 카드를 누르면 상세로 간다. 더보기에서 설정과 삭제를 고른다 |

| 요소 | 설명 |
|---|---|
| 이름 | 누르면 상세 화면으로 간다 |
| 문서 수 | 들어 있는 문서 개수 |
| 청크 수 | 만든 청크의 총 개수 |
| 임베딩 상태 | 준비됨(Ready, ✅), 처리 중(Processing, 🔄), 재시도 중(Retrying, 회전 아이콘과 경고색, 자동 재시도 중), 실패(Failed, ❌, 최종 실패라 재시도 버튼이 필요). 저장 청크 차원이 NULL 이면 검색 불가 경고를 더한다(아래) |
| 더보기(⋮) | 설정, 삭제 |

카드 오른쪽 위에 검색 모드 배지(`vector`, `graph`)를 표시한다. Graph 카드는 Entity 수와 Relation 수도 보여 준다. 처리 중이면 "Processing graph (2/5)" 처럼 그래프 추출 진행을 보여 준다. 저장 청크 차원이 비어 있는 카드는 차원 자리(`{dim}d`) 대신 임베딩 모델 이름과 경고를 보여 준다.

### 목록 카드의 검색 불가 경고

저장 청크 차원이 NULL(`embeddingDimension == null`)인 지식 저장소는 RAG 검색에서 빠지고([RAG 검색](CLE-KB-SEARCH.md)) 에이전트 검색이 경고 없이 0건이 될 수 있어 카드에 경고를 띄운다([Rationale](#목록-카드에-검색-불가-경고를-둔-이유)). 두 상태는 응답 필드 `reembedStatus`(DB `reembed_status`)로 구분한다.

| 조건 | 카드 표시 | 뜻 |
|---|---|---|
| `embeddingDimension == null` 이고 `reembedStatus === 'in_progress'` | 🔄 "재임베딩 중" (진행색) | 재임베딩이 진행 중이다. 끝나면 검색이 자동으로 돌아온다. 일시적이다 |
| `embeddingDimension == null` 이고 `reembedStatus === 'idle'` | ⚠️ "재임베딩 필요 · 검색 불가" (경고색) | 임베딩 모델을 바꾼 뒤 재임베딩을 하지 않았다. 사용자가 전체 재임베딩을 실행할 때까지 검색되지 않는다 |

- 이 경고는 설정 폼의 "임베딩 모델 변경 경고" 와 다르다. 폼 경고는 모델을 바꾸는 순간에만 보인다. 카드 경고는 모델을 바꾸고 재임베딩을 잊은 상태를 나중에라도 발견하게 한다.
- 카드를 누르면 상세로 가서 [검색 불가 배너](#검색-불가-배너) 로 바로 조치할 수 있다.

## 생성·설정 폼

| 필드 | 설명 |
|---|---|
| 이름 | 필수 |
| 설명 | 선택. 지식 저장소 도구 설명에 들어가 LLM 이 도메인을 가려 부르게 한다([RAG 검색](CLE-KB-SEARCH.md)) |
| 검색 모드 | `vector`(기본), `graph`. 만들 때만 정하고 나중에 바꿀 수 없다 |
| 임베딩 모델 | [모델 설정](../CLE-AI/CLE-AI-MODELS.md) 화면의 `kind=embedding` 모델 설정 목록에서 select 로 고른다. "워크스페이스 기본값" 을 고르거나 비우면 워크스페이스 기본 설정이다. 자유 입력은 없다. 목록을 못 불러오거나 조회가 실패하면 select 를 비활성으로 두고 에러 메시지만 보여 준다([Rationale](#rationale)). 한국어 추천 모델(KURE, arctic-embed, bge-m3, multilingual-e5 패턴)은 옵션 라벨에 "한국어 추천" 배지를 붙인다. 배지는 표시용일 뿐이라 선택을 제한하지 않고 자유 입력 경로도 더하지 않는다. `text-embedding-3`(OpenAI, 대칭)은 한국어 검색 벤치마크 하위라 배지에서 뺀다. 쓸 수는 있지만 추천으로 오인되지 않게 한다. 패턴은 `embedding-model-recommendation.ts` 에 있다 |
| 임베딩 테스트 | 버튼. 고른 모델 설정(비우면 워크스페이스 기본)으로 `embed('probe')` 를 한 번 불러 잰 차원과 모델 프로바이더를 인라인으로 보여 준다(`POST /api/knowledge-bases/embedding-probe`). 자가호스팅·Azure 처럼 모델 이름이 같아도 차원이 다른 엔드포인트를 저장 전에 확인하는 용도다. 실패하면 정리한 에러 메시지만 보여 준다. 읽기 전용 검증이라 잰 차원을 저장 청크 차원에 미리 저장하지 않는다([지식 저장소 데이터와 흐름](CLE-KB-DATA.md)) |
| 그래프 추출 LLM | `graph` 모드일 때만 보인다. 그래프 추출에 쓸 Chat 모델 설정. 비우면 워크스페이스 기본 설정 |
| 청크 크기 | 문서를 나누는 청크 크기 (기본 1000 토큰) |
| 청크 오버랩 | 이웃 청크가 겹치는 양 (기본 200 토큰) |
| 청킹 방식 | 기본, 부모 · 자식 중 하나 (미구현). 부모 · 자식이면 위 두 필드 대신 부모 크기, 자식 크기, 자식 오버랩, 합치는 비율을 보여 준다. Graph 지식 저장소에서는 그래프 추출 호출이 늘어난다고 알린다. 기본값과 범위는 [설정](CLE-KB-EMBED-PARENT.md#설정) |
| 그래프 검색 파라미터 | `graph` 모드일 때만 보인다. `maxHops`(1 또는 2, 기본 1), `vectorSeedTopK`(기본 5), `expandedChunkLimit`(기본 15). 바꿔도 재추출·재임베딩이 필요 없다([Graph RAG](CLE-KB-GRAPH.md)) |
| 리랭킹 | 선택. 사용 안 함(기본), Cross-encoder, Cross-encoder + LLM grading. 두 켬 모드 모두 구현됐다(리랭커 모델 프로바이더 `tei`, `cohere`). 기본이 사용 안 함이라 설정하지 않으면 동작이 그대로다. 검색할 때 적용하므로 나중에 바꿀 수 있고 재임베딩이 필요 없다. 사용 안 함이 아닐 때만 하위 필드가 보인다 |
| 리랭커 | 리랭킹 하위 필드. 워크스페이스의 `kind=rerank` 모델 설정 목록에서 고른다. 비우면 워크스페이스 기본 리랭커 |
| 후보 풀 | 리랭킹 하위 필드. 1~200, 기본 50 |
| 점수 컷 임계 | 리랭킹 하위 필드, 선택. 비워 두었을 때의 동작은 정의가 갈린다. [RAG 검색의 미결 사항](CLE-KB-SEARCH.md#미결-사항) 참조. 현재 화면 도움말은 "비워 두면 컷 없이 점수순 정렬 후 top-k 를 반환해요." 다 |
| 그레이딩 LLM | Cross-encoder + LLM grading 일 때만 보인다. LLM 그레이딩에 쓸 Chat 모델 설정. 비우면 워크스페이스 기본 설정 |

폼 인라인 도움말:

- Vector: 유사도 기반의 단순 검색이다.
- Graph: Entity·Relation 을 추출한 뒤 그래프 탐색을 결합한다. 그래프 추출 LLM 호출이 추가 비용으로 든다.
- 리랭킹: 사용 안 함(기본)이면 동작이 바뀌지 않는다. 리랭커를 설정했을 때만 검색을 정밀하게 한다. 셀프 호스팅(TEI) 또는 외부 API(Cohere)를 쓴다.

리랭커 모델 설정(`kind=rerank`)은 지식 저장소 화면이 아니라 [모델 설정](../CLE-AI/CLE-AI-MODELS.md) 화면의 Rerank 탭에서 Chat·Embedding 과 같은 방식(모델 프로바이더, 엔드포인트, 모델, API 키)으로 관리한다. 폼의 리랭커 select 는 그 목록에서 고른다. 리랭킹 동작은 [RAG 검색](CLE-KB-SEARCH.md) 에서 정한다.

임베딩 모델 변경 경고: 설정 폼에서 임베딩 모델을 기존과 다른 값으로 바꾸면 "검색 정확도를 위해 재임베딩이 필요하다" 는 인라인 경고를 보여 준다. 저장된 청크는 옛 모델의 차원·공간이라 새 질의와 맞지 않는다. 재임베딩은 자동으로 시작하지 않는다. 사용자가 [지식 저장소 전체 재임베딩](#진행-박스) 을 확인 창(Vector·Graph 비용 안내를 나눠 보여 줌)에서 직접 실행한다. 비용을 통제하려는 선택이다. 비대칭 입력(e5·Gemini) 모델로 바꾸거나 입력 유형 배선이 바뀔 때도 같은 재임베딩을 권한다([문서 임베딩](CLE-KB-EMBED.md)).

## 상세 화면 (문서 관리)

| 영역 | 위치 | 들어가는 요소 | 동작 |
|---|---|---|---|
| 경로와 헤더 | 위 | 뒤로 가기, "지식 저장소 / 이름" 경로, 문서 올리기 버튼("Upload Documents") | 버튼을 누르거나 파일을 끌어 놓으면 업로드한다 |
| 검색 불가 배너 | 진행 박스 위 | 저장 청크 차원이 NULL 일 때만 | [검색 불가 배너](#검색-불가-배너) |
| 진행 박스 | 상단 | 임베딩 진행 박스, Graph 모드면 그래프 추출 박스 | [진행 박스](#진행-박스) |
| 문서 검색 | 목록 위 | 검색 입력 | 문서 목록을 좁힌다 |
| 문서 목록 | 본문 | 문서 항목 | 이름을 누르면 미리보기 패널이 열린다 |
| 그래프 패널 | 본문 | Graph 모드만 | [그래프 패널](#그래프-패널) |

### 문서 항목

| 요소 | 설명 |
|---|---|
| 파일 아이콘 | 파일 형식별 아이콘 |
| 파일 이름 | 누르면 미리보기 패널이 열린다 |
| 파일 형식 | MD, PDF, TXT, CSV |
| 파일 크기 | 표시 |
| 임베딩 상태 | 준비됨(Ready), 처리 중(Processing), 재시도 중(Retrying, 자동 재시도 중), 실패(Failed, 최종 실패). 에러 메시지(`embedding_error_message`)나 재시도 횟수가 있으면 마우스를 올렸을 때 툴팁으로 보여 준다([실패 툴팁](#실패-툴팁)) |
| 그래프 추출 상태 | Graph 지식 저장소일 때만 더 보인다. 뜻은 임베딩 상태와 같다 |
| 더보기(⋮) | 미리보기, 재임베딩, 삭제 |

### 상태 표시

문서 상태 값과 화면 표시는 다음과 같이 대응한다. 전이는 [문서 임베딩](CLE-KB-EMBED.md) 에서 정한다.

| 값 | 화면 라벨 | 아이콘 |
|---|---|---|
| `pending` | 대기 중 | 시계 |
| `processing` | 처리 중(Processing) | 🔄 |
| `completed` | 준비됨(Ready) | ✅ |
| `error` | 재시도 중(Retrying) | 회전 아이콘, 경고색 |
| `failed` | 실패(Failed) | ❌ |

#### 실패 툴팁

임베딩 상태 배지에만 있다. 그래프 추출 상태에는 툴팁이 없다.

- 재시도 횟수는 재시도 중(`error`)과 처리 중(`processing`)이면 `embedding_retry_count`, 실패(`failed`)면 거기서 1을 뺀 값이다. 다른 상태에서는 횟수를 보이지 않는다. 저장된 값은 실패한 시도의 수라서 마지막 실패는 재시도로 세지 않는다. 0 이하면 횟수를 보이지 않는다.
- 에러 메시지는 서버가 정한 영문 문구다. 한국어 화면에서는 [정적 매핑](../CLE-UI/CLE-UI-I18N-BACKEND.md) 으로 바꾼 문구를 보이고 매핑에 없는 값은 그대로 보인다. 문구의 정본은 [실패 문구](CLE-KB-EMBED-REPROC.md#실패-문구) 다.

### 진행 박스

- 임베딩 진행 박스(Vector·Graph 공통): "완료 {completed} / 전체 {total}" 을 보여 준다. 실패가 있으면 "{failed} 실패" 와 편집자 이상에게만 보이는 [실패 문서 재시도] 버튼을 더한다. 처리 중에는 5초마다, 모두 끝난 상태에서는 1분마다 폴링한다. 소스는 `GET /api/knowledge-bases/:id/embedding-stats` 다.
- 그래프 추출 박스(Graph 지식 저장소만): "{extracted}개 문서 추출 완료 / {total}", "{failed} 실패", [실패 문서 재시도] 버튼, Entity·Relation 수를 보여 준다. 폴링 정책은 같다.
- 재시도 버튼을 누르면 확인 창을 거쳐 `POST /api/knowledge-bases/:id/retry-failed { scope }` 를 부른다. 응답의 재시도 건수로 "{embedding}개 임베딩 · {graph}개 그래프 추출을 재시도해요" 토스트를 띄운다. 화면은 Vector·Graph 두 버튼으로 나뉘어 `scope: 'embedding'` 이나 `'graph'` 만 보낸다. `'all'` 은 운영과 스크립트용이다.
- `useKbEvents` 가 `document:embedding_retry`, `document:graph_retry`, `*_failed`, `*_completed` 이벤트를 받으면 React Query 캐시를 바로 무효화한다. WebSocket 이 끊기면 폴링으로 갱신한다.
- 지식 저장소 전체 재임베딩도 상세 화면에서 확인 창을 거쳐 실행한다. 확인 창은 Vector 와 Graph 의 비용 안내를 나눠 보여 준다.

### 검색 불가 배너

저장 청크 차원이 NULL 인 지식 저장소만 진행 박스 위에 배너를 보여 준다. 목록 카드는 발견용이고 상세 배너는 바로 조치하는 자리다.

- `reembedStatus === 'idle'`: ⚠️ "재임베딩 필요 · 검색 불가"(경고색)와 편집자 이상에게만 [지금 재임베딩] 버튼. 누르면 확인 창(Vector·Graph 비용 안내 분리, 임베딩 모델 변경 경고와 같은 문구 계열)을 거쳐 `POST /api/knowledge-bases/:id/re-embed` 를 부른다. 편집자 미만에게는 배너 문구만 보인다.
- `reembedStatus === 'in_progress'`: 🔄 "재임베딩 중"(진행색). 버튼은 없다. 끝나면 검색이 자동으로 돌아온다.
- 상태에 따라 뜨는 인라인 알림이라 닫기(X) 버튼이 없다. 재임베딩이 끝나 저장 청크 차원이 다시 채워지면(진행 박스 폴링이나 `useKbEvents` 의 캐시 무효화) 저절로 사라진다. 인라인 알림의 수명 규칙은 [레이아웃과 내비게이션](../CLE-UI/CLE-UI-LAYOUT.md) 에서 정한다.
- 새 API 는 없다. 기존 전체 재임베딩 API(편집자 이상, 분당 3번, 잠금이 `idle` 일 때만 진입, 진행 중이면 409 `KB_REEMBED_IN_PROGRESS`)를 그대로 쓴다.

## 문서 업로드

- 문서 올리기 버튼이나 드래그 앤 드롭으로 올린다.
- 지원 형식은 `.txt`, `.md`, `.pdf`, `.csv` 다. PDF 는 2,000쪽까지 처리한다([PDF 읽기 한도](CLE-KB-EMBED.md#pdf-읽기-한도)).
- 여러 파일을 한 번에 올릴 수 있다.
- 올리면 임베딩이 자동으로 시작된다([문서 임베딩](CLE-KB-EMBED.md)).
- 업로드 진행률을 보여 준다.
- 파일 크기 한도와 요청 형식은 [HTTP API 규약](../CLE-API/CLE-API-CONV.md) 의 업로드 규칙을 따른다(지식 저장소 문서 50MB, `multipart/form-data`, 필드 이름 `file`).

## 문서 미리보기

- 오른쪽 슬라이드 패널에 문서 내용을 보여 준다.
- PDF 는 쪽별로 렌더링한다.
- 텍스트와 Markdown 은 렌더링한 내용을 보여 준다.
- 만든 청크 목록과 청크별 내용 미리보기를 보여 준다.
- Graph 지식 저장소는 청크별로 뽑힌 Entity 목록을 칩으로 함께 보여 준다(P1).

## 그래프 패널

Graph 지식 저장소의 상세 화면에만 그래프 통계와 탐색 영역을 둔다.

### P0: 추출 진행 상태와 통계 카드

| 영역 | 들어가는 요소 | 동작 |
|---|---|---|
| 그래프 추출 상태 카드("Graph Build Status") | "5/5 documents extracted" 같은 추출 완료 문서 수, "1,240 entities · 3,802 relations" 같은 Entity·Relation 수, 전체 재추출 버튼("Re-extract entire KB") | 버튼을 누르면 확인 창을 거쳐 `POST /api/knowledge-bases/:id/re-extract` 를 부른다 |

- 그래프 추출 이벤트(`document:graph_started`, `_progress`, `_completed`, `_retry`, `_failed`)로 실시간 갱신한다. 그래프에는 `_error` 이벤트가 없다. 에러는 `_retry` 와 `_failed` 로 드러난다([Graph RAG](CLE-KB-GRAPH.md)).
- 지식 저장소 단위 통계는 `document:graph_completed` 의 `entityCount`·`relationCount` 나 `GET /api/knowledge-bases/:id/graph/stats` 폴링으로 읽는다.

### P1: Entity·Relation 목록

| 화면 | 설명 |
|---|---|
| Entity 목록 | 이름, 유형, 등장 횟수 열. 검색, 유형 필터, 정렬(등장 많은 순이 기본, 이름순, 유형순), 개별 삭제. `(name, type)` 을 누르면 등장 청크 목록 창이 열린다 |
| Relation 목록 | head, predicate, tail, weight. 검색, 개별 삭제. 근거 청크를 누르면 미리보기 창이 열린다 |
| 문서 상세 미리보기 | 청크별 Entity 목록을 칩으로 보여 준다 |

두 목록은 불러오지 못하면 빈 목록 안내 대신 오류 문구를 보여 준다.

### P2: 그래프 시각화

3D force-directed 그래프로 Entity 와 Relation 을 그린다(`react-force-graph-3d`, `three.js`). 마우스를 끌어 자유롭게 돌리고 휠로 확대·축소한다. 노드 색은 Entity 타입(person, organization, concept, location, event, other)별이고 크기는 등장 횟수(`mention_count`)에 비례한다. 라벨은 `three-spritetext` 의 카메라를 향하는 스프라이트다. 노드 위에 마우스를 올리면 청크를 미리 보여 준다. 200개를 넘으면 등장 횟수 상위 기준으로 자른다. 데이터는 `GET /api/knowledge-bases/:id/graph/visualization` 에서 온다.

## 구현 위치

- `codebase/frontend/src/app/(main)/w/[slug]/knowledge-bases/page.tsx`
- `codebase/frontend/src/app/(main)/w/[slug]/knowledge-bases/[id]/page.tsx`
- `codebase/frontend/src/components/knowledge-base/*.tsx` (`kb-form-body.tsx`, `create-kb-form-dialog.tsx`, `embedding-test-button.tsx`, `unsearchable-banner.tsx`, `entity-list.tsx`, `relation-list.tsx`, `graph-visualization.tsx`, `graph-3d-renderer.tsx`)
- `codebase/frontend/src/components/knowledge-base/embedding-model-recommendation.ts`
- `codebase/frontend/src/components/knowledge-base/graph-constants.ts`
- `codebase/frontend/src/lib/websocket/use-kb-events.ts`

## Rationale

### 임베딩 모델 선택을 select 로만 받는 이유

임베딩 모델 입력은 select 로만 받는다. 근거는 [모델 설정](../CLE-AI/CLE-AI-MODELS.md) 의 "기본 모델 선택을 select 로만 받는다" 결정과 같다. 임베딩 모델은 모델마다 차원이 달라 잘못된 ID 가 저장되면 지식 저장소 임베딩 전체가 망가진다. 그래서 select 강제가 Chat 모델보다 보호 효과가 더 크다.

- 단일 select: 워크스페이스의 `kind=embedding` 모델 설정 목록에서 설정 하나를 고른다. 설정이 모델, 모델 프로바이더, 차원을 정하므로([문서 임베딩](CLE-KB-EMBED.md), `config.defaultModel` 사용) 모델 문자열을 따로 입력하거나 "모델 불러오기" 를 두 단계로 할 일이 없다. 설정 목록은 폼을 열 때 우리 DB 에서 오므로(모델 프로바이더 호출이 아님) 늘 고를 수 있다. "워크스페이스 기본값" 을 고르면 기본 `kind=embedding` 설정으로 간다. 기본 설정이 없으면 임베딩을 쓰기 전에 모델 설정을 만들어야 한다(`MODEL_CONFIG_NOT_FOUND`, 404). 예전 Chat 설정을 빌려 쓰던 두 단계 "모델 불러오기" UX 를 모델 설정 통합으로 대신한 결과다.
- Local(Ollama) 모델 프로바이더가 내려갔을 때: 설정을 고르는 일은 모델 프로바이더 호출이 아니라 영향이 없다. 임베딩 테스트와 실제 임베딩은 모델 프로바이더를 부르므로 실패한다. 이때도 모델 ID 를 자유 입력해 우회하는 길은 두지 않는다. 잘못된 설정이나 모델이 저장되는 것을 막으려는 선택이다. 새 임베딩 모델이 필요하면 [모델 설정](../CLE-AI/CLE-AI-MODELS.md) 의 Embedding 탭에서 설정을 먼저 추가한다.

### 목록 카드에 검색 불가 경고를 둔 이유

저장 청크 차원이 NULL 인 지식 저장소는 검색에서 빠진다. 저장된 청크가 현재 모델과 차원·공간이 다를 수 있어 옛 벡터 비교를 막으려는 장치다. 이 상태가 되면 AI 에이전트의 지식 저장소 검색이 경고 없이 0건이 된다. 특히 임베딩 모델을 바꾸고 재임베딩을 잊은 지식 저장소(`idle` 이면서 NULL)는 영구히 조용하게 검색되지 않는다. 설정 폼의 모델 변경 경고는 모델을 바꾸는 순간에만 보이므로 나중의 발견을 보장하지 못한다. 그래서 목록 카드에 이 상태를 드러내 사용자가 바로 알아차리고 재임베딩하게 했다. 에이전트 쪽 대응(검색 결과로 재임베딩 필요 신호 전달)은 [RAG 검색](CLE-KB-SEARCH.md) 에서 정한다. 근본 원인(모델을 바꿔도 재임베딩이 자동으로 시작되지 않음)의 자동화는 비용과 UX 정책을 더 정해야 해서 따로 떼었다.

### 상세 상단에 검색 불가 배너와 "지금 재임베딩" 버튼을 둔 이유

목록 카드 경고는 어느 지식 저장소가 검색되지 않는지 발견하게 해 준다. 하지만 조치하려면 카드에서 상세로 들어가 진행 박스에서 재임베딩 경로를 스스로 찾아야 했다. 근본 원인 후속 검토에서 세 가지를 견줬다. 자동 재임베딩은 비용 부담이 있다. 저장 차단은 UX 마찰이 있다. 결국 발견한 자리에서 한 번에 조치하는 배너 강화를 골랐다. 검색 불가는 모델을 바꾼 뒤 재임베딩을 잊은 상태이므로 조치 동선을 발견 지점에 붙이는 것이 비용과 마찰을 늘리지 않고 구멍을 닫는 가장 작은 개입이다.

- 버튼은 새 동작이 아니라 기존 `POST /re-embed` 를 발견 지점으로 끌어온 것이다. 새 비용 경로, 새 API, 새 상태 전이를 만들지 않아 "자동화는 정책 결정이 필요하다" 는 유보와 충돌하지 않는다. 비용은 여전히 사용자가 확인 창에서 확인한 뒤에만 생긴다.
- `in_progress` 에서 버튼을 숨기는 이유: `POST /re-embed` 는 잠금이 `idle` 일 때만 진입하고 진행 중에는 409 다. 진행 중의 버튼은 늘 실패할 동작이라 보여 주지 않고 진행 표시만 둔다.
- 편집자 미만에게 버튼을 숨기는 이유: 재임베딩은 쓰기이자 비용이 드는 동작이라 편집자 이상으로 제한한다. 검색 불가 상태 자체는 읽기 권한자도 알아야 하므로 배너 문구는 보여 준다.

### 그래프 시각화를 3D 로 바꾼 이유

처음에는 단순한 원형 배치(2D React Flow)였다. 노드가 200개를 넘으면 라벨이 빽빽하게 겹쳐 읽기 어려웠다. 3D force layout 은 같은 정보량도 회전과 확대로 밀도를 나눈다. 비슷한 Entity 는 자연스럽게 군집을 이룬다. 현재 구현은 3D 렌더러만 쓴다.


