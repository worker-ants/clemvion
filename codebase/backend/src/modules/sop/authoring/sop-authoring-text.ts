/**
 * PostgreSQL 이 받지 않거나 화면에 보이지 않는 글자를 뺀다. NUL 과 짝 없는 서로게이트는 `jsonb` 와 `text` 에 저장하지
 * 못한다. 줄바꿈과 탭은 남긴다.
 */
export const removeUnstorable = (value: string): string =>
  value.replace(
    // eslint-disable-next-line no-control-regex
    /[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd\ufeff]/gu,
    '',
  );
