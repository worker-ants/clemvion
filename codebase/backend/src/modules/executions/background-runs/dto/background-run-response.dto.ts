import { ApiProperty } from '@nestjs/swagger';

/**
 * Background 본문 run 의 집계 상태. 현재 서버 경로상 발행되는 4개 상태만 정의.
 * `cancelled` 는 메인 Execution cancel 이 본문 run 으로 전파되는 흐름이 없어
 * `deriveBackgroundRunStatus` 에 분기가 없다 — 추후 확장 시 추가.
 */
export type BackgroundRunStatus =
  'pending' | 'running' | 'completed' | 'failed';

export class BackgroundRunNodeExecutionDto {
  @ApiProperty({ description: 'NodeExecution UUID', format: 'uuid' })
  id: string;

  @ApiProperty({ description: '소속 Execution UUID', format: 'uuid' })
  executionId: string;

  @ApiProperty({ description: '노드 UUID', format: 'uuid' })
  nodeId: string;

  @ApiProperty({
    description: '부모 NodeExecution — Background 노드의 NodeExecution.id',
    format: 'uuid',
  })
  parentNodeExecutionId: string;

  @ApiProperty({
    description: 'NodeExecution 상태',
    enum: [
      'pending',
      'running',
      'completed',
      'failed',
      'skipped',
      'waiting_for_input',
    ],
  })
  status: string;

  @ApiProperty({ description: '실행 시작 시각 (ISO8601)' })
  startedAt: string;

  @ApiProperty({ description: '실행 종료 시각 (ISO8601)', nullable: true })
  finishedAt: string | null;

  @ApiProperty({ description: '실행 소요 시간 (ms)', nullable: true })
  durationMs: number | null;

  // 근거: [응답 자격 증명 마스킹 「inputData 는 두 수준 모두 가린다」](CLE-API-EGRESS-PIPELINE#41-inputdata-는-두-수준-모두-가린다)
  @ApiProperty({
    description:
      '입력 데이터 (JSON). 자격증명으로 판별된 값은 마스킹되어 반환된다(DB 원문과 다를 수 있음). `Execution.inputData` 도 2026-08-20 부터 같은 규칙이다 — 두 레벨이 갈리지 않는다.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  inputData: Record<string, unknown> | null;

  // 근거: [응답 자격 증명 마스킹 「내부 읽기 경로」](CLE-API-EGRESS-SURFACE#35-내부-읽기-경로)
  @ApiProperty({
    description:
      '출력 데이터 (JSON, NodeHandlerOutput shape). 자격증명으로 판별된 값은 마스킹되어 반환된다(DB 원문과 다를 수 있음) — 형제 필드 `error` 와 같은 정책. ingestion 이 남긴 `[REDACTED]` 마커는 보존된다.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  outputData: Record<string, unknown> | null;

  // 근거: [응답 자격 증명 마스킹 「내부 읽기 경로」](CLE-API-EGRESS-SURFACE#35-내부-읽기-경로)
  @ApiProperty({
    description:
      '에러 정보. 자격증명으로 판별된 값은 마스킹되어 반환된다(DB 원문과 다를 수 있음) — 실행 상세의 `nodeExecutions[].error` 와 같은 관문. 입력을 기다려야 해서 본문을 끝낸 노드는 `status` 가 `skipped` 이고 여기에 사유가 있다(`code: BACKGROUND_BODY_INPUT_WAIT`). 본문이 부른 서브 워크플로우 안에서 멈췄으면 호출한 Workflow 노드가 그렇게 닫힌다.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  error: Record<string, unknown> | null;
}

export class BackgroundRunNodeExecutionsPageDto {
  @ApiProperty({
    description: '현재 페이지의 NodeExecution 목록',
    type: () => [BackgroundRunNodeExecutionDto],
  })
  data: BackgroundRunNodeExecutionDto[];

  @ApiProperty({
    description: '다음 페이지 cursor (opaque base64). 없으면 null.',
    nullable: true,
  })
  nextCursor: string | null;

  @ApiProperty({ description: '추가 페이지 존재 여부' })
  hasMore: boolean;
}

export class BackgroundRunNotificationDto {
  @ApiProperty({ description: 'Notification UUID', format: 'uuid' })
  id: string;

  @ApiProperty({
    description: '알림 타입',
    example: 'background_failed',
  })
  type: string;

  @ApiProperty({ description: '알림 제목' })
  title: string;

  @ApiProperty({ description: '알림 본문' })
  message: string;

  @ApiProperty({ description: '발송 채널 (in_app / email)' })
  channel: string;

  @ApiProperty({ description: '생성 시각 (ISO8601)' })
  createdAt: string;
}

export class BackgroundRunResponseDto {
  @ApiProperty({
    description: 'Background 본문 run 식별자 (UUID v4)',
    format: 'uuid',
  })
  backgroundRunId: string;

  @ApiProperty({ description: '메인 Execution UUID', format: 'uuid' })
  executionId: string;

  @ApiProperty({
    description: 'Background 노드 자체의 NodeExecution.id',
    format: 'uuid',
  })
  parentNodeExecutionId: string;

  @ApiProperty({
    description:
      'Background 본문 집계 상태. 서버가 멈춰 끊긴 노드 실행(`error.code: SERVER_INTERRUPTED`)은 본문이 다시 돌면 세지 않는다. 그래서 `failed` 였다가 다른 상태로 바뀔 수 있다.',
    enum: ['pending', 'running', 'completed', 'failed'],
  })
  status: BackgroundRunStatus;

  @ApiProperty({ description: 'fork 시점 (ISO8601)' })
  startedAt: string;

  @ApiProperty({ description: '본문 종료 시점 (ISO8601)', nullable: true })
  completedAt: string | null;

  @ApiProperty({
    description: '본문 실행 시간 (ms). 진행 중이면 null',
    nullable: true,
  })
  durationMs: number | null;

  @ApiProperty({
    description: '본문 노드들의 NodeExecution (cursor 페이지네이션)',
    type: () => BackgroundRunNodeExecutionsPageDto,
  })
  nodeExecutions: BackgroundRunNodeExecutionsPageDto;

  @ApiProperty({
    description:
      '본 backgroundRun 와 연관된 알림 (background_failed 등). 전체 반환.',
    type: () => [BackgroundRunNotificationDto],
  })
  notifications: BackgroundRunNotificationDto[];
}
