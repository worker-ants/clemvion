import type { ProcedureBookExportTarget } from './procedure-book-version-param';

/** 파일 이름에 쓸 수 없는 글자. Windows 가 막는 글자와 제어 문자(U+0000 ~ U+001F, U+007F)다. */
const FILE_NAME_FORBIDDEN_CHARS = new Set('\\/:*?"<>|');

function isForbiddenFileNameChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 0x1f || code === 0x7f || FILE_NAME_FORBIDDEN_CHARS.has(char);
}

/**
 * 내보내기 파일 이름. 승인 버전은 `<절차집 이름>-v<번호>.yaml`, 초안은 `<절차집 이름>-draft.yaml` 이다.
 * 파일 이름에 쓸 수 없는 글자는 `_` 로 바꾼다. 근거: NERV `CLE-SOP-BOOK-UI` 「가져오기와 내보내기」.
 */
export function procedureBookExportFileName(
  name: string,
  target: ProcedureBookExportTarget,
): string {
  const safeName = Array.from(name, (char) =>
    isForbiddenFileNameChar(char) ? '_' : char,
  ).join('');
  const suffix = target === 'draft' ? 'draft' : `v${target}`;
  return `${safeName}-${suffix}.yaml`;
}
