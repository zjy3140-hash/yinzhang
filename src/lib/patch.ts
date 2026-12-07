import { isFieldKey, isPresetKey, isSafeMapKey, presetFields, resolveLabel } from "@/lib/catalog";
import type { FieldDef, InterfacePatch, SlotBinding, SpanHint } from "@/lib/types";

export function mergeFieldDefs(...groups: FieldDef[][]): FieldDef[] {
  const merged: FieldDef[] = [];
  for (const group of groups) {
    for (const field of group) {
      if (!isFieldKey(field.key)) continue;
      const existing = merged.find((item) => item.key === field.key);
      if (!existing) {
        merged.push({ key: field.key, labels: uniqueLabels(field.labels) });
        continue;
      }
      existing.labels = uniqueLabels([...existing.labels, ...field.labels]);
    }
  }
  return merged;
}

export function tuneBuiltin(
  labels: string[],
  placeholders: string[],
  situationId: string,
): InterfacePatch {
  const catalog = presetFields();
  const addFields: FieldDef[] = [];
  const labelMap: Record<string, string> = {};
  for (const label of labels) {
    const known = resolveLabel(label, labelMap, mergeFieldDefs(catalog, addFields));
    if (known) {
      labelMap[label] = known;
      continue;
    }
    const key = label.trim().slice(0, 32);
    if (!isFieldKey(key)) continue;
    addFields.push({ key, labels: [key] });
    labelMap[label] = key;
  }
  const fields = mergeFieldDefs(catalog, addFields);
  const slotBindings: SlotBinding[] = [];
  for (const slot of placeholders) {
    const field = resolveLabel(slot, labelMap, fields);
    if (field) slotBindings.push({ slot, field });
  }
  return { situationId, tuner: "builtin", addFields, labelMap, slotBindings, spanHints: [] };
}

export function extraFields(fields: FieldDef[]): FieldDef[] {
  return fields.filter((field) => !isPresetKey(field.key));
}

export function validateModelPayload(
  raw: unknown,
  sourceText: string,
  baseFields: FieldDef[],
  situationId: string,
): { patch: InterfacePatch; rejected: number } {
  const record = asRecord(raw);
  let rejected = 0;
  const addFields: FieldDef[] = [];
  if (record.addFields !== undefined) {
    if (!Array.isArray(record.addFields)) rejected += 1;
    else {
      const items = record.addFields.slice(0, 40);
      rejected += Math.max(0, record.addFields.length - items.length);
      for (const item of items) {
        const field = readField(item);
        if (!field) rejected += 1;
        else addFields.push(field);
      }
    }
  }
  const fields = mergeFieldDefs(baseFields, addFields);
  const labelMap: Record<string, string> = {};
  if (record.labelMap !== undefined) {
    if (!record.labelMap || typeof record.labelMap !== "object" || Array.isArray(record.labelMap)) {
      rejected += 1;
    } else {
      for (const [label, field] of Object.entries(record.labelMap as Record<string, unknown>)) {
        if (!isSafeMapKey(label) || label.trim().length === 0 || label.length > 32) {
          rejected += 1;
          continue;
        }
        if (typeof field !== "string" || !fields.some((item) => item.key === field)) {
          rejected += 1;
          continue;
        }
        labelMap[label.trim()] = field;
      }
    }
  }
  const slotBindings: SlotBinding[] = [];
  if (record.slotBindings !== undefined) {
    if (!Array.isArray(record.slotBindings)) rejected += 1;
    else {
      for (const item of record.slotBindings.slice(0, 80)) {
        const binding = readBinding(item, fields);
        if (!binding) rejected += 1;
        else slotBindings.push(binding);
      }
    }
  }
  const spanHints: SpanHint[] = [];
  if (record.spanHints !== undefined) {
    if (!Array.isArray(record.spanHints)) rejected += 1;
    else {
      for (const item of record.spanHints.slice(0, 40)) {
        const hint = readHint(item, sourceText, fields);
        if (!hint) rejected += 1;
        else spanHints.push(hint);
      }
    }
  }
  return {
    patch: { situationId, tuner: "model", addFields, labelMap, slotBindings, spanHints },
    rejected,
  };
}

function asRecord(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      throw new Error("接口补丁无法解析");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("接口补丁无法解析");
  }
  return value as Record<string, unknown>;
}

function readField(value: unknown): FieldDef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.key !== "string" || !isFieldKey(record.key)) return null;
  const labels = Array.isArray(record.labels) ? record.labels : [record.key];
  const clean = labels
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 32)
    .slice(0, 12);
  if (!clean.length) return null;
  return { key: record.key, labels: clean };
}

function readBinding(value: unknown, fields: FieldDef[]): SlotBinding | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.slot !== "string" || typeof record.field !== "string") return null;
  const slot = record.slot.trim();
  if (!slot || slot.length > 64) return null;
  if (!fields.some((field) => field.key === record.field)) return null;
  return { slot, field: record.field };
}

function readHint(value: unknown, sourceText: string, fields: FieldDef[]): SpanHint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.field !== "string" || typeof record.quote !== "string") return null;
  const quote = record.quote;
  if (quote.length < 1 || quote.length > 80) return null;
  if (quote.trim() === sourceText.trim()) return null;
  if (!fields.some((field) => field.key === record.field)) return null;
  if (countSlices(sourceText, quote) !== 1) return null;
  return { field: record.field, quote };
}

function countSlices(source: string, quote: string): number {
  let count = 0;
  let from = 0;
  while (from <= source.length) {
    const found = source.indexOf(quote, from);
    if (found < 0) break;
    count += 1;
    if (count > 1) return count;
    from = found + quote.length;
  }
  return count;
}

function uniqueLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const label of labels) {
    const trimmed = label.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
