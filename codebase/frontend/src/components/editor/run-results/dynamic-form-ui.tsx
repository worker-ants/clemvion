import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT, type TFunction } from "@/lib/i18n";
import { isMaskedMarker } from "@/lib/utils/masked-markers";

interface FormField {
  name: string;
  type: string;
  label: string;
  required?: boolean;
  options?: Array<{ label: string; value: unknown }>;
  defaultValue?: unknown;
  allowedMimeTypes?: string[];
  /** MB — 단일 파일 최대 크기 (§1 기본 10). */
  maxFileSize?: number;
  /** MB — 필드 전체 파일 합계 최대 크기 (§1 기본 50). */
  maxTotalSize?: number;
  /** 필드당 최대 파일 수 (§1 기본 5). */
  maxFiles?: number;
}

/**
 * spec/4-nodes/6-presentation/4-form.md §1.5 — file 필드의 metadata-only
 * 직렬화 형식. binary 본문은 LLM 에 전달하지 않는다 (cap 초과 위험 + multimodal
 * 비지원 모델 호환 + 향후 별도 binary upload 채널 확장 여지 보존).
 */
interface FilePickMetadata {
  name: string;
  size: number;
  type: string;
  lastModified: number;
}

/**
 * spec/4-nodes/6-presentation/4-form.md §1 — `type: 'file'` 공유 기본값.
 *
 * **SoT 는 spec §1**(14종 MIME / 10·50MB / 5). backend `form-mode.ts` 의 DEFAULT_FILE_* 와
 * 본 상수는 그 spec 값의 두 런타임 미러다 — frontend(CSR Next.js)는 backend NestJS 모듈을
 * 직접 import 할 수 없어(빌드/번들 분리) 값을 복제한다. 변경 시 spec §1 + 양쪽 미러를 함께
 * 갱신한다. (런타임 중립 공유 패키지로의 추출은 아키텍처 백로그 B-1 추적 — 검증 로직 전체
 * 승격과 함께.) 서버는 미설정 시 동일 기본값을 주입하므로 클라이언트도 같은 기본값으로
 * 서버 왕복 전 1차 reject 한다.
 */
const DEFAULT_FILE_ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
];
const DEFAULT_FILE_MAX_FILE_SIZE_MB = 10;
const DEFAULT_FILE_MAX_TOTAL_SIZE_MB = 50;
const DEFAULT_FILE_MAX_FILES = 5;
const MB_IN_BYTES = 1024 * 1024;

function toFileMetadata(file: File): FilePickMetadata {
  return {
    name: file.name,
    size: file.size,
    type: file.type,
    lastModified: file.lastModified,
  };
}

/**
 * spec §1.5 — file 선택 시 제출 전 클라이언트 가드. FIRST 오류 메시지를 반환(통과면 null).
 * 검사 순서는 서버 `validateFileField` 와 동일(MIME → per-file size → total size → count).
 * 필드에 명시되지 않은 제약은 §1 공유 기본값을 적용한다. 확장자 없는 파일(`File.type === ""`)은
 * MIME 체크를 skip 한다(브라우저가 타입을 못 매기는 경우 거부하지 않음 — 서버 검증이 최종 게이트).
 * 메시지 i18n 키: `editor.runResults.{formFileMimeRejected, formFileSizeExceeded,
 * formFileTotalExceeded, formFileCountExceeded}`.
 *
 * **UX 가드 전용 — 보안 게이트가 아니다.** `File.type` 은 클라이언트가 보고하는 metadata 라
 * 우회 가능하며, 서버 `validateFileField` 가 최종 검증 지점이다(§6.2).
 */
function validateFilesClient(
  files: File[],
  field: FormField,
  t: TFunction,
): string | null {
  if (files.length === 0) return null;
  const allowedMime =
    field.allowedMimeTypes && field.allowedMimeTypes.length > 0
      ? field.allowedMimeTypes
      : DEFAULT_FILE_ALLOWED_MIME_TYPES;
  const maxFileSize = field.maxFileSize ?? DEFAULT_FILE_MAX_FILE_SIZE_MB;
  const maxTotalSize = field.maxTotalSize ?? DEFAULT_FILE_MAX_TOTAL_SIZE_MB;
  const maxFiles = field.maxFiles ?? DEFAULT_FILE_MAX_FILES;

  for (const f of files) {
    if (f.type && !allowedMime.includes(f.type)) {
      return t("editor.runResults.formFileMimeRejected");
    }
  }
  for (const f of files) {
    if (f.size > maxFileSize * MB_IN_BYTES) {
      return t("editor.runResults.formFileSizeExceeded", { max: maxFileSize });
    }
  }
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total > maxTotalSize * MB_IN_BYTES) {
    return t("editor.runResults.formFileTotalExceeded", { max: maxTotalSize });
  }
  if (files.length > maxFiles) {
    return t("editor.runResults.formFileCountExceeded", { max: maxFiles });
  }
  return null;
}

/**
 * Sanitize `field.name` (LLM-emitted) before embedding in a DOM id.
 * CSS selector special chars (`.`, `[`, `#`, space, …) are replaced with `_`
 * so the id remains a safe CSS selector fragment (I#3).
 */
function fieldInputId(field: FormField, idx: number): string {
  const safe = (field.name || "field").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `dyn-form-${safe}-${idx}`;
}

/**
 * Normalise an option value to a string for use in `<option value>` / radio
 * `value` / `checked` comparison. Centralises the `String(v ?? "")` coerce
 * that was previously duplicated across select and radio (W#7).
 */
function normalizeOptionValue(v: unknown): string {
  return String(v ?? "");
}

/**
 * spec/4-nodes/6-presentation/4-form.md §1.5 — file 필드 전용 렌더.
 * file 만 필요로 하는 onError/t(클라이언트 reject + i18n)를 일반 renderField 시그니처에서
 * 분리한다(W6). FileList → metadata 객체 배열(`{name,size,type,lastModified}[]`) 직렬화,
 * binary 미전달(multimodal 비지원 모델 호환 + 1MB cap 보호).
 */
function renderFileField(
  field: FormField,
  idx: number,
  onChange: (v: unknown) => void,
  onError: (msg: string | null) => void,
  t: TFunction,
) {
  const id = fieldInputId(field, idx);
  return (
    <Input
      id={id}
      type="file"
      className="h-7 text-xs"
      accept={(field.allowedMimeTypes ?? []).join(",") || undefined}
      multiple={(field.maxFiles ?? 1) > 1}
      required={field.required}
      onChange={(e) => {
        const input = e.target as HTMLInputElement;
        const fileList = input.files;
        if (!fileList) {
          onError(null);
          onChange([]);
          return;
        }
        const files = Array.from(fileList);
        // spec §1.5 — 제출 전 클라이언트 가드. MIME/크기/개수 위반 시 selection 자체를
        // 거부(fieldState 에 반영하지 않음) + 에러 표시 + input clear (제출 버튼은 유지).
        const err = validateFilesClient(files, field, t);
        if (err) {
          onError(err);
          input.value = "";
          return;
        }
        onError(null);
        onChange(files.map(toFileMetadata));
      }}
    />
  );
}

function renderField(
  field: FormField,
  idx: number,
  value: unknown,
  onChange: (v: unknown) => void,
) {
  const id = fieldInputId(field, idx);

  switch (field.type) {
    case "textarea":
      return (
        <textarea
          id={id}
          className="w-full rounded border border-[hsl(var(--border))] bg-transparent px-2 py-1 text-xs resize-y min-h-[60px]"
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
    case "number":
      return (
        <Input
          id={id}
          type="number"
          className="h-7 text-xs"
          value={String(value ?? "")}
          // spec/4-nodes/6-presentation/0-common.md §Rationale — empty input
          // 은 빈 문자열로 보존. `Number("") === 0` 자동 강제는 사용자가
          // 비우는 의도를 잃게 만든다 (회귀 가드).
          onChange={(e) => {
            const v = e.target.value;
            onChange(v === "" ? "" : Number(v));
          }}
          required={field.required}
        />
      );
    case "email":
      return (
        <Input
          id={id}
          type="email"
          className="h-7 text-xs"
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
    case "date":
      return (
        <Input
          id={id}
          type="date"
          className="h-7 text-xs"
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
    case "select":
      return (
        <select
          id={id}
          className="w-full rounded border border-[hsl(var(--border))] bg-transparent px-2 py-1 text-xs h-7"
          value={normalizeOptionValue(value)}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        >
          <option value="">Select...</option>
          {/* Compound key (`value-idx`) — LLM-emitted `render_form` payloads
              occasionally produce options with duplicate / empty values
              (e.g. ai_form_render submitted by the model from a partial
              schema). Falling back to the array index keeps React keys
              unique while preserving the user-visible value/label.

              Note: spec §10.5 step 4 (backfillFormOptionValues) ensures
              backend emits unique non-empty values. The compound key here
              is defense-in-depth for stale payloads or thread replay. */}
          {field.options?.map((opt, optIdx) => (
            <option
              key={`${normalizeOptionValue(opt.value)}-${optIdx}`}
              value={normalizeOptionValue(opt.value)}
            >
              {opt.label}
            </option>
          ))}
        </select>
      );
    case "radio":
      return (
        <div className="flex flex-wrap gap-3" id={id}>
          {field.options?.map((opt, optIdx) => (
            <label
              key={`${normalizeOptionValue(opt.value)}-${optIdx}`}
              className="flex items-center gap-1 text-xs"
            >
              <input
                type="radio"
                name={field.name}
                value={normalizeOptionValue(opt.value)}
                // spec §10.5 step 4 SSOT 4-layer alignment — backend may emit
                // option.value as number / boolean / object. normalizeOptionValue
                // coerces both sides for the equality check so user selection
                // persists across type drift.
                checked={normalizeOptionValue(value) === normalizeOptionValue(opt.value)}
                onChange={() => onChange(opt.value)}
                required={field.required}
              />
              {opt.label}
            </label>
          ))}
        </div>
      );
    case "checkbox":
      return (
        <label className="flex items-center gap-1.5 text-xs">
          <input
            id={id}
            type="checkbox"
            checked={Boolean(value)}
            onChange={(e) => onChange(e.target.checked)}
          />
          {field.label}
        </label>
      );
    // case "file" 은 renderFileField 로 분리 (W6 — file 전용 onError/t 시그니처 누수 제거).
    default:
      return (
        <Input
          id={id}
          type="text"
          className="h-7 text-xs"
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          required={field.required}
        />
      );
  }
}

/*
 * 마커 상수·판별기는 `@/lib/utils/masked-markers` 로 옮겼다 (2026-08-20) — 소비처가 셋이
 * 되면서(폼 프리필 · Re-run 모달 · 에디터 히스토리 로드) 모달·툴바가 이 폼 컴포넌트를
 * import 해야 하는 의존 방향이 생겼기 때문이다. 이 파일은 소비자일 뿐이다.
 */

function initialValueFor(
  field: FormField,
  initialValues: Record<string, unknown> | undefined,
): unknown {
  // 파일 입력은 고른 파일을 다시 넣을 수 없다. 화면에 없는 파일이 제출 값에만 남지 않게 늘 비운다.
  if (initialValues && field.name in initialValues && field.type !== "file") {
    return initialValues[field.name];
  }
  // 마스킹된 기본값은 **프리필하지 않는다** — {@link isMaskedMarker} 참조.
  // 타입별 빈 초기값으로 떨어뜨려 사용자가 직접 입력하게 한다.
  if (field.defaultValue !== undefined && !isMaskedMarker(field.defaultValue)) {
    return field.defaultValue;
  }
  if (field.type === "checkbox") return false;
  if (field.type === "file") return [];
  return "";
}

export function DynamicFormUI({
  formConfig,
  onSubmit,
  initialValues,
  initialErrors,
  isReadOnly = false,
}: {
  formConfig: Record<string, unknown>;
  onSubmit: (data: Record<string, unknown>) => void;
  /**
   * 처음 그릴 때 필드 기본값 대신 채울 값(필드 이름 → 값). 제출이 실패해 다시 띄운 폼(`render_form` · 그래프
   * Form 노드)이 앞서 제출한 값을 받는다. 파일 필드는 채우지 않는다. 마운트 때만 읽으므로 값을 바꿔 다시
   * 채우려면 호출자가 `key` 를 바꿔 새로 그려야 한다.
   */
  initialValues?: Record<string, unknown>;
  /**
   * 처음 그릴 때 필드 아래에 보일 문구(필드 이름 → 문구). 서버가 거절한 그래프 Form 제출의 필드별 문구다.
   * 필드를 고치면 그 필드의 문구를 지운다. `initialValues` 처럼 마운트 때만 읽는다.
   */
  initialErrors?: Record<string, string>;
  /** 뷰어 화면이면 내용만 보이고 모든 필드와 제출 버튼을 끈다(REQ-WSPACE-075). */
  isReadOnly?: boolean;
}) {
  const t = useT();
  const fields = (formConfig.fields ?? []) as FormField[];
  const title = formConfig.title as string | undefined;
  const description = formConfig.description as string | undefined;
  const submitLabel = (formConfig.submitLabel as string) ?? "Submit";

  // 사용자 보고 (2026-05-23): "select 선택 후 초기값으로 돌아감".
  // useState initializer 는 첫 마운트에만 실행 — 부모 conditional flicker 로
  // 컴포넌트가 remount 되면 입력 손실. 부모는 본 컴포넌트를 안정된 key 로
  // 감싸 의도된 시점에만 mount/unmount 가 일어나게 한다 (result-detail.tsx 가 노드 ID 와
  // `promptRender.epoch` 로 key 를 만든다).
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const initial: Record<string, unknown> = {};
    for (const f of fields) {
      initial[f.name] = initialValueFor(f, initialValues);
    }
    return initial;
  });
  // 필드 아래에 보이는 문구(필드 이름 → 문구). 서버가 거절한 제출의 문구로 시작하고, file 필드는 고른 파일이
  // 클라이언트 검증에 걸리면 채운다(spec §1.5).
  const [errors, setErrors] = useState<Record<string, string>>(
    initialErrors ?? {},
  );

  const handleChange = (name: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    handleError(name, null);
  };

  const handleError = (name: string, msg: string | null) => {
    setErrors((prev) => {
      if (msg === null) {
        if (!(name in prev)) return prev;
        const next = { ...prev };
        delete next[name];
        return next;
      }
      return { ...prev, [name]: msg };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnly) return;
    onSubmit(values);
  };

  return (
    <form onSubmit={handleSubmit}>
      <fieldset disabled={isReadOnly} className="min-w-0 space-y-3">
        {title && <p className="text-sm font-medium">{title}</p>}
        {description && (
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {description}
          </p>
        )}
        {fields.map((field, idx) => {
          const id = fieldInputId(field, idx);
          // Compound key — LLM-emitted form payloads (ai_form_render) may
          // produce duplicate / undefined `field.name`. Index fallback keeps
          // React keys unique without changing the semantic field name.
          return (
            <div key={`${field.name ?? ""}-${idx}`} className="space-y-1">
              {/* checkbox 는 input 옆에 label 이 inline 으로 들어가므로 외부
                  Label 은 건너뛴다 (이중 label 회피). */}
              {field.type !== "checkbox" && (
                <Label htmlFor={id} className="text-xs">
                  {field.label}
                  {field.required && (
                    <span className="text-red-500 ml-0.5">*</span>
                  )}
                </Label>
              )}
              {field.type === "file"
                ? renderFileField(
                    field,
                    idx,
                    (v) => handleChange(field.name, v),
                    (msg) => handleError(field.name, msg),
                    t,
                  )
                : renderField(field, idx, values[field.name], (v) =>
                    handleChange(field.name, v),
                  )}
              {/* 기본값이 마스킹돼 프리필을 건너뛴 필드 — 왜 비어 있는지 알려준다.
                  이 안내가 없으면 사용자는 "기본값이 사라졌다" 로 읽는다. */}
              {isMaskedMarker(field.defaultValue) && (
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  {t("editor.runResults.formMaskedDefaultHint")}
                </p>
              )}
              {errors[field.name] && (
                <p className="text-xs text-red-500">{errors[field.name]}</p>
              )}
            </div>
          );
        })}
        <Button type="submit" size="sm" className="mt-2">
          {submitLabel}
        </Button>
      </fieldset>
    </form>
  );
}
