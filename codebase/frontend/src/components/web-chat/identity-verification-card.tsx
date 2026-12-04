"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RoleGate, useHasRole } from "@/components/auth/role-gate";
import { useT } from "@/lib/i18n";
import { formatDate } from "@/lib/utils/date";
import type { WebChatIdentityMode } from "@/lib/types/trigger";
import type { WebChatInstance } from "./use-web-chat";
import type { WebChatDraft } from "./use-appearance-draft";
import {
  useRotateWebChatIdentitySecret,
  useUpdateWebChatIdentity,
} from "./use-web-chat-identity";
import {
  IDENTITY_SECRET_REVEAL_MS,
  useRevealedSecret,
} from "./use-revealed-secret";
import { IdentityModeField } from "./identity-mode-field";
import { IdentityMemberSourceField } from "./identity-member-source-field";
import { IdentitySecretRotateDialog } from "./identity-secret-rotate-dialog";
import { IdentitySecretPlaintextDialog } from "./identity-secret-plaintext-dialog";
import { IdentityInstallGuide } from "./identity-install-guide";

export { IDENTITY_SECRET_REVEAL_MS };

/** 이전 시크릿 유예가 아직 남았으면 그 끝 시각을, 아니면 null 을 돌려준다. */
function activeGraceUntil(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) && at > Date.now() ? iso : null;
}

interface Props {
  instance: WebChatInstance;
  /** 설치 안내의 boot 예시를 「설치 스크립트」 영역과 같은 외형으로 만들 때 쓴다. */
  draft: WebChatDraft;
}

/**
 * 웹채팅 인스턴스 화면의 「고객 식별 검증」 영역
 * (CLE-WEBCHAT-IDENTITY-SECRET 「콘솔 화면」, CLE-WEBCHAT-CONSOLE REQ-WCCON-038).
 *
 * - 모드 · 회원 ID 출처: 편집자 이상이 바꾸고 한 PATCH 로 저장한다. 시크릿이 없으면 선택 · 필수를 끈다.
 * - 시크릿 상태: 마스킹 값 · 발급 시각 · 남은 유예.
 * - 발급 · 교체: 관리자 이상에게만 보인다. 평문은 이 컴포넌트의 상태에만 두고 30초 뒤 지운다.
 * - 설치 안내: 뷰어도 본다.
 */
export function IdentityVerificationCard({ instance, draft }: Props) {
  const t = useT();
  const fieldId = useId();
  const canEdit = useHasRole("editor");

  const identity = instance.identity;
  // 서버 판정(`hasWebChatIdentitySecret`)과 같이 발급 시각이 문자열이면 시크릿이 있다고 본다.
  const issuedAt =
    typeof identity?.issuedAt === "string" ? identity.issuedAt : null;
  const hasSecret = issuedAt !== null;
  const graceUntil = activeGraceUntil(identity?.previousExpiresAt);
  const savedMode: WebChatIdentityMode = identity?.mode ?? "off";
  const savedSourceId = identity?.memberSource?.integrationId ?? "";

  // 상세 화면은 인스턴스마다 다시 마운트되므로(key=instance.id) 저장된 값으로 한 번만 초기화한다.
  const [mode, setMode] = useState<WebChatIdentityMode>(savedMode);
  const [sourceId, setSourceId] = useState(savedSourceId);
  const isDirty = mode !== savedMode || sourceId !== savedSourceId;

  const updateIdentity = useUpdateWebChatIdentity();
  const { rotate, isRotating } = useRotateWebChatIdentitySecret();

  const [rotateOpen, setRotateOpen] = useState(false);
  const {
    revealed,
    concealed,
    reveal,
    close: closePlaintext,
  } = useRevealedSecret();

  async function save() {
    try {
      await updateIdentity.mutateAsync({
        instanceId: instance.id,
        tokenStrategy: instance.tokenStrategy,
        appearance: instance.appearance,
        mode,
        ...(sourceId !== savedSourceId
          ? {
              memberSource:
                sourceId === ""
                  ? null
                  : { service: "cafe24", integrationId: sourceId },
            }
          : {}),
      });
      toast.success(t("webChat.identity.saved"));
    } catch {
      toast.error(t("webChat.identity.saveError"));
    }
  }

  async function issueSecret(revokePrevious?: boolean) {
    const rotating = hasSecret;
    try {
      const result = await rotate(
        instance.id,
        rotating ? { revokePrevious: revokePrevious === true } : {},
      );
      setRotateOpen(false);
      reveal(result.secret);
      toast.success(
        rotating
          ? t("webChat.identity.secret.rotated")
          : t("webChat.identity.secret.issued"),
      );
    } catch {
      toast.error(t("webChat.identity.secret.rotateError"));
    }
  }

  return (
    <section className="space-y-5" aria-labelledby={`${fieldId}-title`}>
      <div className="space-y-1">
        <h3 id={`${fieldId}-title`} className="text-sm font-semibold">
          {t("webChat.identity.title")}
        </h3>
        <p className="text-sm text-[hsl(var(--muted-foreground))]">
          {t("webChat.identity.description")}
        </p>
      </div>

      <IdentityModeField
        mode={mode}
        onChange={setMode}
        canEdit={canEdit}
        hasSecret={hasSecret}
      />

      <IdentityMemberSourceField
        sourceId={sourceId}
        onChange={setSourceId}
        canEdit={canEdit}
      />

      <RoleGate minRole="editor">
        <div className="flex items-center justify-end gap-3">
          {isDirty && (
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("webChat.identity.unsaved")}
            </span>
          )}
          <Button
            onClick={() => void save()}
            disabled={!isDirty || updateIdentity.isPending}
          >
            {updateIdentity.isPending && (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            )}
            {t("webChat.identity.save")}
          </Button>
        </div>
      </RoleGate>

      <div className="flex flex-wrap items-start justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
        <div className="space-y-0.5">
          <p className="text-sm font-medium">
            {t("webChat.identity.secret.label")}
          </p>
          <div
            data-testid="identity-secret-status"
            className="space-y-0.5 text-sm text-[hsl(var(--muted-foreground))]"
          >
            {issuedAt !== null ? (
              <>
                <p>
                  <code className="font-mono">
                    {identity?.maskedSecret ?? "***"}
                  </code>
                  {" · "}
                  {t("webChat.identity.secret.issuedAt", {
                    when: formatDate(issuedAt, "datetime"),
                  })}
                </p>
                {graceUntil && (
                  <p>
                    {t("webChat.identity.secret.previousValidUntil", {
                      when: formatDate(graceUntil, "datetime"),
                    })}
                  </p>
                )}
              </>
            ) : (
              <p>{t("webChat.identity.secret.none")}</p>
            )}
          </div>
        </div>
        <RoleGate
          minRole="admin"
          fallback={
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("webChat.identity.secret.adminOnly")}
            </p>
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={isRotating}
            onClick={() =>
              hasSecret ? setRotateOpen(true) : void issueSecret()
            }
          >
            {isRotating ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="mr-1 h-4 w-4" />
            )}
            {hasSecret
              ? t("webChat.identity.secret.rotate")
              : t("webChat.identity.secret.issue")}
          </Button>
        </RoleGate>
      </div>

      <div className="border-t border-[hsl(var(--border))] pt-4">
        <IdentityInstallGuide
          endpointPath={instance.endpointPath}
          draft={draft}
        />
      </div>

      <IdentitySecretRotateDialog
        open={rotateOpen}
        onOpenChange={setRotateOpen}
        inGrace={graceUntil !== null}
        pending={isRotating}
        onConfirm={(revokePrevious) => void issueSecret(revokePrevious)}
      />
      <IdentitySecretPlaintextDialog
        secret={revealed}
        concealed={concealed}
        onClose={closePlaintext}
      />
    </section>
  );
}
