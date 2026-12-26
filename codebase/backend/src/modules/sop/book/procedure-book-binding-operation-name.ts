import type { ProcedureBookBinding } from './procedure-book-definition.schema';

/** 이메일 · 웹훅 바인딩이 하는 일은 보내기 하나다. */
const MESSAGE_OPERATION = 'send';

/**
 * 바인딩이 부르는 연산의 이름. 호출 기록 · 추적 이벤트 · 실행 기록이 같은 이름을 쓴다. Cafe24 · MakeShop 은 operation ID 이고
 * HTTP 는 메서드와 경로 템플릿(`GET /orders/{orderNo}`)이다. 이메일 · 웹훅은 늘 `send` 이고 MCP 는 도구 이름, 워크플로우는 이름표다. 근거: NERV `CLE-SOP-TOOL-IFACE` 「외부 호출 기록」.
 */
export function bindingOperationName(binding: ProcedureBookBinding): string {
  // 서비스를 더하면 돌려주는 값이 없다는 타입 오류가 난다.
  switch (binding.service) {
    case 'http':
      return `${binding.method} ${binding.path}`;
    case 'cafe24':
    case 'makeshop':
    case 'mcp':
    case 'workflow':
      return binding.operation;
    case 'email':
    case 'webhook':
      return MESSAGE_OPERATION;
  }
}
