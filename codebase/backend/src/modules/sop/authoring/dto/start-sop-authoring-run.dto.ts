import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsUUID } from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';

/** 작성 실행을 요청하는 폼의 글 필드. 파일은 `file` 로 따로 받는다. */
export class StartSopAuthoringRunDto {
  @ApiPropertyOptional({
    description: '붙여 넣은 문서. 파일을 보내면 빼야 한다',
    example: '환불은 배송 완료 뒤 7일 안에 접수한다.',
  })
  @IsOptionalNonNull()
  @IsString()
  text?: string;

  @ApiPropertyOptional({
    description: '쓸 채팅 모델 설정. 빼면 워크스페이스 기본 설정을 쓴다',
    format: 'uuid',
  })
  @IsOptionalNonNull()
  @IsUUID()
  modelConfigId?: string;
}
