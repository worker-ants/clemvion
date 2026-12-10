/** 노드 설정 연결 맵의 서비스 유형 */
export type SopNodeConnectionKey = 'http' | 'cafe24' | 'makeshop';

/** 연결 맵을 읽는 순서와 허용 키. 런타임 확인과 노드 핸들러가 함께 쓴다. */
export const SOP_NODE_CONNECTION_KEYS: readonly SopNodeConnectionKey[] = [
  'http',
  'cafe24',
  'makeshop',
];
