"use client";

import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { useT, type TranslationKey } from "@/lib/i18n";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBooksApi,
  procedureBooksListQueryPrefix,
  procedureBookTemplatesQueryKey,
  type ProcedureBookDefinitionError,
  type ProcedureBookTemplate,
} from "@/lib/api/procedure-books";
import { DefinitionErrorList } from "./definition-error-list";
import { readProcedureBookError } from "./procedure-book-errors";
import { readYamlFiles, YamlFileReadError } from "./read-yaml-files";
import { YamlFilePicker } from "./yaml-file-picker";

/** 이름 상한. 서버 `CreateProcedureBookDto.name` 의 maxLength 와 같다. */
const NAME_MAX = 100;

type StartFrom = "empty" | "template" | "yaml";

/**
 * 템플릿마다 고르기 전에 알려 줄 말의 i18n 키. 템플릿이 쓰는 외부 서비스 권한처럼 목록 API 에 없는 안내다
 * (CLE-SOP-BOOK-UI 「템플릿」). 없는 템플릿은 안내 없이 보인다.
 */
const TEMPLATE_NOTES: Record<string, TranslationKey> = {
  "cafe24-cs-standard": "procedureBooks.create.templateNoteCafe24",
};

/**
 * 새 절차집 대화상자(CLE-SOP-BOOK-UI 「목록」). 이름 · 설명과 시작 방법(빈 정의 · 템플릿 · YAML 파일)을 고른다.
 * 템플릿으로 시작하면 그 템플릿 정의를 복사한 초안이 생긴다. 승인 버전은 만들지 않는다.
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
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [definitionErrors, setDefinitionErrors] = useState<ProcedureBookDefinitionError[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async () =>
      procedureBooksApi.create({
        name: name.trim(),
        description: description.trim() || null,
        ...(startFrom === "template" && templateKey ? { templateKey } : {}),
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
      } else if (code === "RESOURCE_NOT_FOUND" && startFrom === "template") {
        // 배포가 바뀌어 고른 템플릿이 사라졌다. 목록을 다시 받아 다시 고르게 한다.
        setTemplateKey(null);
        void queryClient.invalidateQueries({ queryKey: procedureBookTemplatesQueryKey() });
        setMessage(t("procedureBooks.create.templateNotFound"));
      } else {
        setMessage(t("procedureBooks.create.failed"));
      }
    },
  });
  const pending = createMutation.isPending;
  const nameMissing = name.trim().length === 0;
  const filesMissing = startFrom === "yaml" && files.length === 0;
  const templateMissing = startFrom === "template" && templateKey === null;
  const sourceMissing = filesMissing || templateMissing;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!nameMissing && !sourceMissing) createMutation.mutate();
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
            ["template", "startTemplate", "startTemplateHint"],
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

      {startFrom === "template" && (
        <TemplatePicker value={templateKey} onChange={setTemplateKey} disabled={pending} />
      )}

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
        <Button type="submit" disabled={nameMissing || sourceMissing || pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("procedureBooks.create.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** 템플릿 목록(`GET /procedure-book-templates`)에서 하나를 고른다. 템플릿이 하나뿐이면 그것을 미리 고른다. */
function TemplatePicker({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange: (key: string | null) => void;
  disabled: boolean;
}) {
  const t = useT();
  const query = useQuery({
    queryKey: procedureBookTemplatesQueryKey(),
    queryFn: () => procedureBooksApi.templates(),
    staleTime: Infinity,
  });
  const onlyKey = query.data?.length === 1 ? query.data[0].key : null;
  useEffect(() => {
    if (value === null && onlyKey !== null) onChange(onlyKey);
  }, [value, onlyKey, onChange]);

  if (query.isPending) {
    return (
      <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.create.templatesLoading")}</p>
    );
  }
  if (query.isError) {
    return (
      <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
        {t("procedureBooks.create.templatesFailed")}
      </p>
    );
  }
  const templates = query.data;
  if (templates.length === 0) {
    return (
      <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.create.templatesEmpty")}</p>
    );
  }
  const note = value ? TEMPLATE_NOTES[value] : undefined;
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">{t("procedureBooks.create.template")}</legend>
      {templates.map((template: ProcedureBookTemplate) => (
        <label
          key={template.key}
          className="flex cursor-pointer items-start gap-2 rounded-md border border-[hsl(var(--border))] p-2 text-sm has-[:checked]:border-[hsl(var(--primary))]"
        >
          <input
            type="radio"
            name="procedure-book-template"
            value={template.key}
            checked={value === template.key}
            onChange={() => onChange(template.key)}
            className="mt-1"
          />
          <span>
            <span className="block font-medium">{template.name}</span>
            {template.services.length > 0 && (
              <span className="block text-xs text-[hsl(var(--muted-foreground))]">
                {t("procedureBooks.create.templateServices", { services: template.services.join(", ") })}
              </span>
            )}
          </span>
        </label>
      ))}
      {note && <p className="text-xs text-[hsl(var(--muted-foreground))]">{t(note)}</p>}
    </fieldset>
  );
}
