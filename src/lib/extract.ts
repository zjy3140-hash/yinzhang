import { resolveLabel } from "@/lib/catalog";
import { isValidIdCard } from "@/lib/id-card";
import type { RawRecord } from "@/lib/parse";
import type {
  Conflict,
  FieldDef,
  FieldHit,
  HitSource,
  ManualHit,
  Profile,
  SpanHint,
  UnresolvedLine,
} from "@/lib/types";

interface Bucket {
  fields: Record<string, FieldHit>;
  conflicts: Conflict[];
  unresolved: UnresolvedLine[];
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const ID_CARD =
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;

export function extractProfiles(input: {
  fileName: string;
  situationId: string;
  records: RawRecord[];
  fields: FieldDef[];
  labelMap: Record<string, string>;
  hints: SpanHint[];
  manual: ManualHit[];
}): Profile[] {
  return input.records.map((record, index) => {
    const bucket: Bucket = { fields: {}, conflicts: [], unresolved: [] };
    for (const entry of record.entries) {
      const key = resolveLabel(entry.label, input.labelMap, input.fields);
      if (!key) {
        bucket.unresolved.push({
          fileName: input.fileName,
          text: `${entry.label}：${entry.value}`,
          label: entry.label,
          valueText: entry.value,
          start: entry.start,
          end: entry.end,
        });
        continue;
      }
      consider(bucket, {
        key,
        value: entry.value,
        start: entry.start,
        end: entry.end,
        source: "label",
        fileName: input.fileName,
      });
    }
    applyRules(bucket, record, input.fileName);
    applyQuotes(bucket, record, input.fileName, input.hints, input.fields, "model");
    applyManual(bucket, record, input.fileName, input.manual, input.fields);
    for (const loose of record.loose) {
      if (covered(bucket, loose.text)) continue;
      if (input.manual.some((hit) => hit.fileName === input.fileName && hit.start === loose.start)) {
        continue;
      }
      bucket.unresolved.push({
        fileName: input.fileName,
        text: loose.text,
        valueText: loose.text,
        start: loose.start,
        end: loose.end,
      });
    }
    const name = bucket.fields["姓名"]?.value;
    return {
      id: `${input.fileName}:${index}`,
      label: name || input.fileName,
      fileName: input.fileName,
      fields: bucket.fields,
      conflicts: bucket.conflicts,
      unresolved: bucket.unresolved,
      situationId: input.situationId,
    };
  });
}

export function applyChoices(
  profile: Profile,
  choices: { key: string; value: string }[],
): Profile {
  let next = profile;
  for (const choice of choices) next = pickConflict(next, choice.key, choice.value);
  return withLabel(next);
}

export function pickConflict(profile: Profile, key: string, value: string): Profile {
  const conflict = profile.conflicts.find((item) => item.key === key);
  const hit = conflict?.hits.find((item) => item.value === value);
  if (!conflict || !hit) return profile;
  return withLabel({
    ...profile,
    fields: { ...profile.fields, [key]: { ...hit, source: "user" } },
    conflicts: profile.conflicts.filter((item) => item.key !== key),
  });
}

function applyRules(bucket: Bucket, record: RawRecord, fileName: string) {
  const rules: { key: string; expression: RegExp; accept?: (value: string) => boolean }[] = [
    { key: "邮箱", expression: EMAIL },
    { key: "手机", expression: PHONE },
    { key: "身份证", expression: ID_CARD, accept: isValidIdCard },
  ];
  for (const rule of rules) {
    rule.expression.lastIndex = 0;
    for (const match of record.text.matchAll(rule.expression)) {
      const value = match[0];
      if (rule.accept && !rule.accept(value)) continue;
      const start = record.start + (match.index ?? 0);
      consider(bucket, {
        key: rule.key,
        value,
        start,
        end: start + value.length,
        source: "rule",
        fileName,
      });
    }
  }
}

function applyQuotes(
  bucket: Bucket,
  record: RawRecord,
  fileName: string,
  hints: SpanHint[],
  fields: FieldDef[],
  source: HitSource,
) {
  for (const hint of hints) {
    if (!fields.some((field) => field.key === hint.field)) continue;
    if (countOf(record.text, hint.quote) !== 1) continue;
    const local = record.text.indexOf(hint.quote);
    const start = record.start + local;
    consider(bucket, {
      key: hint.field,
      value: hint.quote,
      start,
      end: start + hint.quote.length,
      source,
      fileName,
    });
  }
}

function applyManual(
  bucket: Bucket,
  record: RawRecord,
  fileName: string,
  manual: ManualHit[],
  fields: FieldDef[],
) {
  for (const hit of manual) {
    if (hit.fileName !== fileName) continue;
    if (!fields.some((field) => field.key === hit.field)) continue;
    const value = hit.value.trim();
    if (!value || countOf(record.text, value) < 1) continue;
    const local = record.text.indexOf(value);
    force(bucket, {
      key: hit.field,
      value,
      start: record.start + local,
      end: record.start + local + value.length,
      source: "user",
      fileName,
    });
  }
}

function consider(bucket: Bucket, hit: FieldHit) {
  const current = bucket.fields[hit.key];
  const conflict = bucket.conflicts.find((item) => item.key === hit.key);
  if (conflict) {
    if (!conflict.hits.some((item) => item.value === hit.value)) conflict.hits.push(hit);
    return;
  }
  if (!current) {
    bucket.fields[hit.key] = hit;
    return;
  }
  if (current.value === hit.value) return;
  delete bucket.fields[hit.key];
  bucket.conflicts.push({ key: hit.key, hits: [current, hit] });
}

function force(bucket: Bucket, hit: FieldHit) {
  bucket.fields[hit.key] = hit;
  bucket.conflicts = bucket.conflicts.filter((item) => item.key !== hit.key);
}

function covered(bucket: Bucket, text: string): boolean {
  const values = [
    ...Object.values(bucket.fields).map((hit) => hit.value),
    ...bucket.conflicts.flatMap((conflict) => conflict.hits.map((hit) => hit.value)),
  ];
  return values.some((value) => value === text);
}

function withLabel(profile: Profile): Profile {
  const name = profile.fields["姓名"]?.value;
  return name ? { ...profile, label: name } : profile;
}

function countOf(source: string, quote: string): number {
  if (!quote) return 0;
  let count = 0;
  let from = 0;
  while (from <= source.length) {
    const found = source.indexOf(quote, from);
    if (found < 0) break;
    count += 1;
    from = found + quote.length;
  }
  return count;
}
