/**
 * 워크플로우 바인딩의 이름표. 근거: NERV `CLE-SOP-BOOK-SCHEMA-BINDING` 「워크플로우」. 절차집에는 이름표만 적고 실제 워크플로우는
 * 노드 설정 `workflows` 에서 이름표마다 고른다. 두 자리가 같은 형식을 쓴다. 다른 모듈에 기대지 않는다.
 */
export const WORKFLOW_LABEL_MAX_LENGTH = 40;

/** 글자 · 숫자로 시작하고 끝나며 사이에는 빈칸 · `_` · `-` 도 쓴다. 길이는 코드 포인트로 센다. */
const WORKFLOW_LABEL_PATTERN = new RegExp(
  `^[\\p{L}\\p{N}](?:[\\p{L}\\p{N} _-]{0,${WORKFLOW_LABEL_MAX_LENGTH - 2}}[\\p{L}\\p{N}])?$`,
  'u',
);

export function isWorkflowLabel(value: string): boolean {
  return WORKFLOW_LABEL_PATTERN.test(value);
}
