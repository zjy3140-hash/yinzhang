import { spawn } from "node:child_process";

// 一条命令同时打开页面和本机微调服务。微调服务只听 127.0.0.1。

const children = [];

function start(args) {
  const child = spawn(process.execPath, args, { stdio: "inherit" });
  children.push(child);
  return child;
}

function shutdown(code = 0) {
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

const tuner = start(["tuner/server.mjs"]);
tuner.on("exit", (code) => {
  if (code) console.error("本机微调服务已退出。页面仍可用，规则识别不依赖小模型。");
});

const web = start(["node_modules/next/dist/bin/next", "dev", "-p", "3847", "-H", "127.0.0.1"]);
web.on("exit", (code) => shutdown(code ?? 0));
