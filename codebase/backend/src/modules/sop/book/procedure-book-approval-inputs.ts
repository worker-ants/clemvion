import type { SopConnectionService } from '../sop-connections';
import type {
  CompiledConcept,
  CompiledProcedure,
  CompiledProcedureBook,
} from './procedure-book-compile';
import type {
  ProcedureBookBinding,
  ProcedureBookDefinition,
  ProcedureBookGuide,
} from './procedure-book-definition.schema';

/**
 * 승인이 컴파일 결과에서 뽑아 승인 버전에 저장하는 값. 근거: NERV `CLE-SOP-BOOK` 「임베딩 저장」 · 「`procedure_book_version`」.
 * 모델을 부르지 않는 순수 함수만 둔다. 임베딩 호출과 저장은 승인 서비스가 한다.
 */

/** 임베딩 대상의 종류. 승인 버전의 저장 컬럼과 하나씩 맞는다. */
export type ProcedureBookEmbeddingKind = 'concept' | 'procedure' | 'guide';

export interface ProcedureBookEmbeddingTarget {
  kind: ProcedureBookEmbeddingKind;
  id: string;
  /** 임베딩할 글. 자르거나 나누지 않는다. */
  text: string;
}

/** 종류별 ID → 벡터 표. 승인 버전의 `concept_embeddings` · `procedure_embeddings` · `guide_embeddings` 다. */
export interface ProcedureBookEmbeddingMaps {
  concepts: Record<string, number[]>;
  procedures: Record<string, number[]>;
  guides: Record<string, number[]>;
}

/** 개념(인스턴스)의 임베딩할 글. `label` 과 `description` 을 줄바꿈으로 잇고 설명이 없으면 `label` 만 쓴다. */
export function conceptEmbeddingText(
  concept: Pick<CompiledConcept, 'label' | 'description'>,
): string {
  return concept.description
    ? `${concept.label}\n${concept.description}`
    : concept.label;
}

/** 진입 절차의 임베딩할 글. `label`, 공백 하나, `semanticCondition` 을 이어 앞뒤 공백을 뗀다. */
export function entryProcedureEmbeddingText(
  procedure: Pick<CompiledProcedure, 'label' | 'semanticCondition'>,
): string {
  return `${procedure.label} ${procedure.semanticCondition ?? ''}`.trim();
}

/**
 * 안내 문서의 임베딩할 글. `title`, 빈 줄, `body` 를 잇는다.
 * 승인 검증의 3,000자 한도(`guide-embedding-too-long`)도 이 글로 센다.
 */
export function guideEmbeddingText(
  guide: Pick<ProcedureBookGuide, 'title' | 'body'>,
): string {
  return `${guide.title}\n\n${guide.body}`;
}

/**
 * 임베딩할 대상을 개념 · 진입 절차 · 안내 문서 순서로 모은다. 각 종류 안은 정의 순서다.
 *
 * - 시스템 개념(「해당 없음」)은 분류 후보 끝에 늘 붙으므로 넣지 않는다.
 * - 안내 문서는 검색 역할(`acl.roles`)과 상관없이 모두 넣는다. 역할로 거르는 일은 검색할 때 한다.
 */
export function collectEmbeddingTargets(
  compiled: CompiledProcedureBook,
): ProcedureBookEmbeddingTarget[] {
  return [
    ...compiled.concepts
      .filter((concept) => !concept.system)
      .map((concept) => ({
        kind: 'concept' as const,
        id: concept.id,
        text: conceptEmbeddingText(concept),
      })),
    ...compiled.procedures
      .filter((procedure) => procedure.entry)
      .map((procedure) => ({
        kind: 'procedure' as const,
        id: procedure.id,
        text: entryProcedureEmbeddingText(procedure),
      })),
    ...compiled.guides.map((guide) => ({
      kind: 'guide' as const,
      id: guide.id,
      text: guideEmbeddingText(guide),
    })),
  ];
}

/**
 * 바인딩이 쓰는 연결의 서비스 유형. 중복 없이 이름순이다. 승인 버전의 `services` 컬럼 값이다. 워크플로우 바인딩은 통합 연결을 쓰지 않아
 * 넣지 않는다.
 */
export function procedureBookServices(
  definition: Pick<ProcedureBookDefinition, 'tools'>,
): SopConnectionService[] {
  const services = new Set<SopConnectionService>();
  for (const { binding } of definition.tools) {
    if (binding && binding.service !== 'workflow') {
      services.add(binding.service);
    }
  }
  return [...services].sort();
}

/**
 * 워크플로우 바인딩의 이름표. 절차집에 나오는 순서이고 같은 이름표는 한 번만 싣는다. 노드의 턴 시작 확인과 그래프 경고가 함께
 * 쓴다(NERV `CLE-NODE-SOP-WF`). 절차집 응답의 `workflowLabels` 는 같은 판정을 SQL 로 한다(`procedure-books.service.ts`).
 */
export function procedureBookWorkflowLabels(
  bindings: Iterable<ProcedureBookBinding | null | undefined>,
): string[] {
  const labels = new Set<string>();
  for (const binding of bindings) {
    if (binding?.service === 'workflow') labels.add(binding.operation);
  }
  return [...labels];
}

/**
 * 임베딩 호출이 돌려준 벡터를 그대로 저장해도 되는가. 대상 수만큼 오고, 모두 비어 있지 않은 같은 차원이며, 값이 유한한
 * 숫자여야 한다. 제공자가 개수를 틀리게 돌려주면 ID 와 벡터의 짝이 어긋나므로 저장하지 않는다.
 */
export function isUsableEmbeddingBatch(
  vectors: readonly unknown[],
  expectedCount: number,
): vectors is number[][] {
  if (vectors.length !== expectedCount) return false;
  let dimension: number | null = null;
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length === 0) return false;
    if (dimension !== null && vector.length !== dimension) return false;
    dimension = vector.length;
    if (!vector.every((value) => Number.isFinite(value))) return false;
  }
  return true;
}

/** 대상과 같은 순서의 벡터를 종류별 표로 나눈다. ID 는 `__proto__` 여도 자기 속성으로 남긴다. */
export function assembleEmbeddingMaps(
  targets: readonly ProcedureBookEmbeddingTarget[],
  vectors: readonly number[][],
): ProcedureBookEmbeddingMaps {
  const entries = (kind: ProcedureBookEmbeddingKind) =>
    Object.fromEntries(
      targets.flatMap((target, index) =>
        target.kind === kind ? [[target.id, vectors[index]] as const] : [],
      ),
    );
  return {
    concepts: entries('concept'),
    procedures: entries('procedure'),
    guides: entries('guide'),
  };
}
