import { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';

// backend-e2e 의 JWT_SECRET(docker-compose.e2e.yml). 테스트 전용 공개 시크릿이다.
const JWT_SECRET =
  process.env.JWT_SECRET ?? 'clemvion-e2e-jwt-secret-do-not-use-in-prod-x9y8z7';
const TOKEN_TTL_SECONDS = 3_600;

/** InteractionTokenService.issuePerExecution 과 같은 모양의 iext_* 토큰. 부를 때마다 `jti` 가 다르다. */
export function interactionToken(executionId: string): string {
  const jwt = sign(
    { sub: executionId, aud: 'interaction', jti: randomUUID() },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: TOKEN_TTL_SECONDS },
  );
  return `iext_${jwt}`;
}
