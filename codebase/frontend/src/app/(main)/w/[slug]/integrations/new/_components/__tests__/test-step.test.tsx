/**
 * 새 통합의 테스트 단계 — 저장 전에 한 연결 테스트의 결과를 보여 준다. NERV CLE-INT-AUTH 「Webhook (Outbound)」, Task
 * CLE-T-6ZE6TF.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ServiceDefinition } from "@/lib/api/integrations";
import { translate, type TFunction } from "@/lib/i18n";

const previewTestMock = vi.fn();
vi.mock("@/lib/api/integrations", () => ({
  integrationsApi: {
    previewTest: (...args: unknown[]) => previewTestMock(...args),
  },
}));

import { TestStep } from "../test-step";

const t: TFunction = (key, params) => translate("ko", key, params);
const CREDENTIALS = { url: "https://hooks.example.com/hook", method: "POST" };

function renderStep(serviceType = "webhook") {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TestStep
        service={{ type: "webhook", name: "Webhook" } as ServiceDefinition}
        name="사내 알림"
        serviceType={serviceType}
        authType="webhook_outbound"
        credentials={CREDENTIALS}
        skipProbe={false}
        savedError={null}
        onTestError={vi.fn()}
        saving={false}
        onBack={vi.fn()}
        onSave={vi.fn()}
        t={t}
      />
    </QueryClientProvider>,
  );
}

const saveButton = () => screen.getByRole("button", { name: "통합 저장" });

describe("TestStep", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("웹훅 서버가 404 로 답해도 저장할 수 있고 상태 코드와 확인하지 않은 것을 알린다", async () => {
    previewTestMock.mockResolvedValue({
      success: true,
      message: "Reached",
      statusCode: 404,
    });
    renderStep();
    expect(
      await screen.findByText(
        "서버에 닿았어요(HTTP 404). 경로와 인증이 맞는지는 확인하지 않았어요.",
      ),
    ).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    expect(previewTestMock).toHaveBeenCalledWith({
      serviceType: "webhook",
      authType: "webhook_outbound",
      credentials: CREDENTIALS,
    });
  });

  it.each([
    ["상태 코드가 없는 결과", "webhook", { success: true, message: "ok" }],
    [
      "인증까지 본 다른 서비스의 결과",
      "http",
      { success: true, message: "ok", statusCode: 200 },
    ],
  ])("%s는 지금까지의 문구를 보인다", async (_name, serviceType, result) => {
    previewTestMock.mockResolvedValue(result);
    renderStep(serviceType);
    expect(await screen.findByText(/자격 증명이 준비됐어요/)).toBeInTheDocument();
  });

  it("닿지 못하면 까닭을 보이고 저장을 막는다", async () => {
    previewTestMock.mockResolvedValue({
      success: false,
      code: "HTTP_CONNECT_FAILED",
      message: "fetch failed: ECONNREFUSED",
    });
    renderStep();
    expect(
      await screen.findByText("fetch failed: ECONNREFUSED"),
    ).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it.each([
    [
      "에러 봉투의 문구를 보인다",
      {
        message: "Request failed with status code 400",
        response: {
          status: 400,
          data: { error: { code: "SOME_CODE", message: "url is required" } },
        },
      },
      "url is required",
    ],
    [
      "응답이 없으면 axios 문구 대신 기본 문구를 보인다",
      new Error("Network Error"),
      translate("ko", "integrations.validationFailed"),
    ],
  ])("테스트 요청 자체가 실패하면 %s", async (_label, error, expected) => {
    previewTestMock.mockRejectedValue(error);
    renderStep();
    await waitFor(() =>
      expect(screen.getAllByText(expected).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(error.message)).toBeNull();
    expect(saveButton()).toBeDisabled();
  });
});
