import { describe, expect, it } from "vitest";
import { idCheckChar, isValidIdCard } from "@/lib/id-card";
import { assertLoopbackUrl } from "@/lib/model-client";
import { validateModelPayload } from "@/lib/patch";
import { fillDocx, readDocxText } from "@/lib/docx";
import { parseContent } from "@/lib/parse";
import { composePack, emptyOverride, openWorkspace } from "@/lib/pipeline";
import { presetFields } from "@/lib/catalog";
import {
  SAMPLE_DOCX_NAME,
  SAMPLE_INFO,
  SAMPLE_INFO_NAME,
  SAMPLE_TEMPLATE,
  SAMPLE_TEMPLATE_NAME,
  buildSampleDocx,
} from "@/lib/sample";
import type { PackOverride } from "@/lib/types";

const base = {
  templates: [],
  overrides: {},
  hints: [],
  manual: [],
  choices: [],
};

describe("资料识别", () => {
  it("读出标签行，并把预设里没有的标签收成新字段", () => {
    const workspace = openWorkspace({
      ...base,
      documents: [{ name: SAMPLE_INFO_NAME, text: SAMPLE_INFO }],
      templates: [{ name: SAMPLE_TEMPLATE_NAME, kind: "text", text: SAMPLE_TEMPLATE }],
    });
    const profile = workspace.profiles[0];
    expect(profile.label).toBe("示例甲");
    expect(profile.fields["手机"].value).toBe("13800138000");
    expect(profile.fields["血型"].value).toBe("A");
    expect(profile.fields["血型"].source).toBe("label");
    const output = workspace.outputs[0];
    expect(output.text).toContain("联系电话：13800138000");
    expect(output.text).toContain("职务：校对");
    expect(output.text).toContain("血型：A");
    expect(output.missing).toEqual([]);
  });

  it("从自由文本里用规则提取手机、邮箱和身份证", () => {
    const card = `11010119900307851${idCheckChar("11010119900307851")}`;
    expect(isValidIdCard(card)).toBe(true);
    const text = `请联系示例甲。手机号码是13800138000，邮箱 example@example.com，证件 ${card}。`;
    const workspace = openWorkspace({
      ...base,
      documents: [{ name: "自述.txt", text }],
    });
    expect(workspace.situations[0].shape).toBe("prose");
    expect(workspace.profiles[0].fields["手机"].value).toBe("13800138000");
    expect(workspace.profiles[0].fields["邮箱"].value).toBe("example@example.com");
    expect(workspace.profiles[0].fields["身份证"].value).toBe(card);
    expect(workspace.profiles[0].unresolved[0].text).toContain("示例甲");
  });

  it("JSON、CSV 和 Markdown 表格都能分成多套或一套资料", () => {
    const json = parseContent("a.json", JSON.stringify([{ 姓名: "示例甲" }, { 姓名: "示例乙" }]));
    expect(json.shape).toBe("json");
    expect(json.records).toHaveLength(2);

    const csv = openWorkspace({
      ...base,
      documents: [
        { name: "地址.txt", text: "地址：示例市示例路 1 号" },
        { name: "名单.csv", text: "姓名,手机\n示例甲,13800138000\n示例乙,\"13900139000\"\n" },
      ],
    });
    expect(csv.profiles.map((profile) => profile.label)).toEqual(["示例甲", "示例乙"]);
    expect(csv.profiles[0].fields["地址"]).toBeUndefined();
    expect(csv.notices.some((notice) => notice.message.includes("按行分开"))).toBe(true);

    const table = parseContent("表.md", "| 姓名 | 示例甲 |\n| 手机 | 13800138000 |\n");
    expect(table.shape).toBe("markdown-table");
    expect(table.records[0].entries.map((entry) => entry.label)).toEqual(["姓名", "手机"]);
  });

  it("同一字段有两个不同的值时先停下来等选择", () => {
    const opened = openWorkspace({
      ...base,
      documents: [{ name: "重复.txt", text: "手机：13800138000\n电话：13900139000\n" }],
      templates: [{ name: "卡.txt", kind: "text", text: "电话 {{手机}}" }],
    });
    expect(opened.profiles[0].fields["手机"]).toBeUndefined();
    expect(opened.profiles[0].conflicts[0].hits).toHaveLength(2);
    expect(opened.outputs[0].missing).toEqual(["手机"]);

    const chosen = openWorkspace({
      ...base,
      documents: [{ name: "重复.txt", text: "手机：13800138000\n电话：13900139000\n" }],
      templates: [{ name: "卡.txt", kind: "text", text: "电话 {{手机}}" }],
      choices: [{ key: "手机", value: "13900139000" }],
    });
    expect(chosen.profiles[0].fields["手机"].value).toBe("13900139000");
    expect(chosen.outputs[0].text).toBe("电话 13900139000");
  });

  it("两份单文件会合并，用户改过的对应关系优先", () => {
    const override: PackOverride = {
      ...emptyOverride(),
      labelMap: { 血型: "" },
      slotBindings: [{ slot: "手机", field: "" }],
    };
    const workspace = openWorkspace({
      ...base,
      documents: [
        { name: "上半.txt", text: "姓名：示例甲\n手机：13800138000\n" },
        { name: "下半.txt", text: "邮箱：example@example.com\n血型：A\n" },
      ],
      templates: [{ name: "卡.txt", kind: "text", text: "{{姓名}} {{手机}} {{邮箱}} {{血型}}" }],
      overrides: { "kv:姓名+手机": override, "kv:血型+邮箱": override },
    });
    expect(workspace.profiles).toHaveLength(1);
    expect(workspace.profiles[0].fields["邮箱"].value).toBe("example@example.com");
    expect(workspace.profiles[0].fields["血型"]).toBeUndefined();
    expect(workspace.outputs[0].text).toContain("示例甲");
    expect(workspace.outputs[0].text).toContain("{{手机}}");
    expect(workspace.outputs[0].missing).toContain("手机");
  });
});

describe("接口补丁", () => {
  it("只接受原文里唯一出现的片段，并丢掉编造的引用", () => {
    const source = "我叫示例甲，在示例学堂校对。";
    const { patch, rejected } = validateModelPayload(
      {
        addFields: [{ key: "姓名", labels: ["姓名"] }, { key: "坏 字段", labels: ["坏"] }],
        labelMap: { 称呼: "姓名", 不存在: "没有这个字段" },
        spanHints: [
          { field: "姓名", quote: "示例甲" },
          { field: "姓名", quote: "张三" },
        ],
        values: { 姓名: "不该出现" },
      },
      source,
      presetFields(),
      "prose:none",
    );
    expect(patch.spanHints).toEqual([{ field: "姓名", quote: "示例甲" }]);
    expect(patch.labelMap["称呼"]).toBe("姓名");
    expect(rejected).toBeGreaterThan(0);
    expect(JSON.stringify(patch)).not.toContain("不该出现");
  });

  it("可以按情况跳过一个占位符", () => {
    const pack = composePack("kv", ["姓名", "手机"], "kv:姓名+手机", ["姓名", "手机"], {
      ...emptyOverride(),
      slotBindings: [{ slot: "手机", field: "" }],
    });
    expect(pack.slotBindings.map((binding) => binding.slot)).toEqual(["姓名"]);
  });
});

describe("本机边界", () => {
  it("拒绝把原文发往非本机地址", () => {
    expect(assertLoopbackUrl("http://127.0.0.1:3848/tune").hostname).toBe("127.0.0.1");
    expect(() => assertLoopbackUrl("https://example.com/tune")).toThrow(/本机/);
    expect(() => assertLoopbackUrl("javascript:alert(1)")).toThrow();
  });
});

describe("Word", () => {
  it("拼回被拆开的占位符再写入", async () => {
    const bytes = await buildSampleDocx();
    const plain = await readDocxText(bytes);
    expect(plain).toContain("{{姓名}}");
    const filled = await fillDocx(bytes, { 姓名: "示例甲&乙", 手机: "13800138000" });
    expect(filled.text).toContain("姓名：示例甲&乙");
    expect(filled.text).not.toContain("{{");
    const xml = new TextDecoder().decode(filled.bytes);
    expect(xml).toContain("示例甲&amp;乙");
    expect(filled.filled).toEqual(expect.arrayContaining(["姓名", "手机"]));
  });

  it("示例登记卡能随报名表一起生成", async () => {
    const bytes = await buildSampleDocx();
    const text = await readDocxText(bytes);
    const workspace = openWorkspace({
      ...base,
      documents: [{ name: SAMPLE_INFO_NAME, text: SAMPLE_INFO }],
      templates: [
        { name: SAMPLE_TEMPLATE_NAME, kind: "text", text: SAMPLE_TEMPLATE },
        { name: SAMPLE_DOCX_NAME, kind: "docx", text, bytes },
      ],
    });
    const card = workspace.outputs.find((output) => output.name.endsWith(".docx"));
    expect(card?.text).toContain("示例甲");
    expect(card?.sourceBytes).toBe(bytes);
  });
});
