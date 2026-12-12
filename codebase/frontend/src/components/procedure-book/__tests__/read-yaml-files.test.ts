import { describe, expect, it } from "vitest";
import { YamlFileReadError, isYamlFileName, readYamlFiles } from "../read-yaml-files";

describe("isYamlFileName", () => {
  it.each([
    ["book.yaml", true],
    ["book.yml", true],
    ["BOOK.YAML", true],
    ["Book.Yml", true],
    ["book.yaml.txt", false],
    ["book.json", false],
    ["yaml", false],
    ["book.yamll", false],
    ["", false],
  ])("%s -> %s", (name, expected) => {
    expect(isYamlFileName(name)).toBe(expected);
  });
});

describe("readYamlFiles", () => {
  it("파일마다 이름과 텍스트를 읽는다", async () => {
    const files = [
      new File(["a: 1"], "a.yaml"),
      new File(["b: 2"], "b.yml"),
    ];
    await expect(readYamlFiles(files)).resolves.toEqual([
      { name: "a.yaml", content: "a: 1" },
      { name: "b.yml", content: "b: 2" },
    ]);
  });

  it("빈 목록은 빈 배열", async () => {
    await expect(readYamlFiles([])).resolves.toEqual([]);
  });

  it("file.text() 가 실패하면 파일 이름이 든 YamlFileReadError", async () => {
    const broken = new File(["x"], "broken.yaml");
    Object.defineProperty(broken, "text", { value: () => Promise.reject(new Error("io")) });
    const error = await readYamlFiles([new File(["ok"], "ok.yaml"), broken]).catch((e) => e);
    expect(error).toBeInstanceOf(YamlFileReadError);
    expect((error as YamlFileReadError).fileName).toBe("broken.yaml");
    expect((error as YamlFileReadError).name).toBe("YamlFileReadError");
  });
});
