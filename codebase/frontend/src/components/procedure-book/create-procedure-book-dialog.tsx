"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBooksApi,
  procedureBooksListQueryPrefix,
  type ProcedureBookDefinitionError,
} from "@/lib/api/procedure-books";
import { DefinitionErrorList } from "./definition-error-list";
import { readProcedureBookError } from "./procedure-book-errors";
import { readYamlFiles, YamlFileReadError } from "./read-yaml-files";
import { YamlFilePicker } from "./yaml-file-picker";

/** 이름 상한. 서버 `CreateProcedureBookDto.name` 의 maxLength 와 같다. */
const NAME_MAX = 100;

type StartFrom = "empty" | "yaml";

/**
 * 새 절차집 대화상자(CLE-SOP-BOOK-UI 「목록」). 이름 · 설명과 시작 방법을 고른다.
 * 템플릿으로 시작하기는 템플릿 목록 API 가 생기면 더한다.
 */
export function CreateProcedureBookDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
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
        {open && <CreateBody onOpenChange={onOpenChange} onBusyChange={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function CreateBody({
  onOpenChange,
  onBusyChange,
}: {
  onOpenChange: (open: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const t = useT();
  const router = useRouter();
  const slug = useWorkspaceSlug();
  const queryClient = useQueryClient();
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [startFrom, setStartFrom] = useState<StartFrom>("empty");
  const [files, setFiles] = useState<File[]>([]);
  const [definitionErrors, setDefinitionErrors] = useState<ProcedureBookDefinitionError[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async () =>
      procedureBooksApi.create({
        name: name.trim(),
        description: description.trim() || null,
        files: startFrom === "yaml" ? await readYamlFiles(files) : undefined,
      }),
    onMutate: () => {
      onBusyChange(true);
      setDefinitionErrors([]);
      setMessage(null);
    },
    onSettled: () => onBusyChange(false),
    onSuccess: (book) => {
      void queryClient.invalidateQueries({ queryKey: procedureBooksListQueryPrefix() });
      toast.success(t("procedureBooks.create.created"));
      onOpenChange(false);
      router.push(buildWorkspaceHref(slug, `/procedure-books/${book.id}`));
    },
    onError: (error) => {
      const { code, definitionErrors: errors } = readProcedureBookError(error);
      if (code === PROCEDURE_BOOK_ERROR_CODES.definitionInvalid && errors) {
        setDefinitionErrors(errors);
      } else if (error instanceof YamlFileReadError) {
        setMessage(t("procedureBooks.files.readFailed"));
      } else {
        setMessage(t("procedureBooks.create.failed"));
      }
    },
  });
  const pending = createMutation.isPending;
  const nameMissing = name.trim().length === 0;
  const filesMissing = startFrom === "yaml" && files.length === 0;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!nameMissing && !filesMissing) createMutation.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("procedureBooks.create.title")}</DialogTitle>
      </DialogHeader>

      <div className="space-y-1.5">
        <Label htmlFor={nameId}>{t("procedureBooks.create.name")}</Label>
        <Input
          id={nameId}
          value={name}
          maxLength={NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("procedureBooks.create.namePlaceholder")}
          disabled={pending}
          aria-required
          autoFocus
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={descriptionId}>{t("procedureBooks.create.description")}</Label>
        <Input
          id={descriptionId}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={pending}
        />
      </div>

      <fieldset className="space-y-2" disabled={pending}>
        <legend className="mb-1 text-sm font-medium">{t("procedureBooks.create.start")}</legend>
        {(
          [
            ["empty", "startEmpty", "startEmptyHint"],
            ["yaml", "startYaml", "startYamlHint"],
          ] as const
        ).map(([value, label, hint]) => (
          <label
            key={value}
            className="flex cursor-pointer items-start gap-2 rounded-md border border-[hsl(var(--border))] p-2 text-sm has-[:checked]:border-[hsl(var(--primary))]"
          >
            <input
              type="radio"
              name="procedure-book-start"
              value={value}
              checked={startFrom === value}
              onChange={() => setStartFrom(value)}
              className="mt-1"
            />
            <span>
              <span className="block font-medium">{t(`procedureBooks.create.${label}`)}</span>
              <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                {t(`procedureBooks.create.${hint}`)}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {startFrom === "yaml" && (
        <YamlFilePicker files={files} onChange={setFiles} disabled={pending} />
      )}

      {definitionErrors.length > 0 && <DefinitionErrorList errors={definitionErrors} />}
      {message && (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {message}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={nameMissing || filesMissing || pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("procedureBooks.create.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
