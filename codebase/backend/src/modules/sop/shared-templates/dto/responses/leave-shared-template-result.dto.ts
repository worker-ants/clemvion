import { ApiProperty } from '@nestjs/swagger';

// 근거: NERV `CLE-SOP-TEMPLATE` 「API」.
/** 공유 끊기 결과. */
export class LeaveSharedTemplateResultDto {
  /** 공유를 끊었으면 늘 true 다. */
  @ApiProperty({ example: true })
  ok: boolean;
}
