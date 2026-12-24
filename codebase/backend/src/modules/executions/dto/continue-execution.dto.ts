import { ApiPropertyOptional } from '@nestjs/swagger';

// `POST /api/executions/:id/continue` 요청 본문 — **OpenAPI 스키마 전용**.
//
// `continueExecution` 의 `@Body()` 파라미터는 인라인 객체 타입을 유지하고 이 클래스는 `@ApiBody({ type })` 로만 쓴다 — 선례
// `workflows/dto/execute-workflow.dto.ts`. 파라미터 타입을 이 클래스로 바꾸면 전역 `CustomValidationPipe` 가 진입해 여분 키가
// 400 이 된다(데코레이터가 없으면 모든 요청이 거부된다). 값 검증은 엔진이 한다. 폼 노드는 필드 정의로, SOP 확인 카드 응답은 응답
// 형식으로 본다. AI 에이전트가 띄운 폼(`render_form`)의 값은 검증하지 않는다. 캐너리: `executions-continue-body.spec.ts`.
//
// 내부 서사를 `//` 에 두는 이유: JSDoc 은 공개 OpenAPI `description` 으로 나간다(`spec/conventions/swagger.md` §3).

/** 입력 대기 실행에 전달하는 제출. 폼 제출이나 SOP 확인 카드 응답이다. */
export class ContinueExecutionRequestDto {
  /**
   * 폼이면 필드 이름 → 값. SOP 확인 카드 응답이면 `decision`(`confirm` · `cancel` · `modify`) · `caseId` · `actionId` ·
   * `version` 과 `modify` 일 때의 `changes`. 폼 노드의 필드 정의나 카드 응답 형식에 어긋나면 400 `VALIDATION_ERROR`(첫 오류만).
   */
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  formData?: Record<string, unknown>;
}
