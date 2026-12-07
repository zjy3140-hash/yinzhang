import JSZip from "jszip";
import { fillText } from "@/lib/fill";

const PARAGRAPH = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
const TEXT_NODE = /<w:t(\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
const XML_PART = /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/;

export async function readDocxText(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const file = zip.file("word/document.xml");
  if (!file) throw new Error("这份 Word 里没有正文");
  return xmlToText(await file.async("string"));
}

export async function fillDocx(
  bytes: Uint8Array,
  values: Record<string, string>,
): Promise<{ bytes: Uint8Array; text: string; filled: string[]; missing: string[] }> {
  const zip = await JSZip.loadAsync(bytes);
  const filled = new Set<string>();
  const missing = new Set<string>();
  const names = Object.keys(zip.files).filter((name) => XML_PART.test(name));
  if (!names.includes("word/document.xml")) throw new Error("这份 Word 里没有正文");
  for (const name of names) {
    const file = zip.file(name);
    if (!file) continue;
    const xml = await file.async("string");
    const next = replaceXml(xml, values, filled, missing);
    zip.file(name, next);
  }
  const document = zip.file("word/document.xml");
  const text = document ? xmlToText(await document.async("string")) : "";
  const output = await zip.generateAsync({ type: "uint8array" });
  return { bytes: output, text, filled: [...filled], missing: [...missing] };
}

export function xmlToText(xml: string): string {
  const paragraphs = xml.match(PARAGRAPH) ?? [];
  return paragraphs
    .map((paragraph) =>
      [...paragraph.matchAll(TEXT_NODE)].map((match) => decodeXml(match[2])).join(""),
    )
    .join("\n");
}

function replaceXml(
  xml: string,
  values: Record<string, string>,
  filled: Set<string>,
  missing: Set<string>,
): string {
  return xml.replace(PARAGRAPH, (paragraph) => {
    const joined = [...paragraph.matchAll(TEXT_NODE)].map((match) => decodeXml(match[2])).join("");
    if (!joined.includes("{{")) return paragraph;
    const result = fillText(joined, values);
    for (const slot of result.filled) filled.add(slot);
    for (const slot of result.missing) missing.add(slot);
    if (result.text === joined) return paragraph;
    const paragraphProps = paragraph.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
    const runProps = paragraph.match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] ?? "";
    return `<w:p>${paragraphProps}<w:r>${runProps}<w:t xml:space="preserve">${escapeXml(result.text)}</w:t></w:r></w:p>`;
  });
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
