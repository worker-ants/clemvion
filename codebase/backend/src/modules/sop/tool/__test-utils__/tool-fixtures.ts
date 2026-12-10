import type { ProcedureBookTool } from '../../book';
import type { SopToolArg } from '../sop-tool.types';

/** 정규형 도구 계약. 기본값을 채우고 `overrides` 를 덮는다. */
export function makeTool(
  overrides: Partial<ProcedureBookTool> = {},
): ProcedureBookTool {
  return {
    id: 'order_lookup',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: {},
    output: {},
    returns: 'data',
    ...overrides,
  };
}

/** 출처를 붙인 인자 맵. */
export function args(
  values: Record<string, unknown>,
  source: SopToolArg['source'] = 'user',
): Record<string, SopToolArg> {
  return Object.fromEntries(
    Object.entries(values).map(([k, value]) => [k, { value, source }]),
  );
}
