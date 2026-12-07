import { validateModelPayload } from "@/lib/patch";
import type { FieldDef, InterfacePatch, StructureSummary } from "@/lib/types";

export const DEFAULT_TUNER_URL = "http://127.0.0.1:3848/tune";
const TEXT_LIMIT = 12000;

export interface TunerHealth {
  ok: boolean;
  ollama: boolean;
  model: string | null;
}

export function assertLoopbackUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("微调地址不是合法的网址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("微调地址只接受 http 或 https");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
    throw new Error("原文只发往本机地址（localhost 或 127.0.0.1）");
  }
  return url;
}

export async function checkTuner(url: string): Promise<TunerHealth> {
  const target = assertLoopbackUrl(url);
  const health = new URL("/health", target.origin);
  const response = await fetch(health, { method: "GET" }).catch(() => {
    throw connectionError();
  });
  if (!response.ok) throw new Error("本机微调服务没有响应");
  const payload: unknown = await response.json().catch(() => null);
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  return {
    ok: true,
    ollama: record.ollama === true && typeof record.model === "string" && record.model.length > 0,
    model: typeof record.model === "string" && record.model.length > 0 ? record.model : null,
  };
}

export async function requestModelPatch(input: {
  url: string;
  situationId: string;
  structure: StructureSummary;
  text: string;
  fields: FieldDef[];
}): Promise<{ patch: InterfacePatch; rejected: number; truncated: boolean }> {
  const url = assertLoopbackUrl(input.url);
  const truncated = input.text.length > TEXT_LIMIT;
  const text = truncated ? input.text.slice(0, TEXT_LIMIT) : input.text;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        situationId: input.situationId,
        structure: {
          extension: input.structure.extension,
          lineCount: input.structure.lineCount,
          shape: input.structure.shape,
          labelsFound: input.structure.labelsFound,
          placeholders: input.structure.placeholders,
        },
        text,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      if (response.status === 422) throw new Error("模型返回的接口补丁不合格");
      if (response.status === 503) {
        throw new Error("本机小模型还没就绪。规则识别仍然可用，模型启动后会自动接上。");
      }
      throw new Error("微调服务返回了错误");
    }
    const payload: unknown = await response.json();
    const checked = validateModelPayload(payload, input.text, input.fields, input.situationId);
    return { ...checked, truncated };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("本机小模型超时了");
    if (error instanceof SyntaxError) throw new Error("模型返回的接口补丁不合格");
    if (error instanceof TypeError) throw connectionError();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function connectionError(): Error {
  return new Error(
    "还没连上本机小模型。规则识别仍然可用。",
  );
}
