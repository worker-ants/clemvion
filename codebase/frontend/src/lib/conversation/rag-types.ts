/**
 * RAG 검색 결과 타입 — `meta.ragSources` / `meta.turnDebug[]` 의 frontend 표현.
 *
 * `@/lib/conversation/` 에 사는 이유: `conversation-utils.ts` 의 `mergeRagRetrievalItems` 가
 * `TurnRagDelta[]` 를 받으므로, 이 타입이 `@/components/` 에 있으면 레이어 역전이 된다
 * (spec/conventions/frontend-layering.md §3). `output-shape.ts` 는 기존 소비처 안정성을
 * 위해 re-export 를 유지한다.
 *
 * 스키마 SoT: spec/5-system/10-graph-rag.md §4.3 · spec/5-system/9-rag-search.md §4.1
 */

export interface RagSource {
  chunkId: string;
  documentId: string;
  documentName: string;
  /** 200자 미리보기 */
  content: string;
  /** 0~1 cosine 유사도 */
  score: number;
  /** graph 모드: 'seed' (vector top-K) 또는 'expanded' (그래프 확장) */
  origin?: "seed" | "expanded";
}

/** 참조가 0건인 이유(`ragDiagnostics.skipReason`). 서버는 지금 `empty_user_prompt` 를 내지 않는다. 옛 실행 기록을 읽으려고 둔다. */
export const RAG_SKIP_REASONS = [
  "empty_user_prompt",
  "empty_kb_list",
  "kb_unsearchable",
  "search_failed",
  "no_results",
] as const;

export type RagSkipReason = (typeof RAG_SKIP_REASONS)[number];

export interface RagDiagnostics {
  attempted: boolean;
  searchedKbCount: number;
  queriesUsed: string[];
  resultCount: number;
  skipReason?: RagSkipReason;
}

/**
 * 한 턴 동안 호출된 KB tool 의 chunk delta + 진단 (References 탭 per-turn delta).
 * (formerly `TurnDebugEntry` — `conversation-utils.ts` 의 canonical-shaped
 * `TurnDebugEntry`(llmCalls/toolCalls/totalDurationMs)와의 동명 충돌 해소를 위해
 * `TurnRagDelta` 로 rename. dev 1b.)
 */
export interface TurnRagDelta {
  turnIndex: number;
  ragSources: RagSource[];
  ragDiagnostics: RagDiagnostics | null;
}

/**
 * `sources[]` 에서 문서명을 dedup 해 표시 순서대로 돌려준다.
 *
 * Inv-9 (spec/conventions/conversation-thread.md §9.9) 는 🔎 `rag` 행 · 📚
 * References chip · References 탭이 **같은 turnIndex 에 같은 sources[]** 를
 * 보이도록 강제한다. dedup 규칙이 표면마다 복제되면 그 불변량이 조용히 갈라지므로
 * 단일 헬퍼로 둔다.
 */
export function uniqueDocumentNames(sources: RagSource[]): string[] {
  return Array.from(new Set(sources.map((s) => s.documentName)));
}
