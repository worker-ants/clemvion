// 고객 식별 검증 데이터 훅 — PATCH 본문 구성 · 시크릿 발급 응답 · 출처 목록 필터 (CLE-WEBCHAT-IDENTITY-SECRET 「콘솔 화면」)

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

const getMock = vi.fn();
const patchMock = vi.fn();
const postMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    patch: (...args: unknown[]) => patchMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    delete: vi.fn(),
  },
}));

import {
  buildIdentityPatchBody,
  rotateWebChatIdentitySecret,
  useOrgCafe24Integrations,
  useRotateWebChatIdentitySecret,
  useUpdateWebChatIdentity,
} from "../use-web-chat-identity";
import { TRIGGERS_KEY, WEB_CHAT_INSTANCES_KEY } from "../use-web-chat";

function makeWrapper(
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: qc }, children);
  };
}

beforeEach(() => {
  getMock.mockReset();
  patchMock.mockReset();
  postMock.mockReset();
});

describe("buildIdentityPatchBody", () => {
  it("enabled · tokenStrategy · 저장된 appearance · identity.mode 를 함께 싣는다", () => {
    expect(
      buildIdentityPatchBody({
        tokenStrategy: "per_trigger",
        appearance: { primaryColor: "#123456" },
        mode: "optional",
      }),
    ).toEqual({
      interaction: {
        enabled: true,
        tokenStrategy: "per_trigger",
        appearance: { primaryColor: "#123456" },
        identity: { mode: "optional" },
      },
    });
  });

  it("memberSource 를 주지 않으면 identity 에 키를 넣지 않는다(서버가 저장된 값을 둔다)", () => {
    const body = buildIdentityPatchBody({ mode: "off" }) as {
      interaction: { identity: Record<string, unknown> };
    };
    expect(body.interaction.identity).toEqual({ mode: "off" });
    expect("memberSource" in body.interaction.identity).toBe(false);
  });

  it("memberSource: null 은 그대로 보내 서버가 출처를 지운다", () => {
    expect(
      buildIdentityPatchBody({ mode: "off", memberSource: null }),
    ).toMatchObject({
      interaction: { identity: { mode: "off", memberSource: null } },
    });
  });

  it("appearance 가 없으면 appearance 키를 넣지 않고 tokenStrategy 는 per_execution 으로 채운다", () => {
    const body = buildIdentityPatchBody({
      mode: "required",
      memberSource: { service: "cafe24", integrationId: "int-1" },
    }) as { interaction: Record<string, unknown> };
    expect(body.interaction).toEqual({
      enabled: true,
      tokenStrategy: "per_execution",
      identity: {
        mode: "required",
        memberSource: { service: "cafe24", integrationId: "int-1" },
      },
    });
  });
});

describe("useUpdateWebChatIdentity", () => {
  it("PATCH /triggers/:id 로 본문을 보내고 인스턴스 · 트리거 캐시를 무효화한다", async () => {
    patchMock.mockResolvedValue({ data: {} });
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useUpdateWebChatIdentity(), {
      wrapper: makeWrapper(qc),
    });

    await act(async () => {
      await result.current.mutateAsync({
        instanceId: "t-1",
        tokenStrategy: "per_execution",
        mode: "optional",
      });
    });

    expect(patchMock).toHaveBeenCalledWith("/triggers/t-1", {
      interaction: {
        enabled: true,
        tokenStrategy: "per_execution",
        identity: { mode: "optional" },
      },
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: WEB_CHAT_INSTANCES_KEY });
    expect(spy).toHaveBeenCalledWith({ queryKey: TRIGGERS_KEY });
  });
});

describe("rotateWebChatIdentitySecret", () => {
  const ROTATED = {
    secret: "wci_plain",
    maskedSecret: "***lain",
    issuedAt: "2026-12-04T00:00:00.000Z",
    previousExpiresAt: null,
  };

  it("POST /triggers/:id/identity/rotate-secret 에 본문을 그대로 보내고 { data } 를 벗긴다", async () => {
    postMock.mockResolvedValue({ data: { data: ROTATED } });
    await expect(
      rotateWebChatIdentitySecret("t-1", { revokePrevious: true }),
    ).resolves.toEqual(ROTATED);
    expect(postMock).toHaveBeenCalledWith(
      "/triggers/t-1/identity/rotate-secret",
      {
        revokePrevious: true,
      },
    );
  });

  it("평문 응답(래핑 없음)도 받는다", async () => {
    postMock.mockResolvedValue({ data: ROTATED });
    await expect(rotateWebChatIdentitySecret("t-1", {})).resolves.toEqual(
      ROTATED,
    );
  });

  it("응답에 secret 이 없으면 실패로 다룬다", async () => {
    postMock.mockResolvedValue({ data: { data: { maskedSecret: "***abcd" } } });
    await expect(rotateWebChatIdentitySecret("t-1", {})).rejects.toThrow();
  });
});

describe("useRotateWebChatIdentitySecret", () => {
  it("발급 중에는 isRotating 이 true 이고, 끝나면 캐시를 무효화한다", async () => {
    let resolvePost: (v: unknown) => void = () => {};
    postMock.mockImplementation(
      () =>
        new Promise((r) => {
          resolvePost = r;
        }),
    );
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useRotateWebChatIdentitySecret(), {
      wrapper: makeWrapper(qc),
    });

    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = result.current.rotate("t-1", {});
    });
    expect(result.current.isRotating).toBe(true);

    await act(async () => {
      resolvePost({
        data: {
          data: {
            secret: "wci_x",
            maskedSecret: "***_x",
            issuedAt: "2026-12-04T00:00:00.000Z",
            previousExpiresAt: null,
          },
        },
      });
      await pending;
    });

    expect(result.current.isRotating).toBe(false);
    expect(spy).toHaveBeenCalledWith({ queryKey: WEB_CHAT_INSTANCES_KEY });
    expect(spy).toHaveBeenCalledWith({ queryKey: TRIGGERS_KEY });
  });

  it("평문을 React Query 캐시에 남기지 않는다", async () => {
    postMock.mockResolvedValue({
      data: {
        data: {
          secret: "wci_cache_probe",
          maskedSecret: "***robe",
          issuedAt: "2026-12-04T00:00:00.000Z",
          previousExpiresAt: null,
        },
      },
    });
    const qc = new QueryClient();
    const { result } = renderHook(() => useRotateWebChatIdentitySecret(), {
      wrapper: makeWrapper(qc),
    });
    await act(async () => {
      await result.current.rotate("t-1", {});
    });

    const cached = JSON.stringify([
      qc
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
      qc
        .getMutationCache()
        .getAll()
        .map((m) => m.state.data),
    ]);
    expect(cached).not.toContain("wci_cache_probe");
  });

  it("진행 중에 다시 부르면 거절하고 POST 는 한 번만 보낸다. 끝나면 가드가 풀린다", async () => {
    let resolvePost: (v: unknown) => void = () => {};
    postMock.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolvePost = r;
        }),
    );
    const { result } = renderHook(() => useRotateWebChatIdentitySecret(), {
      wrapper: makeWrapper(),
    });

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.rotate("t-1", {});
    });
    await expect(result.current.rotate("t-1", {})).rejects.toThrow(
      "already in progress",
    );
    expect(postMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePost({
        data: { data: { secret: "wci_a", maskedSecret: "***_a" } },
      });
      await first;
    });
    expect(result.current.isRotating).toBe(false);

    // 실패해도 finally 가 가드를 푼다.
    postMock.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await expect(result.current.rotate("t-1", {})).rejects.toThrow("boom");
    });
    expect(result.current.isRotating).toBe(false);

    postMock.mockResolvedValueOnce({ data: { data: { secret: "wci_b" } } });
    await act(async () => {
      await expect(result.current.rotate("t-1", {})).resolves.toMatchObject({
        secret: "wci_b",
      });
    });
    expect(postMock).toHaveBeenCalledTimes(3);
  });
});

describe("useOrgCafe24Integrations", () => {
  it("조직 Cafe24 통합만 조회하고, 응답에 다른 통합이 섞여도 걸러 낸다", async () => {
    getMock.mockResolvedValue({
      data: {
        data: [
          {
            id: "int-1",
            name: "Main store",
            serviceType: "cafe24",
            scope: "organization",
          },
          {
            id: "int-2",
            name: "My store",
            serviceType: "cafe24",
            scope: "personal",
          },
          {
            id: "int-3",
            name: "Slack",
            serviceType: "slack",
            scope: "organization",
          },
        ],
        pagination: { page: 1, limit: 100, totalItems: 3, totalPages: 1 },
      },
    });

    const { result } = renderHook(() => useOrgCafe24Integrations(), {
      wrapper: makeWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([{ id: "int-1", name: "Main store" }]);
    expect(getMock).toHaveBeenCalledWith("/integrations", {
      params: expect.objectContaining({
        scope: "organization",
        serviceType: ["cafe24"],
      }),
    });
  });
});
