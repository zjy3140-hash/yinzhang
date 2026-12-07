import type { FieldDef, Shape } from "@/lib/types";

const PRESET: FieldDef[] = [
  { key: "姓名", labels: ["姓名", "名字", "名称", "name"] },
  {
    key: "手机",
    labels: ["手机", "手机号", "手机号码", "电话", "联系电话", "移动电话", "mobile", "phone", "tel"],
  },
  { key: "邮箱", labels: ["邮箱", "电子邮箱", "邮件", "email", "e-mail"] },
  { key: "地址", labels: ["地址", "住址", "通讯地址", "联系地址", "通信地址", "address"] },
  { key: "身份证", labels: ["身份证", "身份证号", "身份证号码", "证件号", "证件号码"] },
  { key: "单位", labels: ["单位", "公司", "工作单位", "组织", "organization", "company"] },
  { key: "职位", labels: ["职位", "职务", "岗位", "title", "position"] },
  { key: "学校", labels: ["学校", "毕业院校", "院校", "school"] },
  { key: "学历", labels: ["学历", "教育程度", "education"] },
  { key: "微信", labels: ["微信", "微信号", "wechat", "weixin"] },
  { key: "QQ", labels: ["QQ", "qq", "扣扣"] },
  { key: "银行卡", labels: ["银行卡", "银行卡号", "卡号", "银行账号"] },
];

const SHAPE_TITLE: Record<Shape, string> = {
  kv: "标签行",
  json: "JSON",
  csv: "表格",
  "markdown-table": "Markdown 表格",
  prose: "自由文本",
  unknown: "未识别",
};

export function presetFields(): FieldDef[] {
  return PRESET.map((field) => ({ key: field.key, labels: [...field.labels] }));
}

export function isPresetKey(key: string): boolean {
  return PRESET.some((field) => field.key === key);
}

export function normalizeLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "").replace(/[：:]/g, "");
}

export function isFieldKey(value: string): boolean {
  return /^[\p{L}\p{N}_·-]{1,32}$/u.test(value);
}

export function makeSituationId(shape: Shape, labels: string[]): string {
  const signature = [...new Set(labels.map(normalizeLabel).filter(Boolean))]
    .sort()
    .slice(0, 16)
    .join("+");
  return `${shape}:${signature || "none"}`;
}

export function situationTitle(shape: Shape, labels: string[]): string {
  const head = labels.slice(0, 4).join("、");
  return head ? `${SHAPE_TITLE[shape]} · ${head}` : SHAPE_TITLE[shape];
}

export function resolveLabel(
  label: string,
  labelMap: Record<string, string>,
  catalog: FieldDef[],
): string | null {
  const norm = normalizeLabel(label);
  if (!norm) return null;
  let seen = false;
  let mapped = "";
  for (const [key, value] of Object.entries(labelMap)) {
    if (!isSafeMapKey(key)) continue;
    if (normalizeLabel(key) !== norm) continue;
    seen = true;
    mapped = value;
  }
  if (seen) {
    if (!mapped) return null;
    return catalog.some((field) => field.key === mapped) ? mapped : null;
  }
  for (const field of catalog) {
    if (normalizeLabel(field.key) === norm) return field.key;
    if (field.labels.some((item) => normalizeLabel(item) === norm)) return field.key;
  }
  return null;
}

export function isSafeMapKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}
