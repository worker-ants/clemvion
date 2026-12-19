import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { YAML_FILES_MAX } from "../read-yaml-files";
import { YamlFilePicker } from "../yaml-file-picker";

/** 고른 파일 목록을 대화상자 대신 쥐고 있는 래퍼. */
function PickerHost() {
  const [files, setFiles] = useState<File[]>([]);
  return <YamlFilePicker files={files} onChange={setFiles} />;
}

const yaml = (name: string) => new File(["procedures: []\n"], name);

const yamls = (count: number) =>
  Array.from({ length: count }, (_, index) => yaml(`f${index}.yaml`));

function chooseFiles(...files: File[]) {
  fireEvent.change(screen.getByTestId("yaml-file-input"), { target: { files } });
}

const alertTexts = () => screen.queryAllByRole("alert").map((alert) => alert.textContent);

const OVER_LIMIT = `You can choose up to ${YAML_FILES_MAX} files. Files over the limit were left out: `;

describe("YamlFilePicker", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "en" });
    render(<PickerHost />);
  });
  afterEach(cleanup);

  it("상한만큼 고르면 모두 받고 경고하지 않아요", () => {
    chooseFiles(...yamls(YAML_FILES_MAX));

    expect(screen.getAllByRole("listitem")).toHaveLength(YAML_FILES_MAX);
    expect(alertTexts()).toEqual([]);
  });

  it("상한을 하나 넘기면 넘는 파일을 빼고 이름을 알려요", () => {
    chooseFiles(...yamls(YAML_FILES_MAX), yaml("over.yaml"));

    expect(screen.getAllByRole("listitem")).toHaveLength(YAML_FILES_MAX);
    expect(screen.queryByRole("button", { name: "Remove over.yaml" })).not.toBeInTheDocument();
    expect(alertTexts()).toEqual([`${OVER_LIMIT}over.yaml`]);
  });

  it("YAML 이 아닌 파일과 넘는 파일을 함께 고르면 따로 알려요", () => {
    chooseFiles(new File(["x"], "notes.txt"), ...yamls(YAML_FILES_MAX), yaml("over.yaml"));

    expect(alertTexts()).toEqual([
      "Only YAML files (.yaml, .yml) are allowed: notes.txt",
      `${OVER_LIMIT}over.yaml`,
    ]);
  });

  it("파일을 빼도 넘는 파일 안내는 남고 그 파일을 다시 고르면 사라져요", () => {
    chooseFiles(...yamls(YAML_FILES_MAX), yaml("over.yaml"));

    // 자리를 비운 뒤에도 어느 파일을 다시 골라야 하는지 보여야 한다.
    fireEvent.click(screen.getByRole("button", { name: "Remove f0.yaml" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(YAML_FILES_MAX - 1);
    expect(alertTexts()).toEqual([`${OVER_LIMIT}over.yaml`]);

    chooseFiles(yaml("over.yaml"));
    expect(screen.getByRole("button", { name: "Remove over.yaml" })).toBeInTheDocument();
    expect(alertTexts()).toEqual([]);
  });
});
