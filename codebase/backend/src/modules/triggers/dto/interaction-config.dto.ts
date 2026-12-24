import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { WebChatAppearanceDto } from './web-chat-appearance.dto';
import { WebChatIdentityConfigDto } from './web-chat-identity.dto';
import { IsOptionalNonNull } from '../../../common/utils/optional-non-null';

// 근거:
//   - [External Interaction API 「인터랙션 토큰」](CLE-EIA#인터랙션-토큰-1)
//   - [External Interaction API 「실행 단위 토큰을 기본값으로」](CLE-EIA#실행-단위-토큰을-기본값으로)
/**
 * Interaction token 발급 전략.
 * - `per_execution` (default): execution 종료 시 자동 invalidate 되는 단명 JWT (`iext_*`).
 * - `per_trigger`: trigger 가 만드는 모든 execution 에 적용되는 영구 토큰 (`itk_*`).
 */
export type InteractionTokenStrategy = 'per_execution' | 'per_trigger';

/**
 * Trigger 의 inbound interaction 채널 설정. config JSONB 의 `interaction` 서브 필드.
 * [Spec EIA §4 / §7.1].
 *
 * 비활성 (enabled=false 또는 미지정) 시 webhook 응답에 interaction 필드 미동봉(새 `iext_*` 도 발급하지 않는다),
 * 트리거 단위 토큰(`itk_*`)으로 부른 `/api/external/executions/*` 는 토큰 검증 단계에서 거부한다. 이미 발급된
 * `iext_*` 는 실행에 묶인 단명 토큰이라 끄기와 상관없이 만료 · 실행 종료까지 쓸 수 있다.
 */
export class InteractionConfigDto {
  /** 채널 활성화 여부. */
  @ApiPropertyOptional({
    description: 'Inbound interaction 채널 (REST + SSE) 활성화 여부.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** 토큰 발급 전략. default = per_execution. */
  @ApiPropertyOptional({
    description:
      'Interaction token 발급 전략. per_execution 은 execution 종료 시 자동 invalidate (default, 가장 안전). per_trigger 는 trigger 가 만드는 모든 execution 에 적용되는 영구 토큰.',
    enum: ['per_execution', 'per_trigger'],
    default: 'per_execution',
  })
  @IsOptional()
  @IsIn(['per_execution', 'per_trigger'])
  tokenStrategy?: InteractionTokenStrategy;

  // 근거: [웹채팅 운영 콘솔 「외형 빌더」](CLE-WEBCHAT-CONSOLE#외형-빌더)
  /**
   * 웹채팅 운영 콘솔이 저장하는 위젯 외형/콘텐츠 설정(서버 영속화). 위젯 런타임/토큰 발급과
   * 무관한 표시용 메타다.
   */
  @ApiPropertyOptional({ type: () => WebChatAppearanceDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WebChatAppearanceDto)
  appearance?: WebChatAppearanceDto;

  // 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「고객 식별 시크릿」](CLE-WEBCHAT-IDENTITY-SECRET#고객-식별-시크릿),
  //       [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE#patch-본문-계약) REQ-TRIG-064
  /**
   * 웹채팅 고객 식별 검증 설정. `interaction` 의 다른 키와 달리 PATCH 가 통째로 바꾸지 않고 저장된 값 위에 합친다.
   * `null` 은 400 이다 — 끌 때는 `{ mode: 'off' }` 를 보낸다.
   */
  @ApiPropertyOptional({
    type: () => WebChatIdentityConfigDto,
    description:
      '웹채팅 고객 식별 검증 설정. PATCH 는 저장된 값 위에 합친다(생략하면 유지, 객체에 없는 키도 유지). null 은 400 VALIDATION_ERROR 이고 끌 때는 { mode: "off" } 를 보낸다.',
  })
  @IsOptionalNonNull()
  @IsObject()
  @ValidateNested()
  @Type(() => WebChatIdentityConfigDto)
  identity?: WebChatIdentityConfigDto;
}
