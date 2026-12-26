"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ProcedureBookDetail } from "@/lib/api/procedure-books";
import {
  SHARED_TEMPLATE_DESCRIPTION_MAX,
  SHARED_TEMPLATE_ERROR_CODES,
  SHARED_TEMPLATE_NAME_MAX,
  SHARED_TEMPLATE_TARGET_LIMIT,
  sharedProcedureBookTemplatesApi,
  type SharedProcedureBookTemplateTarget,
} from "@/lib/api/shared-procedure-book-templates";
import { useT, type TFunction } from "@/lib/i18n";
import { clipText } from "./clip-text";
import { readProcedureBookError, sharedTemplateErrorMessage } from "./procedure-book-errors";
import {
  useRefreshSharedTemplates,
  useSharedTemplateTargets,
  type SharedTemplatePublishContext,
} from "./use-shared-templates";

/** 처음 게시하는 템플릿의 공유 대상. 렌더마다 같은 배열이다. */
const NO_SHARES: SharedProcedureBookTemplateTarget[] = [];

/** 게시할 절차집에서 쓰는 값 */
export type PublishSourceBook = Pick<ProcedureBookDetail, "id" | "name" | "description">;

/** 게시 API 의 404 는 템플릿이 아니라 절차집이 지워졌다는 뜻이다. */
export function publishErrorMessage(
  error: unknown,
  t: TFunction,
  fallback: string,
  workspaceName?: (id: string) => string | undefined,
): string {
  return readProcedureBookError(error).status === 404
    ? t("procedureBooks.detail.notFound")
    : sharedTemplateErrorMessage(error, t, fallback, workspaceName);
}

interface PublishTemplateOptions {
  book: PublishSourceBook;
  context: SharedTemplatePublishContext;
  /** 화면의 내용이 게시할 내용과 다를 수 있다. 다시 불러오는 중이거나 불러오지 못했을 때다. */
  stale: boolean;
  onReload: () => void;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}

/** 게시 폼에 적은 값과 확인 표시, 게시 요청 */
export function usePublishTemplate({
  book,
  context: { review, template },
  stale,
  onReload,
  onClose,
  onBusyChange,
}: PublishTemplateOptions) {
  const t = useT();
  const refresh = useRefreshSharedTemplates();
  // 처음 값만 게시본이나 절차집에서 가져온다. 버전이 어긋나 다시 불러와도 적은 값은 남긴다.
  const [name, setName] = useState(() => template?.name ?? clipText(book.name, SHARED_TEMPLATE_NAME_MAX));
  const [description, setDescription] = useState(
    () => (template ? template.description : clipText(book.description ?? "", SHARED_TEMPLATE_DESCRIPTION_MAX)) ?? "",
  );
  // 확인한 승인 버전을 적어 둔다. 확인할 자리가 다른 버전의 것으로 바뀌면 확인하지 않은 것이 된다.
  const [confirmedVersion, setConfirmedVersion] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const targets = useSharedTemplateTargets(template?.shares ?? NO_SHARES);
  const reviewed = confirmedVersion === review.approvedVersion;

  const publish = useMutation({
    mutationFn: () =>
      sharedProcedureBookTemplatesApi.publish(book.id, {
        approvedVersion: review.approvedVersion,
        expectedPublishVersion: template?.publishVersion ?? null,
        name: name.trim(),
        description: description.trim() || null,
        reviewed,
        ...targets.change,
      }),
    onMutate: () => {
      onBusyChange(true);
      setMessage(null);
    },
    onSettled: () => onBusyChange(false),
    onSuccess: ({ template: published, created }) => {
      const version = published.publishVersion;
      toast.success(
        created
          ? t("procedureBooks.sharedTemplates.publish.published", { version })
          : t("procedureBooks.sharedTemplates.publish.publishedAgain", { version }),
      );
      refresh();
      onClose();
    },
    onError: (error) => {
      setMessage(
        publishErrorMessage(error, t, t("procedureBooks.sharedTemplates.publish.failed"), targets.nameOf),
      );
      if (readProcedureBookError(error).code === SHARED_TEMPLATE_ERROR_CODES.versionConflict) {
        setConfirmedVersion(null);
        onReload();
      }
    },
  });
  const pending = publish.isPending;
  const canPublish =
    name.trim().length > 0 && reviewed && !stale && !pending && targets.count <= SHARED_TEMPLATE_TARGET_LIMIT;

  return {
    name,
    setName,
    description,
    setDescription,
    reviewed,
    setReviewed: (checked: boolean) => setConfirmedVersion(checked ? review.approvedVersion : null),
    targets,
    message,
    pending,
    canPublish,
    /** 게시할 수 있을 때만 보낸다. */
    submit: () => {
      if (canPublish) publish.mutate();
    },
  };
}
