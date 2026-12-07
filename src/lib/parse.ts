import { makeSituationId } from "@/lib/catalog";
import type { Shape, StructureSummary } from "@/lib/types";

export interface RawEntry {
  label: string;
  value: string;
  start: number;
  end: number;
}

export interface RawLoose {
  text: string;
  start: number;
  end: number;
}

export interface RawRecord {
  entries: RawEntry[];
  loose: RawLoose[];
  text: string;
  start: number;
  end: number;
}

export interface ParsedContent {
  shape: Shape;
  records: RawRecord[];
  labels: string[];
  notice?: string;
}

const KV_LINE = /^[ \t>*-]*([^:：\n]{1,20})[：:][ \t]*(.{1,200})$/;

export function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

export function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, "");
}

export function eachLine(text: string): { line: string; start: number; end: number }[] {
  const lines: { line: string; start: number; end: number }[] = [];
  let start = 0;
  for (const part of text.split("\n")) {
    const line = part.replace(/\r$/, "");
    const end = start + line.length;
    lines.push({ line, start, end });
    start = end + 1;
  }
  return lines;
}

export function matchKv(line: string): { label: string; value: string } | null {
  const matched = line.match(KV_LINE);
  if (!matched) return null;
  const label = cleanLabel(matched[1]);
  const value = matched[2].trim();
  if (!label || !value) return null;
  return { label, value };
}

function cleanLabel(label: string): string | null {
  const trimmed = label.trim().replace(/^[*_]+|[*_]+$/g, "");
  if (!trimmed || trimmed.length > 20) return null;
  if (/[。！？，,]/.test(trimmed)) return null;
  return trimmed;
}

export function parseContent(name: string, text: string): ParsedContent {
  const source = stripBom(text);
  if (!source.trim()) {
    return { shape: "unknown", records: [], labels: [], notice: "文件是空的" };
  }
  if (source.includes("\u0000")) {
    return {
      shape: "unknown",
      records: [],
      labels: [],
      notice: "这不是文本文件。资料请用 txt、csv、json、markdown，或先从 Word 取出文字。",
    };
  }

  const extension = extensionOf(name);
  const json = tryJson(source, extension);
  if (json) return json;

  const table = tryMarkdownTable(source);
  if (table && extension !== "csv" && extension !== "tsv") return table;

  const kvRatio = kvDensity(source);
  if (extension !== "csv" && extension !== "tsv" && kvRatio >= 0.5) {
    return parseKv(source);
  }

  const csv = tryCsv(source, extension);
  if (csv) return csv;
  if (table) return table;
  return parseProse(source);
}

export function summarizeDocument(name: string, text: string): {
  parsed: ParsedContent;
  structure: StructureSummary;
} {
  const parsed = parseContent(name, text);
  const structure: StructureSummary = {
    filename: name,
    extension: extensionOf(name),
    lineCount: stripBom(text).split("\n").length,
    shape: parsed.shape,
    labelsFound: parsed.labels,
    placeholders: [],
    situationId: makeSituationId(parsed.shape, parsed.labels),
  };
  return { parsed, structure };
}

function tryJson(text: string, extension: string): ParsedContent | null {
  const trimmed = text.trim();
  const looksJson = extension === "json" || trimmed.startsWith("{") || trimmed.startsWith("[");
  if (!looksJson) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return jsonToContent(text, value);
  } catch {
    if (extension === "json") {
      return { shape: "unknown", records: [], labels: [], notice: "JSON 没有解析成功" };
    }
    return null;
  }
}

function jsonToContent(text: string, value: unknown): ParsedContent {
  if (Array.isArray(value)) {
    const objects = value.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    );
    if (!objects.length) {
      return { shape: "unknown", records: [], labels: [], notice: "JSON 数组里没有对象" };
    }
    const records = objects.map((item) => {
      const serialized = JSON.stringify(item);
      const start = Math.max(0, text.indexOf(serialized));
      const record = recordFromPairs(text, flatten(item), start);
      return { ...record, text: serialized, start, end: start + serialized.length };
    });
    return finish("json", records);
  }
  if (value && typeof value === "object") {
    const pairs = flatten(value as Record<string, unknown>);
    if (!pairs.length) {
      return { shape: "unknown", records: [], labels: [], notice: "JSON 对象里没有可写入的字段" };
    }
    const record = recordFromPairs(text, pairs, 0);
    return finish("json", [{ ...record, text, start: 0, end: text.length }]);
  }
  return { shape: "unknown", records: [], labels: [], notice: "JSON 需要是对象或对象数组" };
}

function flatten(value: Record<string, unknown>): { label: string; value: string }[] {
  const pairs: { label: string; value: string }[] = [];
  const walk = (node: Record<string, unknown>) => {
    for (const [key, child] of Object.entries(node)) {
      if (child == null) continue;
      if (typeof child === "string" || typeof child === "number" || typeof child === "boolean") {
        const text = String(child).trim();
        if (text) pairs.push({ label: key.trim(), value: text });
      } else if (typeof child === "object" && !Array.isArray(child)) {
        walk(child as Record<string, unknown>);
      }
    }
  };
  walk(value);
  return pairs;
}

function tryCsv(text: string, extension: string): ParsedContent | null {
  const forced = extension === "csv" || extension === "tsv";
  const delimiter = extension === "tsv" ? "\t" : detectDelimiter(text);
  if (!delimiter) return forced ? emptyCsv() : null;
  const rows = parseDelimited(text, delimiter).map((row) => row.map((cell) => cell.trim()));
  if (rows.length < 2 || rows[0].length < 2) return forced ? emptyCsv() : null;
  const headers = rows[0].map((cell, index) => cell || `列${index + 1}`);
  const records: RawRecord[] = [];
  const lines = eachLine(stripBom(text)).filter((line) => line.line.trim());
  rows.slice(1).forEach((row, index) => {
    if (row.every((cell) => !cell)) return;
    const line = lines[index + 1];
    const start = line?.start ?? 0;
    const pairs = headers
      .map((label, cellIndex) => ({ label, value: row[cellIndex] ?? "" }))
      .filter((pair) => pair.label && pair.value);
    records.push(recordFromPairs(text, pairs, start, line?.line ?? row.join(delimiter)));
  });
  if (!records.length) return emptyCsv();
  return finish("csv", records, headers);
}

function emptyCsv(): ParsedContent {
  return { shape: "unknown", records: [], labels: [], notice: "表格至少需要表头和一行数据" };
}

function tryMarkdownTable(text: string): ParsedContent | null {
  const lines = eachLine(text).filter((line) => line.line.trim());
  const marked = lines.map((line) => ({
    ...line,
    separator: isSeparator(line.line),
    cells: splitPipeRow(line.line),
  }));
  const dataRows = marked.filter((line) => line.cells);
  if (dataRows.length < 2) return null;
  const hasSeparator = marked.some((line) => line.separator);
  if (hasSeparator) {
    const header = dataRows[0];
    if (!header.cells) return null;
    const records = dataRows.slice(1).map((row) =>
      recordFromPairs(
        text,
        header.cells!.map((label, index) => ({
          label,
          value: row.cells?.[index] ?? "",
        })).filter((pair) => pair.label && pair.value),
        row.start,
        row.line,
      ),
    );
    return finish("markdown-table", records, header.cells);
  }
  if (dataRows.every((row) => row.cells?.length === 2)) {
    const pairs = dataRows
      .map((row) => ({
        label: row.cells?.[0] ?? "",
        value: row.cells?.[1] ?? "",
        start: row.start,
        line: row.line,
      }))
      .filter((pair) => pair.label && pair.value);
    const entries: RawEntry[] = pairs.map((pair) => locateValue(text, pair.value, pair.start, pair.label));
    return finish("markdown-table", [
      {
        entries,
        loose: [],
        text,
        start: 0,
        end: text.length,
      },
    ]);
  }
  const header = dataRows[0];
  if (!header.cells) return null;
  const records = dataRows.slice(1).map((row) =>
    recordFromPairs(
      text,
      header.cells!.map((label, index) => ({
        label,
        value: row.cells?.[index] ?? "",
      })).filter((pair) => pair.label && pair.value),
      row.start,
      row.line,
    ),
  );
  return finish("markdown-table", records, header.cells);
}

function parseKv(text: string): ParsedContent {
  const entries: RawEntry[] = [];
  const loose: RawLoose[] = [];
  for (const line of eachLine(text)) {
    if (!line.line.trim()) continue;
    const kv = matchKv(line.line);
    if (!kv) {
      loose.push({ text: line.line.trim(), start: line.start, end: line.end });
      continue;
    }
    entries.push(locateValue(text, kv.value, line.start, kv.label));
  }
  return finish("kv", [
    {
      entries,
      loose: loose.slice(0, 30),
      text,
      start: 0,
      end: text.length,
    },
  ]);
}

function parseProse(text: string): ParsedContent {
  const entries: RawEntry[] = [];
  const loose: RawLoose[] = [];
  for (const line of eachLine(text)) {
    if (!line.line.trim()) continue;
    const kv = matchKv(line.line);
    if (kv) entries.push(locateValue(text, kv.value, line.start, kv.label));
    else loose.push({ text: line.line.trim(), start: line.start, end: line.end });
  }
  return finish("prose", [
    {
      entries,
      loose: loose.slice(0, 30),
      text,
      start: 0,
      end: text.length,
    },
  ]);
}

function finish(shape: Shape, records: RawRecord[], labels?: string[]): ParsedContent {
  const found =
    labels ??
    [...new Set(records.flatMap((record) => record.entries.map((entry) => entry.label)))];
  return { shape, records, labels: found.filter(Boolean) };
}

function recordFromPairs(
  source: string,
  pairs: { label: string; value: string }[],
  start: number,
  rowText?: string,
): RawRecord {
  const entries = pairs
    .filter((pair) => pair.label.trim() && pair.value.trim())
    .map((pair) => locateValue(source, pair.value.trim(), start, pair.label.trim()));
  const text = rowText ?? pairs.map((pair) => pair.value).join(" ");
  return {
    entries,
    loose: [],
    text,
    start,
    end: start + text.length,
  };
}

function locateValue(source: string, value: string, from: number, label: string): RawEntry {
  const found = source.indexOf(value, from);
  const start = found >= 0 ? found : from;
  return { label, value, start, end: start + value.length };
}

function kvDensity(text: string): number {
  const lines = eachLine(text).map((line) => line.line).filter((line) => line.trim());
  if (!lines.length) return 0;
  const hits = lines.filter((line) => matchKv(line)).length;
  return hits / lines.length;
}

function detectDelimiter(text: string): "," | "\t" | ";" | null {
  const first = stripBom(text).split(/\r?\n/).find((line) => line.trim()) ?? "";
  const counts: Record<"," | "\t" | ";", number> = { ",": 0, "\t": 0, ";": 0 };
  let quotes = false;
  for (const char of first) {
    if (char === '"') quotes = !quotes;
    else if (!quotes && (char === "," || char === "\t" || char === ";")) counts[char] += 1;
  }
  const best = (Object.entries(counts) as ["," | "\t" | ";", number][]).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : null;
}

export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quotes = false;
  const source = stripBom(text);
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else quotes = false;
      } else cell += char;
    } else if (char === '"') quotes = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((item) => item.trim()));
}

function isSeparator(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
}

function splitPipeRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || isSeparator(trimmed)) return null;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
  if (cells.length < 2 || cells.every((cell) => !cell)) return null;
  return cells;
}
