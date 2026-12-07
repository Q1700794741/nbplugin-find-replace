/**
 * 自测：不装 NeuroBook 也能跑的检查。
 *
 * 1. 纯函数逐条断言（编译查询、定位、行号列号、上下文、替换串展开、单处与全部替换、零宽命中）。
 * 2. 项目入口用一个内存里的假文件服务跑完整的 search / replace：三种目录形态各一遍，
 *    再跑失败路径（文件夹不存在、读不动、命中已过期、写入冲突）。
 *
 * 跑法：bun scripts/selftest.ts
 */

/** 自带的极简断言：不引 node:assert，自测在任何一台只装了 bun 的机器上都能跑。 */
const assert = {
    ok(value: unknown, message = "期望为真"): void {
        if (!value) throw new Error(message);
    },
    equal<T>(actual: T, expected: T, message = ""): void {
        if (actual !== expected) throw new Error(where(message) + "\n  实际：" + show(actual) + "\n  期望：" + show(expected));
    },
    deepEqual(actual: unknown, expected: unknown, message = ""): void {
        const left = JSON.stringify(actual);
        const right = JSON.stringify(expected);
        if (left !== right) throw new Error(where(message) + "\n  实际：" + left + "\n  期望：" + right);
    },
};

function where(message: string): string {
    return message === "" ? "不一致" : message;
}

function show(value: unknown): string {
    return typeof value === "string" ? JSON.stringify(value) : String(value);
}

import {workspaceFilesKey} from "@notnotype/nb-plugin-sdk/files";
import type {WorkspaceFiles} from "@notnotype/nb-plugin-sdk/files";
import {settingsKey} from "@notnotype/nb-plugin-sdk/settings";

import {projectPlugin} from "../backend/plugin";
import {contextRadius, sourceFolder} from "../shared/contracts";
import {
    MAX_MATCHES,
    MAX_SEGMENTS,
    compileQuery,
    escapeRegExp,
    expandReplacement,
    findMatches,
    offsetInNodes,
    positionOf,
    replaceAllIn,
    replaceAt,
    replacementOf,
    scanSpans,
    segmentText,
    splitBySelection,
} from "../shared/search";
import type {SearchOptions} from "../shared/search";
import {decodeText} from "../shared/encoding";

let checks = 0;

function pass(name: string): void {
    checks += 1;
    console.log("  ok  " + name);
}

const PLAIN: SearchOptions = {caseSensitive: false, wholeWord: false, regex: false};

function patternOf(term: string, options: SearchOptions = PLAIN): RegExp {
    const compiled = compileQuery(term, options);
    if (!compiled.ok) throw new Error("编译失败：" + compiled.code);
    return compiled.pattern;
}

// ---------------------------------------------------------------- 纯函数

assert.equal(escapeRegExp("a.b*c(d)"), "a\\.b\\*c\\(d\\)");
pass("escapeRegExp：正则元字符逐个转义");

const empty = compileQuery("", PLAIN);
assert.equal(empty.ok, false);
assert.equal(empty.ok === false ? empty.code : "", "empty-query");
pass("compileQuery：空查询报 empty-query");

const tooLong = compileQuery("字".repeat(201), PLAIN);
assert.equal(tooLong.ok === false ? tooLong.code : "", "query-too-long");
pass("compileQuery：超过 200 字报 query-too-long");

const bad = compileQuery("(", {...PLAIN, regex: true});
assert.equal(bad.ok === false ? bad.code : "", "bad-regex");
pass("compileQuery：不合法的正则报 bad-regex");

assert.equal(patternOf("夜路").flags, "giu");
assert.equal(patternOf("夜路", {...PLAIN, caseSensitive: true}).flags, "gu");
pass("compileQuery：大小写开关决定 i 标志");

{
    const text = "他推开门，外面下着雨。门开了。";
    const found = findMatches(text, patternOf("门"), 5);
    assert.equal(found.length, 2);
    assert.equal(found[0].start, 3);
    assert.equal(found[0].end, 4);
    assert.equal(found[0].text, "门");
    assert.equal(found[0].before, "他推开");
    assert.equal(found[0].after, "，外面下着");
    assert.equal(found[0].line, 1);
    assert.equal(found[0].column, 4);
    pass("findMatches：偏移、上下文与行列号");
}

{
    const text = "第一行\n第二行有夜路\n第三行";
    const found = findMatches(text, patternOf("夜路"), 4);
    assert.equal(found.length, 1);
    assert.equal(found[0].line, 2);
    assert.equal(found[0].column, 5);
    assert.equal(found[0].before, "第二行有");
    assert.equal(found[0].after, " ⏎ 第三行");
    pass("findMatches：跨行算行号，上下文里的换行压成记号");
}

assert.deepEqual(positionOf("一二\n三四五", 4), {line: 2, column: 2});
assert.deepEqual(positionOf("一二", 2), {line: 1, column: 3});
pass("positionOf：偏移换算成行列");

{
    const text = "夜路 夜路";
    const found = findMatches(text, patternOf("夜路"), 3);
    assert.deepEqual(found.map((item) => [item.start, item.end]), [[0, 2], [3, 5]]);
    pass("findMatches：同一行两处命中，偏移不重叠");
}

{
    const found = findMatches("夜路夜路", patternOf("夜路", {...PLAIN, wholeWord: true}), 3);
    assert.equal(found.length, 0);
    pass("全词匹配：两侧紧挨着汉字时不算命中");
}

{
    const found = findMatches("the cat sat", patternOf("cat", {...PLAIN, wholeWord: true}), 3);
    assert.equal(found.length, 1);
    pass("全词匹配：两侧是空格时命中");
}

{
    const found = findMatches("abc", patternOf("ABC"), 3);
    assert.equal(found.length, 1);
    assert.equal(found[0].text, "abc");
    pass("不区分大小写：命中原文保留原样");
}

{
    const found = findMatches("abc", patternOf("ABC", {...PLAIN, caseSensitive: true}), 3);
    assert.equal(found.length, 0);
    pass("区分大小写：大小写不同就不命中");
}

{
    // 零宽命中：正则 a* 在「bbb」上处处零宽，必须跳过而不是卡死。
    const spans = scanSpans("bbb", patternOf("a*", {...PLAIN, regex: true}), 100);
    assert.equal(spans.length, 0);
    pass("scanSpans：零宽命中被跳过，循环不卡死");
}

{
    const spans = scanSpans("aXaXa", patternOf("a", {...PLAIN, regex: true}), 2);
    assert.equal(spans.length, 2);
    pass("scanSpans：limit 生效，只留前 N 条");
}

assert.equal(replaceAt("abcdef", 2, 4, "XY"), "abXYef");
pass("replaceAt：按偏移切三段再拼回去");

{
    const done = replaceAllIn("夜路尽头是夜路", patternOf("夜路"), "晨光", false);
    assert.equal(done.count, 2);
    assert.equal(done.text, "晨光尽头是晨光");
    pass("replaceAllIn：全部替换，偏移不错位");
}

{
    // 替换串变长也不影响后面的命中：从左到右拼，不回退重算偏移。
    const done = replaceAllIn("a-a-a", patternOf("a"), "bbb", false);
    assert.equal(done.count, 3);
    assert.equal(done.text, "bbb-bbb-bbb");
    pass("replaceAllIn：替换串比命中长时后面的命中不错位");
}

assert.equal(expandReplacement("$1-$2-$&", ["整段", "甲", "乙"], "整段", true), "甲-乙-整段");
assert.equal(expandReplacement("$$1", ["整段"], "整段", true), "$1");
assert.equal(expandReplacement("$1", ["整段", "甲"], "整段", false), "$1");
pass("expandReplacement：$1…$9、$&、$$ 与非正则模式按字面量");

{
    const done = replaceAllIn("2024年", patternOf("(\\d+)年", {...PLAIN, regex: true}), "$1 岁", true);
    assert.equal(done.text, "2024 岁");
    pass("replaceAllIn：正则模式下的捕获组替换");
}

{
    const done = replaceAllIn("aaa", patternOf("a"), "b", false, 2);
    assert.equal(done.count, 2);
    assert.equal(done.text, "bba");
    pass("replaceAllIn：limit 截断时只改前 N 处");
}

{
    const text = "云" + "雨".repeat(50) + "云";
    const found = findMatches(text, patternOf("雨"), 5);
    assert.equal(found[10].before.length, 5);
    assert.equal(found[10].after.length, 5);
    pass("findMatches：上下文按 radius 截断");
}

{
    const found = findMatches("短", patternOf("短"), 40);
    assert.equal(found[0].before, "");
    assert.equal(found[0].after, "");
    pass("findMatches：文本比 radius 短时不越界");
}

{
    assert.equal(MAX_MATCHES, 2000);
    pass("MAX_MATCHES：单次明细上限 2000");
}

assert.equal(decodeText(new TextEncoder().encode("中文")), "中文");
pass("decodeText：UTF-8 正文原样读出");

// ---------------------------------------------------------------- 假文件服务

interface FakeFile {
    readonly kind: "file";
    text?: string;
    bytes?: Uint8Array;
    role?: "body" | "manifest";
    title?: string;
}

interface FakeFolder {
    readonly kind: "dir";
    readonly folder?: "plain" | "content" | "binder";
    readonly entries: Map<string, FakeNode>;
}

type FakeNode = FakeFile | FakeFolder;

function dir(folder: "plain" | "content" | "binder", entries: [string, FakeNode][]): FakeFolder {
    return {kind: "dir", folder, entries: new Map(entries)};
}

function md(text: string, extra: {role?: "body" | "manifest"; title?: string} = {}): FakeFile {
    return {kind: "file", text, ...extra};
}

function resolve(root: FakeFolder, address: string): FakeNode | null {
    const path = address.replace(/^project:\/\//, "").replace(/^\/+|\/+$/g, "");
    let node: FakeNode = root;
    if (path === "") return root;
    for (const segment of path.split("/")) {
        if (node.kind !== "dir") return null;
        const next = node.entries.get(segment);
        if (next === undefined) return null;
        node = next;
    }
    return node;
}

interface FakeFiles {
    readonly files: WorkspaceFiles;
    readonly writes: {address: string; bytes: Uint8Array}[];
    readonly readCalls: string[];
}

/**
 * fakeFiles 的四个开关：
 * - unlistable：这些地址列不出来（模拟目录读不动）。
 * - unreadable：这些地址读不出内容（模拟文件读不动）。
 * - conflictOn：这些地址写入时返回 conflict，模拟「读完之后文件被别人改了」。
 * - failAfter：这些地址先能读，读满 N 次之后才读不动（模拟「扫目录时还好好的，轮到读正文时挂了」）。
 */
function fakeFiles(root: FakeFolder, options: {unlistable?: readonly string[]; unreadable?: readonly string[]; conflictOn?: readonly string[]; failAfter?: Readonly<Record<string, number>>} = {}): FakeFiles {
    const writes: {address: string; bytes: Uint8Array}[] = [];
    const readCalls: string[] = [];
    const readCounts = new Map<string, number>();
    const encoder = new TextEncoder();
    const service = {
        async read(address: string) {
            readCalls.push(address);
            const seen = (readCounts.get(address) ?? 0) + 1;
            readCounts.set(address, seen);
            if (options.unreadable?.includes(address) === true) return {ok: false as const, code: "io-failed", detail: address};
            const budget = options.failAfter?.[address];
            if (budget !== undefined && seen > budget) return {ok: false as const, code: "io-failed", detail: address};
            const node = resolve(root, address);
            if (node === null || node.kind !== "file") return {ok: false as const, code: "not-found", detail: address};
            const bytes = node.bytes !== undefined ? node.bytes : encoder.encode(node.text ?? "");
            return {ok: true as const, value: {bytes, baseline: {hash: "base-" + address}}};
        },
        async list(address: string) {
            if (options.unlistable?.includes(address) === true) return {ok: false as const, code: "list-failed", detail: address};
            const node = resolve(root, address);
            if (node === null || node.kind !== "dir") return {ok: false as const, code: "not-found", detail: address};
            const entries = [...node.entries].map(([name, child]) => child.kind === "dir"
                ? {name, kind: "directory" as const, folder: child.folder ?? "plain"}
                : {name, kind: "file" as const, role: child.role, title: child.title});
            return {ok: true as const, value: {folder: node.folder ?? "plain", entries}};
        },
        async write(address: string, content: string | Uint8Array, commit?: {expect?: unknown}) {
            if (options.conflictOn?.includes(address) === true) return {ok: false as const, code: "conflict", detail: "已被别人改过"};
            // 条件写：expect 必须带上读文件时拿到的 baseline，否则视作冲突。
            if (commit !== undefined && typeof commit.expect === "object" && commit.expect !== null) {
                const expect = commit.expect as {hash?: string};
                if (expect.hash !== "base-" + address) return {ok: false as const, code: "conflict", detail: "baseline 不对"};
            }
            const bytes = typeof content === "string" ? encoder.encode(content) : content;
            writes.push({address, bytes});
            const segments = address.replace(/^project:\/\//, "").split("/");
            const name = segments.pop() as string;
            let node: FakeFolder = root;
            for (const segment of segments) {
                const next = node.entries.get(segment);
                if (next === undefined || next.kind !== "dir") {
                    const created = dir("plain", []);
                    node.entries.set(segment, created);
                    node = created;
                } else node = next;
            }
            node.entries.set(name, {kind: "file", bytes});
            return {ok: true as const, value: {baseline: {hash: "next-" + address}}};
        },
        async group(_info: unknown, run: (scoped: unknown) => Promise<unknown>) {
            return run(service);
        },
    };
    return {files: service as unknown as WorkspaceFiles, writes, readCalls};
}

interface SettingsValues {
    readonly sourceFolder: string;
    readonly contextRadius: number;
}

const DEFAULTS: SettingsValues = {sourceFolder: "正文", contextRadius: 40};

function fakeSettings(values: SettingsValues) {
    return {
        get(setting: unknown) {
            if (setting === sourceFolder) return values.sourceFolder;
            if (setting === contextRadius) return values.contextRadius;
            throw new Error("未知设置项");
        },
    };
}

const okValue = <T>(value: T) => ({ok: true as const, value});
const failValue = (code: string, detail: unknown) => ({ok: false as const, code, detail});

interface Facade {
    readonly methods: Record<string, (input: unknown, helpers: unknown) => Promise<unknown>>;
}

interface Provision {
    readonly provision: {readonly facade: (consumer: unknown) => Facade};
}

type Call = (input?: unknown) => Promise<{ok: boolean; value?: unknown; code?: string; detail?: unknown}>;

interface App {
    readonly writes: {address: string; bytes: Uint8Array}[];
    readonly readCalls: string[];
    readonly search: Call;
    readonly replace: Call;
    readonly read: Call;
}

/** 按项目入口的 activate 产出一个远程门面：与内核调用时走的是同一段代码。 */
async function activate(
    root: FakeFolder,
    overrides: Partial<SettingsValues> = {},
    filesOptions: {unlistable?: readonly string[]; unreadable?: readonly string[]; conflictOn?: readonly string[]; failAfter?: Readonly<Record<string, number>>} = {},
): Promise<App> {
    const {files, writes, readCalls} = fakeFiles(root, filesOptions);
    const settings = fakeSettings({...DEFAULTS, ...overrides});
    const services = new Map<unknown, unknown>([[workspaceFilesKey, files], [settingsKey, settings]]);
    const found = projectPlugin.entries.find((item) => item.location === "project");
    if (found === undefined) throw new Error("项目入口不存在");
    const entry = found;
    const output = await entry.activate({
        plugin: projectPlugin.id,
        services: {require: (key: unknown) => { const hit = services.get(key); if (hit === undefined) throw new Error("缺服务"); return hit; }},
        signal: new AbortController().signal,
        onStop: () => undefined,
    } as never);
    const provision = (output as unknown as {remote: Provision[]}).remote[0];
    assert.ok(provision !== undefined, "项目入口交出了 finder");
    const implementation = provision.provision.facade({});
    const call = (name: string): Call => async (input: unknown = {}) => implementation.methods[name]!(input, {ok: okValue, fail: failValue}) as never;
    return {writes, readCalls, search: call("search"), replace: call("replace"), read: call("read")};
}

function query(term: string, options: Partial<SearchOptions> = {}) {
    return {term, caseSensitive: false, wholeWord: false, regex: false, ...options};
}

function unwrap<T>(result: {ok: boolean; value?: unknown; code?: string}): T {
    if (!result.ok) throw new Error("期望成功，实际：" + result.code);
    return result.value as T;
}

function codeOf(result: {ok: boolean; code?: string}): string {
    return result.ok ? "" : (result.code ?? "");
}

interface SearchValue {
    readonly folder: string;
    readonly kind: string;
    readonly chapters: {order: number; title: string; address: string; count: number}[];
    readonly matches: {index: number; address: string; chapterTitle: string; chapterOrder: number; start: number; end: number; line: number; column: number; before: string; text: string; after: string}[];
    readonly total: number;
    readonly truncated: boolean;
    readonly warnings: string[];
}

interface ReplaceValue {
    readonly files: {address: string; title: string; count: number}[];
    readonly total: number;
    readonly truncated: boolean;
}

function fileText(root: FakeFolder, address: string): string {
    const node = resolve(root, address);
    if (node === null || node.kind !== "file") throw new Error("没有这个文件：" + address);
    return node.bytes !== undefined ? new TextDecoder("utf-8").decode(node.bytes) : (node.text ?? "");
}

// ---------------------------------------------------------------- 普通文件夹

{
    const root = dir("plain", [
        ["正文", dir("plain", [
            ["第1章 初到.md", md("# 初到青石镇\n\n他挑着担子走过石桥。\n")],
            ["第2章 夜路.md", md("## 夜路\n\n灯笼灭了两回。\n")],
            ["第10章 归.md", md("没有标题的一章。\n")],
            ["番外", dir("plain", [["小记.md", md("# 小记\n\n夜路的后记。\n")]])],
        ])],
        ["封面.md", md("# 封面\n\n夜路不该被算进来。\n")],
    ]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.folder, "正文");
    assert.equal(found.kind, "plain");
    assert.equal(found.total, 2);
    assert.equal(found.truncated, false);
    assert.deepEqual(found.chapters.map((chapter) => [chapter.order, chapter.title, chapter.count]), [
        [1, "初到青石镇", 0],
        [2, "夜路", 1],
        [3, "归", 0],
        [4, "小记", 1],
    ]);
    pass("普通文件夹：章名取正文标题，命中数按章统计，正文外的 md 不算");

    const first = found.matches[0];
    assert.equal(first.address, "project://正文/第2章 夜路.md");
    assert.equal(first.chapterTitle, "夜路");
    assert.equal(first.line, 1);
    assert.equal(first.column, 4);
    assert.equal(first.text, "夜路");
    pass("普通文件夹：命中带章节、行号、列号与地址");

    assert.equal(found.matches[0].index, 1);
    assert.equal(found.matches[1].index, 2);
    pass("普通文件夹：命中按章序连续编号");

    const none = unwrap<SearchValue>(await app.search(query("不存在的词")));
    assert.equal(none.total, 0);
    assert.equal(none.matches.length, 0);
    pass("普通文件夹：没有命中时返回空清单");
}

{
    const root = dir("plain", [
        ["正文", dir("plain", [
            ["第1章.md", md("# 一\n\n夜路漫漫。\n")],
            ["第2章.md", md("# 二\n\n夜路尽头。\n")],
        ])],
    ]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    const hit = found.matches[0];
    const done = unwrap<ReplaceValue>(await app.replace({
        ...query("夜路"),
        replacement: "晨光",
        scope: "one",
        address: hit.address,
        start: hit.start,
        end: hit.end,
    }));
    assert.equal(done.total, 1);
    assert.deepEqual(done.files.map((file) => [file.address, file.count]), [["project://正文/第1章.md", 1]]);
    assert.equal(app.writes.length, 1);
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n晨光漫漫。\n");
    assert.equal(fileText(root, "project://正文/第2章.md"), "# 二\n\n夜路尽头。\n");
    pass("单处替换：只改点的那一处，另一章原样");
}

{
    const root = dir("plain", [
        ["正文", dir("plain", [
            ["第1章.md", md("# 一\n\n夜路漫漫，夜路长。\n")],
            ["第2章.md", md("# 二\n\n夜路尽头。\n")],
            ["第3章.md", md("# 三\n\n没有这个词。\n")],
        ])],
    ]);
    const app = await activate(root);
    const done = unwrap<ReplaceValue>(await app.replace({...query("夜路"), replacement: "晨光", scope: "all"}));
    assert.equal(done.total, 3);
    assert.equal(done.files.length, 2);
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n晨光漫漫，晨光长。\n");
    assert.equal(fileText(root, "project://正文/第2章.md"), "# 二\n\n晨光尽头。\n");
    assert.equal(app.writes.length, 2, "没有命中的章节不写");
    pass("全部替换：每章各换各的，没有命中的章节不写");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    const hit = found.matches[0];
    const stale = await app.replace({
        ...query("夜路"),
        replacement: "晨光",
        scope: "one",
        address: hit.address,
        start: hit.start + 5,
        end: hit.end + 5,
    });
    assert.equal(codeOf(stale), "stale-match");
    assert.equal(app.writes.length, 0);
    pass("单处替换：偏移上的命中已经不是那一段时报 stale-match，不写文件");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {}, {conflictOn: ["project://正文/第1章.md"]});
    const done = await app.replace({...query("夜路"), replacement: "晨光", scope: "all"});
    assert.equal(codeOf(done), "write-failed");
    pass("替换：写回冲突时报 write-failed");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const missing = await app.replace({...query("夜路"), replacement: "晨光", scope: "one"});
    assert.equal(codeOf(missing), "stale-match");
    pass("单处替换：没给定位信息时报 stale-match");
}

// ---------------------------------------------------------------- 内容文件夹

{
    const root = dir("plain", [
        ["正文.content", dir("content", [
            ["00001-初到", dir("content", [["index.md", md("# 初到\n\n夜路在前面。\n", {role: "body"})]])],
            ["00002-归途", dir("content", [["index.md", md("# 归途\n\n夜路走完了。\n", {role: "body"})]])],
        ])],
    ]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.kind, "content");
    assert.equal(found.total, 2);
    assert.deepEqual(found.matches.map((hit) => hit.address), [
        "project://正文.content/00001-初到/index.md",
        "project://正文.content/00002-归途/index.md",
    ]);
    pass("内容文件夹：正文是节点里的 index.md，地址带上节点目录");

    const done = unwrap<ReplaceValue>(await app.replace({...query("夜路"), replacement: "晨光", scope: "all"}));
    assert.equal(done.total, 2);
    assert.equal(fileText(root, "project://正文.content/00001-初到/index.md"), "# 初到\n\n晨光在前面。\n");
    pass("内容文件夹：替换写回节点里的 index.md");
}

// ---------------------------------------------------------------- 活页夹

{
    const binder = [
        "<binder nextId=\"3\">",
        "  <group title=\"第一卷\">",
        "    <chapter id=\"1\" title=\"夜路\"/>",
        "    <chapter id=\"2\" title=\"归途\"/>",
        "  </group>",
        "</binder>",
    ].join("\n");
    const root = dir("plain", [
        ["正文.binder", dir("binder", [
            ["binder.xml", md(binder)],
            ["00002-归途.md", md("# 归途\n\n夜路走完了。\n")],
            ["00001-夜路.md", md("# 夜路\n\n夜路漫漫。\n")],
        ])],
    ]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.kind, "binder");
    assert.deepEqual(found.chapters.map((chapter) => chapter.title), ["夜路", "归途"]);
    assert.deepEqual(found.matches.map((hit) => hit.address), [
        "project://正文.binder/00001-夜路.md",
        "project://正文.binder/00001-夜路.md",
        "project://正文.binder/00002-归途.md",
    ]);
    pass("活页夹：章名与章序取 binder.xml，不是文件名顺序");

    const done = unwrap<ReplaceValue>(await app.replace({...query("夜路"), replacement: "晨光", scope: "all"}));
    assert.equal(done.total, 3);
    assert.deepEqual(done.files.map((file) => file.title), ["夜路", "归途"]);
    pass("活页夹：替换回执按清单顺序列章名");
}

// ---------------------------------------------------------------- 失败路径

{
    const root = dir("plain", [["别的", dir("plain", [["第1章.md", md("# 一\n")]])]]);
    const app = await activate(root);
    const missing = await app.search(query("夜路"));
    assert.equal(codeOf(missing), "folder-missing");
    pass("找不到正文目录时报 folder-missing");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {sourceFolder: "  正文  "});
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.total, 1);
    pass("设置里的目录名前后有空格也能找到");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {sourceFolder: "正文目录"});
    const missing = await app.search(query("夜路"));
    assert.equal(codeOf(missing), "folder-missing");
    pass("目录名不同时报 folder-missing");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const empty = await app.search(query(""));
    assert.equal(codeOf(empty), "empty-query");
    const bad = await app.search(query("(", {regex: true}));
    assert.equal(codeOf(bad), "bad-regex");
    pass("空查询与坏正则各报自己的码");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {}, {unlistable: ["project://"]});
    const failed = await app.search(query("夜路"));
    assert.equal(codeOf(failed), "folder-missing");
    pass("项目根列不出来时报 folder-missing");

    const inner = await activate(root, {}, {unlistable: ["project://正文"]});
    const found = unwrap<SearchValue>(await inner.search(query("夜路")));
    assert.equal(found.total, 0);
    assert.equal(found.warnings.length, 1);
    pass("正文目录列不出来：没有章节可查，目录地址记进 warnings");
}

{
    const root = dir("plain", [["正文", dir("plain", [])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.total, 0);
    assert.equal(found.chapters.length, 0);
    const done = await app.replace({...query("夜路"), replacement: "晨光", scope: "all"});
    assert.equal(codeOf(done), "no-chapters");
    pass("空正文目录：查找给空清单，替换报 no-chapters");
}

{
    const root = dir("plain", [
        ["正文", dir("plain", [
            ["第1章.md", md("# 一\n\n夜路。\n")],
            ["读不动.md", md("# 二\n\n夜路。\n")],
        ])],
    ]);
    const app = await activate(root, {}, {unreadable: ["project://正文/读不动.md"]});
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.total, 1);
    assert.equal(found.chapters.length, 1);
    assert.equal(found.warnings.length, 1);
    assert.equal(found.warnings[0], "project://正文/读不动.md");
    pass("读不动的章节跳过并记进 warnings");
}

{
    // 读不到的文件不参与替换，也不写。
    const root = dir("plain", [
        ["正文", dir("plain", [
            ["第1章.md", md("# 一\n\n夜路。\n")],
            ["读不动.md", md("# 二\n\n夜路。\n")],
        ])],
    ]);
    const app = await activate(root, {}, {unreadable: ["project://正文/读不动.md"]});
    const done = unwrap<ReplaceValue>(await app.replace({...query("夜路"), replacement: "晨光", scope: "all"}));
    assert.equal(done.total, 1);
    assert.equal(done.files.length, 1);
    assert.equal(app.writes.length, 1);
    pass("替换时读不动的章节跳过，只写读得到的");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.matches[0].before.length <= 40, true);
    pass("上下文长度取设置里的 contextRadius");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {contextRadius: 5});
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.matches[0].before, "# 一 ⏎  ⏎ ");
    pass("contextRadius 改小后上下文跟着变短");
}

{
    // 写回一律是 UTF-8 且不带 BOM。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    await app.replace({...query("夜路"), replacement: "晨光", scope: "all"});
    const bytes = app.writes[0].bytes;
    assert.equal(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, false);
    assert.equal(new TextDecoder("utf-8").decode(bytes), "# 一\n\n晨光。\n");
    pass("写回是 UTF-8，不带 BOM");
}

{
    // 替换串里的 $ 在非正则模式下必须按字面量写进文件。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    await app.replace({...query("夜路"), replacement: "$1&$", scope: "all"});
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n$1&$。\n");
    pass("非正则模式：替换串里的 $ 按字面量写入");
}

{
    // 正则模式的单处替换也要展开捕获组。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n2024年。\n")]])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("(\\d+)年", {regex: true})));
    const hit = found.matches[0];
    await app.replace({
        ...query("(\\d+)年", {regex: true}),
        replacement: "$1 岁",
        scope: "one",
        address: hit.address,
        start: hit.start,
        end: hit.end,
    });
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n2024 岁。\n");
    pass("正则模式：单处替换也展开捕获组");
}

{
    // 替换成空串等于删掉这一段。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路漫漫。\n")]])]]);
    const app = await activate(root);
    await app.replace({...query("夜路"), replacement: "", scope: "all"});
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n漫漫。\n");
    pass("替换串留空：把命中删掉");
}

{
    // 替换成同一个词：内容没变就不该写文件。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const done = unwrap<ReplaceValue>(await app.replace({...query("夜路"), replacement: "夜路", scope: "all"}));
    assert.equal(done.total, 0);
    assert.equal(app.writes.length, 0);
    pass("替换后内容没变就不写文件");
}

{
    // 查找只读：不该产生任何写入。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    await app.search(query("夜路"));
    assert.equal(app.writes.length, 0);
    pass("查找是只读，不产生写入");
}

{
    // 替换完再查，命中数应当相应减少。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路，夜路。\n")]])]]);
    const app = await activate(root);
    await app.replace({...query("夜路"), replacement: "晨光", scope: "all"});
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.total, 0);
    const again = unwrap<SearchValue>(await app.search(query("晨光")));
    assert.equal(again.total, 2);
    pass("替换后重新查找：旧词没了，新词出现");
}

{
    // 大小写开关要一路传到后端。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\nThe End。\n")]])]]);
    const app = await activate(root);
    const loose = unwrap<SearchValue>(await app.search(query("the end")));
    assert.equal(loose.total, 1);
    const strict = unwrap<SearchValue>(await app.search(query("the end", {caseSensitive: true})));
    assert.equal(strict.total, 0);
    pass("大小写开关一路传到后端");
}

{
    // 全词开关要一路传到后端。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路漫漫。\n")]])]]);
    const app = await activate(root);
    const loose = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(loose.total, 1);
    const whole = unwrap<SearchValue>(await app.search(query("夜路", {wholeWord: true})));
    assert.equal(whole.total, 0);
    pass("全词开关一路传到后端");
}

{
    // 章名取正文第一个标题；没有标题时取文件名。
    const root = dir("plain", [["正文", dir("plain", [
        ["第1章.md", md("## 夜路\n\n正文。\n")],
        ["第2章 没标题.md", md("正文里没有标题。\n")],
    ])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("正文")));
    assert.deepEqual(found.chapters.map((chapter) => chapter.title), ["夜路", "没标题"]);
    pass("章名：先取正文第一个标题，没有时取文件名");
}

{
    // 只收 md / markdown / mdown，别的不算章节。
    const root = dir("plain", [["正文", dir("plain", [
        ["第1章.md", md("# 一\n\n夜路。\n")],
        ["笔记.txt", md("夜路不该被算进来。\n")],
        ["草稿.markdown", md("# 草稿\n\n夜路。\n")],
    ])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(found.total, 2);
    assert.deepEqual(found.chapters.map((chapter) => chapter.address), [
        "project://正文/第1章.md",
        "project://正文/草稿.markdown",
    ]);
    pass("只收 md / markdown / mdown，其余文件不当章节");
}

{
    // 章序按章号排，不按拼音。
    const root = dir("plain", [["正文", dir("plain", [
        ["第10章.md", md("# 十\n\n夜路。\n")],
        ["第2章.md", md("# 二\n\n夜路。\n")],
        ["第1章.md", md("# 一\n\n夜路。\n")],
    ])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.deepEqual(found.chapters.map((chapter) => chapter.title), ["一", "二", "十"]);
    pass("章序按章号排，不按拼音");
}

{
    // 分卷括注：第五章（上）（中）（下）要按上中下排。
    const root = dir("plain", [["正文", dir("plain", [
        ["第五章（下）.md", md("# 下\n\n夜路。\n")],
        ["第五章（上）.md", md("# 上\n\n夜路。\n")],
        ["第五章（中）.md", md("# 中\n\n夜路。\n")],
    ])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.deepEqual(found.chapters.map((chapter) => chapter.title), ["上", "中", "下"]);
    pass("分卷括注：上中下按分卷序排");
}

{
    // GBK 存的正文也要能查：读文件走 decodeText。
    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", {kind: "file", bytes: gbk}]])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("中文")));
    assert.equal(found.total, 1);
    pass("GBK 存的正文也能查（读文件走编码识别）");
}

// ---------------------------------------------------------------- 面板正文与划选（0.2.0）

{
    assert.equal(MAX_SEGMENTS, 4000);
    pass("MAX_SEGMENTS：正文最多切成 4000 段");
}

{
    const segments = segmentText("夜路尽头是夜路", [{start: 0, end: 2}, {start: 5, end: 7}]);
    assert.deepEqual(segments.map((item) => [item.text, item.hit]), [["夜路", 0], ["尽头是", -1], ["夜路", 1]]);
    assert.equal(segments.map((item) => item.text).join(""), "夜路尽头是夜路");
    pass("segmentText：命中单独成段，拼回去还是原文");
}

{
    // 重叠与越界的命中必须跳过，宁可少高亮也不能把文字拼错。
    const segments = segmentText("abcdef", [{start: 1, end: 4}, {start: 2, end: 5}, {start: 8, end: 9}, {start: 5, end: 5}]);
    assert.equal(segments.map((item) => item.text).join(""), "abcdef");
    assert.deepEqual(segments.map((item) => item.hit), [-1, 0, -1]);
    pass("segmentText：重叠、越界与零宽的命中被跳过，文字不丢");
}

{
    assert.equal(segmentText("", []).length, 1);
    pass("segmentText：空正文也给一段，界面不会渲染成空循环");
}

{
    assert.equal(offsetInNodes([3, 4, 5], 1, 2), 5);
    assert.equal(offsetInNodes([3, 4, 5], 0, 0), 0);
    assert.equal(offsetInNodes([3, 4, 5], 3, 0), -1);
    assert.equal(offsetInNodes([3, 4, 5], 1, 99), 7);
    pass("offsetInNodes：节点内偏移换算成整体偏移，越界与超长都守住边界");
}

assert.equal(replacementOf("", "晨光"), "晨光");
assert.equal(replacementOf("朝霞", "晨光"), "朝霞");
assert.equal(replacementOf("", ""), "");
pass("replacementOf：划选后敲的字优先，没敲才退回「替换为」；两者都空就是删除");

{
    // 划中的那段要自己画出来：原生选区在焦点移进输入框之后就不显示高亮了。
    const base = segmentText("夜路尽头是夜路", [{start: 0, end: 2}, {start: 5, end: 7}]);
    const marked = splitBySelection(base, 2, 5);
    assert.deepEqual(marked.map((item) => [item.text, item.selected]), [["夜路", false], ["尽头是", true], ["夜路", false]]);
    assert.equal(marked.map((item) => item.text).join(""), "夜路尽头是夜路");
    pass("splitBySelection：划中的段单独高亮，拼回去还是原文");
}

{
    // 划选落在段中间：段要按划选边界切开，只高亮划中的那一截。
    const base = segmentText("夜路尽头是夜路", [{start: 0, end: 2}, {start: 5, end: 7}]);
    const marked = splitBySelection(base, 3, 6);
    assert.deepEqual(marked.map((item) => [item.text, item.selected]), [["夜路", false], ["尽", false], ["头是", true], ["夜", true], ["路", false]]);
    assert.equal(marked.map((item) => item.text).join(""), "夜路尽头是夜路");
    pass("splitBySelection：划选落在段中间时切开，只高亮划中的那一截");
}

{
    // 划选跨过命中词：命中底色与划选高亮要同时在，不能互相吃掉。
    const base = segmentText("夜路尽头是夜路", [{start: 0, end: 2}]);
    const marked = splitBySelection(base, 1, 3);
    assert.deepEqual(marked.map((item) => [item.text, item.hit, item.selected]), [["夜", 0, false], ["路", 0, true], ["尽", -1, true], ["头是夜路", -1, false]]);
    pass("splitBySelection：划选跨过命中词时，两层高亮并存");
}

{
    // 没划选 / 越界 / 空段：原样返回，只是全都不带高亮。
    const base = segmentText("abcdef", [{start: 0, end: 2}]);
    assert.deepEqual(splitBySelection(base, -1, -1).map((item) => item.selected), [false, false]);
    assert.deepEqual(splitBySelection(base, 3, 3).map((item) => item.selected), [false, false]);
    assert.deepEqual(splitBySelection(base, 0, 99).map((item) => item.selected), [true, true]);
    pass("splitBySelection：没划选与空段不标高亮，越界按全文处理");
}

{
    const root = dir("plain", [["正文", dir("plain", [
        ["第1章.md", md("# 一\n\n夜路漫漫。\n")],
        ["第2章.md", md("# 二\n\n归途。\n")],
    ])]]);
    const app = await activate(root);
    const got = unwrap<{address: string; title: string; text: string; truncated: boolean}>(await app.read({address: "project://正文/第2章.md"}));
    assert.equal(got.address, "project://正文/第2章.md");
    assert.equal(got.title, "二");
    assert.equal(got.text, "# 二\n\n归途。\n");
    assert.equal(got.truncated, false);
    assert.equal(app.writes.length, 0);
    pass("read：按地址读出一章正文，带章名，且只读不写");
}

{
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const missing = await app.read({address: "project://正文/不存在.md"});
    assert.equal(codeOf(missing), "not-a-chapter");
    // 只读章节表里的地址：读不动的章节在扫目录时就被跳过了，不在表里，按 not-a-chapter 挡住。
    const unreadable = await activate(root, {}, {unreadable: ["project://正文/第1章.md"]});
    const skipped = await unreadable.read({address: "project://正文/第1章.md"});
    assert.equal(codeOf(skipped), "not-a-chapter");
    pass("read：地址不在章节表就报 not-a-chapter，不给读章节表之外的文件");
}

{
    // 扫目录时读得到（章名要读一次），轮到面板读正文时读不动：这条才走 read-failed。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {}, {failAfter: {"project://正文/第1章.md": 1}});
    const failed = await app.read({address: "project://正文/第1章.md"});
    assert.equal(codeOf(failed), "read-failed");
    pass("read：章节在表里但正文读不出来时报 read-failed");
}

{
    // 划选替换：不经过查找，直接把正文里的一段字面量换掉。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路漫漫。\n")]])]]);
    const app = await activate(root);
    const body = "# 一\n\n夜路漫漫。\n";
    const start = body.indexOf("夜路");
    const done = unwrap<ReplaceValue>(await app.replace({
        ...query(""),
        replacement: "晨光",
        scope: "span",
        address: "project://正文/第1章.md",
        start,
        end: start + 2,
        text: "夜路",
    }));
    assert.equal(done.total, 1);
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n晨光漫漫。\n");
    pass("划选替换：不查词也能改，划出的那段被换掉");
}

{
    // 0.2.4：不划词，直接点正文里查到的那个词来改——走的是同一条 span 通道。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路漫漫。\n")]])]]);
    const app = await activate(root);
    const found = unwrap<SearchValue>(await app.search(query("夜路")));
    const hit = found.matches[0];
    assert.ok(hit !== undefined, "应该查到一处");
    // 点中的词必须与正文逐字对得上才让改（防期间被改过）。
    assert.equal(hit.text, "夜路");
    const done = unwrap<ReplaceValue>(await app.replace({
        ...query("夜路"),
        replacement: "晨光",
        scope: "span",
        address: hit.address,
        start: hit.start,
        end: hit.end,
        text: hit.text,
    }));
    assert.equal(done.total, 1);
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n晨光漫漫。\n");
    pass("点命中词直接改：不划词也能把那个词换掉");
}

{
    // 0.2.4：改完后重查，命中偏移跟着变，光标要落在同一章里改后那段之后的那一处，
    // 而不是把光标弹回全书第一处。
    const root = dir("plain", [["正文", dir("plain", [
        ["第1章.md", md("# 一\n\n夜路漫漫，夜路又夜路。\n")],
    ])]]);
    const app = await activate(root);
    const before = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(before.total, 3);
    const second = before.matches[1];
    await app.replace({
        ...query("夜路"),
        replacement: "晨光",
        scope: "one",
        address: second.address,
        start: second.start,
        end: second.end,
    });
    const after = unwrap<SearchValue>(await app.search(query("夜路")));
    assert.equal(after.total, 2);
    // 改后那一段之后的下一处仍在同一章；正文里已经是「晨光」。
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n夜路漫漫，晨光又夜路。\n");
    const sameChapter = after.matches.filter((item) => item.address === second.address);
    assert.equal(sameChapter.length, 2);
    const afterChanged = sameChapter.find((item) => item.start >= second.start + 2);
    if (afterChanged === undefined) throw new Error("改后那一段之后应该还有一处");
    assert.equal(afterChanged.text, "夜路");
    pass("改完后重查：偏移更新，改后那段之后的下一处还在同一章里");
}

{
    // 划选替换按字面量写：$1 就是字面的 $1。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const body = "# 一\n\n夜路。\n";
    const start = body.indexOf("夜路");
    await app.replace({
        ...query(""),
        replacement: "$1",
        scope: "span",
        address: "project://正文/第1章.md",
        start,
        end: start + 2,
        text: "夜路",
    });
    assert.equal(fileText(root, "project://正文/第1章.md"), "# 一\n\n$1。\n");
    pass("划选替换：替换串里的 $ 按字面量写入，不展开捕获组");
}

{
    // 正文在这期间被改过：划选的那段已经不是原来那段，必须报 stale-match 且不写文件。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const stale = await app.replace({
        ...query(""),
        replacement: "晨光",
        scope: "span",
        address: "project://正文/第1章.md",
        start: 5,
        end: 7,
        text: "归途",
    });
    assert.equal(codeOf(stale), "stale-match");
    assert.equal(app.writes.length, 0);
    pass("划选替换：那一段已不是划出来的文字时报 stale-match，不写文件");
}

{
    // 越界与缺参数都要拦住，不能去改文件外的位置。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root);
    const outside = await app.replace({
        ...query(""), replacement: "晨光", scope: "span",
        address: "project://正文/第1章.md", start: 0, end: 999, text: "夜路",
    });
    assert.equal(codeOf(outside), "stale-match");
    const noText = await app.replace({
        ...query(""), replacement: "晨光", scope: "span",
        address: "project://正文/第1章.md", start: 5, end: 7,
    });
    assert.equal(codeOf(noText), "stale-match");
    assert.equal(app.writes.length, 0);
    pass("划选替换：越界与缺少划选文字都报 stale-match，不写文件");
}

{
    // 划选替换也要走条件写：期间被别人改过就整章不动。
    const root = dir("plain", [["正文", dir("plain", [["第1章.md", md("# 一\n\n夜路。\n")]])]]);
    const app = await activate(root, {}, {conflictOn: ["project://正文/第1章.md"]});
    const body = "# 一\n\n夜路。\n";
    const start = body.indexOf("夜路");
    const done = await app.replace({
        ...query(""), replacement: "晨光", scope: "span",
        address: "project://正文/第1章.md", start, end: start + 2, text: "夜路",
    });
    assert.equal(codeOf(done), "write-failed");
    pass("划选替换：写回冲突时报 write-failed");
}

console.log("通过了 " + checks + " 项检查");
