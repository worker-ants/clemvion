"use client";

import type { ReactNode } from "react";
import { CheckCircle, Clock, Loader2, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { DocumentEmbeddingStatus } from "@/lib/api/knowledge-bases";
import { useLocale, useT, type TranslationKey } from "@/lib/i18n";
import { translateDocumentError } from "@/lib/i18n/backend-labels";

// 'error' = in-flight 재시도 중 일시 오류 (자동으로 다시 시도됨)
// 'failed' = 최대 재시도 소진 또는 비재시도성 오류로 인한 최종 실패 (사용자 액션 필요)
const STATUS_CONFIG: Record<
  DocumentEmbeddingStatus,
  {
    icon: ReactNode;
    labelKey: TranslationKey;
    variant: "success" | "warning" | "destructive" | "outline";
  }
> = {
  completed: {
    icon: <CheckCircle className="h-3 w-3" />,
    labelKey: "knowledgeBases.statusReady",
    variant: "success",
  },
  processing: {
    icon: <Loader2 className="h-3 w-3 animate-spin" />,
    labelKey: "knowledgeBases.statusProcessing",
    variant: "warning",
  },
  pending: {
    icon: <Clock className="h-3 w-3" />,
    labelKey: "knowledgeBases.statusPending",
    variant: "outline",
  },
  error: {
    // 일시 오류 — 자동 재시도 중 (회전 아이콘으로 "다시 시도하고 있음" 의미 강조)
    icon: <Loader2 className="h-3 w-3 animate-spin" />,
    labelKey: "knowledgeBases.statusRetrying",
    variant: "warning",
  },
  failed: {
    icon: <XCircle className="h-3 w-3" />,
    labelKey: "knowledgeBases.statusFailed",
    variant: "destructive",
  },
};

/** 서버는 실패한 시도의 수를 센다. 다시 시도하지 않은 마지막 실패는 재시도 횟수에서 뺀다. */
function shownRetryCount(status: DocumentEmbeddingStatus, failedAttempts: number): number {
  if (status === "error" || status === "processing") return failedAttempts;
  return status === "failed" ? failedAttempts - 1 : 0;
}

export function DocumentStatusBadge({
  status,
  retryCount = 0,
  errorMessage,
}: {
  status: DocumentEmbeddingStatus;
  retryCount?: number;
  errorMessage?: string | null;
}) {
  const t = useT();
  const locale = useLocale();
  const { icon, labelKey, variant } = STATUS_CONFIG[status] ?? STATUS_CONFIG.pending;
  const count = shownRetryCount(status, retryCount);
  const badge = (
    <Badge variant={variant}>
      <span className="mr-1">{icon}</span>
      {t(labelKey)}
    </Badge>
  );
  if (count <= 0 && !errorMessage) return badge;

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-block cursor-help">{badge}</span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs">
          {count > 0 && (
            <div className="text-xs font-medium">
              {t("knowledgeBases.retryAttemptInfo", { count })}
            </div>
          )}
          {errorMessage && (
            <div className="mt-1 text-xs">
              <span className="font-medium">{t("knowledgeBases.lastError")}:</span>{" "}
              {translateDocumentError(errorMessage, locale)}
            </div>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
