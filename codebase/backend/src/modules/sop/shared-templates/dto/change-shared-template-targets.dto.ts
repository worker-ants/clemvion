import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsUUID,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';

/** 견줄 수 있는 모양의 ID 목록. 형식이 틀린 값은 `@IsArray()` · `@IsUUID()` 가 거절하므로 여기서는 건너뛴다. */
function comparableIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.toLowerCase());
}

/** `addWorkspaceIds` 에 거는 검사. 같은 워크스페이스가 `removeWorkspaceIds` 에도 있으면 실패한다. */
@ValidatorConstraint({ name: 'notInRemoveWorkspaceIds', async: false })
class NotInRemoveWorkspaceIdsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const removed = new Set(
      comparableIds(
        (args.object as ChangeSharedTemplateTargetsDto).removeWorkspaceIds,
      ),
    );
    return !comparableIds(value).some((id) => removed.has(id));
  }

  defaultMessage(): string {
    return 'addWorkspaceIds and removeWorkspaceIds must not contain the same workspace';
  }
}

// 근거: NERV `CLE-SOP-TEMPLATE` 「API」.
/**
 * 공유 대상 바꾸기 요청. 더할 것과 뺄 것만 보낸다. 적지 않은 대상은 그대로 둔다.
 *
 * 개수는 여기서 막지 않는다. 상한은 바꾼 뒤의 대상 수에 걸리고 넘으면 422 다.
 */
export class ChangeSharedTemplateTargetsDto {
  @ApiPropertyOptional({
    description:
      '더할 워크스페이스. 요청한 사람이 그 워크스페이스에서 편집자 이상이어야 한다. 이미 있는 대상과 지금 워크스페이스는 무시한다',
    type: 'array',
    items: { type: 'string', format: 'uuid' },
  })
  @IsOptionalNonNull()
  @IsArray()
  @IsUUID(undefined, { each: true })
  @Validate(NotInRemoveWorkspaceIdsConstraint)
  addWorkspaceIds?: string[];

  @ApiPropertyOptional({
    description: '뺄 워크스페이스. 공유 대상에 없는 워크스페이스는 무시한다',
    type: 'array',
    items: { type: 'string', format: 'uuid' },
  })
  @IsOptionalNonNull()
  @IsArray()
  @IsUUID(undefined, { each: true })
  removeWorkspaceIds?: string[];
}
