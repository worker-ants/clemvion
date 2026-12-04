/**
 * 절차집 정의 형식 · 정규화 · YAML 가져오기와 내보내기. NestJS 에 기대지 않는 순수 모듈이다.
 * 근거: NERV `CLE-SOP-BOOK-SCHEMA`. 승인 검증과 컴파일은 이 모듈의 정규형을 입력으로 받는다.
 */
export {
  ACQUIRE_KEYWORDS,
  type BindingParamValue,
  isValidIdOrName,
  isValidResponsePath,
  PROCEDURE_BOOK_FORMAT_VERSION,
  type ProcedureBookAcquireStep,
  type ProcedureBookBinding,
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionInput,
  procedureBookDefinitionSchema,
  type ProcedureBookGuide,
  type ProcedureBookNeed,
  type ProcedureBookOntology,
  type ProcedureBookProcedure,
  type ProcedureBookTool,
  type ValueExpression,
} from './procedure-book-definition.schema';
export {
  normalizeProcedureBookDefinition,
  type NormalizeProcedureBookResult,
} from './procedure-book-definition';
export {
  PROCEDURE_BOOK_DEFINITION_INVALID,
  type ProcedureBookDefinitionErrorItem,
} from './procedure-book-errors';
export {
  exportProcedureBookYaml,
  importProcedureBookYaml,
  ProcedureBookDefinitionInvalidError,
  type ProcedureBookImportResult,
  type ProcedureBookSourceFormat,
  type ProcedureBookYamlFile,
} from './procedure-book-yaml';
