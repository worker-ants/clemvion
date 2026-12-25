import { BadRequestException } from '@nestjs/common';
import { CustomValidationPipe } from '../../../common/pipes/validation.pipe';
import { QuerySopStatisticsDto } from './query-sop-statistics.dto';
import { QueryStatisticsDto } from './query-statistics.dto';

// 근거: NERV `CLE-OBS-STATS` 「기간 해석」, REQ-STATS-032.
// 실행 탭과 SOP 탭이 같은 값을 받고 같은 값을 거부하는지 함께 본다.
describe.each([
  ['QueryStatisticsDto', QueryStatisticsDto],
  ['QuerySopStatisticsDto', QuerySopStatisticsDto],
])('%s 의 날짜 형식', (_, metatype) => {
  const pipe = new CustomValidationPipe();
  const transform = (value: Record<string, unknown>) =>
    pipe.transform(value, { type: 'query', metatype });

  it.each([
    '2026-12-25',
    '2028-02-29',
    '2026-12-25T10:00:00Z',
    '2026-12-25T10:00:00.123Z',
    '2026-12-25T10:00:00+09:00',
    '2026-12-25T10:00',
  ])('%s 를 받는다', async (value) => {
    await expect(
      transform({ period: 'custom', startDate: value, endDate: value }),
    ).resolves.toMatchObject({ startDate: value, endDate: value });
  });

  it.each([
    // 달력에 없는 날짜. `Date` 는 3월 2일로 넘겨 읽는다.
    '2026-02-30',
    '2026-02-29',
    '2026-04-31',
    '2026-02-30T00:00:00Z',
    // `Date` 가 읽지 못해 조회에서 500 이 되던 형식
    '2026-W12',
    '2026-W12-3',
    '2026-335',
    '20261225',
    '2026-12-25T10',
    // 하루를 가리키지 않는 값
    '2026',
    '2026-12',
    'yesterday',
  ])('%s 는 400 이고 어느 필드인지 알려 준다', async (value) => {
    for (const field of ['startDate', 'endDate']) {
      const err = await transform({ period: 'custom', [field]: value }).then(
        () => null,
        (err_: unknown) => err_,
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field, code: 'INVALID_FIELD' }],
      });
    }
  });
});
