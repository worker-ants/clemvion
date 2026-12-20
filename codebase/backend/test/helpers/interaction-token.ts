import { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';

import { E2E_JWT_SECRET } from './jwt-secret';

const TOKEN_TTL_SECONDS = 3_600;

/** InteractionTokenService.issuePerExecution 과 같은 모양의 iext_* 토큰. 부를 때마다 `jti` 가 다르다. */
export function interactionToken(executionId: string): string {
  const jwt = sign(
    { sub: executionId, aud: 'interaction', jti: randomUUID() },
    E2E_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: TOKEN_TTL_SECONDS },
  );
  return `iext_${jwt}`;
}
