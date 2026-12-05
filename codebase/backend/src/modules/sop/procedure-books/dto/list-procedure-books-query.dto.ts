import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

// 근거: NERV `CLE-SOP-BOOK-UI` 「목록 화면」.
/**
 * 절차집 목록 쿼리. 정렬 허용 목록은 `name` · `created_at` · `updated_at` 이고 기본 정렬 컬럼은 `updated_at` 이다.
 */
export class ListProcedureBooksQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      '정렬 기준 컬럼명. 허용 목록은 name · created_at · updated_at 이고 그 밖의 값은 updated_at 으로 정렬한다',
    default: 'updated_at',
    example: 'updated_at',
    pattern: '^[a-zA-Z][a-zA-Z0-9_]*$',
    maxLength: 64,
  })
  // 상위 DTO 의 기본값(`created_at`)을 덮는다. 형식 검증은 상위 DTO 의 데코레이터가 그대로 한다.
  sort?: string = 'updated_at';
}
