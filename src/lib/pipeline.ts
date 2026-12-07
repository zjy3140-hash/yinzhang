import { presetFields, resolveLabel, situationTitle } from "@/lib/catalog";
import { collectPlaceholders, fillText, safeFilePart } from "@/lib/fill";
import { applyChoices, extractProfiles } from "@/lib/extract";
import { extraFields, mergeFieldDefs, tuneBuiltin } from "@/lib/patch";
import { summarizeDocument } from "@/lib/parse";
import type {
  FieldChoice,
  FileNotice,
  ManualHit,
  PackOverride,
  RenderedFile,
  SituationPack,
  SituationView,
  SpanHint,
  TemplateDocument,
  TextDocument,
  Workspace,
} from "@/lib/types";

export function emptyOverride(): PackOverride {
  return { addFields: [], labelMap: {}, slotBindings: [] };
}

export function composePack(
  shape: SituationView["shape"],
  labels: string[],
  situationId: string,
  placeholders: string[],
  override?: PackOverride,
): SituationPack {
  const builtin = tuneBuiltin(labels, placeholders, situationId);
  const fields = mergeFieldDefs(presetFields(), builtin.addFields, override?.addFields ?? []);
  const labelMap = { ...builtin.labelMap, ...(override?.labelMap ?? {}) };
  for (const key of Object.keys(labelMap)) {
    const field = labelMap[key];
    if (field && !fields.some((item) => item.key === field)) delete labelMap[key];
  }
  const skipped = new Set(
    (override?.slotBindings ?? []).filter((binding) => !binding.field).map((binding) => binding.slot),
  );
  const slotMap = new Map<string, string>();
  for (const binding of builtin.slotBindings) {
    if (!skipped.has(binding.slot)) slotMap.set(binding.slot, binding.field);
  }
  for (const binding of override?.slotBindings ?? []) {
    if (!binding.field) slotMap.delete(binding.slot);
    else if (fields.some((field) => field.key === binding.field)) slotMap.set(binding.slot, binding.field);
  }
  for (const slot of placeholders) {
    if (skipped.has(slot) || slotMap.has(slot)) continue;
    const field = resolveLabel(slot, labelMap, fields);
    if (field) slotMap.set(slot, field);
  }
  return {
    id: situationId,
    title: situationTitle(shape, labels),
    shape,
    fields,
    labelMap,
    slotBindings: [...slotMap].map(([slot, field]) => ({ slot, field })),
    skippedSlots: [...skipped],
  };
}

export function openWorkspace(input: {
  documents: TextDocument[];
  templates: TemplateDocument[];
  overrides: Record<string, PackOverride>;
  hints: SpanHint[];
  manual: ManualHit[];
  choices: FieldChoice[];
}): Workspace {
  const placeholders = unique(
    input.templates.flatMap((template) => collectPlaceholders(template.text)),
  );
  const notices: FileNotice[] = [];
  const situations = new Map<string, SituationView>();
  const groups: { sourceName: string; profiles: Workspace["profiles"] }[] = [];

  for (const document of input.documents) {
    if (document.text.includes("\u0000")) {
      notices.push({
        name: document.name,
        level: "error",
        message: "这不是文本。Word 会先取出文字；其他文件请换成 txt、csv、json 或 markdown。",
      });
      continue;
    }
    const { parsed, structure } = summarizeDocument(document.name, document.text);
    if (parsed.notice) {
      notices.push({
        name: document.name,
        level: parsed.shape === "unknown" ? "error" : "info",
        message: parsed.notice,
      });
    }
    if (collectPlaceholders(document.text).length) {
      notices.push({
        name: document.name,
        level: "info",
        message: "这份资料里有 {{ }}。如果它是要填写的模板，请放到模板区。",
      });
    }
    if (parsed.shape === "unknown") continue;
    const pack = composePack(
      structure.shape,
      structure.labelsFound,
      structure.situationId,
      placeholders,
      input.overrides[structure.situationId],
    );
    situations.set(structure.situationId, {
      id: structure.situationId,
      title: pack.title,
      shape: structure.shape,
      labels: structure.labelsFound,
      pack,
    });
    if (!parsed.records.length) continue;
    const profiles = extractProfiles({
      fileName: document.name,
      situationId: structure.situationId,
      records: parsed.records,
      fields: pack.fields,
      labelMap: pack.labelMap,
      hints: input.hints,
      manual: input.manual,
    }).map((profile) => applyChoices(profile, input.choices));
    groups.push({ sourceName: document.name, profiles });
  }

  const assembled = assembleProfiles(groups);
  notices.push(...assembled.notices);
  const packs = [...situations.values()].map((situation) => situation.pack);
  const outputs = renderTemplates(input.templates, assembled.profiles, packs);
  return { situations: [...situations.values()], profiles: assembled.profiles, outputs, notices };
}

export function valuesFor(
  profile: Workspace["profiles"][number],
  packs: SituationPack[],
  placeholders: string[],
): Record<string, string> {
  const own = packs.find((pack) => pack.id === profile.situationId);
  const ordered = own ? [own, ...packs.filter((pack) => pack !== own)] : packs;
  const values: Record<string, string> = {};
  for (const slot of placeholders) {
    if (own?.skippedSlots.includes(slot)) continue;
    let field = "";
    for (const pack of ordered) {
      if (pack.skippedSlots.includes(slot)) continue;
      const binding = pack.slotBindings.find((item) => item.slot === slot && item.field);
      if (binding) {
        field = binding.field;
        break;
      }
    }
    if (!field) {
      for (const pack of ordered) {
        if (pack.skippedSlots.includes(slot)) continue;
        const resolved = resolveLabel(slot, pack.labelMap, pack.fields);
        if (resolved) {
          field = resolved;
          break;
        }
      }
    }
    if (!field || profile.conflicts.some((conflict) => conflict.key === field)) continue;
    const hit = profile.fields[field];
    if (hit?.value) values[slot] = hit.value;
  }
  return values;
}

export function renderTemplates(
  templates: TemplateDocument[],
  profiles: Workspace["profiles"],
  packs: SituationPack[],
): RenderedFile[] {
  const outputs: RenderedFile[] = [];
  const used = new Set<string>();
  profiles.forEach((profile, profileIndex) => {
    for (const template of templates) {
      const placeholders = collectPlaceholders(template.text);
      const values = valuesFor(profile, packs, placeholders);
      const filled = fillText(template.text, values);
      const name = uniqueName(outputName(template.name, profile, profileIndex), used);
      outputs.push({
        id: `${name}:${profile.id}`,
        name,
        kind: template.kind,
        text: filled.text,
        filled: filled.filled,
        missing: filled.missing,
        values,
        sourceBytes: template.bytes,
      });
    }
  });
  return outputs;
}

export function assembleProfiles(
  groups: { sourceName: string; profiles: Workspace["profiles"] }[],
): { profiles: Workspace["profiles"]; notices: FileNotice[] } {
  const multi = groups.filter((group) => group.profiles.length > 1);
  const single = groups.filter((group) => group.profiles.length === 1);
  if (!multi.length) {
    if (!single.length) return { profiles: [], notices: [] };
    if (single.length === 1) return { profiles: single[0].profiles, notices: [] };
    return { profiles: [mergeProfiles(single.flatMap((group) => group.profiles))], notices: [] };
  }
  const notices: FileNotice[] = [];
  if (single.length) {
    notices.push({
      name: single.map((group) => group.sourceName).join("、"),
      level: "info",
      message: "表格有多行，所以按行分开填写，没有把其他文件里的字段并进去。",
    });
  }
  return { profiles: multi.flatMap((group) => group.profiles), notices };
}

export function mergeProfiles(list: Workspace["profiles"]): Workspace["profiles"][number] {
  const [first, ...rest] = list;
  const merged: Workspace["profiles"][number] = {
    ...first,
    id: `merged:${list.map((profile) => profile.fileName).join("+")}`,
    fields: { ...first.fields },
    conflicts: first.conflicts.map((conflict) => ({ ...conflict, hits: [...conflict.hits] })),
    unresolved: [...first.unresolved],
  };
  for (const profile of rest) {
    merged.unresolved.push(...profile.unresolved);
    for (const conflict of profile.conflicts) {
      const existing = merged.conflicts.find((item) => item.key === conflict.key);
      if (existing) {
        for (const hit of conflict.hits) {
          if (!existing.hits.some((item) => item.value === hit.value && item.fileName === hit.fileName)) {
            existing.hits.push(hit);
          }
        }
        delete merged.fields[conflict.key];
      } else {
        merged.conflicts.push({ key: conflict.key, hits: [...conflict.hits] });
        delete merged.fields[conflict.key];
      }
    }
    for (const [key, hit] of Object.entries(profile.fields)) {
      if (merged.conflicts.some((conflict) => conflict.key === key)) {
        const conflict = merged.conflicts.find((item) => item.key === key);
        if (conflict && !conflict.hits.some((item) => item.value === hit.value)) conflict.hits.push(hit);
        continue;
      }
      const current = merged.fields[key];
      if (!current) {
        merged.fields[key] = hit;
        continue;
      }
      if (current.value === hit.value) continue;
      delete merged.fields[key];
      merged.conflicts.push({ key, hits: [current, hit] });
    }
  }
  const name = merged.fields["姓名"]?.value;
  return { ...merged, label: name || first.label };
}

export function interfaceLines(packs: SituationPack[], texts?: Record<string, string>): string {
  return packs
    .map((pack) => {
      const record: Record<string, unknown> = {
        situationId: pack.id,
        shape: pack.shape,
        addFields: extraFields(pack.fields),
        labelMap: pack.labelMap,
        slotBindings: pack.slotBindings,
      };
      if (texts) record.text = texts[pack.id] ?? "";
      return JSON.stringify(record);
    })
    .join("\n");
}

function outputName(templateName: string, profile: Workspace["profiles"][number], index: number): string {
  const matched = templateName.match(/(\.[A-Za-z0-9]+)$/);
  const extension = matched?.[1] ?? ".txt";
  const base = templateName.slice(0, templateName.length - (matched?.[1].length ?? 0)) || "已填写";
  const who = safeFilePart(profile.label) || `资料${index + 1}`;
  return `${base}-${who}${extension}`;
}

function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const matched = name.match(/(\.[A-Za-z0-9]+)$/);
  const extension = matched?.[1] ?? "";
  const base = name.slice(0, name.length - extension.length);
  let next = 2;
  while (used.has(`${base}-${next}${extension}`)) next += 1;
  const result = `${base}-${next}${extension}`;
  used.add(result);
  return result;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
