#!/usr/bin/env bun
/**
 * 把 dist/ 复制成一个「可以直接拖进 NeuroBook 插件页」的文件夹，并当场校验清单。
 *
 *   bun scripts/release.mjs
 *
 * 产物：<插件项目>/../<publisher>.<name>/ —— 它根目录就有 package.json、入口 .js 与 locales/，
 * 名字就是插件 id，和源码目录（有 src 没有产物、清单也不完整）一眼能分开。
 */
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyFolder } from "./verify-dist.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(project, "dist");

if (!existsSync(dist)) {
  console.error("❌ 还没有 dist/：先构建 —— bun node_modules/@notnotype/nb-plugin-sdk/cli.js build --clean");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(join(dist, "package.json"), "utf8"));
const id = manifest.publisher + "." + manifest.name;
const out = resolve(project, "..", id);

rmSync(out, { recursive: true, force: true });
cpSync(dist, out, { recursive: true });
console.log("📦 已生成安装用文件夹：" + out);
console.log("   " + id + "@" + manifest.version + "（拖这个文件夹进 NeuroBook 的插件页）");

const problems = verifyFolder(out);
if (problems.length > 0) {
  console.error("❌ 清单不合格，共 " + problems.length + " 处：");
  for (const problem of problems) console.error("  - " + problem);
  process.exit(1);
}
console.log("✅ 清单校验通过：engines.neurobook=" + manifest.engines.neurobook
  + "，l10n=" + (manifest.l10n ? manifest.l10n.locales.join("/") : "无"));
