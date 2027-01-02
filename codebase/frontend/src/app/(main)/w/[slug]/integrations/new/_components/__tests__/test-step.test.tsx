/**
 * 새 통합의 테스트 단계 — 저장 전에 한 연결 테스트의 결과를 보여 준다. NERV CLE-INT-AUTH 「Webhook (Outbound)」, Task
 * CLE-T-6ZE6TF.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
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

function renderStep(
  serviceType = "webhook",
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={client}>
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
    expect(
      await screen.findByText(/자격 증명이 준비됐어요/),
    ).toBeInTheDocument();
  });

  it("닿지 못하면 까닭을 보이고 저장을 막는다", async () => {
    previewTestMock.mockResolvedValue({
      success: false,
      code: "HTTP_CONNECT_FAILED",
      message: "fetch failed: ECONNREFUSED",
    });
    renderStep();
    expect(
      await screen.findByText(
        "서버에 연결하지 못했어요 (fetch failed: ECONNREFUSED)",
      ),
    ).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it("사전에 없는 실패 코드는 서버 문구를 그대로 보인다", async () => {
    previewTestMock.mockResolvedValue({
      success: false,
      code: "SOMETHING_NEW",
      message: "raw server text",
    });
    renderStep();
    expect(await screen.findByText("raw server text")).toBeInTheDocument();
  });

  it.each([
    [
      "base_url 이 없을 때",
      { unverifiedReason: "HTTP_BASE_URL_MISSING" },
      "Base URL이 비어 있어 연결을 확인하지 않았어요. 실제로 쓸 때 연결돼요.",
    ],
    [
      "4xx 를 받았을 때",
      { unverifiedReason: "HTTP_STATUS_NOT_VERIFIABLE", statusCode: 404 },
      "서버에는 닿았지만 HTTP 404로 답해 자격 증명이 맞는지 확인하지 못했어요.",
    ],
    [
      "모르는 이유 코드일 때",
      { unverifiedReason: "SOMETHING_NEW" },
      "server text",
    ],
  ])(
    "확인하지 못한 성공은 %s 경고로 알리고 저장은 막지 않는다",
    async (_name, extra, text) => {
      previewTestMock.mockResolvedValue({
        success: true,
        message: "server text",
        verified: false,
        ...extra,
      });
      renderStep("http");
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "자격 증명을 확인하지 못했어요" }),
      ).toBeInTheDocument();
      expect(screen.queryByText("저장 준비 완료")).toBeNull();
      expect(saveButton()).toBeEnabled();
    },
  );

  it("인증 단계로 돌아갔다가 다시 오면 앞 결과를 쓰지 않고 새로 테스트한다", async () => {
    // 앱의 기본 staleTime 이 1분이라 결과가 캐시에 남으면 값을 고쳐도 앞 결과가 보인다.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    previewTestMock.mockResolvedValueOnce({
      success: true,
      message: "ok",
      verified: false,
      unverifiedReason: "HTTP_BASE_URL_MISSING",
    });
    const first = renderStep("http", client);
    await screen.findByText(/Base URL이 비어 있어/);
    first.unmount();
    await waitFor(() => expect(client.getQueryCache().getAll()).toEqual([]));

    previewTestMock.mockResolvedValueOnce({ success: true, message: "ok" });
    renderStep("http", client);
    expect(await screen.findByText("저장 준비 완료")).toBeInTheDocument();
    expect(previewTestMock).toHaveBeenCalledTimes(2);
  });

  it("테스트가 도는 중에 돌아갔다가 다시 와도 앞 결과를 쓰지 않는다", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    let finishFirst: (result: unknown) => void = () => {};
    previewTestMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
    );
    const first = renderStep("http", client);
    await waitFor(() => expect(previewTestMock).toHaveBeenCalledTimes(1));
    first.unmount();

    previewTestMock.mockResolvedValueOnce({
      success: false,
      code: "SOMETHING_NEW",
      message: "second result",
    });
    renderStep("http", client);
    finishFirst({ success: true, message: "first result" });

    expect(await screen.findByText("second result")).toBeInTheDocument();
    expect(previewTestMock).toHaveBeenCalledTimes(2);
    expect(saveButton()).toBeDisabled();
  });

  it("실패한 테스트를 저절로 다시 보내지 않는다", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 0 } },
    });
    previewTestMock.mockResolvedValue({
      success: false,
      code: "SOMETHING_NEW",
      message: "raw server text",
    });
    renderStep("http", client);
    expect(await screen.findByText("raw server text")).toBeInTheDocument();
    expect(previewTestMock).toHaveBeenCalledTimes(1);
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

  it.each<[string, (client: QueryClient) => unknown]>([
    [
      "통합 목록을 무효화해도",
      (client) => client.invalidateQueries({ queryKey: ["integrations"] }),
    ],
    [
      "네트워크가 끊겼다 다시 붙어도",
      () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      },
    ],
  ])("%s 끝난 테스트를 다시 보내지 않는다", async (_name, trigger) => {
    const client = new QueryClient();
    previewTestMock.mockResolvedValue({ success: true, message: "ok" });
    renderStep("http", client);
    await screen.findByText(/자격 증명이 준비됐어요/);

    await trigger(client);
    // 다시 보내는 경로는 다음 틱에 요청을 만든다.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(previewTestMock).toHaveBeenCalledTimes(1);
  });
});
