"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RoleGate, useHasRole } from "@/components/auth/role-gate";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import type { WebChatIdentityMode } from "@/lib/types/trigger";
import type { WebChatInstance } from "./use-web-chat";
import type { WebChatDraft } from "./use-appearance-draft";
import {
  useOrgCafe24Integrations,
  useRotateWebChatIdentitySecret,
  useUpdateWebChatIdentity,
} from "./use-web-chat-identity";
import { IdentitySecretRotateDialog } from "./identity-secret-rotate-dialog";
import { IdentitySecretPlaintextDialog } from "./identity-secret-plaintext-dialog";
import { IdentityInstallGuide } from "./identity-install-guide";

/** 새 시크릿 평문을 보이는 시간. 지나면 가리고 다시 보이지 않는다. */
export const IDENTITY_SECRET_REVEAL_MS = 30_000;

const MODE_OPTIONS = [
  {
    value: "off",
    label: "webChat.identity.mode.off",
    hint: "webChat.identity.mode.offHint",
  },
  {
    value: "optional",
    label: "webChat.identity.mode.optional",
    hint: "webChat.identity.mode.optionalHint",
  },
  {
    value: "required",
    label: "webChat.identity.mode.required",
    hint: "webChat.identity.mode.requiredHint",
  },
] as const satisfies readonly { value: WebChatIdentityMode; label: string; hint: string }[];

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
  const issuedAt = typeof identity?.issuedAt === "string" ? identity.issuedAt : null;
  const hasSecret = issuedAt !== null;
  const graceUntil = activeGraceUntil(identity?.previousExpiresAt);
  const savedMode: WebChatIdentityMode = identity?.mode ?? "off";
  const savedSourceId = identity?.memberSource?.integrationId ?? "";

  // 상세 화면은 인스턴스마다 다시 마운트되므로(key=instance.id) 저장된 값으로 한 번만 초기화한다.
  const [mode, setMode] = useState<WebChatIdentityMode>(savedMode);
  const [sourceId, setSourceId] = useState(savedSourceId);
  const isDirty = mode !== savedMode || sourceId !== savedSourceId;

  const sources = useOrgCafe24Integrations();
  const sourceOptions = sources.data ?? [];
  const missingSourceId =
    sourceId !== "" && !sourceOptions.some((s) => s.id === sourceId) ? sourceId : null;

  const updateIdentity = useUpdateWebChatIdentity();
  const { rotate, isRotating } = useRotateWebChatIdentitySecret();

  const [rotateOpen, setRotateOpen] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [concealed, setConcealed] = useState(false);

  useEffect(() => {
    if (revealed === null) return;
    const timer = window.setTimeout(() => {
      setRevealed(null);
      setConcealed(true);
    }, IDENTITY_SECRET_REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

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
                sourceId === "" ? null : { service: "cafe24", integrationId: sourceId },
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
      setConcealed(false);
      setRevealed(result.secret);
      toast.success(
        rotating ? t("webChat.identity.secret.rotated") : t("webChat.identity.secret.issued"),
      );
    } catch {
      toast.error(t("webChat.identity.secret.rotateError"));
    }
  }

  function closePlaintext() {
    setRevealed(null);
    setConcealed(false);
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

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{t("webChat.identity.mode.label")}</legend>
        {MODE_OPTIONS.map((option) => {
          const disabled = !canEdit || (!hasSecret && option.value !== "off");
          return (
            <label
              key={option.value}
              className={cn(
                "flex items-start gap-2 rounded-md border border-[hsl(var(--border))] p-3 text-sm",
                disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                mode === option.value && "border-[hsl(var(--primary))]",
              )}
            >
              <input
                type="radio"
                className="mt-0.5"
                name={`${fieldId}-mode`}
                value={option.value}
                checked={mode === option.value}
                disabled={disabled}
                onChange={() => setMode(option.value)}
              />
              <span className="space-y-0.5">
                <span className="block font-medium">{t(option.label)}</span>
                <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                  {t(option.hint)}
                </span>
              </span>
            </label>
          );
        })}
        {!hasSecret && (
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {t("webChat.identity.mode.needsSecret")}
          </p>
        )}
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-source`}>{t("webChat.identity.memberSource.label")}</Label>
        <NativeSelect
          id={`${fieldId}-source`}
          value={sourceId}
          disabled={!canEdit}
          aria-busy={sources.isPending}
          onChange={(e) => setSourceId(e.target.value)}
        >
          <option value="">{t("webChat.identity.memberSource.none")}</option>
          {sourceOptions.map((source) => (
            <option key={source.id} value={source.id}>
              {source.name}
            </option>
          ))}
          {missingSourceId && (
            <option value={missingSourceId}>
              {sources.isSuccess
                ? t("webChat.identity.memberSource.missing", { id: missingSourceId })
                : missingSourceId}
            </option>
          )}
        </NativeSelect>
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("webChat.identity.memberSource.hint")}
        </p>
        {sources.isError && (
          <p className="text-xs text-[hsl(var(--destructive))]">
            {t("webChat.identity.memberSource.loadError")}
          </p>
        )}
      </div>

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
            {updateIdentity.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {t("webChat.identity.save")}
          </Button>
        </div>
      </RoleGate>

      <div className="flex flex-wrap items-start justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
        <div className="space-y-0.5">
          <p className="text-sm font-medium">{t("webChat.identity.secret.label")}</p>
          <div
            data-testid="identity-secret-status"
            className="space-y-0.5 text-sm text-[hsl(var(--muted-foreground))]"
          >
            {issuedAt !== null ? (
              <>
                <p>
                  <code className="font-mono">{identity?.maskedSecret ?? "***"}</code>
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
            onClick={() => (hasSecret ? setRotateOpen(true) : void issueSecret())}
          >
            {isRotating ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="mr-1 h-4 w-4" />
            )}
            {hasSecret ? t("webChat.identity.secret.rotate") : t("webChat.identity.secret.issue")}
          </Button>
        </RoleGate>
      </div>

      <div className="border-t border-[hsl(var(--border))] pt-4">
        <IdentityInstallGuide endpointPath={instance.endpointPath} draft={draft} />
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
