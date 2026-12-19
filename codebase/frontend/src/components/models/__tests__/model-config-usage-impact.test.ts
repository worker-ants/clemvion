import { describe, it, expect } from "vitest";
import { detectEmbeddingConfigChange } from "../model-config-usage-impact";

const SAVED = {
  provider: "local",
  baseUrl: "http://embed-a:8080/v1",
  defaultModel: "bge-m3",
};

describe("detectEmbeddingConfigChange", () => {
  it.each([
    ["nothing", {}, null],
    ["the default model", { defaultModel: "bge-large" }, "model"],
    ["the provider", { provider: "openai" }, "endpoint"],
    ["the base URL", { baseUrl: "http://embed-b:8080/v1" }, "endpoint"],
    [
      "the model and the provider",
      { defaultModel: "text-embedding-3-small", provider: "openai" },
      "modelAndEndpoint",
    ],
    [
      "the model and the base URL",
      { defaultModel: "bge-large", baseUrl: "http://embed-b:8080/v1" },
      "modelAndEndpoint",
    ],
  ])("classifies a change of %s", (_title, over, expected) => {
    expect(detectEmbeddingConfigChange(SAVED, { ...SAVED, ...over })).toBe(
      expected,
    );
  });

  // 폼은 빈 Base URL 을 요청에서 뺀다. 서버는 빠진 값을 바꾸지 않으므로 변경이 아니다.
  it("ignores a base URL that the request leaves out", () => {
    expect(
      detectEmbeddingConfigChange(SAVED, { ...SAVED, baseUrl: undefined }),
    ).toBeNull();
  });

  it("treats a base URL added to a config that had none as a change", () => {
    const saved = { ...SAVED, baseUrl: null };
    expect(
      detectEmbeddingConfigChange(saved, {
        ...SAVED,
        baseUrl: "http://embed-a:8080/v1",
      }),
    ).toBe("endpoint");
    expect(
      detectEmbeddingConfigChange(saved, { ...SAVED, baseUrl: undefined }),
    ).toBeNull();
  });
});
