/** 글을 `max` 글자(UTF-16 단위, 입력 칸의 maxLength 와 같다)까지 자른다. 이모지 같은 두 단위 글자의 중간에서 끊지 않는다. */
export function clipText(text: string, max: number): string {
  const cut = text.slice(0, max);
  return cut.length < text.length && /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
