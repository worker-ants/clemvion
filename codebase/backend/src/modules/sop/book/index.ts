/**
 * 절차집 정의 형식 · 정규화 · YAML 가져오기와 내보내기. NestJS 에 기대지 않는 순수 모듈이다.
 * 근거: NERV `CLE-SOP-BOOK-SCHEMA`. 승인 검증(`CLE-SOP-BOOK-CHECK`)의 정의 검사와 컴파일도 여기 있고 둘 다 정규형을 입력으로 받는다.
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
  createEmptyProcedureBookDefinition,
  normalizeProcedureBookDefinition,
  type NormalizeProcedureBookResult,
} from './procedure-book-definition';
export {
  PROCEDURE_BOOK_DEFINITION_INVALID,
  PROCEDURE_BOOK_IN_USE,
  PROCEDURE_BOOK_REVISION_CONFLICT,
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
export {
  type CompiledConcept,
  type CompiledProcedure,
  type CompiledProcedureBook,
  type CompiledRelationStep,
  compileProcedureBook,
  NONE_CONCEPT_ID,
  NONE_CONCEPT_LABEL,
  PROCEDURE_BOOK_RESERVED_IDS,
} from './procedure-book-compile';
export {
  checkProcedureBookDefinition,
  type ProcedureBookDefinitionCheckOptions,
} from './procedure-book-check';
export {
  PRINCIPAL_USER_ID_PARAM,
  SOP_PRINCIPAL_ROLES,
  SOP_RELATION_MAX_HOPS_DEFAULT,
} from './procedure-book-check-context';
export {
  type DefinitionCheckErrorCode,
  type DefinitionCheckWarningCode,
  PROCEDURE_BOOK_CHECK_TARGET_KINDS,
  PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS,
  PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS,
  type ProcedureBookCheckIssue,
  type ProcedureBookCheckResult,
  type ProcedureBookCheckSeverity,
  type ProcedureBookCheckTargetKind,
  summarizeProcedureBookCheck,
} from './procedure-book-check-issues';
export {
  PROCEDURE_BOOK_CONDITION_OPERATORS,
  procedureBookConditionFields,
  validateProcedureBookCondition,
  VALUE_SOURCE_TAGS,
} from './procedure-book-condition';
