"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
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
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBooksApi,
  type ProcedureBookDefinitionError,
  type ProcedureBookDetail,
  type ProcedureBookSaveResult,
} from "@/lib/api/procedure-books";
import { DefinitionErrorList } from "./definition-error-list";
import { readProcedureBookError } from "./procedure-book-errors";
import { readYamlFiles, YamlFileReadError } from "./read-yaml-files";
import { YamlFilePicker } from "./yaml-file-picker";

interface ImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  book: Pick<ProcedureBookDetail, "id" | "draft">;
  onImported: (result: ProcedureBookSaveResult) => void;
  onReload: () => void;
}

/**
 * YAML 가져오기(CLE-SOP-BOOK-UI 「가져오기와 내보내기」). 초안 전체를 바꾼다는 것을 알리고 확인을 받는다.
 * 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 면 틀린 위치 목록을 보이고 초안은 그대로다.
 */
export function ImportDialog(props: ImportDialogProps) {
  const { open, onOpenChange } = props;
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        {open && <ImportDialogBody {...props} onBusyChange={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function ImportDialogBody({
  onOpenChange,
  book,
  onImported,
  onReload,
  onBusyChange,
}: ImportDialogProps & { onBusyChange: (busy: boolean) => void }) {
  const t = useT();
  const [files, setFiles] = useState<File[]>([]);
  const [definitionErrors, setDefinitionErrors] = useState<ProcedureBookDefinitionError[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const importMutation = useMutation({
    mutationFn: async () =>
      procedureBooksApi.importYaml(book.id, {
        files: await readYamlFiles(files),
        expectedRevision: book.draft.revision,
      }),
    onMutate: () => {
      onBusyChange(true);
      setDefinitionErrors([]);
      setMessage(null);
      setConflict(false);
    },
    onSettled: () => onBusyChange(false),
    onSuccess: (result) => {
      toast.success(
        t("procedureBooks.import.imported", {
          errors: result.check.errorCount,
          warnings: result.check.warningCount,
        }),
      );
      onImported(result);
      onOpenChange(false);
    },
    onError: (error) => {
      const { status, code, definitionErrors: errors } = readProcedureBookError(error);
      if (code === PROCEDURE_BOOK_ERROR_CODES.definitionInvalid && errors) {
        setDefinitionErrors(errors);
      } else if (code === PROCEDURE_BOOK_ERROR_CODES.revisionConflict) {
        setConflict(true);
      } else if (status === 413) {
        setMessage(t("procedureBooks.import.tooLarge"));
      } else if (error instanceof YamlFileReadError) {
        setMessage(t("procedureBooks.files.readFailed"));
      } else {
        setMessage(t("procedureBooks.import.failed"));
      }
    },
  });
  const pending = importMutation.isPending;

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("procedureBooks.import.title")}</DialogTitle>
        <DialogDescription className="flex gap-2 text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {t("procedureBooks.import.replaceWarning")}
        </DialogDescription>
      </DialogHeader>

      <YamlFilePicker files={files} onChange={setFiles} disabled={pending} />

      {definitionErrors.length > 0 && <DefinitionErrorList errors={definitionErrors} />}
      {message && (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {message}
        </p>
      )}
      {conflict && (
        <div role="alert" className="space-y-1 text-sm text-[hsl(var(--destructive))]">
          <p>{t("procedureBooks.detail.revisionConflict")}</p>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => {
              onReload();
              onOpenChange(false);
            }}
          >
            {t("procedureBooks.detail.reload")}
          </button>
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button
          onClick={() => importMutation.mutate()}
          disabled={files.length === 0 || pending}
        >
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("procedureBooks.import.submit")}
        </Button>
      </DialogFooter>
    </div>
  );
}
