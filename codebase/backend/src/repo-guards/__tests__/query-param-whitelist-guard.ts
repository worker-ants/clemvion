// `@Query()` DTO 와 `@Query('이름')` 을 함께 받는 핸들러에서 DTO 가 모르는 이름을 찾는 가드 — 순수 로직(reflection).
//
// 소비처는 형제 파일 `query-param-whitelist.spec.ts`. 배경 · 근거는 그 파일 헤더에 있다.

import 'reflect-metadata';

import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { getMetadataStorage } from 'class-validator';

import { UNVALIDATED_METATYPES } from '../../common/pipes/validation.pipe';
import type { RouteHandler } from './forbidden-response-codes-guard';

/** 위반 한 건 — 전역 파이프가 이 이름이 붙은 요청을 400 으로 거절한다. */
export interface QueryParamViolation {
  readonly controller: string;
  readonly handler: string;
  readonly dto: string;
  /** `@Query('이름')` 의 이름. */
  readonly param: string;
}

/** 한 번의 판정 결과. */
export interface QueryParamScan {
  readonly violations: readonly QueryParamViolation[];
  /** 파이프가 검증하는 `@Query()` DTO 자리 수 — vacuity floor 가 본다. */
  readonly dtoQueries: number;
  /** `@Query('이름')` 자리 수 — vacuity floor 가 본다. */
  readonly namedQueries: number;
}

interface QueryArg {
  readonly index: number;
  readonly data?: unknown;
}

function queryArgs(route: RouteHandler): QueryArg[] {
  const args = (Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    route.controller,
    route.name,
  ) ?? {}) as Record<string, QueryArg>;
  return Object.entries(args)
    .filter(([key]) => key.split(':')[0] === String(RouteParamtypes.QUERY))
    .map(([, arg]) => arg);
}

/** DTO 가 class-validator 로 선언한 필드 이름. `whitelist` 가 통과시키는 이름과 같다(상속한 필드 포함). */
function declaredFields(dto: new () => object): Set<string> {
  return new Set(
    getMetadataStorage()
      .getTargetValidationMetadatas(dto, '', false, false)
      .map((m) => m.propertyName),
  );
}

function isValidatedClass(designType: unknown): designType is new () => object {
  return (
    typeof designType === 'function' &&
    !(UNVALIDATED_METATYPES as readonly unknown[]).includes(designType)
  );
}

/** 라우트마다 `@Query()` DTO 와 `@Query('이름')` 을 대조해 DTO 가 선언하지 않은 이름을 모은다. */
export function scanQueryParamWhitelist(
  routes: readonly RouteHandler[],
): QueryParamScan {
  const violations: QueryParamViolation[] = [];
  let dtoQueries = 0;
  let namedQueries = 0;
  for (const route of routes) {
    const args = queryArgs(route);
    const types = (Reflect.getMetadata(
      'design:paramtypes',
      route.controller.prototype as object,
      route.name,
    ) ?? []) as unknown[];
    const named = args.flatMap((a) =>
      typeof a.data === 'string' ? [a.data] : [],
    );
    namedQueries += named.length;
    for (const arg of args) {
      const dto = types[arg.index];
      if (typeof arg.data === 'string' || !isValidatedClass(dto)) continue;
      dtoQueries++;
      const fields = declaredFields(dto);
      for (const param of named) {
        if (fields.has(param)) continue;
        violations.push({
          controller: route.controller.name,
          handler: route.name,
          dto: dto.name,
          param,
        });
      }
    }
  }
  return { violations, dtoQueries, namedQueries };
}
