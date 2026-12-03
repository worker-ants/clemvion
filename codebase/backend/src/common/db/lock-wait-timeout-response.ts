import { HttpStatus } from '@nestjs/common';

/**
 * 잠금 대기 상한(`55P03`)을 넘긴 요청의 응답. 전역 예외 필터와 `@Res` 로 직접 응답을 쓰는 설치 엔드포인트가 함께 쓴다.
 */
export const LOCK_WAIT_TIMEOUT_RESPONSE = {
  status: HttpStatus.SERVICE_UNAVAILABLE,
  code: 'SERVICE_UNAVAILABLE',
  message: 'The service is temporarily unavailable.',
} as const;
