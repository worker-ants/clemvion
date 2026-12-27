import { contractForDto } from '../../../../../shared/testing/response-contract';
import type { SwaggerSchemaObject } from '../../../../../shared/testing/swagger-probe';
import {
  SopInboxDto,
  SopInboxReclassifyResultDto,
} from './sop-inbox-response.dto';

const FAILURE_REASONS = [
  'provider_error',
  'invalid_answer',
  'narrow_failed',
  'model_unavailable',
  'time_limit',
];

async function propertiesOf(
  Dto: typeof SopInboxDto | typeof SopInboxReclassifyResultDto,
  name: string,
) {
  const { schemas } = await contractForDto(Dto);
  return schemas[name].properties as Record<string, SwaggerSchemaObject>;
}

it('목록의 판정 결과에는 실패와 이유가 없다', async () => {
  const result = await propertiesOf(SopInboxDto, 'SopInboxResultDto');
  expect(Object.keys(result)).toEqual([
    'outcome',
    'version',
    'concept',
    'procedure',
    'at',
  ]);
  expect(result.outcome.enum).toEqual([
    'procedure_found',
    'undecided',
    'concept_only',
    'none',
    'human',
    'end',
  ]);
});

it('목록 항목은 마지막 실패 이유를 따로 싣는다. 건너뛴 이유는 넣지 않는다', async () => {
  const { lastFailureReason } = await propertiesOf(
    SopInboxDto,
    'SopInboxItemDto',
  );
  expect(lastFailureReason).toMatchObject({
    enum: FAILURE_REASONS,
    nullable: true,
  });
});

it('다시 분류 응답은 실패와 건너뜀을 결과와 이유로 싣는다', async () => {
  const item = await propertiesOf(
    SopInboxReclassifyResultDto,
    'SopInboxReclassifiedItemDto',
  );
  expect(Object.keys(item)).toEqual([
    'id',
    'outcome',
    'reason',
    'status',
    'concept',
    'procedure',
  ]);
  expect(item.outcome.enum).toEqual([
    'procedure_found',
    'undecided',
    'concept_only',
    'none',
    'human',
    'end',
    'failed',
    'skipped',
  ]);
  expect(item.reason.enum).toEqual([
    ...FAILURE_REASONS,
    'not_found',
    'not_open',
    'in_progress',
    'no_input',
  ]);
});
