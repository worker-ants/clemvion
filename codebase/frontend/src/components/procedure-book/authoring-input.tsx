"use client";

import { useId, useRef, useState } from "react";
import { FileText, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { LlmConfigSelector } from "@/components/llm-config/llm-config-selector";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  SOP_AUTHORING_FILE_EXTENSIONS,
  SOP_AUTHORING_FILE_MAX_BYTES,
  SOP_AUTHORING_PDF_MAX_PAGES,
  SOP_AUTHORING_SOURCE_MAX_CHARS,
} from "@/lib/api/sop-authoring";
import { useT } from "@/lib/i18n";
import { FILE_MAX_MB, readStartFailure } from "./authoring-labels";
import { Notice } from "./notice";
import { useStartAuthoring } from "./use-sop-authoring";

const SOURCE_KINDS = ["text", "file"] as const;

/** 규정 문서와 모델을 받아 작성 실행을 요청한다(CLE-SOP-AUTHOR 「화면」 입력). */
export function AuthoringInput({
  bookId,
  draftUnsaved,
  onRunning,
}: {
  bookId: string;
  draftUnsaved: boolean;
  /** 새로 시작했거나 이 절차집에서 이미 만들고 있는 작성 실행 */
  onRunning: (runId: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [kind, setKind] = useState<(typeof SOURCE_KINDS)[number]>("text");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [modelConfigId, setModelConfigId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const start = useStartAuthoring(bookId);
  const ready = kind === "text" ? text.trim() !== "" : file !== null;

  const submit = () => {
    setError(null);
    start.mutate(
      {
        source: kind === "file" && file ? { file } : { text },
        ...(modelConfigId ? { modelConfigId } : {}),
      },
      {
        onSuccess: (run) => onRunning(run.id),
        onError: (cause) => {
          const failure = readStartFailure(t, cause);
          if (failure.activeRunId === undefined) return setError(failure.message);
          toast.error(failure.message);
          onRunning(failure.activeRunId);
        },
      },
    );
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.authoring.input.description")}</p>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("procedureBooks.authoring.input.source")}</legend>
        <div className="flex gap-4 text-sm">
          {SOURCE_KINDS.map((value) => (
            <label key={value} className="flex items-center gap-1.5">
              <input
                type="radio"
                name={`${id}-source`}
                checked={kind === value}
                onChange={() => {
                  setKind(value);
                  setError(null);
                }}
              />
              {t(`procedureBooks.authoring.input.${value}`)}
            </label>
          ))}
        </div>
        {kind === "text" ? (
          <div className="space-y-1">
            <Label htmlFor={`${id}-text`} className="sr-only">
              {t("procedureBooks.authoring.input.textLabel")}
            </Label>
            <textarea
              id={`${id}-text`}
              aria-describedby={`${id}-text-hint`}
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={10}
              className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-[hsl(var(--ring))]"
            />
            <p id={`${id}-text-hint`} className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.authoring.input.textHint", {
                max: SOP_AUTHORING_SOURCE_MAX_CHARS.toLocaleString(),
                count: text.length.toLocaleString(),
              })}
            </p>
          </div>
        ) : (
          <FilePicker file={file} onChange={setFile} disabled={start.isPending} />
        )}
      </fieldset>
      <LlmConfigSelector
        label={t("procedureBooks.authoring.input.model")}
        value={modelConfigId}
        onChange={setModelConfigId}
      />
      <Notice tone="info">
        <p>{t("procedureBooks.authoring.input.cost")}</p>
        <p>{t("procedureBooks.authoring.input.privacy")}</p>
        <p className="font-medium">{t("procedureBooks.authoring.input.secrets")}</p>
      </Notice>
      {draftUnsaved && (
        <Notice tone="warning">
          <p>{t("procedureBooks.authoring.input.draftUnsaved")}</p>
        </Notice>
      )}
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      <Button type="submit" disabled={!ready || start.isPending}>
        {start.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        {start.isPending
          ? t("procedureBooks.authoring.input.submitting")
          : t("procedureBooks.authoring.input.submit")}
      </Button>
    </form>
  );
}

const isSupported = (name: string) =>
  SOP_AUTHORING_FILE_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension));

/** 규정 파일 하나를 고르는 칸. 받을 수 없는 확장자와 크기는 올리기 전에 알린다. */
function FilePicker({
  file,
  onChange,
  disabled,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  disabled: boolean;
}) {
  const t = useT();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState<string | null>(null);

  const select = (picked: File | undefined) => {
    if (inputRef.current) inputRef.current.value = "";
    if (!picked) return;
    const reason = !isSupported(picked.name)
      ? t("procedureBooks.authoring.errors.fileType")
      : picked.size > SOP_AUTHORING_FILE_MAX_BYTES
        ? t("procedureBooks.authoring.errors.fileTooLarge", { mb: FILE_MAX_MB })
        : null;
    setRejected(reason);
    onChange(reason === null ? picked : null);
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept={SOP_AUTHORING_FILE_EXTENSIONS.join(",")}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        onChange={(event) => select(event.target.files?.[0])}
        data-testid="authoring-file-input"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={hintId}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        {t("procedureBooks.authoring.input.choose")}
      </Button>
      <p id={hintId} className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.authoring.input.fileHint", {
          mb: FILE_MAX_MB,
          max: SOP_AUTHORING_SOURCE_MAX_CHARS.toLocaleString(),
          pages: SOP_AUTHORING_PDF_MAX_PAGES,
        })}
      </p>
      {rejected && (
        <p role="alert" className="text-xs text-[hsl(var(--destructive))]">
          {rejected}
        </p>
      )}
      {file && (
        <div className="flex items-center justify-between gap-2 rounded border border-[hsl(var(--border))] px-2 py-1 text-xs">
          <span className="flex min-w-0 items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate font-mono">{file.name}</span>
          </span>
          <button
            type="button"
            className="rounded p-0.5 hover:bg-[hsl(var(--muted))]"
            aria-label={t("procedureBooks.authoring.input.removeFile", { name: file.name })}
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
