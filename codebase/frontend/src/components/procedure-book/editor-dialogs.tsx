"use client";

import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { downloadBlob } from "@/lib/utils/download-blob";
import { definitionToYaml } from "./definition-yaml";
import type { PendingRename, RenameChoice } from "./use-rename-item";

/** 「내 변경 내려받기」 파일 이름. 서버 내보내기 이름 규칙과 같은 글자를 `_` 로 바꾼다. */
export function localDraftFileName(name: string): string {
  return `${name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_")}-unsaved.yaml`;
}

/**
 * 저장 충돌 대화상자(CLE-SOP-BOOK-UI 「상세」). 다른 요청이 초안을 먼저 저장해 409 가 났을 때
 * 최신 초안을 다시 불러오거나 내 변경을 YAML 로 내려받는다. 내려받은 파일은 「가져오기」로 다시 넣을 수 있다.
 */
export function SaveConflictDialog({
  open,
  bookName,
  definition,
  onReload,
  onClose,
}: {
  open: boolean;
  bookName: string;
  definition: ProcedureBookDefinition | null;
  /** 내 변경을 버리고 최신 초안을 불러온다. */
  onReload: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const download = () => {
    if (!definition) return;
    const fileName = localDraftFileName(bookName);
    downloadBlob(new Blob([definitionToYaml(definition)], { type: "application/yaml" }), fileName);
    toast.success(t("procedureBooks.editor.conflict.downloaded", { fileName }));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("procedureBooks.editor.conflict.title")}</DialogTitle>
          <DialogDescription>{t("procedureBooks.editor.conflict.message")}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={download} disabled={!definition}>
            {t("procedureBooks.editor.conflict.download")}
          </Button>
          <Button onClick={onReload}>{t("procedureBooks.editor.conflict.reload")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 항목 ID 를 바꿀 때 그 ID 를 가리키는 필드도 함께 바꿀지 묻는다(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」). */
export function RenameIdDialog({
  pending,
  onResolve,
}: {
  pending: PendingRename | null;
  onResolve: (choice: RenameChoice) => void;
}) {
  const t = useT();
  return (
    <Dialog open={pending !== null} onOpenChange={(next) => !next && onResolve("cancel")}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("procedureBooks.editor.rename.title")}</DialogTitle>
          <DialogDescription>
            {pending &&
              t("procedureBooks.editor.rename.message", {
                from: pending.from,
                to: pending.to,
                count: pending.count,
              })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={() => onResolve("cancel")}>
            {t("common.cancel")}
          </Button>
          <Button variant="outline" onClick={() => onResolve("only")}>
            {t("procedureBooks.editor.rename.only")}
          </Button>
          <Button onClick={() => onResolve("all")}>{t("procedureBooks.editor.rename.all")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
