import type { BindingOperationService } from './procedure-book-binding-operations';
import type {
  CheckIssueCollector,
  CheckTarget,
} from './procedure-book-check-issues';
import type {
  ProcedureBookBinding,
  ProcedureBookTool,
} from './procedure-book-definition.schema';

/**
 * 바인딩 검사의 코드 목록과 검사 파일들이 함께 쓰는 타입. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」.
 *
 * 진입점은 `procedure-book-check-bindings.ts` 다. 검사는 바인딩 종류별 파일(`-binding-operation` · `-binding-http` ·
 * `-binding-notify` · `-binding-mcp` · `-binding-workflow`)과 여러 바인딩이 받는 검사 파일(`-binding-common` · `-binding-owner` · `-binding-example`)로 나눴다.
 */

/** 바인딩 검사의 오류 코드. 정의 검사 코드와 겹치지 않는다. */
export const PROCEDURE_BOOK_BINDING_CHECK_ERRORS = [
  'binding-missing',
  'binding-not-allowed',
  'binding-unknown-operation',
  'binding-unknown-field',
  'binding-field-kind-mismatch',
  'binding-missing-required',
  'binding-side-effect',
  'binding-bad-expression',
  'binding-unknown-input',
  'binding-output-unmapped',
  'binding-output-unknown',
  'binding-owner-missing',
  'binding-owner-path-on-write',
  'binding-owner-check-invalid',
  'binding-owner-service',
  'binding-write-service',
  'binding-http-path',
  'binding-email-recipient',
  'binding-mcp-schema',
  'binding-http-no-example',
  'binding-path-not-in-example',
] as const;

/** 바인딩 검사의 경고 코드. 승인을 막지 않는다. */
export const PROCEDURE_BOOK_BINDING_CHECK_WARNINGS = [
  'binding-write-no-side-effect',
  'binding-path-unverified',
  'binding-restricted-operation',
  'binding-mcp-read-unverified',
  'binding-workflow-read-unverified',
] as const;

export type BindingCheckErrorCode =
  (typeof PROCEDURE_BOOK_BINDING_CHECK_ERRORS)[number];
export type BindingCheckWarningCode =
  (typeof PROCEDURE_BOOK_BINDING_CHECK_WARNINGS)[number];

export type BindingIssueCollector = CheckIssueCollector<
  BindingCheckErrorCode,
  BindingCheckWarningCode
>;
export type HttpBinding = Extract<ProcedureBookBinding, { service: 'http' }>;
export type EmailBinding = Extract<ProcedureBookBinding, { service: 'email' }>;
export type WebhookBinding = Extract<
  ProcedureBookBinding,
  { service: 'webhook' }
>;
export type McpBinding = Extract<ProcedureBookBinding, { service: 'mcp' }>;
export type WorkflowBinding = Extract<
  ProcedureBookBinding,
  { service: 'workflow' }
>;
/** 메타데이터로 확인하는 Cafe24 · MakeShop 바인딩 */
export type OperationBinding = Extract<
  ProcedureBookBinding,
  { service: BindingOperationService }
>;

/** 계약 입력을 가리키는 값 식의 머리. `$input.<필드>` 다. */
export const INPUT_EXPRESSION_PREFIX = '$input.';

/** 계약 하나를 검사하는 동안 함께 쓰는 값 */
export interface ToolCheck {
  issues: BindingIssueCollector;
  tool: ProcedureBookTool;
  at: CheckTarget;
  /** 같은 정의 안의 계약. 같은 ID 가 여럿이면 뒤의 것이다(`duplicate-id` 가 따로 막는다). */
  toolById: ReadonlyMap<string, ProcedureBookTool>;
  /** 값 식 `$principal.userId` 를 쓴 잎의 경로. MakeShop 바인딩이 `binding-owner-service` 로 쓴다. */
  principalPaths: string[];
}
