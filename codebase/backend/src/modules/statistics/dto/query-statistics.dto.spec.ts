import { BadRequestException } from '@nestjs/common';
import { CustomValidationPipe } from '../../../common/pipes/validation.pipe';
import { ExportStatisticsQueryDto } from './export-statistics-query.dto';
import { QuerySopStatisticsDto } from './query-sop-statistics.dto';
import { QueryStatisticsDto } from './query-statistics.dto';

// 근거: NERV `CLE-OBS-STATS` 「기간 해석」, REQ-STATS-032.
// 실행 탭과 SOP 탭이 같은 값을 받고 같은 값을 거부하는지 함께 본다.
describe.each([
  ['QueryStatisticsDto', QueryStatisticsDto],
  ['QuerySopStatisticsDto', QuerySopStatisticsDto],
  ['ExportStatisticsQueryDto', ExportStatisticsQueryDto],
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

// 근거: NERV `CLE-OBS-STATS` 「API」 의 `/export`, REQ-STATS-018 · REQ-STATS-019.
// 전역 파이프는 DTO 에 없는 필드를 거부하므로 `format` 도 DTO 로 받아야 한다.
describe('내보내기의 format', () => {
  const pipe = new CustomValidationPipe();
  const transform = (
    value: Record<string, unknown>,
    metatype: typeof QueryStatisticsDto = ExportStatisticsQueryDto,
  ) => pipe.transform(value, { type: 'query', metatype });

  it.each(['csv', 'json'])('%s 를 기간 필터와 함께 받는다', async (format) => {
    await expect(
      transform({
        period: 'custom',
        startDate: '2026-12-25',
        endDate: '2026-12-25',
        format,
      }),
    ).resolves.toMatchObject({ format, startDate: '2026-12-25' });
  });

  it('보내지 않으면 json 이다', async () => {
    await expect(transform({ period: '7d' })).resolves.toMatchObject({
      format: 'json',
    });
  });

  it.each(['xlsx', 'CSV', '', ['csv', 'json']])(
    '%j 는 400 이고 format 을 알려 준다',
    async (format) => {
      await expect(transform({ format })).rejects.toMatchObject({
        response: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'format', code: 'INVALID_FIELD' }],
        },
      });
    },
  );

  it('다른 통계 조회는 format 을 받지 않는다', async () => {
    await expect(
      transform({ format: 'csv' }, QueryStatisticsDto),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
