import {
  SOP_INBOX_RECLASSIFY_MAX,
  type SopInboxGroup,
  type SopInboxItem,
  type SopInboxKind,
  type SopInboxStatusChange,
} from "@/lib/api/sop-inbox";

/** 정의를 고칠 때 참고로 보이는 고객 글의 수(CLE-SOP-INBOX 「화면」). */
const REFERENCE_TEXT_MAX = 5;

/**
 * 묶음의 대표. 먼저 들어온 항목으로 잡아 새 항목이 와도 대표 글과 펼친 상태가 바뀌지 않는다.
 * 서버는 최신 항목부터 싣는다.
 */
export function representativeItem(group: SopInboxGroup): SopInboxItem {
  return group.items[group.items.length - 1];
}

export function openItems(group: SopInboxGroup): SopInboxItem[] {
  return group.items.filter((item) => item.status === "new" || item.status === "reviewing");
}

/** 상태 변경 요청에 실을 항목. 화면에서 본 상태를 함께 보낸다. */
export function changeItems(items: readonly SopInboxItem[]): SopInboxStatusChange["items"] {
  return items.map(({ id, status }) => ({ id, from: status }));
}

/** 다시 분류할 항목. 원문이 없는 항목은 서버가 건너뛰므로 뺀다. 한도를 넘으면 오래된 것부터 고른다. */
export function reclassifyTargets(group: SopInboxGroup): { ids: number[]; remaining: number } {
  const oldestFirst = openItems(group)
    .filter((item) => item.textState !== "missing")
    .map((item) => item.id)
    .reverse();
  const ids = oldestFirst.slice(0, SOP_INBOX_RECLASSIFY_MAX);
  return { ids, remaining: oldestFirst.length - ids.length };
}

export function referenceTexts(group: SopInboxGroup): string[] {
  const texts = new Map<string, string>();
  for (const { text } of group.items) {
    const key = text?.replace(/\s+/g, " ").trim();
    if (text && key && !texts.has(key)) texts.set(key, text);
  }
  return [...texts.values()].slice(0, REFERENCE_TEXT_MAX);
}

export function countItems(groups: readonly SopInboxGroup[], kind: SopInboxKind): number {
  return groups.reduce((sum, group) => sum + (group.kind === kind ? group.items.length : 0), 0);
}

/** 임베딩을 계산할 수 있는 항목. 아직 계산하지 않은 것은 새 항목에 몰려 있어 최신부터 돌려준다. */
export function embeddableIds(groups: readonly SopInboxGroup[]): number[] {
  return groups
    .flatMap((group) => group.items)
    .filter((item) => item.textState !== "missing")
    .map((item) => item.id)
    .sort((a, b) => b - a);
}

export function chunkIds(ids: readonly number[], size: number): number[][] {
  const chunks: number[][] = [];
  for (let start = 0; start < ids.length; start += size) chunks.push(ids.slice(start, start + size));
  return chunks;
}
