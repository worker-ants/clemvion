"use client";

import { useId } from "react";
import { FieldGroup } from "./shared";

/** 고르는 자리 문구. 묶음마다 부르는 이름이 달라 부르는 쪽이 넘긴다. */
export interface WorkspaceOptionTexts {
  placeholder: string;
  loading: string;
  /** 저장된 값이 목록에 없을 때 ID 앞 8자 뒤에 붙인다. */
  missingSuffix: string;
}

/**
 * 워크스페이스에 있는 것 하나를 고르는 선택 칸. 비울 수 있다. SOP 에이전트 노드 설정의 지식 저장소 칸과 워크플로우 칸이 쓴다.
 *
 * 저장된 값이 목록에 없으면 지우지 않고 ID 앞 8자로 보인다. 「찾을 수 없음」은 목록을 읽은 뒤에만 붙인다.
 */
export function WorkspaceOptionSelect({
  label,
  hint,
  value,
  onChange,
  items,
  status,
  texts,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (id: string) => void;
  items: readonly { id: string; name: string }[];
  /** 목록 쿼리의 상태. */
  status: "pending" | "error" | "success";
  texts: WorkspaceOptionTexts;
}) {
  const selectId = useId();
  const listed = items.some((item) => item.id === value);
  const shortId = value.slice(0, 8);
  return (
    <FieldGroup label={label} htmlFor={selectId} hint={hint}>
      <select
        id={selectId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-md border border-[hsl(var(--input))] bg-transparent px-2 text-xs text-[hsl(var(--foreground))]"
      >
        <option value="">
          {status === "pending" ? texts.loading : texts.placeholder}
        </option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
        {value !== "" && !listed && (
          <option value={value}>
            {status === "success" ? `${shortId}${texts.missingSuffix}` : shortId}
          </option>
        )}
      </select>
    </FieldGroup>
  );
}
