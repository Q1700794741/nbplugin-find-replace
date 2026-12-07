/**
 * 浏览器入口：一个侧栏视图。窗口里没有文件服务（project:// 的读写只有项目子进程能做），所以这里只画界面、
 * 把活转给项目入口的 finder：结果按结构化结果回来，不抛业务失败。
 *
 * 视图的实现要等入口激活才交出，不激活视图就只有标题、没有内容，所以用 onStartup。
 */

import {commandServiceKey} from "@notnotype/nb-plugin-sdk/commands";
import type {CommandService} from "@notnotype/nb-plugin-sdk/commands";
import {view} from "@notnotype/nb-plugin-sdk/workbench";
import {settingsKey} from "@notnotype/nb-plugin-sdk/settings";

import {contextRadius, finder, plugin, sourceFolder} from "../shared/contracts";
import type {ChapterText, Replaced, ReplaceRequest, SearchRequest, SearchResult} from "../shared/contracts";

/** 结果折一层：组件只认成功与“失败码加说明”，不关心远程调用的内部形状。 */
export interface AttemptFailure {
    readonly ok: false;
    readonly code: string;
    readonly detail: string;
}

export type Attempt<T> = {readonly ok: true; readonly value: T} | AttemptFailure;

/** 失败时 detail 可能是合同里的对象，也可能是一句运行时说明；都压成一句可读的文字。 */
function explain(result: {code?: string; detail?: unknown}): string {
    const detail = result.detail;
    if (typeof detail === "string") return detail;
    if (detail !== null && typeof detail === "object" && "detail" in detail) {
        const inner = (detail as {detail: unknown}).detail;
        if (typeof inner === "string") return inner;
    }
    return "";
}

export interface FindPanel {
    readonly sourceFolder: string;
    readonly contextRadius: number;
    readonly search: (request: SearchRequest) => Promise<Attempt<SearchResult>>;
    readonly replace: (request: ReplaceRequest) => Promise<Attempt<Replaced>>;
    /** 读一章正文：面板里要真看到内容，才能定位到那一处、才能用鼠标划出一段来改。 */
    readonly read: (address: string) => Promise<Attempt<ChapterText>>;
    /**
     * 尽力在源码编辑器里打开这一章：SDK 只保证「打开视图」那条内置命令，编辑器命令随时可能变，
     * 所以这里整段 try/catch，失败就返回失败码，界面降级成「面板里看正文」，不影响查找与替换。
     *
     * group 传 "side"：在侧边开一个编辑组，不占掉正在写的那一屏。
     * reveal 只接受 "end"（光标到文末），官方没有给行号参数，所以这里只能打开到这一章。
     */
    readonly openInEditor: (address: string, group?: string) => Promise<Attempt<true>>;
}

const panel = view(plugin, {name: "find", icon: "i-lucide-search", load: () => import("./FindView.vue")});

export const FIND_VIEW = panel.id;

export const findReplaceBrowserPlugin = plugin.definition([plugin.entry({
    location: "browser",
    activationEvents: ["onStartup"],
    dependencies: [{key: settingsKey}, {key: commandServiceKey}],
    contributions: {panel},
    activate: (context) => {
        const settings = context.services.require(settingsKey);
        const service = context.remote.use(finder);

        const attempt = async <T,>(call: () => Promise<unknown>): Promise<Attempt<T>> => {
            const result = await call() as {ok: boolean; value?: T; code?: string; detail?: unknown};
            if (result.ok) return {ok: true, value: result.value as T};
            return {ok: false, code: result.code ?? "unavailable", detail: explain(result)};
        };

        const openInEditor = async (address: string, group = "side"): Promise<Attempt<true>> => {
            try {
                const commands: CommandService = context.services.require(commandServiceKey);
                const result = await commands.execute("nbook.editor.open", {
                    address,
                    mode: "permanent",
                    editor: "nbook.editor.code",
                    group,
                });
                if (result.ok) return {ok: true, value: true};
                // reason 是 Text（可能是键引用），这里只需要一句能显示的话。
                return {ok: false, code: result.code, detail: typeof result.reason === "string" ? result.reason : result.code};
            } catch (error) {
                return {ok: false, code: "editor-unavailable", detail: error instanceof Error ? error.message : String(error)};
            }
        };

        return {contributions: {
            // 属性在渲染时求值：设置改了，视图里的正文目录名与上下文长度跟着变。
            panel: panel.implement(() => ({
                context,
                panel: {
                    sourceFolder: settings.get(sourceFolder),
                    contextRadius: settings.get(contextRadius),
                    search: (request) => attempt<SearchResult>(() => service.search(request)),
                    replace: (request) => attempt<Replaced>(() => service.replace(request)),
                    read: (address) => attempt<ChapterText>(() => service.read({address})),
                    openInEditor,
                },
            })),
        }};
    },
})]);
