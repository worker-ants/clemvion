"use client";

import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCopyToClipboard } from "@/lib/hooks/use-copy-to-clipboard";
import { useT } from "@/lib/i18n";

interface Props {
  /** 보일 평문. `null` 이면 평문을 보이지 않는다. */
  secret: string | null;
  /** 보이는 시간이 지나 가린 뒤인가. 이때는 다시 볼 수 없다고 알린다. */
  concealed: boolean;
  onClose: () => void;
}

/**
 * 새 시크릿 평문 창 (CLE-WEBCHAT-IDENTITY-SECRET 「콘솔 화면」 평문 창).
 *
 * 발급 · 교체 직후 한 번만 연다. 평문은 부모의 메모리 상태에만 있고 브라우저 저장소에 쓰지 않는다.
 * 가리는 시각은 부모(`IdentityVerificationCard`)가 정한다.
 */
export function IdentitySecretPlaintextDialog({ secret, concealed, onClose }: Props) {
  const t = useT();
  const copy = useCopyToClipboard();
  const open = secret !== null || concealed;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("webChat.identity.plaintext.title")}</DialogTitle>
          <DialogDescription>
            {secret !== null
              ? t("webChat.identity.plaintext.notice")
              : t("webChat.identity.plaintext.concealed")}
          </DialogDescription>
        </DialogHeader>
        {secret !== null && (
          <div className="flex items-center gap-2">
            <code
              data-testid="identity-secret-plaintext"
              className="min-w-0 flex-1 break-all rounded-md bg-[hsl(var(--muted))] px-3 py-2 font-mono text-xs"
            >
              {secret}
            </code>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void copy(secret, {
                  success: t("webChat.identity.plaintext.copied"),
                  error: t("webChat.identity.plaintext.copyError"),
                })
              }
            >
              <Copy className="mr-1 h-4 w-4" />
              {t("webChat.identity.plaintext.copy")}
            </Button>
          </div>
        )}
        <DialogFooter>
          <Button onClick={onClose}>{t("webChat.identity.plaintext.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
