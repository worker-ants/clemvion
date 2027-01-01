import { beforeAll, describe, expect, it } from '@jest/globals';
import * as path from 'node:path';
import { Controller, Get, Query } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';

import { collectTsFiles } from '../../common/__test-utils__/source-scan';
import { CustomValidationPipe } from '../../common/pipes/validation.pipe';
import {
  collectRouteHandlers,
  loadControllers,
  type RouteHandler,
} from './forbidden-response-codes-guard';
import { scanQueryParamWhitelist } from './query-param-whitelist-guard';

/**
 * `@Query() query: Dto` 와 `@Query('이름')` 을 함께 받는 핸들러에서 DTO 가 그 이름을 선언했는지 본다.
 *
 * 전역 `CustomValidationPipe` 는 `@Query()` 자리에 쿼리 전체를 넘겨 받고 `forbidNonWhitelisted: true` 로 검증한다. DTO 가
 * 모르는 이름은 옆에서 `@Query('이름')` 으로 받아도 400 이다. 그 이름을 쓰는 요청이 모두 실패하는데 핸들러를 직접 부르는 단위
 * 테스트는 파이프를 지나지 않아 통과한다. 통계 내보내기의 `format`(CLE-T-73JK04)과 엔티티 목록의 `type`(CLE-T-VHZWS9)이
 * 이 모양이었다.
 *
 * 못 보는 것: 핸들러가 `@Req()` 로 쿼리를 직접 읽는 경우, 화면이 보내는 이름을 백엔드가 아예 받지 않는 경우.
 */
describe('쿼리 이름 화이트리스트 가드', () => {
  const SCAN_ROOT = path.resolve(__dirname, '..', '..', 'modules');
  let routes: RouteHandler[] = [];

  beforeAll(async () => {
    routes = collectRouteHandlers(
      await loadControllers(collectTsFiles(SCAN_ROOT)),
    );
  }, 120_000);

  it('스캔 대상이 비어 있지 않다 (vacuous 방지)', () => {
    const scan = scanQueryParamWhitelist(routes);
    expect(scan.dtoQueries).toBeGreaterThan(20);
    expect(scan.namedQueries).toBeGreaterThan(5);
  });

  it('DTO 와 함께 받는 쿼리 이름은 DTO 에도 있다', () => {
    const violations = scanQueryParamWhitelist(routes).violations.map(
      (v) =>
        `${v.controller}.${v.handler}() — @Query('${v.param}') 이 ${v.dto} 에 없어 요청이 400 이 된다`,
    );
    expect(violations).toStrictEqual([]);
  });

  describe('[대조군] 판정 함수가 실제로 가른다', () => {
    class BaseQueryDto {
      @IsOptional()
      @IsString()
      search?: string;
    }

    class FixtureQueryDto extends BaseQueryDto {
      @IsOptional()
      @IsString()
      kind?: string;
    }

    @Controller('fixture-query')
    class QueryFixtureController {
      /** DTO 가 모르는 이름 — 위반. */
      @Get('unknown')
      unknownName(
        @Query() _query: FixtureQueryDto,
        @Query('type') _type?: string,
      ): void {}

      /** DTO 가 선언한 이름과 상속한 이름 — 맞다. */
      @Get('declared')
      declaredName(
        @Query() _query: FixtureQueryDto,
        @Query('kind') _kind?: string,
        @Query('search') _search?: string,
      ): void {}

      /** DTO 없이 이름만 받는다 — 파이프가 쿼리 전체를 보지 않는다. 맞다. */
      @Get('named-only')
      namedOnly(@Query('type') _type?: string): void {}

      /** 인라인 타입 — 설계 타입이 `Object` 라 파이프가 건너뛴다. 맞다. */
      @Get('inline')
      inline(
        @Query() _query: { kind?: string },
        @Query('type') _type?: string,
      ): void {}
    }

    it('DTO 가 모르는 이름만 잡는다', () => {
      const scan = scanQueryParamWhitelist(
        collectRouteHandlers([QueryFixtureController]),
      );
      expect(scan).toEqual({
        violations: [
          {
            controller: 'QueryFixtureController',
            handler: 'unknownName',
            dto: 'FixtureQueryDto',
            param: 'type',
          },
        ],
        dtoQueries: 2,
        namedQueries: 5,
      });
    });

    it('잡은 이름을 전역 파이프가 실제로 거절하고, 통과시킨 이름은 받는다', async () => {
      const pipe = new CustomValidationPipe();
      const meta = { type: 'query', metatype: FixtureQueryDto } as const;
      await expect(pipe.transform({ type: 'a' }, meta)).rejects.toMatchObject({
        response: { code: 'VALIDATION_ERROR' },
      });
      await expect(
        pipe.transform({ kind: 'a', search: 'b' }, meta),
      ).resolves.toMatchObject({ kind: 'a', search: 'b' });
    });
  });
});
