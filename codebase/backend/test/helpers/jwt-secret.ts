/**
 * backend-e2e 가 토큰을 서명하는 키(docker-compose.e2e.yml 의 `JWT_SECRET`). e2e 가 같은 키로 토큰을 직접 만들 때 쓴다.
 * runner 환경 변수에 없으면 compose 값을 쓴다. 저장소에 공개된 테스트 전용 값이다.
 */
export const E2E_JWT_SECRET =
  process.env.JWT_SECRET ?? 'clemvion-e2e-jwt-secret-do-not-use-in-prod-x9y8z7';
