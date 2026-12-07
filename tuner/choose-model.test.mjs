import { describe, expect, it } from "vitest";
import { chooseModel } from "./choose-model.mjs";

describe("选择本机小模型", () => {
  it("在已安装的模型里挑参数更小的", () => {
    expect(
      chooseModel([
        { name: "qwen2.5:7b", size: 4_000_000_000 },
        { name: "qwen2.5:0.5b", size: 400_000_000 },
        { name: "llama3.2:3b", size: 2_000_000_000 },
      ]),
    ).toBe("qwen2.5:0.5b");
  });

  it("指定了模型名时只用本机已经有的那个", () => {
    expect(chooseModel([{ name: "qwen2.5:0.5b" }], "qwen2.5:7b")).toBeNull();
    expect(chooseModel([{ name: "qwen2.5:0.5b" }], "qwen2.5:0.5b")).toBe("qwen2.5:0.5b");
  });

  it("没有模型时返回空", () => {
    expect(chooseModel([])).toBeNull();
  });
});
