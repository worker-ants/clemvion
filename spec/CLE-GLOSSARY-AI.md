---
id: "CLE-GLOSSARY-AI"
title: "용어 사전 — AI 와 지식 저장소"
type: "convention"
version: 25
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "6e9145f647d0aeaec8edfb250fbddbfbbd6d68994aeb2722af6234d2594212b3"
read_as: "approved_fallback"
task: "CLE-T-C2K9RD"
source_paths: []
mirror_sha256: "9b647ca126038fe09b57bf9eddf50416b02c16b11a364ed2888a9f39124d7d53"
etag: "sha256-5734fadb6fe3753dc8d920ba3c6857e8af0618e7295179bc30d19a29c2c3fda9"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「AI 와 지식 저장소」 영역 용어다. 표기 원칙 · 약어와 표의 열 순서는 [용어 사전](CLE-GLOSSARY.md) 에, 상태값 표기는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 에 있다. 여러 영역에 걸친 같은 말은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 이 가른다.

## 용어

| 표준 용어 | 영문 · 코드 식별자 | 정의 | 쓰지 않는 표기 | 기준 문서 |
| --- | --- | --- | --- | --- |
| LLM | Large Language Model | 대규모 언어 모델. 번역하지 않는다. | 언어 모델(단독) | [LLM 클라이언트](CLE-AI/CLE-AI-LLM.md) |
| LLM 클라이언트 | `LLMClient`, `LlmService` | 여러 모델 프로바이더를 한 인터페이스로 부르는 계층. 캐시·재시도·사용량 기록을 함께 맡는다. | LLM Client(본문) | [LLM 클라이언트](CLE-AI/CLE-AI-LLM.md) |
| 모델 설정 | Model settings, `ModelConfig` | 워크스페이스가 등록한 AI 모델 연결(프로바이더·API 키·주소·기본 모델). 종류는 「모델 종류」 행에 있다. 메뉴 이름과 같다. | LLM 설정, LLM Config, LLMConfig, Model Config, LLM 프로바이더 설정, Models(본문) | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 모델 종류 | `ModelConfig.kind` | 모델 설정이 맡는 일의 종류. 값과 화면 탭은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 모델 프로바이더 | model provider, `provider` | 모델을 제공하는 서비스(openai, anthropic, google, azure, local, 리랭커는 tei·cohere). 화면 라벨은 "프로바이더" 다. | 제공자(이 뜻으로), LLM Provider | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 기본 모델 | default model, `default_model` | 모델 설정 하나에서 쓸 모델 ID. | 없음 | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 워크스페이스 기본 설정 | default config, `is_default` | 종류마다 하나씩 정하는 기본 모델 설정. 노드나 지식 저장소가 모델 설정을 지정하지 않으면 이것을 쓴다. | 워크스페이스 default, 기본 프로바이더 | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 기본 파라미터 | `default_params` | Chat 모델 설정의 temperature·max_tokens 같은 기본값. AI 노드가 따로 덮어쓸 수 있다. | 모델 파라미터 기본값 | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 모델 목록 항목 | `ModelInfo` | 프로바이더에서 불러온 모델 목록의 한 항목. 모델 설정과 다르다. | 없음 | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| 모델 설정 참조 필드 | `llmConfigId`, `llm_config_id` | 노드와 지식 저장소가 모델 설정을 가리키는 옛 이름 필드. 코드 식별자라 이름을 바꾸지 않는다. | LLM 설정 ID(본문) | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| LLM 사용량 | LLM usage, `LlmUsageLog` | Chat 계열 LLM 호출마다 토큰 수와 비용을 쌓는 기록. 임베딩 호출은 쌓지 않는다. | usage log(이 뜻으로) | [LLM 사용량 기록](CLE-AI/CLE-AI-USAGE.md) |
| 불완전한 답 | incomplete reply | LLM 이 끝까지 내지 못한 답. `finishReason` 이 `length` · `content_filter` · `other` 다. | 끊긴 답(이 뜻으로) | [LLM 클라이언트 — 인터페이스와 프로바이더 매핑](CLE-AI/CLE-AI-LLM-IFACE.md#응답-종료-사유) |
| 응답 종료 사유 | `finishReason` | LLM 응답 하나가 끝난 이유. AI 노드 대화가 끝난 이유는 「종료 사유」(`endReason`), 어시스턴트 턴이 끝난 이유는 「턴 종료 사유」(`finish_reason`)다. | 없음 | [LLM 클라이언트 — 인터페이스와 프로바이더 매핑](CLE-AI/CLE-AI-LLM-IFACE.md#응답-종료-사유) |
| 사용량 귀속 | `LlmCallContext` | LLM 사용량 행을 워크플로우·실행·노드 실행에 잇는 값. | attribution(본문) | [LLM 사용량 기록](CLE-AI/CLE-AI-USAGE.md) |
| LLM 스텁 모드 | `LLM_STUB_MODE` | e2e 테스트용으로 늘 같은 답을 내는 LLM 클라이언트. 운영 환경에서는 켤 수 없다. | 없음 | [LLM 클라이언트](CLE-AI/CLE-AI-LLM.md) |
| 지식 저장소 | Knowledge Base, `KnowledgeBase` | 문서를 올려 임베딩하고 AI 노드가 검색하는 워크스페이스 단위 저장소. | 지식 베이스, 지식베이스, 지식저장소, Knowledge Base(본문), 컬렉션(이 뜻으로) | [지식 저장소 관리](CLE-KB/CLE-KB-MANAGE.md) |
| 문서 | Document, `document` | 지식 저장소에 올린 원본 파일 한 개(txt, md, pdf, csv). | 없음 | [지식 저장소 데이터와 흐름](CLE-KB/CLE-KB-DATA.md) |
| 청크 | chunk, `DocumentChunk` | 문서를 나눈 텍스트 조각과 그 벡터. 검색 단위다. | chunk(본문) | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 청크 크기·청크 오버랩 | `chunk_size`, `chunk_overlap` | 청크 하나의 추정 토큰 수와 이웃 청크가 겹치는 양. 토큰 수는 실제 토크나이저가 아니라 추정값이다. | 청크 최대 토큰 수 | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 임베딩 | embedding | 텍스트를 벡터로 바꾸는 일과 그 결과. | 벡터 임베딩 | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 임베딩 모델 설정 | embedding model config | 지식 저장소가 쓰는 Embedding 종류 모델 설정. 비워 두면 워크스페이스 기본 설정을 쓴다. | 없음 | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 임베딩 차원 | dimension, `ModelConfig.dimension`, `embedding_dimension` | 벡터 길이. 모델 설정의 `dimension` 은 모델 출력 차원이고 지식 저장소의 `embedding_dimension` 은 저장된 청크의 실제 차원이다. | 차원(단독) | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 임베딩 상태 | `embedding_status` | 문서마다 두는 처리 상태. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 재임베딩 | re-embed | 청크를 지우고 다시 임베딩하는 작업. 문서 하나 단위와 지식 저장소 전체 단위가 있다. | 재색인, 재인덱싱 | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 재처리 잠금 | `reembed_status`, `reextract_status` | 지식 저장소 전체 재임베딩과 그래프 재추출을 한 번에 하나만 돌게 하는 잠금. 값은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | KB 잠금 | [지식 저장소 데이터와 흐름](CLE-KB/CLE-KB-DATA.md) |
| 실패 문서 재시도 | `retry-failed` | 최종 실패한 문서를 다시 큐에 넣는 동작. 재시도 횟수가 0으로 돌아간다. | 없음 | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 처리 중 문서 회수 | stuck document recovery | 서버가 뜰 때 오래 처리 중으로 남은 문서를 대기 중으로 되돌리는 동작. 실행 엔진 복구와 다르다. | Stuck 회수(단독) | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| 검색 불가 | `not_searchable`, `kb_unsearchable` | 저장 청크 차원을 모르거나 그 차원으로 찾을 수 없어 지식 저장소가 검색에서 빠진 상태. 재임베딩 전이거나 재임베딩 중일 때, 지원 차원 밖이거나 질의 벡터의 차원과 다를 때다. | 검색불가 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| RAG | Retrieval-Augmented Generation | 검색 결과를 LLM 입력에 넣어 답을 만드는 방식. 번역하지 않는다. 풀어 쓸 때는 "RAG(검색 보강)" 로 쓴다. | 없음 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 검색 모드 | `rag_mode` | 지식 저장소의 검색 방식. 만든 뒤 바꿀 수 없다. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | KB 모드, 모드 배지(개념 이름으로) | [지식 저장소 관리](CLE-KB/CLE-KB-MANAGE.md) |
| Vector RAG | `rag_mode=vector` | 유사도로만 청크를 찾는 기본 검색 모드. "Vector 모드" 로 줄여 쓸 수 있다. | 없음 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| Graph RAG | `rag_mode=graph` | 문서에서 뽑은 Entity·Relation 그래프로 검색을 넓히는 모드. "Graph 모드" 로 줄여 쓸 수 있다. | 그래프 RAG, Hybrid 흐름, PRD 9 | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| Entity | Entity, `GraphEntity`, `entity` | 청크에서 LLM 으로 뽑은 의미 단위(인물·조직·개념 등). 데이터 모델 엔티티와 구분하려고 영문으로 쓴다. | 엔티티(이 뜻으로) | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| Relation | Relation, `GraphRelation` | 두 Entity 사이의 방향 있는 관계(head, predicate, tail). | 관계(단독) | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| 청크-Entity 매핑 | `ChunkEntity` | 어느 청크가 어떤 Entity 를 언급했는지의 연결. | 없음 | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| 그래프 추출 | graph extraction | 청크에서 Entity·Relation 을 뽑는 작업. 전체를 다시 하면 "그래프 재추출" 이다. | 추출(단독) | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| 그래프 추출 LLM | `extraction_llm_config_id` | 그래프 추출에 쓰는 Chat 모델 설정. | 추출 LLM(단독) | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| 그래프 검색 파라미터 | `max_hops`, `vector_seed_top_k`, `expanded_chunk_limit` | 최대 확장 깊이·Vector seed 개수·확장 청크 상한. | 없음 | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| 중심성 가중치 | `centrality_weight` | Graph 모드에서 확장 청크 점수에 곱하는 Entity 등장 빈도 가중치. 리랭킹과 다르다. | rerank(이 뜻으로), score 재정렬 | [Graph RAG](CLE-KB/CLE-KB-GRAPH.md) |
| 리랭킹 | reranking, `rerank_mode` | 검색 후보를 cross-encoder 로 다시 점수 매겨 정렬하는 후처리. 모드 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 리랭크, 재점수화(기능 이름으로), 검색 후처리 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 리랭커 | reranker | 리랭킹에 쓰는 Rerank 종류 모델 설정. | Reranker(본문) | [모델 설정](CLE-AI/CLE-AI-MODELS.md) |
| LLM 그레이딩 | LLM grading | cross-encoder 점수가 서로 비슷할 때만 LLM 으로 후보 순위를 한 번 더 매기는 단계. | listwise LLM grading(본문) | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 후보 풀 | `rerank_candidate_k` | 리랭킹 전에 넓게 가져오는 후보 수. | candidate pool, 회수 폭 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 점수 컷 임계 | `rerank_score_threshold` | 리랭킹 점수가 이 값보다 낮은 후보를 버리는 기준. | 없음 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 유사도 임계값 | `ragThreshold` | 검색 결과를 자르는 최소 관련도. 리랭킹이 켜지면 리랭킹 점수 기준으로 해석한다. | θ(본문), Score cutoff | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 동적 점수 컷 | `applyDynamicCut` | 점수 순으로 토큰 예산과 개수 상한까지만 청크를 넣는 규칙. | 동적 컷, token-budget + inject-cap | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 주입 상한 | `ragTopK` | LLM 에 넣을 청크 수의 선택적 상한. 비우면 동적 점수 컷이 정한다. | Top-K(고정 개수 뜻으로) | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 검색 인용 메타 | `meta.ragSources`, `meta.ragDiagnostics` | AI 노드 출력에 남는 인용 청크 목록과 검색 진단. | 없음 | [RAG 검색](CLE-KB/CLE-KB-SEARCH.md) |
| 입력 유형 | `inputType`: query, document | 비대칭 임베딩 모델에서 검색문과 문서를 다르게 인코딩하는 힌트. | passage(이 값 이름으로) | [문서 임베딩](CLE-KB/CLE-KB-EMBED.md) |
| RAG 품질 평가 | RAG evaluation | 골든셋으로 검색 지표를 재는 오프라인 평가. | 없음 | [RAG 품질 평가](CLE-KB/CLE-KB-EVAL.md) |
| 골든셋 | golden set, `GoldenSet` | 질의와 정답 청크를 묶은 평가 데이터. 검수 전은 silver, 검수 후는 gold 다. SOP 골든셋과 다르다. | 없음 | [RAG 품질 평가](CLE-KB/CLE-KB-EVAL.md) |
| 평가 하네스 | evaluation harness | 골든셋 생성과 지표 계산을 하는 CLI 묶음. | 하베스 | [RAG 품질 평가](CLE-KB/CLE-KB-EVAL.md) |
| 에이전트 메모리 | Agent Memory, `AgentMemory` | AI 노드가 실행을 넘어 사실·선호를 기억하는 영속 메모리. 메모리 전략이 `persistent` 일 때만 쓴다. AI 에이전트와 정보 추출기가 함께 쓴다. | Agent Memory(본문), 장기 메모리, 영속 메모리, persistent 메모리, 세션 간 메모리 | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 메모리 범위 키 | `scope_key`, `memoryKey`, `memoryScopeKey` | 메모리가 쌓이는 네임스페이스. 노드 설정 `memoryKey` 의 평가값이 비어 있지 않은 문자열이거나 0 이 아닌 안전한 정수이면 그 값을 정리해서 쓴다. 비었거나 다른 타입(불리언 · 객체 · 배열 등)이면 실행 ID 를 쓴다. 화면 라벨은 "scope" 다. | 스코프 키, scope(단독) | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 메모리 종류 | `metadata.kind` | 추출한 메모리의 분류. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. Graph RAG 의 Entity 와 다르다. | 개체 | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 메모리 추출 | memory extraction | 턴 경계에서 대화로부터 기억할 사실을 뽑아 저장하는 비동기 작업. | 추출(단독) | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 메모리 회수 | memory recall | LLM 을 부르기 직전 관련 메모리를 의미 검색으로 가져오는 동작. | 회수(단독) | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 추출 기준점 | `lastExtractionTurnSeq` | 직전 추출이 다룬 마지막 대화 기록 항목 번호. | watermark | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 메모리 주입 경계 | data-fence | 회수한 메모리를 지시가 아닌 데이터로 감싸는 표시. | 없음 | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| 메모리 정리 | memory eviction | 만료된 행을 지우고 범위마다 정한 건수의 최신 행만 남기는 정리. 기준은 만든 시각이다. | LRU, FIFO/LRU | [에이전트 메모리](CLE-AI/CLE-AI-MEMORY.md) |
| SOP 에이전트 | SOP agent | 정해 둔 절차대로 고객과 대화하고 업무를 처리하는 에이전트. 워크플로우에서는 SOP 에이전트 노드(`sop_agent`)로 쓴다. AI 에이전트와 다르다. | 없음 | [SOP 에이전트](CLE-SOP/CLE-SOP.md) |
| 절차집 | ProcedureBook, `procedure_book` | 절차와 그 절차가 쓰는 개념 · 도구 계약 · 바인딩 · 안내 문서를 한 묶음으로 정의하고 승인하는 워크스페이스 자원. | 없음 | [절차집](CLE-SOP/CLE-SOP-BOOK.md) |
| 절차 | procedure, `procedure` | 고객 요청 하나를 처리하는 절차집의 단위. 필요 값 · action · 다음 절차를 적고 절차끼리 이어져 그래프가 된다. | 모델(이 뜻으로) | [절차집](CLE-SOP/CLE-SOP-BOOK.md) |
| 개념 | concept, `concept` | 고객 발화를 분류하는 후보. 시스템이 「해당 없음」(`NONE`)을 늘 더한다. | 없음 | [절차집](CLE-SOP/CLE-SOP-BOOK.md) |
| 그래프 노드 | graph node | 절차집 「그래프」 탭이 그리는 클래스 · 인스턴스 · 절차 하나. 워크플로우 캔버스의 「노드」 와 다르다. 이 탭을 다루는 문서와 화면 문구는 「노드」 로 줄여 쓸 수 있다. | 없음 | [절차집 화면과 API — 절차 그래프](CLE-SOP/CLE-SOP-BOOK-UI-GRAPH.md) |
| 간선 | edge, 화면 문구 `Edge` · `Delete edge` | 절차집 「그래프」 탭에서 그래프 노드 둘을 잇는 선. 절차의 `next` · `extends` 나 클래스의 `parent` 같은 정의의 필드 값 하나에 해당한다. 영문 화면 문구는 워크플로우의 「연결선」 과 같은 Edge 지만 다른 말이다. | 연결선(이 뜻으로), 엣지 | [절차집 화면과 API — 절차 그래프](CLE-SOP/CLE-SOP-BOOK-UI-GRAPH.md) |
| 관계 간선 | `ontology.edges`, 화면 문구 `Relation edge` | 개념 체계의 관계 하나로 두 항목을 잇는 `ontology.edges` 항목과 그것을 그린 간선. Graph RAG 의 Relation 과 다르다. 정의 형식 · 승인 검증 문서와 「개념 체계」 폼은 「간선」 으로 줄여 쓴다. | 없음 | [절차집 — 정의 형식](CLE-SOP/CLE-SOP-BOOK-SCHEMA.md) |
| 도구 계약 | tool contract | 절차가 부르는 도구의 입력 · 출력 규격, 접근 권한, 부수효과 종류를 정한 것. | 없음 | [절차집](CLE-SOP/CLE-SOP-BOOK.md) |
| 바인딩 | binding, `binding` | 도구 계약을 Cafe24 · MakeShop operation, HTTP 요청, 이메일, 웹훅, 외부 MCP 서버의 도구, 다른 워크플로우 가운데 하나에 잇는 구현. | 없음 | [절차집](CLE-SOP/CLE-SOP-BOOK.md) |
| 이름표 | `operation`(워크플로우 바인딩), `workflows` 의 키 | 워크플로우 바인딩이 부를 워크플로우를 가리키는 이름. 실제 워크플로우는 SOP 에이전트 노드 설정에서 이름표마다 고른다. | 별칭, 슬롯 | [SOP 에이전트 노드 — 워크플로우](CLE-NODE-AI/CLE-NODE-SOP-WF.md) |
| 승인 검증 | approval check | 절차집을 승인하기 전에 도는 검사. 찾은 문제를 「오류」 · 「경고」 등급으로 나눈다(등급 이름은 화면 표기). | 없음 | [승인 검증](CLE-SOP/CLE-SOP-BOOK-CHECK.md) |
| 승인 버전 | approved version, `vN` | 승인 검증을 통과해 저장한 절차집의 불변 정의. 워크플로우 버전과 따로 움직인다. 담당자가 고객 요청을 승인하는 「승인 요청」 과 다르다. | 스냅샷(이 뜻으로) | [절차집](CLE-SOP/CLE-SOP-BOOK.md) |
| 요청 건 | case, `case` | SOP 에이전트에서 고객이 요청한 일 하나. 한 메시지에 요청이 여럿이면 요청 건도 여럿이다. 대화 스레드와 다르다. | 스레드(이 뜻으로), thread(본문) | [SOP 턴 처리](CLE-SOP/CLE-SOP-TURN.md) |
| 확인 카드 | confirmation card, `sop_confirmation` | 상태를 바꾸는 action 을 실행하기 전에 고객에게 보여 주고 확정이나 취소를 받는 대기 화면. | 없음 | [SOP 턴 처리 — 확인 · 실행 · 처리 넘김](CLE-SOP/CLE-SOP-TURN-HITL.md) |
| 처리 넘김 | handoff, `handoff` | 절차로 끝낼 수 없는 일을 사유 코드와 함께 SOP 에이전트 노드의 `handoff` 포트로 내보내는 것. 사유 코드와 화면 표기는 [SOP 에이전트 노드 「처리 넘김 출력」](CLE-NODE-AI/CLE-NODE-SOP.md#처리-넘김-출력) 에 있다. | escalation(본문) | [SOP 턴 처리 — 확인 · 실행 · 처리 넘김](CLE-SOP/CLE-SOP-TURN-HITL.md) |
| 승인 대기 | awaiting approval, `awaiting_approval` | 고객이 확정한 승인 수준의 action 을 실행하지 않고 담당자의 결정을 기다리는 요청 건의 상태. 승인 버전이 없는 절차집의 「승인 전」 과 다르다. | 없음 | [SOP 승인 요청 「용어」](CLE-SOP/CLE-SOP-APPROVAL.md#용어) |
| 승인 요청 | approval request, `sop_approval_request` | 승인 대기인 action 하나를 담당자에게 보이는 결정 대상 한 건. 화면 이름은 「고객 요청 승인」 이다. 절차집 초안의 승인과 다르다. | 없음 | [SOP 승인 요청 「용어」](CLE-SOP/CLE-SOP-APPROVAL.md#용어) |
| 결정 턴 | decision turn | 고객 메시지 없이 담당자의 결정이나 시한 만료를 대화에 반영하는 턴. | 없음 | [SOP 승인 요청 「결정 턴」](CLE-SOP/CLE-SOP-APPROVAL.md#결정-턴) |
| 범위 밖 문의 | out-of-scope inquiry, `out_of_scope` | 진행 중인 요청 건이 없을 때 온, 절차집에 맞는 개념이 없는 고객 메시지. 이어지면 SOP 에이전트 노드가 `out_of_scope` 포트로 내보낸다. 절차로 끝낼 수 없는 일을 내보내는 처리 넘김과 다르다. | 없음 | [SOP 턴 처리 — 요청 건과 절차 진행 「범위 밖 문의」](CLE-SOP/CLE-SOP-TURN-CASE.md#범위-밖-문의) |
| 이어받기 | carry over, `carryOverMessage` | 앞 노드가 처리하지 않고 넘긴 고객 메시지로 SOP 에이전트 노드나 멀티턴 AI 에이전트 노드가 첫 턴을 시작하는 것. | 없음 | [SOP 에이전트 노드 — 고객 메시지 넘기기와 이어받기 「고객 메시지 이어받기」](CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#고객-메시지-이어받기), [AI 에이전트 노드 — 고객 메시지 이어받기](CLE-NODE-AI/CLE-NODE-AGENT-CARRY.md) |
| SOP 골든셋 | SOP golden set | 여러 턴 대본과 기록한 LLM 응답을 CI 에서 재생하는 SOP 에이전트 인수 테스트 묶음. 골든셋과 다르다. | 골든셋(이 뜻으로 단독) | [SOP 추적과 평가 — SOP 골든셋](CLE-SOP/CLE-SOP-EVAL-GOLDEN.md) |
| 절차 추적 | SOP trace, `sop_trace_event` | SOP 에이전트가 턴 처리 단계마다 남기는 구조화 기록. 처리한 이유를 이 기록으로 설명한다. | 없음 | [SOP 추적과 평가](CLE-SOP/CLE-SOP-EVAL.md) |
| 확인 없는 상태 변경 비율 | unconfirmed state change rate, `procedureCompliance` | 상태 변경 호출 가운데 확인 없이 실행된 호출의 비율. 지표 「절차 준수율」 의 화면 이름이고 0 이 가장 좋다. | 절차 준수율(화면 문구) | [SOP 추적과 평가 — 제품 지표와 턴 지연 측정](CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표) |
| 미판정 | undecided, `undecidedViolations` | 판정할 필드가 지워져 1단계 위반인지 정하지 못한 것. 위반 건수와 따로 센다. LLM 판정의 「판정 불가」, 보강함 결과 `undecided` 와 다르다. | 판정 불가(이 뜻으로) | [SOP 추적과 평가 — 추적 저장 규칙](CLE-SOP/CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기) |
| 보강함 | inbox, `sop_inbox_item` | 절차집이 받지 못한 고객 발화를 묶어 보고 처리 상태를 남기는 절차집 상세의 탭. 인앱 알림 목록과 다르다. | 인박스 | [SOP 보강함](CLE-SOP/CLE-SOP-INBOX.md) |
| 개념 공백 | concept gap, `kind = concept` | 고객 메시지에 맞는 개념이 절차집에 없던 일. | 없음 | [SOP 보강함](CLE-SOP/CLE-SOP-INBOX.md#용어) |
| 절차 공백 | procedure gap, `kind = procedure` | 개념은 정했지만 맞는 절차가 절차집에 없던 일. | 없음 | [SOP 보강함](CLE-SOP/CLE-SOP-INBOX.md#용어) |
| 시나리오 | scenario, `sop_scenario` | 절차집 편집자가 고객 · 턴 · 도구 값 · 기대를 적어 두고 화면에서 돌리는 대화. SOP 골든셋의 대본과 다르다. | 테스트 케이스 | [SOP 시나리오 테스트](CLE-SOP/CLE-SOP-SCENARIO.md) |
| 시나리오 실행 | scenario run, `sop_scenario_run` | 시나리오를 하나 이상 골라 한 번에 돌린 것. 워크플로우 실행과 다르다. | 없음 | [SOP 시나리오 테스트](CLE-SOP/CLE-SOP-SCENARIO.md#시나리오-실행) |
| 도구 값 | tool value | 시나리오에서 도구 계약이 불렸을 때 돌려줄 결과. 성공 값이거나 실패 종류다. | 모의 결과, 목 응답 | [SOP 시나리오 테스트](CLE-SOP/CLE-SOP-SCENARIO.md#도구-값) |
| 작성 어시스턴트 | SOP authoring assistant | 규정 문서에서 절차집에 더할 개념 · 절차 · 안내 문서를 제안하는 절차집 상세의 기능. 화면 이름은 「문서에서 초안 만들기」 다. 워크플로우 에디터의 AI 어시스턴트와 다르다. | 어시스턴트(이 뜻으로 단독) | [SOP 작성 어시스턴트](CLE-SOP/CLE-SOP-AUTHOR.md) |
| 작성 실행 | authoring run, `sop_authoring_run` | 작성 어시스턴트가 문서 하나로 제안을 만드는 일 한 번. 워크플로우 실행과 다르다. | 없음 | [SOP 작성 어시스턴트](CLE-SOP/CLE-SOP-AUTHOR.md#작성-실행) |
| 근거 문장 | evidence | 제안 항목의 바탕이 된 규정 문서의 문장. 원문에 그대로 있는지 코드로 확인한 것이다. SOP 턴 처리의 근거 구간(`evidence`, 고객의 말에서 값이 나온 위치)과 다르다. | 없음 | [SOP 작성 어시스턴트 — 제안 만들기](CLE-SOP/CLE-SOP-AUTHOR-PROPOSAL.md) |
| 기본 템플릿 | `template_key`, `templateKey` | 서버와 함께 배포하는 절차집 템플릿. 모든 워크스페이스가 쓴다. 워크스페이스가 게시하는 공유 템플릿과 다르다. | 없음 | [절차집 「템플릿」](CLE-SOP/CLE-SOP-BOOK.md#템플릿) |
| 공유 템플릿 | shared template, `procedure_book_shared_template` | 워크스페이스가 절차집의 승인 버전을 복사해 게시한 템플릿. 게시한 워크스페이스와 공유 대상으로 고른 워크스페이스만 쓴다. 기본 템플릿과 다르다. | 없음 | [SOP 절차집 템플릿 공유](CLE-SOP/CLE-SOP-TEMPLATE.md) |
| 게시 | publish | 절차집의 최신 승인 버전을 복사해 공유 템플릿을 만들거나 그 내용을 바꾸는 일. 마켓플레이스에 공개하는 게시와 다르다. 구분 표기는 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 에 있다. | 없음 | [SOP 절차집 템플릿 공유 「게시」](CLE-SOP/CLE-SOP-TEMPLATE.md#게시) |
| 게시 버전 | `publish_version`, `publishVersion` | 공유 템플릿을 게시할 때마다 1씩 오르는 번호. 절차집의 승인 버전 번호와 다르다. | 없음 | [SOP 절차집 템플릿 공유](CLE-SOP/CLE-SOP-TEMPLATE.md) |
| 공유 대상 | `procedure_book_shared_template_target` | 공유 템플릿을 쓸 수 있게 고른 워크스페이스. 게시한 워크스페이스는 고르지 않아도 쓴다. | 없음 | [SOP 절차집 템플릿 공유](CLE-SOP/CLE-SOP-TEMPLATE.md) |
| 게시 거두기 | withdraw, `DELETE` | 공유 템플릿과 공유 대상을 지우는 일. 이미 만든 절차집은 바뀌지 않는다. 공유받은 쪽이 자기 워크스페이스만 빼는 일은 「공유 끊기」(leave)다. | 없음 | [SOP 절차집 템플릿 공유](CLE-SOP/CLE-SOP-TEMPLATE.md) |
| SOP 도구 실행기 | SOP tool executor | SOP 턴 처리가 도구 계약을 부를 때 쓰는 백엔드 서비스. 승인 버전의 바인딩대로 통합 · HTTP · MCP · 워크플로우를 부르거나 이메일 · 웹훅을 보낸다. 노드가 아니다. SOP 에이전트 영역 문서는 처음에 정의한 뒤 「실행기」 로 줄여 쓸 수 있다. | 없음 | [SOP 도구 실행기](CLE-SOP/CLE-SOP-TOOL.md) |
| 호출 기록 | `sop_tool_call` | SOP 도구 실행기가 쓰기 호출을 보내기 전에 남기고 결과에 따라 끝맺는 기록. 같은 쓰기를 두 번 보내지 않게 하고 앞서 받은 결과를 다시 돌려줄 때 쓴다. LLM 호출 기록(`meta.turnDebug`), 통합의 활동 로그(`IntegrationUsageLog`), 실행기 결과의 외부 호출 기록(`calls`)과 다르다. SOP 에이전트를 다루지 않는 문서에서는 `sop_tool_call` 을 함께 적는다. | 장부(이 뜻으로) | [SOP 도구 실행기 — 외부 호출 · 중복 실행 방지](CLE-SOP/CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call) |
| 실행 키 | action key, `actionKey` | 쓰기 action 하나를 가리키는 값. runner 가 만들어 SOP 도구 실행기에 넘기고 실행기는 이 값으로 호출 기록을 찾아 같은 쓰기를 두 번 보내지 않는다. 대상 잠금에 쓰는 대상 키(`targetKey`)와 다르다. action 정의의 `idempotencyKey` 는 대상 키를 정한다. | 멱등 키(이 뜻으로) | [SOP 도구 실행기 — 중복 실행 방지](CLE-SOP/CLE-SOP-TOOL-CALL-DEDUP.md#실행-키와-대상-키) |
| 대상 잠금 | target lock, `target_key` | 서로 다른 쓰기 action 이 같은 대상을 겹쳐 바꾸지 않게 SOP 도구 실행기가 정한 시간 동안 뒤 호출을 막는 규칙. 대상은 대상 키(`targetKey`)로 가린다. | 없음 | [SOP 도구 실행기 — 중복 실행 방지](CLE-SOP/CLE-SOP-TOOL-CALL-DEDUP.md#대상-잠금) |

## Rationale

2026-10-02 에 [용어 사전](CLE-GLOSSARY.md) 한 문서의 「AI 와 지식 저장소」 절에서 옮겼다. 나눈 이유와 표준을 고른 기준은 그 문서의 Rationale 에 있다.

### 정의 보정

결정일: 2026-10-03

NERV Task `CLE-T-V22XN8` 가 정한 정의 보정을 반영했다.

- 「모델 종류」 · 「재처리 잠금」 · 「임베딩 상태」 · 「검색 모드」 · 「리랭킹」 · 「메모리 종류」: 값 목록을 지우고 색인 「상태값과 enum 표기」 를 가리킨다. 값의 정본은 색인의 그 절이 잇는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 다. 「모델 설정」 의 종류 열거도 「모델 종류」 행을 가리킨다.
- 「처리 중 문서 회수」 · 「유사도 임계값」 · 「메모리 정리」: 정의에서 기준 문서의 수치(시간 · 기본값 · 건수)를 뺐다(색인 표기 원칙 14).

### SOP 에이전트 용어를 더했다

결정일: 2026-12-03

[SOP 에이전트](CLE-SOP/CLE-SOP.md) 영역이 새로 쓰는 말을 올렸다. 정의는 기준 문서 칸의 문서에서 한 줄로 가져왔다. SOP 에이전트 노드는 AI 노드라 이 문서에 둔다. 고객 식별은 [용어 사전 — 외부 상호작용과 채널](CLE-GLOSSARY-IX.md), 통합 operation 실행 층은 [용어 사전 — 통합](CLE-GLOSSARY-INT.md) 에 있다.

- 「요청 건」: SOP 에이전트의 원형 프로토타입은 이 단위를 thread 로 불렀다. 대화 스레드와 글자가 겹쳐 「스레드」 를 이 뜻으로 쓰지 않는다.
- 「절차」: 원형 프로토타입은 이 단위를 model 로 불렀다. 이 제품의 「모델」 은 모델 설정 쪽 뜻이라 쓰지 않는 표기에 올렸다.
- 「골든셋」 · 「SOP 골든셋」: 지식 저장소 평가의 골든셋은 질의와 정답 청크 묶음이고 SOP 골든셋은 여러 턴 대본이다. 먼저 있던 지식 저장소 쪽이 단독 「골든셋」 을 쓴다. 두 행에 서로 다르다고 적었다.
- 「SOP 도구 실행기」: 「채널 프로바이더」 행처럼 「실행기」 로 줄여 쓰는 조건을 정의 칸에 적었다.
- 「승인 검증」: 본문은 「에러」 로 쓰지만 승인 검증 결과의 「오류」 · 「경고」 는 화면에 보이는 등급 이름이라 그대로 인용한다(표기 원칙 8 의 화면 문구 예외, 2026-12-04 결정).
- 함께 고친 문서: [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 에 「골든셋」 · 「스레드」 · 「모델」 행을 더했다. 근거는 위 세 항목이다. 색인에는 약어 SOP 와 대기 표면 `sop_confirmation` 을 더했다.
- 「처리 넘김」 사유 값과 화면 표기는 색인 「상태값과 enum 표기」 에 올리지 않고 [SOP 에이전트 노드](CLE-NODE-AI/CLE-NODE-SOP.md) 를 가리킨다. 이 결정을 할 때 색인 본문이 문서 크기 한도에 닿아 있었다. 종료 사유처럼 색인에 없는 다른 AI 노드 enum 과 같은 방식이다.
- 기각: 용어 사전 하위 문서를 SOP 전용으로 새로 두는 안. 색인 「문서」 목록이 늘고 AI 노드 용어가 두 문서로 갈린다.

### 절차집 그래프 용어를 더했다

결정일: 2026-12-19

[절차집 화면과 API — 절차 그래프](CLE-SOP/CLE-SOP-BOOK-UI-GRAPH.md) 「용어」 절에만 있던 「그래프 노드」 · 「간선」 · 「관계 간선」 을 올렸다. [사용자 가이드](CLE-UI/CLE-UI-GUIDE.md) 용어집에는 「간선」 이 먼저 올라 있었다.

- 「간선」: 워크플로우의 「연결선」 과 영문이 같아 정의에 서로 다르다고 적었다. 연결선은 포트 둘을 잇는 실행 경로이고 간선은 절차집 정의의 값 하나다. 「엣지」 는 [용어 사전 — 워크플로우 작성](CLE-GLOSSARY-WF.md) 의 「연결선」 행처럼 쓰지 않는다.
- 「그래프 노드」 · 「관계 간선」: 절차집 문서와 화면 문구가 이미 「노드」 · 「간선」 으로 줄여 쓴다. 「SOP 도구 실행기」 행처럼 줄여 쓰는 범위를 정의 칸에 적었다.
- 기각: 「연결선」 을 절차집 그래프에도 쓰는 안. 이미 쓰는 화면 문구와 매뉴얼을 바꿔야 하고 워크플로우 캔버스의 선과 구분되지 않는다.
- 기각: [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 에 「노드」 행을 더하는 안. 그 표의 단독 사용 금지는 표에 있는 단어에만 걸리고 「노드」 는 그 표에 없다. 단독 「노드」 는 워크플로우 캔버스의 노드이고, 절차집 그래프 문서와 화면 안에서 줄여 쓰는 조건은 「SOP 도구 실행기」 의 「실행기」 처럼 정의 칸에 적는다.

### SOP 도구 실행기의 중복 방지 용어를 더했다

결정일: 2026-12-24

NERV Task `CLE-T-S56K6B` 가 「호출 기록」 · 「실행 키」 · 「대상 잠금」 을 더했다. SOP 도구 실행기 · SOP 턴 처리 · 데이터 모델 문서가 함께 쓰는데 사전에 없었다.

- 「호출 기록」: AI 노드의 「LLM 호출 기록」 과 글자가 겹친다. 정의에 다르다고 적고 SOP 에이전트를 다루지 않는 문서에서는 테이블 이름을 함께 적게 했다. «장부» 로 부른 문장이 있어 쓰지 않는 표기에 올렸다. 에러 코드 `SOP_TOOL_LEDGER_UNAVAILABLE` 은 식별자라 그대로 둔다.
- 「실행 키」: 외부 서버에 보내는 `Idempotency-Key` 헤더와 action 정의의 `idempotencyKey` 는 이 값이 아니다. 헤더는 실행 키로 만들고 `idempotencyKey` 는 대상 키를 정한다. 그래서 «멱등 키» 로 부르지 않는다.
- 「실행」 은 워크플로우 실행을 가리키는 말이지만 「실행 키」 는 합성어로만 쓰므로 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 에 행을 더하지 않았다.
- 고객 식별 쪽 용어(principal · 고객 식별 시크릿 · 시크릿 교체)는 [용어 사전 — 외부 상호작용과 채널](CLE-GLOSSARY-IX.md), 「통합 operation 실행 층」 은 [용어 사전 — 통합](CLE-GLOSSARY-INT.md) 에서 함께 고쳤다. 「바인딩」 은 이미 올라 있다.

### 범위 밖 문의와 이어받기를 더했다

결정일: 2026-12-25

NERV Task `CLE-T-HBTKJ5` 가 SOP 에이전트 노드에 더한 두 기능의 말이다.

- 「범위 밖 문의」: 보강함의 「개념 공백」과 같은 메시지에서 나오지만 뜻이 다르다. 개념 공백은 절차집을 고칠 거리로 쌓은 기록이고 범위 밖 문의는 대화를 다른 노드로 넘길지 정하는 판단이다. 요청 건이 진행 중이면 개념 공백으로 기록해도 범위 밖 문의로 보지 않는다. 지표의 「범위 밖 비율」은 개념 공백과 같은 기준으로 세므로 `out_of_scope` 로 끝난 대화 수와 맞지 않는다.
- 「이어받기」: 고객이 이미 적은 메시지를 다시 쓰는 것이라 대화 스레드를 잇는 것과 다르다. 대화 스레드는 설정과 상관없이 실행 하나에 하나다. 2026-12-26 에 멀티턴 AI 에이전트도 같은 규칙으로 이어받게 해서 뜻에 넣었다(NERV Task `CLE-T-T9HFR3`).

### 승인 요청 용어를 더했다

결정일: 2026-12-26

[SOP 승인 요청](CLE-SOP/CLE-SOP-APPROVAL.md)이 쓰는 「승인 대기」 · 「승인 요청」 · 「결정 턴」 을 올렸다. 노드 출력 · 추적 · 데이터 모델 문서가 함께 쓴다.

- 절차집의 「승인 검증」 · 「승인 버전」 과 글자가 겹쳐 정의에 서로 다르다고 적었다. 단독 「승인」 은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 에서 「절차집 승인」 과 「고객 요청 승인」 으로 나눈다.

### 템플릿 공유 용어를 더했다

결정일: 2026-12-27

[SOP 절차집 템플릿 공유](CLE-SOP/CLE-SOP-TEMPLATE.md) 가 쓰는 「공유 템플릿」 · 「게시」 · 「게시 버전」 · 「공유 대상」 · 「게시 거두기」 를 올렸다. 화면 · 데이터 모델 · 감사 로그 · 에러 코드 문서가 함께 쓴다.

- 「기본 템플릿」: 지금까지 «템플릿» 으로만 부르던 서버 코드의 템플릿이다. 공유 템플릿과 한 목록에 나와서 이름을 나눴다. 동작은 바뀌지 않는다.
- 「게시 버전」: 같은 승인 버전을 다시 게시해도 오르므로 승인 버전 번호와 맞지 않는다.

### SOP 지표 용어를 더했다

결정일: 2027-01-01

[통계](CLE-OBS/CLE-OBS-STATS.md#sop-탭) 화면에 보이는 「확인 없는 상태 변경 비율」 과 「미판정」 을 올렸다. 「절차 준수율」 은 0 이 가장 좋은 값이라 화면에 쓰면 거꾸로 읽힌다.
