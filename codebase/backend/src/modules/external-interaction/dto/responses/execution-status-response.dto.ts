import {
  EXECUTION_RESULT_VALUE_ONE_OF,
  type ExecutionResultValue,
} from '../../../../shared/utils/execution-result-schema';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import type { ConversationThread } from '../../../../shared/conversation-thread/conversation-thread.types';
import {
  EIA_EXECUTION_STATUS_VALUES,
  type ExecutionStatusLiteral,
} from './execution-status.literal';

/** waiting_for_input 상태에서 현재 입력을 대기 중인 노드. [Spec EIA §5.3]. */
export class CurrentNodeDto {
  /** 대기 중인 노드의 ID. */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 노드 타입 (예: `Carousel`, `ai_agent`). */
  @ApiProperty({ example: 'Carousel' })
  type: string;

  /** 인터랙션 종류. 인식 불가한 노드는 `null`. */
  @ApiProperty({
    enum: ['form', 'buttons', 'ai_conversation'],
    nullable: true,
  })
  interactionType: 'form' | 'buttons' | 'ai_conversation' | null;
}

// 근거:
//   - [EIA 수신 API와 SSE 「단발 상태 조회」](CLE-EIA-INBOUND#단발-상태-조회)
//   - [노드 출력 규약](CLE-NODE-OUTPUT)
//   - [OpenAPI 문서화 「nested, enum, union」](CLE-API-SWAGGER-DTO#1-4-nested-enum-union)
/**
 * `context` 두 변형의 공통 봉투.
 *
 * 봉투만 스키마화하고 내부 payload 는 열린 map 으로 남긴다 — 노드 타입별 자유 형식이라
 * 클래스로 고정하면 노드 output 규약과 정의가 이중화된다.
 *
 * `abstract` 이지만 export 한다 — `getStatus` 조립부가 분기 전 공통 필드를 선조립할 때 이 타입으로
 * **명시 annotate** 해야 하기 때문이다. object spread 는 fresh literal 타입을 넓히므로
 * (`interactionType` 이 `string` 이 된다) annotation 없이는 두 variant 에 assignable 하지 않다.
 * 구조적 타이핑이라 객체 리터럴 대입에 `new` 는 불필요하고, `@ApiExtraModels` 에 등록하지 않으므로
 * OpenAPI 에 phantom 스키마가 생기지도 않는다.
 */
export abstract class WaitingContextBaseDto {
  /** 현재 대기 중인 인터랙션 종류. **variant 판별자가 아니다** (아래 `ExecutionStatusDto.context` 주석 참조). */
  @ApiProperty({ enum: ['form', 'buttons', 'ai_conversation'] })
  interactionType: 'form' | 'buttons' | 'ai_conversation';

  /** 대기 중인 노드 ID. `submit_message` / `click_button` 이 이 값을 되돌려 보낸다. */
  @ApiProperty({ format: 'uuid' })
  waitingNodeId: string;

  // 근거:
  //   - [대화 스레드 「대화 스레드」](CLE-IX-THREAD#대화-스레드) 형태의 기준
  //   - [HTTP API 규약 「부재 표현: null 과 키 생략」](CLE-API-CONV#55-부재-표현-null-과-키-생략)
  /**
   * 대화 히스토리 durable 스냅샷.
   *
   * **부재 시 키 자체를 생략**한다(present-when-available) — 형제 `result`/`error` 의 `null` 관례와 다르며,
   * SSE `waiting_for_input` wire 와 형식을 일치시키기 위함이다. 따라서 `| null` 을 쓰지 않는다.
   */
  @ApiPropertyOptional({
    description: '대화 히스토리 스냅샷. 값이 없으면 키를 생략한다 (null 아님).',
    type: 'object',
    additionalProperties: true,
  })
  conversationThread?: ConversationThread;
}

/** `interactionType=buttons` 이고 buttonConfig 복원에 성공한 경우. [Spec EIA §5.3]. */
export class ButtonsContextDto extends WaitingContextBaseDto {
  /** SSE 와 동일 wire: `{ buttons, nodeOutput }`. 내부는 노드 타입별 자유 형식. */
  @ApiProperty({
    description:
      '버튼 목록 + 대기 노드 output (SSE waiting_for_input 과 동일 wire).',
    type: 'object',
    additionalProperties: true,
  })
  buttonConfig: { buttons: unknown; nodeOutput: Record<string, unknown> };
}

/**
 * `form` / `ai_conversation`, 그리고 **buttonConfig 를 복원하지 못한 `buttons`**. [Spec EIA §5.3].
 *
 * 마지막 케이스 때문에 `interactionType` 은 sound 판별자가 아니다.
 */
export class NodeOutputContextDto extends WaitingContextBaseDto {
  // 근거: [실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)
  /**
   * 대기 노드의 output. `formConfig` / `conversationConfig` 가 이 안에 중첩된다. AI 노드의 설정(`config`)은 싣지 않는다.
   */
  @ApiProperty({
    description:
      '대기 노드 output (formConfig/conversationConfig 를 내부에 포함). AI 노드의 설정(config)과 대화 기록의 시스템 메시지는 싣지 않는다.',
    type: 'object',
    additionalProperties: true,
  })
  nodeOutput: Record<string, unknown>;
}

/**
 * `GET /api/external/executions/:id` 단발 상태 조회 응답. [Spec EIA §5.3].
 *
 * `context` 는 **판별자 없는 닫힌 2-variant union** 이다. 클라이언트는 `interactionType` 이 아니라
 * **키 존재**(`'buttonConfig' in context`)로 분기한다 — `buttons` 가 buttonConfig 복원 실패 시
 * `NodeOutputContextDto` 변형으로 fallthrough 하기 때문.
 */
@ApiExtraModels(ButtonsContextDto, NodeOutputContextDto, CurrentNodeDto)
export class ExecutionStatusDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  workflowId: string;

  @ApiProperty({ enum: EIA_EXECUTION_STATUS_VALUES })
  status: ExecutionStatusLiteral;

  // 근거:
  //   - [EIA 수신 API와 SSE 「단발 상태 조회」](CLE-EIA-INBOUND#단발-상태-조회)
  //   - [HTTP API 규약 「부재 표현: null 과 키 생략」](CLE-API-CONV#55-부재-표현-null-과-키-생략)
  /**
   * 종결(`completed`/`failed`/`cancelled`) 실행의 밀리초 소요 시간. 종결 전에는 `null`
   * (키 present). 종결 이벤트 payload 의 같은 이름 필드와 **같은 값**이다.
   *
   * ⚠️ 취소·타임아웃 종결 경로에서는 실행 시간이 아니라 **대기 경과 시간**이다.
   */
  @ApiProperty({
    description:
      '종결 실행의 소요 시간(ms). 종결 전에는 null. 취소·타임아웃 경로에서는 대기 경과 시간이다.',
    type: 'integer',
    example: 4242,
    nullable: true,
  })
  durationMs: number | null;

  /** waiting_for_input 상태에서만 실값. 그 외에는 `null`. */
  @ApiProperty({
    description: 'waiting_for_input 상태에서만. 현재 입력 대기 중인 노드.',
    type: () => CurrentNodeDto,
    nullable: true,
  })
  currentNode: CurrentNodeDto | null;

  // 근거: [OpenAPI 문서화 「nested, enum, union」](CLE-API-SWAGGER-DTO#1-4-nested-enum-union)
  /**
   * waiting_for_input 상태의 인터랙션 표면. 그 외에는 `null`.
   *
   * 판별자 없는 `oneOf` — `discriminator` 를 선언하면 SDK 생성기가 `buttons` 를 항상
   * `ButtonsContextDto` 로 narrowing 해 fallthrough 케이스에서 런타임 `undefined` 접근이 된다.
   */
  @ApiProperty({
    description:
      'waiting_for_input 상태의 인터랙션 표면. buttonConfig 변형 또는 nodeOutput 변형 (키 존재로 분기).',
    oneOf: [
      { $ref: getSchemaPath(ButtonsContextDto) },
      { $ref: getSchemaPath(NodeOutputContextDto) },
    ],
    nullable: true,
  })
  context: ButtonsContextDto | NodeOutputContextDto | null;

  // 근거: [HTTP API 규약 「부재 표현: null 과 키 생략」](CLE-API-CONV#55-부재-표현-null-과-키-생략)
  /** completed 가 아니면 `null` (키 present). */
  // 마지막 노드의 핸들러 `output` 이라 배열 · 원시값일 수 있다(NERV Task CLE-T-JDYHCF 결정 1). 저장값과 다른 점은
  // 비밀 값 마스킹과 시스템 메시지 제외다([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)).
  @ApiProperty({
    description:
      'completed 시점의 최종 결과. 마지막 노드의 output 이라 객체 · 배열 · 원시값일 수 있다. 값 안의 result 객체 바로 아래 messages 배열의 시스템 메시지(role=system)는 싣지 않는다.',
    oneOf: [...EXECUTION_RESULT_VALUE_ONE_OF],
    nullable: true,
  })
  result: ExecutionResultValue | null;

  // 근거: [HTTP API 규약 「부재 표현: null 과 키 생략」](CLE-API-CONV#55-부재-표현-null-과-키-생략)
  /** failed 가 아니면 `null` (키 present). */
  @ApiProperty({
    description:
      'failed 시점의 에러 envelope. 값 안의 result 객체 바로 아래 messages 배열의 시스템 메시지(role=system)는 싣지 않는다.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  error: Record<string, unknown> | null;

  // 근거: [EIA 수신 API와 SSE 「단발 상태 조회」](CLE-EIA-INBOUND#단발-상태-조회)
  /**
   * REST 단발 응답에서는 항상 `0` placeholder — in-memory SSE seq 카운터에 접근하지 않는다.
   * 클라이언트는 SSE `Last-Event-Id` 로 실제 seq 를 보정한다.
   */
  @ApiProperty({
    description:
      '본 execution 의 WS event monotonic seq. REST 단발 응답은 항상 0 placeholder — SSE 가 권위.',
    example: 0,
  })
  seq: number;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}
