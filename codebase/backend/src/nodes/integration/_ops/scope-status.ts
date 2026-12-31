import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import type { OpScopeStatus } from './integration-ops.types.js';

/**
 * 통합 자격 증명이 받은 권한 범위 판정([CLE-NODE-INT-COMMON-OPS-RESULT] 「권한 범위」).
 *
 * 실행 층의 `scopeStatus` 와 실행 층 인스턴스가 없는 도구 payload 예산 경고(`tool-payload-save-warning.ts`)가 함께 쓴다.
 */

/**
 * 자격 증명 `scopes` 목록의 이름들. 목록이 배열이 아니면 `null` 이다. 비어 있지 않은 문자열만 센다.
 */
export function grantedScopesOf(integration: Integration): Set<string> | null {
  const creds = integration.credentials as Record<string, unknown> | undefined;
  const scopes = creds?.scopes;
  if (!Array.isArray(scopes)) return null;
  return new Set(
    scopes.filter((s): s is string => typeof s === 'string' && s.length > 0),
  );
}

/**
 * `scopes` 목록에 `requiredScope` 가 있으면 `granted`, 없으면 `missing`, 목록이 없으면 `unknown` 이다.
 * `requiredScope` 가 `null` 이면(모르는 operation) 목록과 상관없이 `missing` 이다.
 */
export function scopeStatusOf(
  integration: Integration,
  requiredScope: string | null,
): OpScopeStatus {
  return scopeStatusIn(grantedScopesOf(integration), requiredScope);
}

/**
 * `grantedScopesOf` 로 한 번 읽은 목록으로 판정한다. operation 여럿을 한 통합에 대해 볼 때(브리지 `buildTools`) 목록을
 * 다시 읽지 않으려고 둔다. 규칙은 `scopeStatusOf` 와 같다.
 */
export function scopeStatusIn(
  granted: ReadonlySet<string> | null,
  requiredScope: string | null,
): OpScopeStatus {
  if (requiredScope === null) return 'missing';
  if (granted === null) return 'unknown';
  return granted.has(requiredScope) ? 'granted' : 'missing';
}
