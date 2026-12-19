import type { ProcedureBookFile } from "@/lib/api/procedure-books";

/** 만들기 · 가져오기 한 번에 보내는 파일 수. 서버 `PROCEDURE_BOOK_IMPORT_MAX_FILES` 와 같다(REQ-SOPBOOK-047). */
export const YAML_FILES_MAX = 20;

const YAML_EXTENSION = /\.ya?ml$/i;

/** 가져오기 · 만들기 대화상자가 받는 파일인지. CLE-SOP-BOOK-UI 「가져오기와 내보내기」는 `.yaml` · `.yml` 만 받는다. */
export function isYamlFileName(name: string): boolean {
  return YAML_EXTENSION.test(name);
}

/** 고른 파일을 읽지 못했다. API 요청 전에 난 에러라 서버 에러와 나눠 알린다. */
export class YamlFileReadError extends Error {
  constructor(readonly fileName: string) {
    super(`Failed to read ${fileName}`);
    this.name = "YamlFileReadError";
  }
}

/** 고른 파일을 텍스트로 읽어 API 가 받는 `{ name, content }` 목록으로 만든다. */
export async function readYamlFiles(files: readonly File[]): Promise<ProcedureBookFile[]> {
  return Promise.all(
    files.map(async (file) => {
      try {
        return { name: file.name, content: await file.text() };
      } catch {
        throw new YamlFileReadError(file.name);
      }
    }),
  );
}
