"use client";

import { useId, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { isYamlFileName, YAML_FILES_MAX } from "./read-yaml-files";

/** YAML 파일 여러 개를 고르는 칸. YAML 이 아닌 파일과 개수 상한을 넘는 파일은 받지 않고 이름을 알린다. */
export function YamlFilePicker({
  files,
  onChange,
  disabled,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState<string[]>([]);
  const [overLimit, setOverLimit] = useState<string[]>([]);

  const handleSelect = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    const accepted = picked.filter((file) => isYamlFileName(file.name));
    setRejected(picked.filter((file) => !isYamlFileName(file.name)).map((file) => file.name));
    const known = new Set(files.map((file) => file.name));
    const next = [...files, ...accepted.filter((file) => !known.has(file.name))];
    setOverLimit(next.slice(YAML_FILES_MAX).map((file) => file.name));
    onChange(next.slice(0, YAML_FILES_MAX));
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        multiple
        accept=".yaml,.yml"
        className="sr-only"
        disabled={disabled}
        onChange={(e) => handleSelect(e.target.files)}
        data-testid="yaml-file-input"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        {t("procedureBooks.files.choose")}
      </Button>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.files.hint", { max: YAML_FILES_MAX })}
      </p>
      {rejected.length > 0 && (
        <p role="alert" className="text-xs text-[hsl(var(--destructive))]">
          {t("procedureBooks.files.notYaml", { names: rejected.join(", ") })}
        </p>
      )}
      {overLimit.length > 0 && (
        <p role="alert" className="text-xs text-[hsl(var(--destructive))]">
          {t("procedureBooks.files.tooMany", { max: YAML_FILES_MAX, names: overLimit.join(", ") })}
        </p>
      )}
      {files.length > 0 && (
        <ul className="space-y-1">
          {files.map((file) => (
            <li
              key={file.name}
              className="flex items-center justify-between gap-2 rounded border border-[hsl(var(--border))] px-2 py-1 text-xs"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate font-mono">{file.name}</span>
              </span>
              <button
                type="button"
                className="rounded p-0.5 hover:bg-[hsl(var(--muted))]"
                aria-label={t("procedureBooks.files.remove", { name: file.name })}
                disabled={disabled}
                onClick={() => onChange(files.filter((item) => item !== file))}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
