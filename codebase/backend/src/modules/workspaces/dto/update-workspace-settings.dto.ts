import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../common/utils/optional-non-null';

export class UpdateWorkspaceSettingsDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['https://example.com', 'https://shop.example.com'],
    description:
      '외부 상호작용을 허용할 origin 목록 (scheme://host[:port] 형식, path/query/fragment 불가, 후행 슬래시는 정규화). 빈 배열 = 추가 origin 없음(공식 위젯 CDN origin 은 항상 허용되므로 "전체 차단"이 아님). 미전송 시 기존 값 보존(partial patch — 예: timezone 단독 저장).',
  })
  @IsOptionalNonNull()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  @Matches(/^https?:\/\/[^/\s?#]+\/?$/i, {
    each: true,
    message: 'origin must be scheme://host[:port] with no path/query',
  })
  interactionAllowedOrigins?: string[];

  /**
   * 워크스페이스 기본 타임존 (IANA 식별자, 예: `Asia/Seoul`). 스케줄 생성 시 타임존 미지정이면
   * 이 값을 fallback 으로 사용한다. IANA 유효성은 서비스 계층이 `Intl.DateTimeFormat` 으로 검증.
   */
  @ApiPropertyOptional({
    type: String,
    example: 'Asia/Seoul',
    description:
      'IANA 타임존 식별자. 스케줄 타임존 미지정 시 기본값이며 통계도 이 시간대로 하루를 나눈다 (미설정 시 Asia/Seoul). 빈 문자열("")을 전송하면 타임존 설정이 해제된다.',
  })
  @IsOptionalNonNull()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  /**
   * 워크스페이스당 동시 실행(`running` Execution) 상한 (§8 admission gate). 양의 정수만
   * 유효하며 미설정 시 시스템 기본값(10). Parallel 노드 `config.maxConcurrency`(노드 내
   * branch 동시성)와는 스코프가 다른 별개 설정이다.
   *
   * `null` 은 「상한 해제」다. 숫자라 null 말고는 지울 값이 없어서 받는다. 서비스가 null 을 저장하지
   * 않고 키를 지워 기본값으로 돌아간다.
   */
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 10,
    description:
      '워크스페이스당 동시 실행(running Execution) 상한. 양의 정수, 미설정 시 기본 10 (spec §8 admission gate). null 을 보내면 설정을 지워 기본값으로 돌아간다.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxConcurrentExecutions?: number | null;
}
