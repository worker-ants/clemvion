/**
 * 조각마다 받은 후보를 모은다. 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「후보 뽑기」.
 */
import { toNfc } from '../sop-authoring-text';
import type { SopAuthoringItemKind } from '../sop-authoring.types';
import type { SopAuthoringOutlineCandidate } from './sop-authoring-answers';
import {
  mergeSopAuthoringRanges,
  type SopAuthoringDocument,
  type SopAuthoringRange,
} from './sop-authoring-document';

/** 인용문을 원문에서 확인한 후보 */
export interface SopAuthoringCandidate {
  kind: SopAuthoringItemKind;
  name: string;
  idName: string;
  /** 문장까지 넓힌 근거. 원문 순서이고 겹치지 않는다. */
  evidence: SopAuthoringRange[];
  /** 원문에서 찾지 못해 버린 인용문의 수 */
  dropped: number;
  /** 문서 순서를 정하는 자리. 근거가 없으면 후보가 나온 조각의 처음이다. */
  position: number;
}

export interface SopAuthoringOutline {
  chunk: SopAuthoringRange;
  candidates: readonly SopAuthoringOutlineCandidate[];
}

export interface SopAuthoringPickedCandidates {
  /** 문서 순서다. */
  candidates: SopAuthoringCandidate[];
  /** 상한을 넘어 뺀 수 */
  dropped: number;
}

/** 이름이 같은지 볼 때 쓰는 값. 공백과 대소문자를 무시한다. */
export const sopAuthoringNameKey = (name: string): string =>
  toNfc(name).replace(/\s+/g, '').toLowerCase();

/** 인용문을 원문에서 찾아 문장까지 넓힌다. 같은 글이 여러 번 나오면 `near` 안의 것을 쓴다. */
export function locateQuotes(
  document: SopAuthoringDocument,
  quotes: readonly string[],
  near: SopAuthoringRange,
): { evidence: SopAuthoringRange[]; dropped: number } {
  const found = quotes
    .map((quote) => document.locate(quote, near))
    .filter((range) => range !== null);
  return {
    evidence: mergeSopAuthoringRanges(
      found.map((range) => document.widen(range)),
    ),
    dropped: quotes.length - found.length,
  };
}

/**
 * 종류와 이름이 같은 후보를 합치고 문서 순서로 `limit` 개까지 고른다. 저장된 초안에 같은 이름의 개념이 있으면 새 개념은
 * 빼고, 절차가 그 개념을 고를 수 있게 칸 채우기에 준다.
 */
export function pickCandidates(
  document: SopAuthoringDocument,
  outlines: readonly SopAuthoringOutline[],
  savedConceptNames: readonly string[],
  limit: number,
): SopAuthoringPickedCandidates {
  const saved = new Set(savedConceptNames.map(sopAuthoringNameKey));
  const merged = new Map<string, SopAuthoringCandidate>();
  for (const { chunk, candidates } of outlines) {
    for (const { kind, name, idName, quotes } of candidates) {
      const nameKey = sopAuthoringNameKey(name);
      if (kind === 'concept' && saved.has(nameKey)) continue;
      const { evidence, dropped } = locateQuotes(document, quotes, chunk);
      const position = evidence[0]?.start ?? chunk.start;
      const key = `${kind}:${nameKey}`;
      const same = merged.get(key);
      if (!same) {
        merged.set(key, { kind, name, idName, evidence, dropped, position });
        continue;
      }
      // 근거를 찾은 자리가 조각의 처음보다 정확하다. 둘 다 근거가 없으면 먼저 나온 조각에 둔다.
      if (evidence.length > 0) {
        same.position =
          same.evidence.length > 0
            ? Math.min(same.position, position)
            : position;
      }
      same.evidence = mergeSopAuthoringRanges([...same.evidence, ...evidence]);
      same.dropped += dropped;
      same.idName ||= idName;
    }
  }
  const ordered = [...merged.values()].sort((a, b) => a.position - b.position);
  return {
    candidates: ordered.slice(0, limit),
    dropped: Math.max(0, ordered.length - limit),
  };
}
