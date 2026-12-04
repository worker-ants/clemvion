"use client";

import { useCallback, useRef, useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { integrationsApi } from "@/lib/api/integrations";
import type {
  InteractionTokenStrategy,
  WebChatAppearanceConfig,
  WebChatIdentityMemberSource,
  WebChatIdentityMode,
} from "@/lib/types/trigger";
import { TRIGGERS_KEY, WEB_CHAT_INSTANCES_KEY } from "./use-web-chat";

/**
 * 웹채팅 콘솔 「고객 식별 검증」 영역의 서버 호출 (CLE-WEBCHAT-IDENTITY-SECRET 「콘솔 화면」 · 「API」).
 *
 * - 모드 · 회원 ID 출처: `PATCH /api/triggers/:id` 의 `interaction.identity`
 * - 시크릿 발급 · 교체: `POST /api/triggers/:id/identity/rotate-secret` (관리자 이상)
 * - 회원 ID 출처 목록: 이 워크스페이스의 조직 Cafe24 통합
 */

/** 회원 ID 출처 목록 캐시 키. 통합 화면이 `["integrations"]` 를 무효화하면 함께 다시 받는다. */
export const ORG_CAFE24_INTEGRATIONS_KEY = [
  "integrations",
  "web-chat-member-source",
] as const;
/** 출처 목록 한 번에 받는 개수. 조직 Cafe24 통합이 이보다 많으면 뒤쪽은 목록에 없다. */
const MEMBER_SOURCE_LIST_LIMIT = 100;

function invalidateWebChatQueries(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: WEB_CHAT_INSTANCES_KEY }),
    queryClient.invalidateQueries({ queryKey: TRIGGERS_KEY }),
  ]);
}

export interface WebChatIdentityPatch {
  /** 저장된 토큰 전략. 백엔드가 `interaction` 을 통째로 바꾸므로 함께 보내 보존한다. */
  tokenStrategy?: InteractionTokenStrategy;
  /** 서버에 저장된 외형. 같은 이유로 함께 보낸다. 콘솔에서 고치는 중인 초안은 싣지 않는다. */
  appearance?: WebChatAppearanceConfig;
  mode: WebChatIdentityMode;
  /**
   * `undefined` 면 키를 싣지 않아 서버가 저장된 출처를 그대로 둔다. `null` 이면 지운다.
   * 서버는 실린 출처만 조직 Cafe24 통합인지 확인하므로 바꾸지 않은 출처는 싣지 않는다.
   */
  memberSource?: WebChatIdentityMemberSource | null;
}

/**
 * 모드 · 출처 저장용 PATCH 본문. `interaction` 에 enabled · tokenStrategy · 저장된 appearance ·
 * identity 를 함께 싣는다(CLE-WEBCHAT-CONSOLE REQ-WCCON-038).
 */
export function buildIdentityPatchBody(patch: WebChatIdentityPatch) {
  const identity: {
    mode: WebChatIdentityMode;
    memberSource?: WebChatIdentityMemberSource | null;
  } = { mode: patch.mode };
  if (patch.memberSource !== undefined)
    identity.memberSource = patch.memberSource;
  return {
    interaction: {
      enabled: true,
      tokenStrategy: patch.tokenStrategy ?? "per_execution",
      ...(patch.appearance ? { appearance: patch.appearance } : {}),
      identity,
    },
  };
}

export interface UpdateWebChatIdentityInput extends WebChatIdentityPatch {
  instanceId: string;
}

/** 모드 · 회원 ID 출처를 저장한다. 성공하면 인스턴스 · 트리거 목록을 다시 받는다. */
export function useUpdateWebChatIdentity() {
  const queryClient = useQueryClient();
  return useMutation<unknown, unknown, UpdateWebChatIdentityInput>({
    mutationFn: async ({ instanceId, ...patch }) => {
      const { data } = await apiClient.patch(
        `/triggers/${instanceId}`,
        buildIdentityPatchBody(patch),
      );
      return data;
    },
    onSuccess: () => invalidateWebChatQueries(queryClient),
  });
}

export interface RotateWebChatIdentitySecretBody {
  /** 교체할 때만 보낸다. 첫 발급은 빈 본문이다. */
  revokePrevious?: boolean;
}

export interface RotatedWebChatIdentitySecret {
  /** 새 시크릿 평문. 이 응답에만 실린다. */
  secret: string;
  maskedSecret: string;
  issuedAt: string;
  previousExpiresAt: string | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 시크릿을 발급하거나 교체한다. 응답의 `{ data }` 래핑은 벗긴다.
 *
 * `useMutation` 을 쓰지 않는다. 뮤테이션 캐시에 응답(평문)이 남지 않게 하려는 것이다.
 * `useUpdateWebChatIdentity` 와 호출 방식이 달라도 일부러 그렇게 한 것이다. `useMutation` 으로
 * 바꾸면 `gcTime` 이 지나기 전까지 평문이 캐시에 남으므로 바꾸지 않는다. 이 성질은
 * `use-web-chat-identity.test.ts` 의 캐시 프로브 테스트가 지킨다.
 */
export async function rotateWebChatIdentitySecret(
  instanceId: string,
  body: RotateWebChatIdentitySecretBody,
): Promise<RotatedWebChatIdentitySecret> {
  const { data } = await apiClient.post(
    `/triggers/${instanceId}/identity/rotate-secret`,
    body,
  );
  const payload: unknown =
    isRecord(data) && isRecord(data.data) ? data.data : data;
  if (
    !isRecord(payload) ||
    typeof payload.secret !== "string" ||
    payload.secret === ""
  ) {
    throw new Error("rotate-secret response has no secret");
  }
  return {
    secret: payload.secret,
    maskedSecret:
      typeof payload.maskedSecret === "string" ? payload.maskedSecret : "",
    issuedAt: typeof payload.issuedAt === "string" ? payload.issuedAt : "",
    previousExpiresAt:
      typeof payload.previousExpiresAt === "string"
        ? payload.previousExpiresAt
        : null,
  };
}

/**
 * 발급 · 교체를 부르고 진행 상태를 돌려준다. 평문은 호출한 쪽에만 돌려주고 캐시에 두지 않는다.
 * 끝나면 인스턴스 목록을 다시 받아 마스킹 값 · 발급 시각을 갱신한다.
 */
export function useRotateWebChatIdentitySecret() {
  const queryClient = useQueryClient();
  const [isRotating, setIsRotating] = useState(false);
  // 상태 갱신 전에 두 번 눌러도 한 번만 부르도록 렌더와 무관한 표시를 둔다.
  const inFlight = useRef(false);

  const rotate = useCallback(
    async (instanceId: string, body: RotateWebChatIdentitySecretBody) => {
      if (inFlight.current)
        throw new Error("rotate-secret already in progress");
      inFlight.current = true;
      setIsRotating(true);
      try {
        const result = await rotateWebChatIdentitySecret(instanceId, body);
        void invalidateWebChatQueries(queryClient);
        return result;
      } finally {
        inFlight.current = false;
        setIsRotating(false);
      }
    },
    [queryClient],
  );

  return { rotate, isRotating };
}

export interface OrgCafe24Integration {
  id: string;
  name: string;
}

/**
 * 회원 ID 출처로 고를 수 있는 조직 Cafe24 통합 목록. 개인 통합은 고를 수 없다
 * (CLE-WEBCHAT-IDENTITY 「회원 ID 출처」). 서버 필터에 더해 응답도 한 번 더 거른다.
 */
export function useOrgCafe24Integrations() {
  return useQuery<OrgCafe24Integration[]>({
    queryKey: ORG_CAFE24_INTEGRATIONS_KEY,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await integrationsApi.list({
        scope: "organization",
        serviceType: ["cafe24"],
        limit: MEMBER_SOURCE_LIST_LIMIT,
      });
      return (res.data ?? [])
        .filter((i) => i.scope === "organization" && i.serviceType === "cafe24")
        .map((i) => ({ id: i.id, name: i.name }));
    },
  });
}
