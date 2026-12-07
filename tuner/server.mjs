import http from "node:http";
import { chooseModel } from "./choose-model.mjs";

// 本机微调服务。只接受回环地址上的请求，把原文交给本机 Ollama，
// 并要求小模型只返回接口补丁。这里不记录请求正文。
// 未指定 SMALL_MODEL 时，自动选用本机已安装、参数更小的模型。

const PORT = Number(process.env.TUNER_PORT || 3848);
const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const PREFERRED = process.env.SMALL_MODEL || "";
const EXTRA_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const MAX_BODY = 200_000;

const SYSTEM = [
  "你只调整字段接口，不改写文件。",
  "只输出一个 JSON 对象，不要解释。",
  "允许的键只有 addFields、labelMap、slotBindings、spanHints。",
  "addFields 是 {key, labels} 数组。key 用简短字段名。",
  "labelMap 把资料里的标签映射到字段名。",
  "slotBindings 是 {slot, field} 数组，slot 是模板占位符，field 是字段名。",
  "spanHints 是 {field, quote} 数组。quote 必须是原文里连续、且只出现一次的片段，不能编造。",
  "不要输出整份原文，不要输出字段值列表。",
].join("");

function assertLoopback(value) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    throw new Error("地址必须在本机");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("只接受 http 或 https");
  }
  return url;
}

function originAllowed(origin) {
  if (!origin) return true;
  if (EXTRA_ORIGINS.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function send(res, status, payload, origin) {
  const headers = { "content-type": "application/json; charset=utf-8" };
  if (origin && originAllowed(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers.vary = "Origin";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function lookupModel() {
  const response = await fetch(new URL("/api/tags", ollama), { signal: AbortSignal.timeout(1500) });
  if (!response.ok) return null;
  const data = await response.json();
  return chooseModel(data?.models || [], PREFERRED);
}

async function tune(body) {
  const model = await lookupModel();
  if (!model) throw Object.assign(new Error("model unavailable"), { status: 503 });
  const response = await fetch(new URL("/api/chat", ollama), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      format: "json",
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: JSON.stringify({
            situationId: body.situationId,
            structure: body.structure,
            text: body.text,
          }),
        },
      ],
      options: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) {
    throw Object.assign(new Error("model unavailable"), { status: 503 });
  }
  const payload = await response.json();
  const content = payload?.message?.content;
  if (typeof content !== "string" || content.length > MAX_BODY) {
    throw Object.assign(new Error("bad patch"), { status: 422 });
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw Object.assign(new Error("bad patch"), { status: 422 });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("bad patch"), { status: 422 });
  }
  return parsed;
}

const ollama = assertLoopback(OLLAMA_URL);
const server = http.createServer(async (req, res) => {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (origin && !originAllowed(origin)) {
    send(res, 403, { error: "这个来源不能调用本机微调" }, "");
    return;
  }
  if (req.method === "OPTIONS") {
    const headers = {
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "Content-Type",
      "access-control-max-age": "600",
    };
    if (origin && originAllowed(origin)) {
      headers["access-control-allow-origin"] = origin;
      headers.vary = "Origin";
    }
    res.writeHead(204, headers);
    res.end();
    return;
  }
  const path = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (req.method === "GET" && path === "/health") {
    try {
      const model = await lookupModel();
      send(res, 200, { ok: true, ollama: Boolean(model), model }, origin);
    } catch {
      send(res, 200, { ok: true, ollama: false, model: null }, origin);
    }
    return;
  }
  if (req.method === "POST" && path === "/tune") {
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw);
      if (!body || typeof body.text !== "string" || typeof body !== "object") {
        send(res, 422, { error: "接口补丁无法解析" }, origin);
        return;
      }
      const patch = await tune(body);
      send(res, 200, patch, origin);
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? error.status : 503;
      send(res, status, { error: status === 422 ? "接口补丁不合格" : "小模型没有就绪" }, origin);
    }
    return;
  }
  send(res, 404, { error: "没有这个路径" }, origin);
});

server.listen(PORT, "127.0.0.1", () => {
  const named = PREFERRED ? `指定模型 ${PREFERRED}` : "自动选择本机最小的模型";
  console.log(`入栏微调服务监听 127.0.0.1:${PORT}，${named}，Ollama ${ollama.origin}。请求正文不会写入日志。`);
});
