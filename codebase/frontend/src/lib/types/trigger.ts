/**
 * 공유 Trigger 도메인 타입.
 *
 * 트리거 목록 화면·상세 드로어·웹채팅 콘솔이 각자 로컬 인터페이스로 중복 정의하던
 * 트리거 응답 shape(특히 `config.interaction`)을 단일 출처로 모은다. 서버 응답
 * (`GET /api/triggers` items / backend TriggerDto)을 그대로 반영한다.
 */

export type TriggerType = "webhook" | "schedule" | "manual";

/** interaction 토큰 발급 전략 (backend InteractionConfigDto 와 정합). */
export type InteractionTokenStrategy = "per_execution" | "per_trigger";

/**
 * 웹채팅 운영 콘솔이 서버(`config.interaction.appearance`)에 저장하는 외형/콘텐츠.
 * 모든 필드 optional — 미저장 인스턴스도 수용한다. 콘솔 폼 상태(WebChatDraft)와 동일 키.
 */
export interface WebChatAppearanceConfig {
  locale?: "ko" | "en";
  primaryColor?: string;
  position?: "bottom-right" | "bottom-left";
  headerTitle?: string;
  welcomeText?: string;
  /** 줄바꿈으로 구분된 추천 질문(콘솔 textarea 원문). */
  suggestions?: string;
  disclaimer?: string;
}

/** 웹채팅 고객 식별 검증 모드(CLE-WEBCHAT-IDENTITY). 저장하지 않았으면 서버는 `off` 로 본다. */
export type WebChatIdentityMode = "off" | "optional" | "required";

/** 서명한 회원 ID 가 어느 쇼핑몰의 것인지 가리키는 조직 Cafe24 통합. */
export interface WebChatIdentityMemberSource {
  service: "cafe24";
  integrationId: string;
}

/**
 * `config.interaction.identity` — 운영자가 고르는 `mode` · `memberSource` 와 서버가 채우는 시크릿 상태.
 * 시크릿 평문과 참조 키는 이 객체에 없다(CLE-WEBCHAT-IDENTITY-SECRET).
 */
export interface WebChatIdentityConfig {
  mode?: WebChatIdentityMode;
  memberSource?: WebChatIdentityMemberSource;
  /** `***<끝 4자>`. 발급한 적이 없으면 없다. */
  maskedSecret?: string;
  /** 현재 시크릿의 발급 시각(ISO 8601). 이 값이 문자열이면 시크릿이 있다. */
  issuedAt?: string;
  /** 이전 시크릿을 받는 마지막 시각(ISO 8601). 유예가 없으면 없거나 null. */
  previousExpiresAt?: string | null;
}

/** 트리거 inbound interaction(REST+SSE) 설정 — `config.interaction`. */
export interface TriggerInteractionConfig {
  enabled?: boolean;
  tokenStrategy?: InteractionTokenStrategy;
  /** 웹채팅 콘솔 외형 설정(서버 영속화). */
  appearance?: WebChatAppearanceConfig;
  /** 웹채팅 고객 식별 검증 설정. PATCH 에서 생략하면 서버가 저장된 값을 그대로 둔다. */
  identity?: WebChatIdentityConfig;
}

/** 트리거 `config` JSONB — interaction 외 키는 화면별로 별도 typing. */
export interface TriggerConfig {
  interaction?: TriggerInteractionConfig;
  [key: string]: unknown;
}

/** `GET /api/triggers` 목록 행 공통 shape. */
export interface TriggerListItem {
  id: string;
  name: string;
  type: TriggerType;
  isActive: boolean;
  workflowId: string;
  workflowName: string;
  /** 연결 워크플로우 참조(백엔드 `TriggerWorkflowRefDto`). 생성 응답에는 없고 `isActive` 는 옛 백엔드 응답에 없다. */
  workflow?: { id?: string; name?: string; isActive?: boolean };
  endpointPath?: string;
  /** 마지막 호출 시각(ISO 8601, UTC). 백엔드 `GET /api/triggers` 응답 포함(trigger-response.dto). 호출 이력 없으면 undefined. */
  lastTriggeredAt?: string;
  config?: TriggerConfig;
}
