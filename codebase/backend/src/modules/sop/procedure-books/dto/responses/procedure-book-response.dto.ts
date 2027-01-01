import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PROCEDURE_BOOK_CHECK_TARGET_KINDS,
  type ProcedureBookCheckSeverity,
  type ProcedureBookCheckTargetKind,
} from '../../../book';
import { MAX_DEFINITION_ERRORS } from '../../../book/procedure-book-error-limits';

// 근거: NERV `CLE-SOP-BOOK-UI` 「응답」.
/** 응답에 싣는 사용자 참조. */
export class ProcedureBookUserRefDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: '김편집' })
  name: string;
}

/** 초안. 정의 원본과 지금 revision 이다. */
export class ProcedureBookDraftDto {
  // 정의 형식: NERV `CLE-SOP-BOOK-SCHEMA`.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '정규형 초안 정의',
  })
  definition: Record<string, unknown>;

  @ApiProperty({ example: 7, minimum: 1 })
  revision: number;
}

/** 최신 승인 버전 요약. */
export class ProcedureBookLatestVersionDto {
  @ApiProperty({ example: 3, minimum: 1 })
  version: number;

  @ApiProperty({ format: 'uuid' })
  versionId: string;

  @ApiProperty({ format: 'date-time' })
  approvedAt: string;

  @ApiProperty({ type: () => ProcedureBookUserRefDto })
  approvedBy: ProcedureBookUserRefDto;

  @ApiProperty({
    type: [String],
    example: ['cafe24'],
    description:
      '바인딩이 쓰는 연결의 서비스 유형. 통합을 쓰지 않는 `workflow` 는 넣지 않는다(이름표는 `workflowLabels`)',
  })
  services: string[];

  @ApiProperty({
    example: 2,
    minimum: 0,
    description: '승인 때 남은 경고의 전체 수',
  })
  warningCount: number;

  @ApiProperty({ example: 'text-embedding-3-small' })
  embeddingModel: string;

  @ApiProperty({
    example: false,
    description:
      '그 버전의 임베딩 설정 ID · 모델이 지금 워크스페이스 기본 임베딩 설정과 다르면 true. 기본 설정이 없으면 false',
  })
  needsReapproval: boolean;

  @ApiProperty({
    example: false,
    description:
      '그 버전에 노드가 고른 지식 저장소에서 찾는 도구 계약(`source: knowledge_base`)이 있으면 true',
  })
  usesKnowledgeBase: boolean;

  @ApiProperty({
    type: [String],
    example: ['교환 접수'],
    description:
      '그 버전의 워크플로우 바인딩에 나오는 이름표. 절차집에 나오는 순서이고 같은 이름표는 한 번만 싣는다',
  })
  workflowLabels: string[];
}

// 근거: NERV `CLE-SOP-TEMPLATE` 「새 버전 알림」 · 「API」.
/** 절차집을 만들 때 쓴 공유 템플릿. */
export class ProcedureBookSharedTemplateOriginDto {
  @ApiProperty({
    example: '본점 CS 절차',
    description: '만들 때의 템플릿 이름',
  })
  name: string;

  @ApiProperty({ example: 1, minimum: 1, description: '만들 때의 게시 버전' })
  publishVersion: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 2,
    minimum: 1,
    description:
      '지금 게시 버전. 공유가 끊겼거나 게시를 거뒀으면 null 이다. publishVersion 보다 크면 새 버전이 있다',
  })
  currentPublishVersion: number | null;
}

/** 절차집 목록 항목. 상세에서 `draft` 와 `embeddingConfigured` 를 뺀 모양이다. */
export class ProcedureBookSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'CS 절차' })
  name: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  description: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'cafe24-cs-standard',
  })
  templateKey: string | null;

  @ApiProperty({
    type: () => ProcedureBookSharedTemplateOriginDto,
    nullable: true,
    description: '공유 템플릿으로 만들지 않았으면 null',
  })
  sharedTemplate: ProcedureBookSharedTemplateOriginDto | null;

  @ApiProperty({
    type: () => ProcedureBookLatestVersionDto,
    nullable: true,
    description: '승인 버전이 없으면 null',
  })
  latestVersion: ProcedureBookLatestVersionDto | null;

  @ApiProperty({
    example: true,
    description:
      '최신 승인 버전 뒤에 초안이 바뀌었으면 true. 승인 버전이 없으면 false',
  })
  hasUnapprovedChanges: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  @ApiProperty({ type: () => ProcedureBookUserRefDto })
  updatedBy: ProcedureBookUserRefDto;
}

/** 절차집 상세. */
export class ProcedureBookDetailDto extends ProcedureBookSummaryDto {
  @ApiProperty({ type: () => ProcedureBookDraftDto })
  draft: ProcedureBookDraftDto;

  @ApiProperty({
    example: true,
    description: '워크스페이스에 기본 임베딩 설정이 있으면 true',
  })
  embeddingConfigured: boolean;
}

// 근거: NERV `CLE-SOP-BOOK-CHECK` 「결과 형식」.
/** 승인 검증 발견 하나. */
export class ProcedureBookCheckIssueDto {
  @ApiProperty({ enum: ['error', 'warning'] })
  severity: ProcedureBookCheckSeverity;

  @ApiProperty({ example: 'dangling-next' })
  code: string;

  @ApiProperty({ enum: PROCEDURE_BOOK_CHECK_TARGET_KINDS })
  kind: ProcedureBookCheckTargetKind;

  @ApiProperty({
    example: 'proc.exchange',
    description:
      '대상의 ID. 순환은 여러 ID 를 이은 글이다. 길면 잘라서 `targetTruncated` 를 함께 싣는다',
  })
  target: string;

  @ApiPropertyOptional({
    type: Boolean,
    example: true,
    description:
      '`target` 이 길어서 잘랐으면 true. 자르지 않았으면 싣지 않는다',
  })
  targetTruncated?: true;

  @ApiPropertyOptional({
    example: 'next',
    description:
      '대상 안의 필드 경로. 정확히 알 때만 싣는다. 길면 잘라서 `pathTruncated` 를 함께 싣는다',
  })
  path?: string;

  @ApiPropertyOptional({
    type: Boolean,
    example: true,
    description: '`path` 가 길어서 잘랐으면 true. 자르지 않았으면 싣지 않는다',
  })
  pathTruncated?: true;

  @ApiProperty({
    example: "The next procedure was not found (next: 'proc.refund').",
    description: '영문 설명. 길면 잘라서 끝에 `…` 를 붙인다',
  })
  message: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }] },
    example: { procedure: 'proc.refund' },
    description:
      '설명에 끼운 값. 한 코드가 여러 문장을 내면 문장을 가르는 `reason` 도 싣는다. 둘 다 없으면 싣지 않는다. 글이 길면 잘라서 끝에 `…` 를 붙인다',
  })
  params?: Record<string, string | number>;
}

/** 승인 검증 결과. */
export class ProcedureBookCheckResultDto {
  @ApiProperty({
    example: false,
    description: '오류가 없으면 true. `issues` 에 싣지 않은 오류도 본다',
  })
  ok: boolean;

  @ApiProperty({
    example: 1,
    minimum: 0,
    description: '오류의 전체 수. `issues` 에 싣지 않은 것도 센다',
  })
  errorCount: number;

  @ApiProperty({
    example: 1,
    minimum: 0,
    description: '경고의 전체 수. `issues` 에 싣지 않은 것도 센다',
  })
  warningCount: number;

  @ApiProperty({
    type: () => [ProcedureBookCheckIssueDto],
    description: `오류를 먼저 담아 최대 ${MAX_DEFINITION_ERRORS}건이고 크기가 크면 더 적게 싣는다. 길이가 \`errorCount\` 와 \`warningCount\` 의 합보다 짧으면 일부를 뺀 것이다`,
  })
  issues: ProcedureBookCheckIssueDto[];
}

/** 초안을 바꾸는 요청(저장 · 가져오기 · 불러오기)의 응답. 상세에 검증 결과를 더한다. */
export class ProcedureBookSaveResultDto extends ProcedureBookDetailDto {
  @ApiProperty({
    type: () => ProcedureBookCheckResultDto,
    description:
      '저장한 뒤의 초안을 승인 검증(정의 검사 · 바인딩 검사)한 결과. 이름 · 설명만 바꿔도 싣는다',
  })
  check: ProcedureBookCheckResultDto;
}
