/**
 * 插件的合同：身份、设置项、远程服务（项目入口提供、窗口调用）。
 *
 * 查找与替换都要读写 project:// 下的正文 md，只有项目实例拿得到文件服务，所以真正的活放在
 * backend/plugin.ts，窗口只通过这里的 finder 远程服务调用。合同把输入输出与失败码写死，
 * 两边都按它核对，失败一律走结构化结果，不抛业务异常。
 */

import {Type} from "typebox";
import type {Static} from "typebox";
import {definePlugin, remoteService} from "@notnotype/nb-plugin-sdk";
import {section, setting} from "@notnotype/nb-plugin-sdk/settings";
import {pluginText} from "@notnotype/nb-plugin-sdk/text";

/** 插件身份：id 是 publisher.name，版本号必须与 package.json 的 version 一致。 */
export const plugin = definePlugin({
    id: "nb.find-replace",
    version: "0.5.13",
    locations: ["project", "browser"],
});

/** 文字引用：键必须在 locales/zh-CN.json 里存在。 */
const text = pluginText<typeof import("../locales/zh-CN.json")>(plugin.id);

export const mainSection = section(plugin, {
    name: "main",
    icon: "i-lucide-search",
    groups: [{id: "source"}],
});

/** 正文目录名：与导出插件同一套识别逻辑（正文 / 正文.content / 正文.binder）。 */
export const sourceFolder = setting(plugin, {
    name: "sourceFolder",
    schema: Type.String({minLength: 1, maxLength: 60}),
    default: "正文",
    description: text("settings.sourceFolder.description"),
    applies: "now",
    section: mainSection,
    group: "source",
});

/** 命中列表里显示多少个上下文字符。 */
export const contextRadius = setting(plugin, {
    name: "contextRadius",
    schema: Type.Integer({minimum: 5, maximum: 200}),
    default: 40,
    description: text("settings.contextRadius.description"),
    applies: "now",
    section: mainSection,
    group: "source",
});

const Empty = Type.Object({}, {additionalProperties: false});

export const FailureSchema = Type.Object(
    {code: Type.String(), detail: Type.String()},
    {additionalProperties: false},
);

/** 一次命中的全部信息：窗口靠它显示、跳转与替换，后端靠 start/end 定位。 */
export const MatchSchema = Type.Object(
    {
        index: Type.Integer({minimum: 1}),
        address: Type.String(),
        chapterTitle: Type.String(),
        chapterOrder: Type.Integer({minimum: 1}),
        start: Type.Integer({minimum: 0}),
        end: Type.Integer({minimum: 0}),
        line: Type.Integer({minimum: 1}),
        column: Type.Integer({minimum: 1}),
        before: Type.String(),
        text: Type.String(),
        after: Type.String(),
    },
    {additionalProperties: false},
);

export const ChapterSchema = Type.Object(
    {
        order: Type.Integer({minimum: 1}),
        title: Type.String(),
        address: Type.String(),
        count: Type.Integer({minimum: 0}),
    },
    {additionalProperties: false},
);

export const SearchSchema = Type.Object(
    {
        folder: Type.String(),
        kind: Type.Union([Type.Literal("plain"), Type.Literal("content"), Type.Literal("binder")]),
        chapters: Type.Array(ChapterSchema),
        matches: Type.Array(MatchSchema),
        total: Type.Integer({minimum: 0}),
        truncated: Type.Boolean(),
        warnings: Type.Array(Type.String()),
    },
    {additionalProperties: false},
);

/** 查找选项：三个开关随请求走，不进设置页——它们是「这一次怎么找」，不是这本书的偏好。 */
export const QuerySchema = Type.Object(
    {
        term: Type.String({maxLength: 200}),
        caseSensitive: Type.Boolean(),
        wholeWord: Type.Boolean(),
        regex: Type.Boolean(),
    },
    {additionalProperties: false},
);

export const SearchInput = QuerySchema;

/**
 * 替换请求，三种范围：
 * - scope=one：替换「查找」命中的某一处，要给出 address/start/end（那一段必须仍是查出来的那个词）。
 * - scope=all：按「查找」全文替换。
 * - scope=span：替换用户在面板里用鼠标划出来的一段，要给出 address/start/end 与 text；
 *   text 必须与正文里那一段逐字相同，否则报 stale-match。替换串按字面量用，不展开 $1。
 * - scope=edit：面板里的整章编辑面写回一处改动，给出 address/start/before 与 replacement。
 *   before 是磁盘上 [start, start+before.length) 那一段，必须逐字相同；replacement 是改后的字。
 *   before 为空就是纯插入（start 处插入），replacement 为空就是纯删除——span 通道做不到这两种，
 *   所以编辑面必须走这一条。替换串按字面量用。
 */
export const ReplaceInput = Type.Object(
    {
        term: Type.String({maxLength: 200}),
        replacement: Type.String({maxLength: 5000}),
        caseSensitive: Type.Boolean(),
        wholeWord: Type.Boolean(),
        regex: Type.Boolean(),
        scope: Type.Union([Type.Literal("one"), Type.Literal("all"), Type.Literal("span"), Type.Literal("edit")]),
        address: Type.Optional(Type.String({maxLength: 500})),
        start: Type.Optional(Type.Integer({minimum: 0})),
        end: Type.Optional(Type.Integer({minimum: 0})),
        text: Type.Optional(Type.String({maxLength: 5000})),
        before: Type.Optional(Type.String({maxLength: 400000})),
    },
    {additionalProperties: false},
);

/** 读一章正文：面板里要真看到内容，才能划选着改。 */
export const ReadInput = Type.Object(
    {address: Type.String({maxLength: 500})},
    {additionalProperties: false},
);

/** 一次最多带回多少个字符：超长的章节截断，并标明 truncated（截断之后的偏移不可用）。 */
export const READ_LIMIT = 400000;

export const ReadSchema = Type.Object(
    {
        address: Type.String(),
        title: Type.String(),
        text: Type.String(),
        truncated: Type.Boolean(),
    },
    {additionalProperties: false},
);

export const ReplacedFileSchema = Type.Object(
    {
        address: Type.String(),
        title: Type.String(),
        count: Type.Integer({minimum: 0}),
    },
    {additionalProperties: false},
);

export const ReplaceSchema = Type.Object(
    {
        files: Type.Array(ReplacedFileSchema),
        total: Type.Integer({minimum: 0}),
        truncated: Type.Boolean(),
    },
    {additionalProperties: false},
);

export type Match = Static<typeof MatchSchema>;
export type ChapterHit = Static<typeof ChapterSchema>;
export type SearchResult = Static<typeof SearchSchema>;
export type SearchRequest = Static<typeof SearchInput>;
export type ReplaceRequest = Static<typeof ReplaceInput>;
export type Replaced = Static<typeof ReplaceSchema>;
export type ReadRequest = Static<typeof ReadInput>;
export type ChapterText = Static<typeof ReadSchema>;

export const finder = remoteService(plugin, {
    name: "finder",
    version: 1,
    provider: "project",
    callers: ["browser"],
    methods: {
        search: {
            input: SearchInput,
            output: SearchSchema,
            effect: "read",
            errors: {
                "folder-missing": FailureSchema,
                "list-failed": FailureSchema,
                "bad-regex": FailureSchema,
                "empty-query": FailureSchema,
                "query-too-long": FailureSchema,
                "search-failed": FailureSchema,
            },
        },
        replace: {
            input: ReplaceInput,
            output: ReplaceSchema,
            effect: "write",
            errors: {
                "folder-missing": FailureSchema,
                "list-failed": FailureSchema,
                "bad-regex": FailureSchema,
                "empty-query": FailureSchema,
                "query-too-long": FailureSchema,
                "no-chapters": FailureSchema,
                "stale-match": FailureSchema,
                "write-failed": FailureSchema,
            },
        },
        read: {
            input: ReadInput,
            output: ReadSchema,
            effect: "read",
            errors: {
                "folder-missing": FailureSchema,
                "not-a-chapter": FailureSchema,
                "read-failed": FailureSchema,
            },
        },
    },
});