// 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-047 ~ 049.
// 프런트엔드의 파일 수 상한 · 안내 문구 · 가이드가 이 값과 같은지는 프런트엔드 계약 테스트가 본다.

/** 만들기 · 가져오기 한 번에 받는 YAML 파일 수. */
export const PROCEDURE_BOOK_IMPORT_MAX_FILES = 20;

/** 가져오기 한 건을 처리하는 시간의 상한. 워커에 맡긴 때부터 잰다. */
export const PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS = 10_000;

/** 처리 중인 한 건 말고 기다릴 수 있는 가져오기의 수. */
export const PROCEDURE_BOOK_IMPORT_MAX_WAITING = 4;
