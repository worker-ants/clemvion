import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { ENTITY_TYPES } from '../entities/entity.entity';
import type { EntityType } from '../entities/entity.entity';

// 두 DTO 의 `sort` 는 상위 DTO 의 기본값(`created_at`)을 덮는다. 형식 검증은 상위 DTO 의 데코레이터가 그대로 한다.
// 허용 컬럼 밖의 값을 기본 컬럼으로 돌리는 일은 GraphQueryService 가 한다.

/** 엔티티 목록 쿼리. 공용 페이지네이션 쿼리에 유형 필터를 더한다. */
export class ListGraphEntitiesQueryDto extends PaginationQueryDto {
  /** 이 유형의 엔티티만 돌려준다. 생략하면 모든 유형이다. */
  @ApiPropertyOptional({
    description: 'entity 유형 필터. 생략하면 모든 유형을 돌려준다',
    enum: ENTITY_TYPES,
  })
  @IsOptional()
  @IsIn(ENTITY_TYPES)
  type?: EntityType;

  /** 정렬 기준 컬럼. 허용 밖의 값은 언급 수로 정렬한다. */
  @ApiPropertyOptional({
    description:
      '정렬 기준 컬럼명. 허용 목록은 name · type · mention_count 이고 그 밖의 값은 mention_count 로 정렬한다',
    default: 'mention_count',
    example: 'mention_count',
    pattern: '^[a-zA-Z][a-zA-Z0-9_]*$',
    maxLength: 64,
  })
  sort?: string = 'mention_count';
}

/** 관계 목록 쿼리. */
export class ListGraphRelationsQueryDto extends PaginationQueryDto {
  /** 정렬 기준 컬럼. 허용 밖의 값은 가중치로 정렬한다. */
  @ApiPropertyOptional({
    description:
      '정렬 기준 컬럼명. 허용 목록은 predicate · weight · created_at 이고 그 밖의 값은 weight 로 정렬한다',
    default: 'weight',
    example: 'weight',
    pattern: '^[a-zA-Z][a-zA-Z0-9_]*$',
    maxLength: 64,
  })
  sort?: string = 'weight';
}
