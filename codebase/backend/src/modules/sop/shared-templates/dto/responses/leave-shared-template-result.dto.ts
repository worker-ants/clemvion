import { ApiProperty } from '@nestjs/swagger';

// 근거: NERV `CLE-SOP-TEMPLATE` 「API」.
/** 공유 끊기 결과. */
export class LeaveSharedTemplateResultDto {
  @ApiProperty({ example: true })
  ok: boolean;
}
