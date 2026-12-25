/**
 * 보강함 묶기. 항목과 유사도를 받아 묶음을 만드는 순수 함수다. DB 와 모델을 부르지 않는다.
 * 근거: NERV `CLE-SOP-INBOX` 「묶음」(REQ-SOPINBOX-002 · 003).
 */
import {
  SOP_INBOX_OPEN_STATUSES,
  SOP_INBOX_SIMILARITY_THRESHOLD,
  type SopInboxKind,
  type SopInboxStatus,
} from './sop-inbox.types';

export interface SopInboxGroupable {
  id: number;
  kind: SopInboxKind;
  /** 기준 개념. 개념 공백이거나 읽지 못했으면 null */
  conceptId: string | null;
  /** 원문. 남아 있지 않으면 null */
  text: string | null;
}

export interface SopInboxGroup<T> {
  kind: SopInboxKind;
  conceptId: string | null;
  items: T[];
}

/** 두 항목의 유사도. 견줄 수 없으면 null */
export type SopInboxSimilarityLookup = (a: number, b: number) => number | null;

export interface SopInboxSimilarityPair {
  a: number;
  b: number;
  similarity: number;
}

export interface SopInboxSimilarityPlan {
  /** DB 에서 견줄 항목 */
  ids: number[];
  /** `ids` 와 순서가 같다. 번호가 같은 항목끼리만 견준다. */
  buckets: number[];
  lookup: (
    pairs: readonly SopInboxSimilarityPair[],
  ) => SopInboxSimilarityLookup;
}

export function normalizeInboxText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** 종류와 기준 개념이 같은 항목끼리 같은 값이다. 개념 id 안의 글자와 섞이지 않게 JSON 으로 잇는다. */
function bucketKey(item: SopInboxGroupable): string {
  return JSON.stringify([item.kind, item.conceptId]);
}

/**
 * `id` 가 작은 항목부터 앞선 묶음의 대표와 견줘 넣는다. 정리한 글이 같은 묶음이 먼저고 없으면 유사도가 가장 높은 묶음이다.
 * 새 항목은 `id` 가 가장 커서 앞선 항목의 묶음을 바꾸지 않는다. 묶음은 만든 순서, 안의 항목은 `id` 순서로 돌려준다.
 */
export function groupInboxItems<T extends SopInboxGroupable>(
  items: readonly T[],
  similarity: SopInboxSimilarityLookup,
  threshold: number = SOP_INBOX_SIMILARITY_THRESHOLD,
): SopInboxGroup<T>[] {
  const groups: SopInboxGroup<T>[] = [];
  const byBucket = new Map<
    string,
    { representative: number; text: string; group: SopInboxGroup<T> }[]
  >();
  for (const item of [...items].sort((a, b) => a.id - b.id)) {
    const created = (): SopInboxGroup<T> => {
      const group = {
        kind: item.kind,
        conceptId: item.conceptId,
        items: [item],
      };
      groups.push(group);
      return group;
    };
    if (item.text === null) {
      created();
      continue;
    }
    const key = bucketKey(item);
    const text = normalizeInboxText(item.text);
    const candidates = byBucket.get(key) ?? [];
    byBucket.set(key, candidates);
    let found = candidates.find((candidate) => candidate.text === text);
    if (!found) {
      let best = threshold;
      for (const candidate of candidates) {
        const value = similarity(candidate.representative, item.id);
        if (value === null || value < best) continue;
        // 유사도가 같으면 먼저 만든 묶음에 넣는다
        if (found && value === best) continue;
        best = value;
        found = candidate;
      }
    }
    if (found) found.group.items.push(item);
    else candidates.push({ representative: item.id, text, group: created() });
  }
  return groups;
}

/**
 * DB 에서 견줄 항목을 고른다. 종류 · 기준 개념 · 정리한 글이 같은 항목은 임베딩이 있는 하나만 대신 견준다.
 *
 * @param embedded 지금 설정으로 만든 임베딩이 있는 항목
 */
export function planInboxSimilarity(
  items: readonly SopInboxGroupable[],
  embedded: ReadonlySet<number>,
): SopInboxSimilarityPlan {
  const bucketNumbers = new Map<string, number>();
  const standIns = new Map<string, number>();
  const textKeyOf = new Map<number, string>();
  const ids: number[] = [];
  const buckets: number[] = [];
  for (const item of [...items].sort((a, b) => a.id - b.id)) {
    if (item.text === null) continue;
    const bucket = bucketKey(item);
    const textKey = JSON.stringify([bucket, normalizeInboxText(item.text)]);
    textKeyOf.set(item.id, textKey);
    if (!embedded.has(item.id) || standIns.has(textKey)) continue;
    standIns.set(textKey, item.id);
    if (!bucketNumbers.has(bucket)) {
      bucketNumbers.set(bucket, bucketNumbers.size);
    }
    ids.push(item.id);
    buckets.push(bucketNumbers.get(bucket)!);
  }
  const standInOf = (id: number): number | undefined =>
    standIns.get(textKeyOf.get(id) ?? '');
  return {
    ids,
    buckets,
    lookup: (pairs) => {
      const values = new Map(
        pairs.map((pair) => [pairKey(pair.a, pair.b), pair.similarity]),
      );
      return (a, b) => {
        const left = standInOf(a);
        const right = standInOf(b);
        if (left === undefined || right === undefined) return null;
        return values.get(pairKey(left, right)) ?? null;
      };
    },
  };
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export function isOpenInboxStatus(status: SopInboxStatus): boolean {
  return (SOP_INBOX_OPEN_STATUSES as readonly string[]).includes(status);
}

/** 열린 항목이 많은 묶음, 최신 항목이 있는 묶음 순서로 놓는다. 묶음 안은 최신 항목부터다. */
export function sortInboxGroups<
  T extends { id: number; status: SopInboxStatus; at: Date },
>(groups: readonly SopInboxGroup<T>[]): SopInboxGroup<T>[] {
  const newestFirst = (a: T, b: T): number =>
    b.at.getTime() - a.at.getTime() || b.id - a.id;
  const openCount = (group: SopInboxGroup<T>): number =>
    group.items.filter((item) => isOpenInboxStatus(item.status)).length;
  return groups
    .map((group) => ({ ...group, items: [...group.items].sort(newestFirst) }))
    .map((group) => ({ group, open: openCount(group) }))
    .sort(
      (a, b) =>
        b.open - a.open || newestFirst(a.group.items[0], b.group.items[0]),
    )
    .map(({ group }) => group);
}
