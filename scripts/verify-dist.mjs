#!/usr/bin/env bun
/**
 * 校验一个已经构建好的插件文件夹能不能被 NeuroBook 的插件安装入口接受。
 *
 * 规则照 packages/neuro-book 的 plugin-manifest 规范（SDK 里 build-CsiOA7Lm.js 的
 * manifestSchema / L10nSchema / EntrySchema）抄成可执行的检查，避免再次出现
 * 「（根）：must have required properties engines」「l10n：must have required properties locales」
 * 这种装到一半才发现清单不合格的情况。
 *
 * 用法：
 *   bun scripts/verify-dist.mjs            # 校验 dist/
 *   bun scripts/verify-dist.mjs <文件夹>    # 校验任意文件夹
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ID_SEGMENT = /^[a-z][a-z0-9-]*$/u;
const ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const ENTRY_KEYS = new Set([
  "location", "main", "requires", "optional", "provides", "receives",
  "activationEvents", "remoteProvides", "remoteDelegates", "contributes",
]);
const CONTRACT_KEYS = new Set(["id", "version", "provider", "callers", "methods", "events"]);
const CONTRIBUTION_KEYS = new Set(["capability", "id", "declaration"]);
const LOCALE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u;

/** 返回问题列表；空数组表示这个文件夹可以安装。 */
export function verifyFolder(folder) {
  const problems = [];
  const bad = (at, message) => problems.push(at + "：" + message);
  const root = resolve(folder);

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [folder + "：不是文件夹"];
  }
  const manifestPath = join(root, "package.json");
  if (!existsSync(manifestPath)) {
    return ["package.json：文件夹根目录没有 package.json（NeuroBook 只认根上有清单的文件夹）"];
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return ["package.json：不是合法 JSON — " + String(error && error.message || error)];
  }

  // 必填四件：name、publisher、version、engines
  for (const key of ["name", "publisher", "version"]) {
    const value = manifest[key];
    if (typeof value !== "string" || value.length === 0) bad("（根）", "缺少必填字段 " + key);
  }
  if (!manifest.engines || typeof manifest.engines !== "object" || Array.isArray(manifest.engines)) {
    bad("（根）", "缺少必填字段 engines（形如 {\"neurobook\": \"^0.19.2\"}）");
  } else {
    const engine = manifest.engines.neurobook;
    if (typeof engine !== "string" || engine.length === 0) {
      bad("engines", "缺少 neurobook 版本范围，例如 \"^0.19.2\"");
    }
  }

  // 插件 id：两段小写 id，发布者不能是内置的 nbook
  if (typeof manifest.publisher === "string" && typeof manifest.name === "string"
      && manifest.publisher && manifest.name) {
    for (const [at, value] of [["publisher", manifest.publisher], ["name", manifest.name]]) {
      if (!ID_SEGMENT.test(value)) {
        bad(at, "只能是字母开头的小写字母、数字与连字符，实际是 " + JSON.stringify(value));
      }
    }
    if (manifest.publisher === "nbook") bad("publisher", "nbook 是内置插件的保留发布者");
  }

  // 入口：main 指向的文件必须真的在文件夹里
  if (manifest.entries !== undefined) {
    if (!manifest.entries || typeof manifest.entries !== "object" || Array.isArray(manifest.entries)) {
      bad("entries", "必须是对象");
    } else {
      for (const [id, entry] of Object.entries(manifest.entries)) {
        const at = "entries." + id;
        if (!ENTRY_ID.test(id)) bad(at, "入口 id 只能含字母、数字、连字符与下划线，并以字母或数字开头");
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          bad(at, "必须是对象");
          continue;
        }
        for (const key of Object.keys(entry)) {
          if (!ENTRY_KEYS.has(key)) bad(at + "." + key, "清单里不允许这个字段");
        }
        for (const key of ["location", "main"]) {
          if (typeof entry[key] !== "string" || entry[key].length === 0) bad(at, "缺少必填字段 " + key);
        }
        if (typeof entry.main === "string" && entry.main) {
          const file = join(root, entry.main);
          if (!entry.main.includes("..") && !existsSync(file)) {
            bad(at + ".main", "入口文件不存在：" + entry.main + "（装到 NeuroBook 里会以 entry-missing 拒绝）");
          }
        }
        for (const key of ["requires", "optional", "provides", "receives",
          "activationEvents", "remoteProvides", "remoteDelegates"]) {
          const value = entry[key];
          if (value === undefined) continue;
          if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
            bad(at + "." + key, "必须是字符串数组");
          }
        }
        if (Array.isArray(entry.contributes)) {
          entry.contributes.forEach((item, index) => {
            const where = at + ".contributes." + index;
            if (!item || typeof item !== "object") return bad(where, "必须是对象");
            for (const key of Object.keys(item)) {
              if (!CONTRIBUTION_KEYS.has(key)) bad(where + "." + key, "清单里不允许这个字段");
            }
            for (const key of ["capability", "id"]) {
              if (typeof item[key] !== "string" || item[key].length === 0) bad(where, "缺少必填字段 " + key);
            }
            if (!("declaration" in item)) bad(where, "缺少必填字段 declaration");
          });
        }
      }
    }
  }

  // 顶层贡献
  if (Array.isArray(manifest.contributes)) {
    manifest.contributes.forEach((item, index) => {
      const where = "contributes." + index;
      if (!item || typeof item !== "object") return bad(where, "必须是对象");
      for (const key of Object.keys(item)) {
        if (!CONTRIBUTION_KEYS.has(key)) bad(where + "." + key, "清单里不允许这个字段");
      }
      for (const key of ["capability", "id"]) {
        if (typeof item[key] !== "string" || item[key].length === 0) bad(where, "缺少必填字段 " + key);
      }
      if (!("declaration" in item)) bad(where, "缺少必填字段 declaration");
    });
  }

  // 样式表
  if (manifest.style !== undefined) {
    if (typeof manifest.style !== "string" || manifest.style.length === 0 || manifest.style.includes("..")) {
      bad("style", "必须是不越出插件目录的相对路径");
    } else if (!existsSync(join(root, manifest.style))) {
      bad("style", "样式文件不存在：" + manifest.style);
    }
  }

  // 远程合同
  if (manifest.contracts !== undefined) {
    if (!manifest.contracts || typeof manifest.contracts !== "object" || Array.isArray(manifest.contracts)) {
      bad("contracts", "必须是对象");
    } else {
      for (const [id, contract] of Object.entries(manifest.contracts)) {
        const at = "contracts." + id;
        if (!contract || typeof contract !== "object") { bad(at, "必须是对象"); continue; }
        for (const key of Object.keys(contract)) {
          if (!CONTRACT_KEYS.has(key)) bad(at + "." + key, "清单里不允许这个字段");
        }
        for (const key of ["id", "provider"]) {
          if (typeof contract[key] !== "string" || contract[key].length === 0) bad(at, "缺少必填字段 " + key);
        }
        if (!Number.isInteger(contract.version) || contract.version < 1) bad(at, "version 必须是 >= 1 的整数");
        if (!Array.isArray(contract.callers) || contract.callers.some((c) => typeof c !== "string" || !c)) {
          bad(at, "callers 必须是非空字符串数组");
        }
        if (!contract.methods || typeof contract.methods !== "object" || Array.isArray(contract.methods)) {
          bad(at, "methods 必须是对象");
        } else {
          for (const [name, method] of Object.entries(contract.methods)) {
            const where = at + ".methods." + name;
            if (!method || typeof method !== "object") { bad(where, "必须是对象"); continue; }
            if (method.effect !== "read" && method.effect !== "write") bad(where, "effect 只能是 read 或 write");
            if (!("input" in method) || !("output" in method)) bad(where, "input 与 output 都要写");
            for (const key of Object.keys(method)) {
              if (!["input", "output", "effect", "errors"].includes(key)) bad(where + "." + key, "清单里不允许这个字段");
            }
          }
        }
      }
    }
  }

  // 消息目录
  if (manifest.l10n !== undefined) {
    const l10n = manifest.l10n;
    if (!l10n || typeof l10n !== "object" || Array.isArray(l10n)) {
      bad("l10n", "必须是对象");
    } else {
      for (const key of Object.keys(l10n)) {
        if (key !== "source" && key !== "locales") bad("l10n." + key, "清单里不允许这个字段");
      }
      if (typeof l10n.source !== "string" || l10n.source.length === 0) {
        bad("l10n", "缺少必填字段 source");
      }
      if (!Array.isArray(l10n.locales) || l10n.locales.length === 0) {
        bad("l10n", "缺少必填字段 locales（形如 [\"zh-CN\", \"en-US\"]）");
      } else {
        l10n.locales.forEach((tag, index) => {
          if (typeof tag !== "string" || !LOCALE_TAG.test(tag)) {
            bad("l10n.locales." + index, "不是合法的语言标签：" + JSON.stringify(tag));
          }
        });
        if (typeof l10n.source === "string" && l10n.source && !l10n.locales.includes(l10n.source)) {
          bad("l10n.source", "源语言必须在 l10n.locales 里：" + l10n.source);
        }
        const seen = new Set();
        for (const tag of l10n.locales) {
          if (typeof tag !== "string") continue;
          if (seen.has(tag)) bad("l10n.locales", "语言重复：" + tag);
          seen.add(tag);
          const file = join(root, "locales", tag + ".json");
          if (!existsSync(file)) {
            bad("locales/" + tag + ".json", "清单里声明了这份目录，但文件不存在");
          } else {
            try {
              const catalog = JSON.parse(readFileSync(file, "utf8"));
              if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) {
                bad("locales/" + tag + ".json", "必须是 JSON 对象");
              }
            } catch (error) {
              bad("locales/" + tag + ".json", "不是合法 JSON — " + String(error && error.message || error));
            }
          }
        }
      }
    }
  }

  // npm files 字段不支持扩展 glob
  if (Array.isArray(manifest.files)) {
    for (const pattern of manifest.files) {
      if (typeof pattern === "string" && /(^|\/)[+!@]?\(/.test(pattern)) {
        bad("files", "不支持 npm 的扩展 glob：" + pattern);
      }
    }
  }

  // 界面纪律：宿主里原生 <input type=checkbox> 收不到点击（导出插件 0.6.1 踩过），
  // 所以选项一律用 SDK 的 Checkbox / Button。交付包里出现原生 checkbox 就挡在发布前。
  const browserEntry = join(root, "browser.js");
  if (existsSync(browserEntry)) {
    const browserCode = readFileSync(browserEntry, "utf8");
    if (browserCode.includes('type:"checkbox"') || browserCode.includes("type:'checkbox'")) {
      bad("browser.js", "选项不能用原生 checkbox（宿主里点不动），要用 SDK 的 Checkbox / Button");
    }
    // 视图必须真的交出来了：关键挂点缺一个，就说明查找/替换界面没进包。
    for (const hook of [
      "data-find-term",
      "data-find-search",
      "data-find-replace-one",
      "data-find-replace-all",
      // 0.2.0：面板内正文与章节打开。
      "data-find-open-chapter",
      "data-find-undo",
      // 0.2.3：命中列表的回顶箭头。
      "data-find-scroll-top",
      // 0.5.0：整章正文是一个完整的纯文本编辑面（textarea），不是只读视图里挖的可编辑小坑。
      "data-find-editor",
      "data-find-selection",
      // 0.5.6：面板尺寸变化时重新居中（侧边栏被拖宽拖窄、最大化/还原）。
      "ResizeObserver",
    ]) {
      if (!browserCode.includes(hook)) {
        bad("browser.js", "查找替换界面的挂点 " + hook + " 不在交付包里，视图没构建进去");
      }
    }
    // 0.5.0 起这些旧架构的挂点一个都不该留：留了就是「只读分段 + 可编辑小片段」没拆干净。
    // 注意 data-find-edit 是 data-find-editor 的前缀，所以按完整属性名匹配。
    for (const gone of [
      "data-find-typing",
      "data-find-body",
      "data-find-changed",
      "data-find-finish",
      "data-find-mark",
      "data-find-replace-selection",
    ]) {
      if (browserCode.includes(gone)) {
        bad("browser.js", "还留着旧架构的挂点 " + gone + "，0.5.0 应该换成整章编辑面");
      }
    }
    if (/data-find-edit(?![a-z-])/.test(browserCode)) {
      bad("browser.js", "还留着 0.4.x 的可编辑片段挂点 data-find-edit，0.5.0 应该换成整章编辑面");
    }
  }

  // 不该带进去的目录
  for (const dir of ["node_modules", ".git"]) {
    if (existsSync(join(root, dir))) {
      bad(dir, "安装时会跳过这个目录，但交付用的文件夹里不该有它");
    }
  }

  return problems;
}

// 被 release.mjs  import 时不要执行 CLI 部分
if (import.meta.main) {
const target = process.argv[2] ?? "dist";
const problems = verifyFolder(target);
if (problems.length === 0) {
  const manifest = JSON.parse(readFileSync(join(resolve(target), "package.json"), "utf8"));
  console.log("✅ " + target + " 可以安装：" + manifest.publisher + "." + manifest.name + "@" + manifest.version
    + "（engines.neurobook=" + manifest.engines.neurobook
    + "，l10n=" + (manifest.l10n ? manifest.l10n.locales.join("/") : "无") + "）");
  process.exit(0);
}
console.error("❌ " + target + " 不能安装，共 " + problems.length + " 处问题：");
for (const problem of problems) console.error("  - " + problem);
process.exit(1);
}