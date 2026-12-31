/**
 * 동적 포트 ID 규칙. 텍스트 분류기 핸들러, AI 어시스턴트의 포트 계산, 저장된 ID 를 고치는 스크립트가 쓴다. 규칙과 근거는
 * `@workflow/graph-warning-rules` 의 `port-id.ts` 에 있고 프런트엔드 캔버스와 순환 경고도 같은 함수를 쓴다.
 * 여기서는 다시 내보내기만 한다.
 */
export {
  ERROR_PORT_ID as RESERVED_ERROR_PORT_ID,
  PORT_ID_SLUG_REGEX,
  isValidStablePortId,
  resolveStablePortId,
} from '@workflow/graph-warning-rules';
