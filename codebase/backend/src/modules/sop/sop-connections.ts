/**
 * SOP 의 외부 연결 서비스 유형 목록과 연결 · 고객(principal) · 지식 저장소 선택 타입의 정본. NestJS · DB · 다른 SOP 모듈에 기대지 않는다.
 *
 * 도구 실행기(`tool/`) · 턴 처리(`runner/`) · 노드 런타임(`node/`)과 노드 설정 스키마(`nodes/ai/sop-agent`)가 이 목록을
 * 함께 쓴다. 서비스를 더하면 아래 자리가 비었다는 타입 오류나 시험 실패가 난다.
 *
 * - 바인딩 형식(`book/procedure-book-definition.schema.ts` 의 판별 유니온): `sop-connections.spec.ts`
 * - 바인딩 어댑터(`tool/binding-adapters.ts`) · 승인 검사(`book/procedure-book-check-bindings.ts`): 타입 오류
 * - 노드 설정의 연결 칸(`nodes/ai/sop-agent/sop-agent.schema.ts`): 타입 오류
 * - 프런트엔드의 목록 사본(바인딩 편집기 · 노드 설정 패널): `sop-connections.spec.ts`
 *
 * 워크플로우 바인딩(`service: workflow`)은 통합을 쓰지 않으므로 이 목록에 없다. 부를 워크플로우는 노드 설정 `workflows` 에서
 * 이름표마다 고른다(NERV `CLE-NODE-SOP-WF`).
 */

/** 절차집 바인딩이 부르는 서비스 유형. 노드 설정 `connections` 의 키와 같다. */
export const SOP_CONNECTION_SERVICES = [
  'http',
  'cafe24',
  'makeshop',
  'email',
  'webhook',
  'mcp',
] as const;
export type SopConnectionService = (typeof SOP_CONNECTION_SERVICES)[number];

export interface SopConnection {
  integrationId: string;
  /** 노드 설정 값이 표현식이었는가. 개인 통합 사용 판정에 넘긴다. */
  fromExpression: boolean;
  /** Cafe24 연결에만 있는 쇼핑몰 ID. 회원 ID 출처 확인(`principalSourceMismatch`)이 쓴다. */
  mallId?: string;
}

/** 서비스 유형마다 연결 하나. 노드 설정에서 고르지 않은 유형은 없다. */
export type SopConnections = Partial<
  Record<SopConnectionService, SopConnection>
>;

/** 채널이 확인한 고객 */
export interface SopPrincipal {
  userId: string;
  /** 고객을 확인한 방법(예: `hmac`). 도구 실행기는 보지 않는다. */
  method?: string;
  /** 회원 ID 가 속한 쇼핑몰. 트리거 출력 `identity.source` 그대로다. 회원 ID 출처 확인(`principalSourceMismatch`)이 쓴다. */
  source: { service: 'cafe24'; mallId: string } | null;
}

/** 노드가 고른 지식 저장소. `source: knowledge_base` 검색 계약만 쓴다. */
export interface SopKnowledgeBaseChoice {
  id: string;
  /** 점수 하한(0~1) */
  threshold: number;
}
