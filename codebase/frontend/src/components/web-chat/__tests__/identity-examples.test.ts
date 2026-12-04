import { describe, it, expect } from "vitest";
import {
  IDENTITY_SERVER_EXAMPLES,
  buildIdentityBootSnippet,
} from "../identity-examples";

describe("IDENTITY_SERVER_EXAMPLES", () => {
  it("Node · Python · PHP 예시가 모두 v1.{userId}.{issuedAt} 를 HMAC-SHA256 으로 서명한다", () => {
    expect(IDENTITY_SERVER_EXAMPLES.map((e) => e.id)).toEqual(["node", "python", "php"]);
    for (const example of IDENTITY_SERVER_EXAMPLES) {
      expect(example.code).toMatch(/sha256/);
      expect(example.code).toMatch(/v1\./);
      expect(example.code).toContain("CLEMVION_WEBCHAT_SECRET");
    }
  });

  it("예시에 시크릿 평문 형식(wci_)을 넣지 않는다", () => {
    for (const example of IDENTITY_SERVER_EXAMPLES) {
      expect(example.code).not.toContain("wci_");
    }
  });
});

describe("buildIdentityBootSnippet", () => {
  const input = {
    apiBase: "https://api.example.com",
    triggerEndpointPath: "endpoint-uuid-123",
    locale: "en" as const,
  };

  it("boot 설정에 identity(userId · issuedAt · signature)를 더한다", () => {
    const snippet = buildIdentityBootSnippet(input);
    expect(snippet.startsWith("ClemvionChat('boot', ")).toBe(true);
    expect(snippet).toContain('"triggerEndpointPath": "endpoint-uuid-123"');
    expect(snippet).toMatch(/"identity": \{\s+"userId": "[^"]+",\s+"issuedAt": \d+,\s+"signature": "[^"]+"\s+\}/);
  });

  it("값에 든 </script> 를 이스케이프한다", () => {
    const snippet = buildIdentityBootSnippet({ ...input, headerTitle: "</script><b>" });
    expect(snippet).not.toContain("</script>");
    expect(snippet).toContain("<\\/script>");
  });
});
