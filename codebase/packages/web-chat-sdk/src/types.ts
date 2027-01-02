// 공개 타입 — spec/7-channel-web-chat/2-sdk §4 (BootConfig), §3 (postMessage 프로토콜).

export interface BootConfig {
  /** EIA 가 서빙되는 API origin. 배포 환경값(0-architecture §4). 예: https://api.example.com */
  apiBase: string;
  /** 공개 webhook path (비밀 아님). 인증 토큰은 boot 에 넣지 않음 — webhook 202 가 per_execution 토큰 발급. */
  triggerEndpointPath: string;
  locale?: "ko" | "en";
  /** 현 phase = 색·위치만(결정 F). */
  appearance?: {
    primaryColor?: string;
    position?: "bottom-right" | "bottom-left";
    zIndex?: number;
  };
  /** 봇 표시명(콘텐츠). 외형 테마와 무관. */
  headerTitle?: string;
  /** 정적 환영 메시지·추천질문 (워크플로우 시작 전 클라이언트 렌더). */
  welcome?: { text?: string; suggestions?: string[] };
  launcher?: { suggestions?: string[] };
  disclaimer?: string;
  /**
   * webhook payload 로 전달(서버에서 워크플로우 input 으로 사용). 브라우저에서 바꿀 수 있는 값이라
   * 회원 확인에 쓰지 않는다. 회원 확인은 {@link BootConfig.identity} 로 한다.
   */
  profile?: Record<string, unknown>;
  /**
   * 로그인한 회원의 고객 식별 서명. 로그인하지 않은 방문자면 넣지 않는다.
   * 위젯은 대화 시작 요청에만 싣고 iframe 주소(쿼리)에는 싣지 않는다. 형식은 {@link BootIdentity}.
   */
  identity?: BootIdentity;
}

/**
 * 고객 식별 서명. **호스트 서버가 만든다.** 서명 시크릿을 브라우저 코드에
 * 두지 않는다. SDK 는 받은 값을 그대로 위젯에 넘긴다.
 *
 * 회원이 바뀐 재부팅(로그아웃 · 로그인 · 다른 회원)은 이전 대화를 버리고 새로 시작한다. 같은 `userId` 의
 * 재부팅은 대화를 유지하고 새 서명을 다음 시작에 쓴다. 서명 유효 기간은 24시간이라 SPA 는 그 전에 새 서명으로
 * `boot` 를 다시 보낸다.
 *
 * 위젯의 `BootIdentity`(`codebase/channel-web-chat/src/lib/eia-types.ts`)와 짝이다. 필드를 바꾸면 함께 바꾼다.
 * 위젯의 `boot-decision.test.ts` 가 두 선언의 타입을 대조한다.
 */
export interface BootIdentity {
  /** 바뀌지 않는 회원 ID. 1~128자. 숫자 회원 번호도 문자열로 보낸다. 이메일 · 전화번호는 넣지 않는다. */
  userId: string;
  /** 서명한 시각의 unix 초(정수). 밀리초가 아니다. */
  issuedAt: number;
  /** `v1.{userId}.{issuedAt}` 의 HMAC-SHA256. hex 64자. */
  signature: string;
}

/** 공개 JS API 메서드 (스니펫 전역 함수 / npm 인스턴스 공통). */
export type ClemvionChatMethod =
  | "boot"
  | "shutdown"
  | "show"
  | "hide"
  | "open"
  | "close"
  | "sendMessage"
  | "updateProfile"
  | "on"
  | "off";

/** 이벤트 구독 해제 함수 — on() 이 반환. 호출 시 해당 핸들러만 제거.
 *  공개 API 표면: index.ts 에서 re-export 됨 — 호스트 페이지가 타입으로 import 가능. (Info#20) */
export type Unsubscribe = () => void;

/** iframe → host 이벤트 (구독 가능). */
export type WidgetEvent =
  | "open"
  | "close"
  | "message"
  | "unread"
  | "conversationStarted"
  | "conversationEnded";

/** host ↔ iframe postMessage 메시지 type — wc: namespace prefix (2-sdk §3). */
export const WC_MESSAGE_PREFIX = "wc:" as const;
export type WcMessageType =
  | "wc:boot"
  | "wc:command"
  | "wc:ready"
  | "wc:resize"
  | "wc:event";

export interface ChatInstance {
  open(): void;
  close(): void;
  show(): void;
  hide(): void;
  sendMessage(text: string): void;
  updateProfile(profile: Record<string, unknown>): void;
  /** 이벤트 구독. 구독 해제 함수를 반환(SPA 언마운트 cleanup). */
  on(event: WidgetEvent, cb: (payload: unknown) => void): Unsubscribe;
  /** 구독 해제. cb 지정 시 해당 핸들러만, 생략 시 해당 이벤트 전체 해제. */
  off(event: WidgetEvent, cb?: (payload: unknown) => void): void;
  shutdown(): void;
}

/** wc:resize payload — iframe 이 host 에 요청하는 위젯 크기/상태. (2-sdk §3) */
export interface WcResizePayload {
  width?: number | string;
  height?: number | string;
  state?: "collapsed" | "expanded";
}
