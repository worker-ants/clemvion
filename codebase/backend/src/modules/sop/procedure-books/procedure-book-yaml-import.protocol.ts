import type {
  ProcedureBookImportResult,
  ProcedureBookYamlFile,
} from '../book/procedure-book-yaml';

/**
 * `ProcedureBookYamlImporter` 와 가져오기 워커가 주고받는 메시지 형식. Nest 에 의존하지 않아서 워커 진입 파일이
 * 이 파일만 불러온다(NERV Task `CLE-T-11MVZX`).
 */

/** 워커에 보내는 가져오기 요청. */
export interface ProcedureBookYamlImportRequest {
  id: number;
  files: readonly ProcedureBookYamlFile[];
}

/** 워커가 돌려주는 답. 가져오기가 예외를 던지면 `error` 에 메시지를 담는다. */
export type ProcedureBookYamlImportReply =
  | { id: number; result: ProcedureBookImportResult }
  | { id: number; error: string };
