const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function collectPlaceholders(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER)) {
    const slot = match[1].trim();
    if (!slot || seen.has(slot)) continue;
    seen.add(slot);
    found.push(slot);
  }
  return found;
}

export function fillText(
  input: string,
  values: Record<string, string>,
): { text: string; filled: string[]; missing: string[] } {
  const filled = new Set<string>();
  const missing = new Set<string>();
  const text = input.replace(PLACEHOLDER, (whole, raw: string) => {
    const slot = raw.trim();
    const value = values[slot];
    if (value) {
      filled.add(slot);
      return value;
    }
    missing.add(slot);
    return whole;
  });
  return { text, filled: [...filled], missing: [...missing] };
}

export function safeFilePart(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim();
  return cleaned.slice(0, 40);
}
