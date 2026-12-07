import { isFieldKey, isSafeMapKey } from "@/lib/catalog";
import type { PackOverride } from "@/lib/types";

const STORAGE_KEY = "rulan.interface-overrides.v1";

export function loadOverrides(): Record<string, PackOverride> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return sanitizeOverrides(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

export function saveOverrides(overrides: Record<string, PackOverride>): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeOverrides(overrides)));
}

export function clearOverrides(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(STORAGE_KEY);
}

function sanitizeOverrides(value: unknown): Record<string, PackOverride> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, PackOverride> = {};
  for (const [id, override] of Object.entries(value as Record<string, unknown>)) {
    if (!id || id.length > 200 || !isSafeMapKey(id)) continue;
    const clean = sanitizeOverride(override);
    if (clean) result[id] = clean;
  }
  return result;
}

function sanitizeOverride(value: unknown): PackOverride | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const addFields = Array.isArray(record.addFields)
    ? record.addFields.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const field = item as Record<string, unknown>;
        if (typeof field.key !== "string" || !isFieldKey(field.key)) return [];
        const labels = Array.isArray(field.labels)
          ? field.labels.filter((label): label is string => typeof label === "string" && label.length <= 32).slice(0, 12)
          : [field.key];
        return [{ key: field.key, labels }];
      })
    : [];
  const labelMap: Record<string, string> = {};
  if (record.labelMap && typeof record.labelMap === "object" && !Array.isArray(record.labelMap)) {
    for (const [label, field] of Object.entries(record.labelMap as Record<string, unknown>)) {
      if (!isSafeMapKey(label) || label.length > 32) continue;
      if (typeof field !== "string" || field.length > 32) continue;
      labelMap[label] = field;
    }
  }
  const slotBindings = Array.isArray(record.slotBindings)
    ? record.slotBindings.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const binding = item as Record<string, unknown>;
        if (typeof binding.slot !== "string" || binding.slot.length > 64) return [];
        if (typeof binding.field !== "string" || binding.field.length > 32) return [];
        return [{ slot: binding.slot, field: binding.field }];
      })
    : [];
  return { addFields, labelMap, slotBindings };
}
