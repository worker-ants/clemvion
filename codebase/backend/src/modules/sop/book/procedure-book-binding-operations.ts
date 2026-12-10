/**
 * 바인딩 검사가 읽는 operation 메타데이터의 모양. 근거: NERV `CLE-SOP-BOOK-CHECK` 「메타데이터」.
 *
 * 검사 모듈은 이 인터페이스만 보고 서버의 Cafe24 · MakeShop 메타데이터를 직접 가져오지 않는다. 그래서 NestJS 와
 * 통합 노드 모듈 없이 시험할 수 있다. 서버 메타데이터로 만든 구현은 `procedure-book-binding-metadata.ts` 에 있다.
 */

/** 메타데이터로 확인하는 바인딩 서비스. HTTP 바인딩은 메타데이터를 보지 않는다. */
export type BindingOperationService = 'cafe24' | 'makeshop';

/** operation 입력 필드의 종류. Cafe24 · MakeShop 메타데이터의 `type` 과 같다. */
export type BindingOperationFieldType =
  'string' | 'number' | 'boolean' | 'array' | 'object' | 'enum';

export interface BindingOperationField {
  type: BindingOperationFieldType;
  /** `path` 면 요청 경로에 들어가는 입력이라 꼭 매핑해야 한다. */
  location: 'path' | 'query' | 'body';
}

/**
 * 조건부 필수 입력. `oneOf` 는 한 개 이상, `allOrNone` 은 전부 아니면 없음이다. 값에 따라 달라지는 제약
 * (`implies` · `impliesValue`)은 승인 때 값을 몰라 보지 않는다.
 */
export interface BindingOperationConstraint {
  kind: 'oneOf' | 'allOrNone';
  fields: readonly string[];
}

/** 바인딩 검사가 operation 하나에 대해 아는 것. */
export interface BindingOperationInfo {
  fields: Readonly<Record<string, BindingOperationField>>;
  requiredFields: readonly string[];
  constraints: readonly BindingOperationConstraint[];
  /** 공통 실행 층 dry-run 판정의 `effect`. `write` 면 부수효과가 있다. */
  effect: 'read' | 'write';
  /** 응답 필드 목록. 없으면 경로를 확인하지 못한다(1단계 MakeShop 전부). 빈 배열은 빈 응답이다. */
  responseFields?: readonly string[];
  /** 별도 승인이 필요한 권한 범위에 속한다. */
  restrictedApproval: boolean;
}

export interface BindingOperationLookup {
  /** 모르는 operation 이면 `null` 이다. */
  describe(
    service: BindingOperationService,
    operation: string,
  ): BindingOperationInfo | null;
}
