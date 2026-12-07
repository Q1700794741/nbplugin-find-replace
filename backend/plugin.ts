/**
 * 项目入口：查找与替换都在这里做。
 *
 * 为什么在项目实例里：project:// 的读写只有项目子进程能做，窗口里的插件拿不到文件服务。
 * 窗口只负责输入与展示，经 finder 远程服务让这里干活；失败按合同的失败码返回，不抛业务异常。
 *
 * 正文目录的三种形态与导出插件一致：
 * 1. 普通文件夹 正文/：里面的 .md 就是章节，标题取正文第一个 Markdown 标题，没有时取文件名。
 * 2. 内容文件夹 正文.content/：子目录是内容节点，正文是节点里的 index.md。
 * 3. 活页夹 正文.binder/：章节平铺，文件名为编号加章名；章名与卷取自 binder.xml。
 */

import {provideRemote} from "@notnotype/nb-plugin-sdk";
import {workspaceFilesKey} from "@notnotype/nb-plugin-sdk/files";
import type {WorkspaceFiles} from "@notnotype/nb-plugin-sdk/files";
import {settingsKey} from "@notnotype/nb-plugin-sdk/settings";

import {READ_LIMIT, contextRadius, finder, plugin, sourceFolder} from "../shared/contracts";
import type {ChapterHit, ChapterText, Match, Replaced, ReplaceRequest, SearchRequest, SearchResult} from "../shared/contracts";
import {compareNames, headingOf, parseBinderManifest, titleFromFileName} from "../shared/chapters";
import {decodeText} from "../shared/encoding";
import {
    MAX_MATCHES,
    compileQuery,
    expandReplacement,
    findMatches,
    replaceAllIn,
    replaceAt,
    scanSpans,
} from "../shared/search";
import type {SearchOptions} from "../shared/search";

/** 项目根。project:// 是单数地址，在项目实例里就是这本书的目录。 */
const ROOT = "project://";

/** 递归到多深。正文一般只有一到两层（卷 / 章），再深就说明目录不是给阅读用的。 */
const MAX_DEPTH = 4;

/** 文件服务列出的目录（Listing 没有从 SDK 子路径导出，按形状声明）。 */
interface Entry {
    readonly name: string;
    readonly kind: "file" | "directory" | "link" | "other" | "missing";
    readonly folder?: "plain" | "content" | "binder";
    readonly title?: string;
    readonly role?: "body" | "manifest";
}

interface Listing {
    readonly folder: "plain" | "content" | "binder";
    readonly entries: readonly Entry[];
}

type SourceKind = "plain" | "content" | "binder";

/** 收进来的一章：地址与标题就够了，查找与替换都不需要字数。 */
interface Draft {
    readonly address: string;
    readonly title: string;
}

interface Loaded {
    readonly folder: string;
    readonly kind: SourceKind;
    readonly chapters: readonly Draft[];
    readonly warnings: readonly string[];
}

/** 内部抛的错：message 就是合同里的失败码，detail 是给用户看的一句说明。 */
class FinderError extends Error {
    readonly code: string;
    readonly detail: string;
    constructor(code: string, detail: string) {
        super(code);
        this.name = "FinderError";
        this.code = code;
        this.detail = detail;
    }
}

/** 目录地址：去掉结尾多余的斜线再接下一段；根是 project://，不能收成 project:。 */
function join(address: string, name: string): string {
    const trimmed = address.replace(/\/+$/, "");
    const base = trimmed.endsWith("project:") ? "project://" : trimmed + "/";
    return base + name;
}

function isMarkdown(name: string): boolean {
    return /\.(md|markdown|mdown)$/i.test(name);
}

export const projectPlugin = plugin.definition([
    plugin.entry({
        location: "project",
        // 不写激活事件：有 remoteProvides，第一次有调用到达这个项目实例时内核激活它。
        dependencies: [{key: workspaceFilesKey}, {key: settingsKey}],
        remoteProvides: [finder],
        activate: (context) => {
            const files: WorkspaceFiles = context.services.require(workspaceFilesKey);
            const settings = context.services.require(settingsKey);

            /** 读文本：文件服务不抛错，失败一律折成 null。 */
            async function readText(address: string): Promise<string | null> {
                const result = await files.read(address);
                if (!result.ok) return null;
                return decodeText(result.value.bytes);
            }

            async function listing(address: string): Promise<Listing | null> {
                const result = await files.list(address);
                if (!result.ok) return null;
                const value = result.value as {readonly kind?: string};
                if (value.kind === "virtual") return null;
                return result.value as unknown as Listing;
            }

            /** 找到正文目录：先按原名，再按 .content、.binder 后缀（顺序即优先级）。 */
            async function locate(): Promise<{address: string; name: string; kind: SourceKind} | null> {
                const stem = settings.get(sourceFolder).trim();
                const wanted = [stem, stem + ".content", stem + ".binder"];
                const root = await listing(ROOT);
                if (root === null) return null;
                for (const name of wanted) {
                    const entry = root.entries.find((item) => item.name === name);
                    if (entry === undefined || entry.kind !== "directory") continue;
                    const suffix = name.endsWith(".content") ? "content" : name.endsWith(".binder") ? "binder" : "plain";
                    return {address: join(ROOT, name), name, kind: suffix};
                }
                // 大小写或空格不一致时再试一次（Windows 上目录名大小写不敏感，这里只是容错）。
                const loose = root.entries.find((item) => {
                    if (item.kind !== "directory") return false;
                    const base = item.name.replace(/\.(content|binder)$/, "").trim().toLowerCase();
                    return base === stem.toLowerCase();
                });
                if (loose === undefined) return null;
                const suffix = loose.name.endsWith(".content") ? "content" : loose.name.endsWith(".binder") ? "binder" : "plain";
                return {address: join(ROOT, loose.name), name: loose.name, kind: suffix};
            }

            /** 普通文件夹：递归收 .md，标题取正文第一个标题，没有时取文件名。 */
            async function collectPlain(directory: string, depth: number, result: {chapters: Draft[]; warnings: string[]}): Promise<void> {
                const list = await listing(directory);
                if (list === null) {
                    result.warnings.push(directory);
                    return;
                }
                const entries = [...list.entries].sort((left, right) => compareNames(left.name, right.name));
                for (const entry of entries) {
                    if (entry.kind === "directory") {
                        if (depth < MAX_DEPTH) await collectPlain(join(directory, entry.name), depth + 1, result);
                        continue;
                    }
                    if (entry.kind !== "file" || !isMarkdown(entry.name)) continue;
                    const address = join(directory, entry.name);
                    const markdown = await readText(address);
                    if (markdown === null) {
                        result.warnings.push(address);
                        continue;
                    }
                    result.chapters.push({address, title: headingOf(markdown) ?? titleFromFileName(entry.name)});
                }
            }

            /** 内容文件夹：子目录是节点，正文是节点里的 index.md；章名取清单给的 title。 */
            async function collectContent(directory: string, depth: number, result: {chapters: Draft[]; warnings: string[]}): Promise<void> {
                const list = await listing(directory);
                if (list === null) {
                    result.warnings.push(directory);
                    return;
                }
                for (const entry of list.entries) {
                    if (entry.kind !== "directory") continue;
                    const node = join(directory, entry.name);
                    const inner = await listing(node);
                    if (inner === null) {
                        result.warnings.push(node);
                        continue;
                    }
                    const body = inner.entries.find((item) => item.kind === "file" && (item.role === "body" || item.name === "index.md"));
                    if (body !== undefined) {
                        const address = join(node, body.name);
                        const markdown = await readText(address);
                        if (markdown === null) {
                            result.warnings.push(address);
                            continue;
                        }
                        result.chapters.push({address, title: entry.title ?? headingOf(markdown) ?? entry.name});
                    }
                    if (depth < MAX_DEPTH) await collectContent(node, depth + 1, result);
                }
            }

            /** 活页夹：章名取 binder.xml；编号是章节的稳定身份，清单顺序即章序。 */
            async function collectBinder(directory: string, result: {chapters: Draft[]; warnings: string[]}): Promise<void> {
                const list = await listing(directory);
                if (list === null) {
                    result.warnings.push(directory);
                    return;
                }
                const manifest = list.entries.find((entry) => entry.kind === "file" && entry.name === "binder.xml");
                const order = new Map<string, {title: string; rank: number}>();
                if (manifest !== undefined) {
                    const xml = await readText(join(directory, manifest.name));
                    if (xml === null) {
                        result.warnings.push(join(directory, manifest.name));
                    } else {
                        parseBinderManifest(xml).chapters.forEach((chapter, rank) => {
                            order.set(chapter.id, {title: chapter.title, rank});
                        });
                    }
                }
                const loose: {address: string; name: string; id: string | null; rank: number}[] = [];
                for (const entry of list.entries) {
                    if (entry.kind !== "file" || !isMarkdown(entry.name)) continue;
                    const matched = /^(\d{2,6})/.exec(entry.name);
                    const id = matched === null ? null : String(Number(matched[1]));
                    const rank = id !== null && order.has(id) ? order.get(id)!.rank : Number.MAX_SAFE_INTEGER;
                    loose.push({address: join(directory, entry.name), name: entry.name, id, rank});
                }
                loose.sort((left, right) => (left.rank !== right.rank ? left.rank - right.rank : compareNames(left.name, right.name)));
                for (const item of loose) {
                    const markdown = await readText(item.address);
                    if (markdown === null) {
                        result.warnings.push(item.address);
                        continue;
                    }
                    const known = item.id === null ? undefined : order.get(item.id);
                    result.chapters.push({address: item.address, title: known?.title ?? headingOf(markdown) ?? titleFromFileName(item.name)});
                }
            }

            /** 三种形态都收成同一份章节表；找不到正文目录时抛 folder-missing。 */
            async function loadChapters(): Promise<Loaded> {
                const found = await locate();
                if (found === null) throw new FinderError("folder-missing", settings.get(sourceFolder));
                const bucket = {chapters: [] as Draft[], warnings: [] as string[]};
                if (found.kind === "plain") await collectPlain(found.address, 1, bucket);
                else if (found.kind === "content") await collectContent(found.address, 1, bucket);
                else await collectBinder(found.address, bucket);
                return {folder: found.name, kind: found.kind, chapters: bucket.chapters, warnings: bucket.warnings};
            }

            function optionsOf(request: SearchRequest | ReplaceRequest): SearchOptions {
                return {caseSensitive: request.caseSensitive, wholeWord: request.wholeWord, regex: request.regex};
            }

            /** 编译查询；失败码直接来自 compileQuery，界面按码给提示。 */
            function compile(term: string, options: SearchOptions): RegExp {
                const compiled = compileQuery(term, options);
                if (!compiled.ok) throw new FinderError(compiled.code, compiled.detail);
                return compiled.pattern;
            }

            /** 查一次：按章节顺序扫，全书命中总数照实统计，但只带回前 MAX_MATCHES 条明细。 */
            async function search(request: SearchRequest): Promise<SearchResult> {
                const pattern = compile(request.term, optionsOf(request));
                const loaded = await loadChapters();
                const radius = settings.get(contextRadius);
                const chapters: ChapterHit[] = [];
                const matches: Match[] = [];
                // warnings 在 Loaded 里是只读的，这里另起一份可写的，避免为了记一条就改结构。
                const warnings = [...loaded.warnings];
                let total = 0;
                let index = 0;
                for (let i = 0; i < loaded.chapters.length; i++) {
                    const chapter = loaded.chapters[i];
                    const markdown = await readText(chapter.address);
                    if (markdown === null) {
                        warnings.push(chapter.address);
                        continue;
                    }
                    const found = findMatches(markdown, pattern, radius);
                    total += found.length;
                    chapters.push({order: i + 1, title: chapter.title, address: chapter.address, count: found.length});
                    for (const hit of found) {
                        if (matches.length >= MAX_MATCHES) continue;
                        index += 1;
                        matches.push({
                            index,
                            address: chapter.address,
                            chapterTitle: chapter.title,
                            chapterOrder: i + 1,
                            start: hit.start,
                            end: hit.end,
                            line: hit.line,
                            column: hit.column,
                            before: hit.before,
                            text: hit.text,
                            after: hit.after,
                        });
                    }
                }
                return {
                    folder: loaded.folder,
                    kind: loaded.kind,
                    chapters,
                    matches,
                    total,
                    truncated: total > matches.length,
                    warnings,
                };
            }

            /**
             * 读一章正文：面板里要真看到内容，才谈得上「定位到那一处」与「用鼠标划出一段来改」。
             * 超长的章节按 READ_LIMIT 截断并标明 truncated：截断之后的偏移不可用，界面据此不给划选。
             */
            async function read(request: {address: string}): Promise<ChapterText> {
                const loaded = await loadChapters();
                const chapter = loaded.chapters.find((item) => item.address === request.address);
                if (chapter === undefined) throw new FinderError("not-a-chapter", request.address);
                const markdown = await readText(chapter.address);
                if (markdown === null) throw new FinderError("read-failed", chapter.address);
                const truncated = markdown.length > READ_LIMIT;
                return {
                    address: chapter.address,
                    title: chapter.title,
                    text: truncated ? markdown.slice(0, READ_LIMIT) : markdown,
                    truncated,
                };
            }

            /**
             * 替换一次，三种范围：
             * - one：按 address/start/end 定位，并校验「那一段现在还是查出来的那个词」。
             * - all：每章各扫一遍。
             * - span：替换用户在面板里用鼠标划出的一段，校验「那一段现在还是他划的那段文字」。
             * - edit：面板整章编辑面写回一处改动，校验「磁盘上那一段还是改动前的那段字」；
             *   允许纯插入（before 为空）与纯删除（replacement 为空）。
             * 写回用读文件时拿到的 baseline 做条件写：期间文件被别人改过就整章不动，
             * 报 stale-match 让界面重新读一遍，不去覆盖别人的修改。
             */
            async function replace(request: ReplaceRequest): Promise<Replaced> {
                const loaded = await loadChapters();
                if (loaded.chapters.length === 0) throw new FinderError("no-chapters", loaded.folder);
                const single = request.scope === "one" || request.scope === "span" || request.scope === "edit";
                if (single && (request.address === undefined || request.start === undefined)) {
                    throw new FinderError("stale-match", "缺少定位信息");
                }
                if ((request.scope === "one" || request.scope === "span") && request.end === undefined) {
                    throw new FinderError("stale-match", "缺少定位信息");
                }
                if (request.scope === "span" && request.text === undefined) {
                    throw new FinderError("stale-match", "缺少划选的文字");
                }
                if (request.scope === "edit" && request.before === undefined) {
                    throw new FinderError("stale-match", "缺少改动前的文字");
                }
                // 划选与编辑面写回都不需要「查找」：用户没查过词也能改，所以这两支不编译查询。
                const pattern = request.scope === "span" || request.scope === "edit"
                    ? null
                    : compile(request.term, optionsOf(request));
                const wanted = single ? new Set([request.address]) : null;
                const done: {address: string; title: string; count: number}[] = [];
                let total = 0;
                let truncated = false;

                await files.group({title: "查找替换"}, async (scoped) => {
                    for (const chapter of loaded.chapters) {
                        if (wanted !== null && !wanted.has(chapter.address)) continue;
                        const result = await files.read(chapter.address);
                        if (!result.ok) continue;
                        const markdown = decodeText(result.value.bytes);
                        let next: string;
                        let count: number;
                        if (request.scope === "edit") {
                            // 编辑面写回：before 是磁盘上 [start, start+before.length) 那一段，必须逐字相同。
                            // before 为空是纯插入，replacement 为空是纯删除——span 通道这两种都做不了。
                            const start = request.start as number;
                            const before = request.before as string;
                            const end = start + before.length;
                            if (start < 0 || end > markdown.length) throw new FinderError("stale-match", chapter.address);
                            if (markdown.slice(start, end) !== before) throw new FinderError("stale-match", chapter.address);
                            next = replaceAt(markdown, start, end, request.replacement);
                            count = 1;
                        } else if (request.scope === "span") {
                            // 划选替换：偏移必须落在本章之内，且那一段必须与用户划出来的文字逐字相同。
                            const start = request.start as number;
                            const end = request.end as number;
                            if (start < 0 || end > markdown.length || end <= start) throw new FinderError("stale-match", chapter.address);
                            if (markdown.slice(start, end) !== request.text) throw new FinderError("stale-match", chapter.address);
                            // 划选不是正则命中：替换串按字面量用，$1 就是字面的 $1。
                            next = replaceAt(markdown, start, end, request.replacement);
                            count = 1;
                        } else if (request.scope === "one") {
                            // 单处替换：先确认这个偏移上的命中还在，而且正是用户点的那一段。
                            const spans = scanSpans(markdown, pattern as RegExp, MAX_MATCHES);
                            const hit = spans.find((span) => span.start === request.start && span.end === request.end);
                            if (hit === undefined) throw new FinderError("stale-match", chapter.address);
                            // 单处替换与全部替换走同一套替换串展开：正则模式下 $1…$9 才有意义。
                            const matched = markdown.slice(hit.start, hit.end);
                            next = replaceAt(markdown, hit.start, hit.end, expandReplacement(request.replacement, hit.groups, matched, request.regex));
                            count = 1;
                        } else {
                            const all = replaceAllIn(markdown, pattern as RegExp, request.replacement, request.regex, MAX_MATCHES);
                            next = all.text;
                            count = all.count;
                            if (count >= MAX_MATCHES) truncated = true;
                        }
                        if (count === 0 || next === markdown) continue;
                        const written = await scoped.write(chapter.address, new TextEncoder().encode(next), {
                            expect: result.value.baseline,
                            createParents: true,
                        });
                        if (!written.ok) throw new FinderError("write-failed", chapter.address + "：" + written.detail);
                        done.push({address: chapter.address, title: chapter.title, count});
                        total += count;
                    }
                });

                return {files: done, total, truncated};
            }

            return {
                remote: [
                    provideRemote(finder, () => ({
                        methods: {
                            search: async (input: SearchRequest, helpers) => {
                                const accept = helpers.ok;
                                // 失败码在合同里是字面量联合，内部抛的是 string；窄化到合同能接受的码上。
                                const refuse = helpers.fail as (code: string, detail: unknown) => never;
                                try {
                                    return accept(await search(input));
                                } catch (error) {
                                    if (error instanceof FinderError) return refuse(error.code, {code: error.code, detail: error.detail});
                                    const message = error instanceof Error ? error.message : String(error);
                                    return refuse("search-failed", {code: "search-failed", detail: message});
                                }
                            },
                            replace: async (input: ReplaceRequest, helpers) => {
                                const accept = helpers.ok;
                                const refuse = helpers.fail as (code: string, detail: unknown) => never;
                                try {
                                    return accept(await replace(input));
                                } catch (error) {
                                    if (error instanceof FinderError) return refuse(error.code, {code: error.code, detail: error.detail});
                                    const message = error instanceof Error ? error.message : String(error);
                                    return refuse("write-failed", {code: "write-failed", detail: message});
                                }
                            },
                            read: async (input: {address: string}, helpers) => {
                                const accept = helpers.ok;
                                const refuse = helpers.fail as (code: string, detail: unknown) => never;
                                try {
                                    return accept(await read(input));
                                } catch (error) {
                                    if (error instanceof FinderError) return refuse(error.code, {code: error.code, detail: error.detail});
                                    const message = error instanceof Error ? error.message : String(error);
                                    return refuse("read-failed", {code: "read-failed", detail: message});
                                }
                            },
                        },
                    })),
                ],
            };
        },
    }),
]);