import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

// 근거: NERV `CLE-SOP-BOOK-UI` 「응답」(버전 목록의 정렬 허용 목록과 기본 정렬 컬럼은 version).
/**
 * 승인 버전 목록 쿼리. 페이지 · 정렬만 받고 검색어는 받지 않는다.
 * 정렬 허용 목록은 `version` 하나다. 형식이 맞는 다른 컬럼명은 `version` 으로 정렬한다.
 */
export class ListProcedureBookVersionsQueryDto extends OmitType(
  PaginationQueryDto,
  ['search'] as const,
) {
  @ApiPropertyOptional({
    description:
      '정렬 기준 컬럼명. 허용 목록은 version 하나이고 그 밖의 값도 version 으로 정렬한다',
    default: 'version',
    example: 'version',
    pattern: '^[a-zA-Z][a-zA-Z0-9_]*$',
    maxLength: 64,
  })
  // 상위 DTO 의 기본값(`created_at`)을 덮는다. 형식 검증은 상위 DTO 의 데코레이터가 그대로 한다.
  sort?: string = 'version';
}
