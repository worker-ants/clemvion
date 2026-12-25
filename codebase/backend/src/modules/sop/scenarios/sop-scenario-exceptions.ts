import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { z } from 'zod';
import { ErrorCode } from '../../../nodes/core/error-codes';
import { formatDefinitionPath } from '../book/procedure-book-errors';
import { SOP_SCENARIO_LIMIT } from './sop-scenario.types';

// 시나리오 API 가 던지는 예외 팩토리. 근거: NERV `CLE-SOP-SCENARIO` 「에러」.

/** 다른 사람이 시나리오를 먼저 고쳤을 때의 409 코드 */
export const SOP_SCENARIO_REVISION_CONFLICT = 'SOP_SCENARIO_REVISION_CONFLICT';

/** 워크스페이스에 끝나지 않은 시나리오 실행이 있을 때의 409 코드 */
export const SOP_SCENARIO_RUN_IN_PROGRESS = 'SOP_SCENARIO_RUN_IN_PROGRESS';

/** 절차집의 시나리오 수가 상한일 때의 422 코드 */
export const SOP_SCENARIO_LIMIT_EXCEEDED = 'SOP_SCENARIO_LIMIT_EXCEEDED';

/** 응답에 싣는 검증 에러의 수와 문구 길이 */
const MAX_DETAILS = 50;
const MAX_MESSAGE_LENGTH = 300;

function notFound(what: string): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: `${what} not found`,
  });
}

export const scenarioNotFound = (): NotFoundException => notFound('Scenario');
export const scenarioRunNotFound = (): NotFoundException =>
  notFound('Scenario run');
export const scenarioResultNotFound = (): NotFoundException =>
  notFound('Scenario result');

function validationError(
  message: string,
  details: Array<{ field: string; message: string }>,
): BadRequestException {
  return new BadRequestException({
    code: ErrorCode.VALIDATION_ERROR,
    message,
    details: details.map((item) => ({
      ...item,
      code: ErrorCode.INVALID_FIELD,
    })),
  });
}

/**
 * 400 `VALIDATION_ERROR`. 시나리오 정의의 형식이나 상한이 틀렸다. `details` 에는 앞에서부터 50건까지 싣는다.
 * `field` 는 정의가 있던 자리(`root`)부터 적는다(`definition.turns[0].input.text`).
 */
export function scenarioDefinitionInvalid(
  error: z.ZodError,
  root = 'definition',
): BadRequestException {
  return validationError(
    'Scenario definition is invalid',
    error.issues.slice(0, MAX_DETAILS).map((issue) => ({
      field: formatDefinitionPath([
        root,
        ...issue.path.map((part) =>
          typeof part === 'number' ? part : String(part),
        ),
      ]),
      message: issue.message.slice(0, MAX_MESSAGE_LENGTH),
    })),
  );
}

/** 400 `VALIDATION_ERROR`. 고른 시나리오의 턴을 모두 합친 수가 상한을 넘었다. */
export function tooManyScenarioTurns(
  turns: number,
  max: number,
): BadRequestException {
  return validationError('Too many turns in one scenario run', [
    {
      field: 'scenarioIds',
      message: `The selected scenarios have ${turns} turns. The limit is ${max}.`,
    },
  ]);
}

export function scenarioRevisionConflict(
  currentRevision: number,
): ConflictException {
  return new ConflictException({
    code: SOP_SCENARIO_REVISION_CONFLICT,
    message:
      'The scenario was changed by another request. Reload and try again.',
    details: { currentRevision },
  });
}

export function scenarioLimitExceeded(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: SOP_SCENARIO_LIMIT_EXCEEDED,
    message: `A procedure book can have at most ${SOP_SCENARIO_LIMIT} scenarios`,
    details: { limit: SOP_SCENARIO_LIMIT },
  });
}

export function scenarioRunInProgress(active: {
  runId: string;
  procedureBookId: string;
}): ConflictException {
  return new ConflictException({
    code: SOP_SCENARIO_RUN_IN_PROGRESS,
    message: 'Another scenario run is still in progress in this workspace',
    details: active,
  });
}

/** 503 `SERVICE_UNAVAILABLE`. 큐에 넣지 못했고 만든 행은 지웠다. 같은 요청을 다시 보낼 수 있다. */
export function scenarioRunQueueUnavailable(): HttpException {
  return new ServiceUnavailableException({
    code: 'SERVICE_UNAVAILABLE',
    message: 'The scenario run could not be queued. Try again.',
  });
}
