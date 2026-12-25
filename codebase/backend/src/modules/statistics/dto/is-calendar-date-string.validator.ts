import {
  isDateString,
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';

/**
 * `YYYY-MM-DD` 나 그 뒤에 시각을 붙인 값이고 달력에 있는 날짜인지 본다.
 *
 * `@IsDateString()` 만으로는 모자라다. `2026-02-30`(`Date` 가 3월 2일로 읽는다)과 주 번호 · 연중 일수 ·
 * 연도만 적은 값도 받는다. 오류가 필드마다 하나만 나오도록 그 검사도 여기서 한다.
 * 근거: NERV `CLE-OBS-STATS` 「기간 해석」, REQ-STATS-032.
 */
export function isCalendarDateString(value: unknown): boolean {
  if (typeof value !== 'string' || !isDateString(value)) return false;
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(value)?.[1];
  if (!day || Number.isNaN(new Date(value).getTime())) return false;
  const midnight = new Date(`${day}T00:00:00.000Z`);
  return (
    !Number.isNaN(midnight.getTime()) &&
    midnight.toISOString().startsWith(`${day}T`)
  );
}

@ValidatorConstraint({ name: 'isCalendarDateString', async: false })
export class IsCalendarDateStringConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isCalendarDateString(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be an existing calendar date (YYYY-MM-DD) or an ISO 8601 date time`;
  }
}

export function IsCalendarDateString(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isCalendarDateString',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: IsCalendarDateStringConstraint,
    });
  };
}
