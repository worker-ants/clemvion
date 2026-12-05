// npm 통합 예제 (M1 Hosted, 빌드 통합형). spec/7-channel-web-chat/2-sdk §2.
// 개발자가 자기 SPA 빌드에 import 하여 위젯을 부팅하고 프로그래matic 제어 + 이벤트 구독.

import { ClemvionChat } from "@workflow/web-chat"; // scope 확정: @workflow/* (eia-sdk-publish §결정 #3)

// 호스트 서버가 로그인한 회원에게 내려 준 서명(예: 페이지 렌더 때 심은 값). 비로그인이면 null.
declare const hostIdentity: { userId: string; issuedAt: number; signature: string } | null;

// 위젯 CDN base 를 빌드 env 로 주입(0-architecture §4). 명시 지정도 가능:
ClemvionChat.setWidgetBase(process.env.WEB_CHAT_WIDGET_BASE ?? "https://cdn.example.com");

const chat = ClemvionChat.boot({
  apiBase: "https://api.example.com",
  triggerEndpointPath: "PUBLIC_WEBHOOK_PATH",
  locale: "ko",
  appearance: { primaryColor: "#5B4FE9", position: "bottom-right" },
  headerTitle: "AI 어시스턴트",
  welcome: { text: "무엇을 도와드릴까요?", suggestions: ["요금제 안내", "도입 문의"] },
  // 워크플로우 input 으로 넘길 부가 정보. 브라우저에서 바꿀 수 있는 값이라 회원 확인에 쓰지 않는다.
  profile: { plan: "pro" },
  // 로그인한 회원의 고객 식별 서명. 호스트 서버가 시크릿으로 만들어 페이지에 내려 준다.
  // 로그인하지 않은 방문자면 넣지 않는다. `hostIdentity` 는 그 서버 응답이다.
  identity: hostIdentity ?? undefined,
});

// 호스트 자체 분석/배지 (텔레메트리는 SDK 가 보내지 않음 — 호스트 책임)
chat.on("message", (m) => console.log("message", m));
chat.on("unread", (n) => console.log("unread", n));

// 프로그래matic 제어
document.getElementById("help")?.addEventListener("click", () => chat.open());
