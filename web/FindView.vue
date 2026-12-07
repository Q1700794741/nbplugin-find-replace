<script setup lang="ts">
/**
 * 查找替换视图：像 Word 那样，先查出一份命中清单，再在清单里逐处走、逐处替换，或者一次全换。
 *
 * 这里只画界面与记住「现在走到第几处」；读正文与写正文都经 panel 交给项目入口。
 *
 * 三条通道并存，缺一条都不影响另外两条：
 * 1. 面板里的正文：查到之后能真看到这一章的文字，带底色的是命中的词，点一下就跳到那一处。
 * 2. 鼠标划选：不经过查找框，直接在正文里划出一段，改成「替换为」里的字。
 * 3. 在编辑器里打开：尽力而为，官方只保证打开视图的那条命令，打不开也不影响前两条。
 */

import {computed, nextTick, onBeforeUnmount, onMounted, ref} from "vue";
import type {ViewContext} from "@notnotype/nb-plugin-sdk/workbench";
import {Badge, Button, Checkbox, EmptyState, Field, Input, Separator} from "@notnotype/nb-plugin-sdk/components";
import {usePluginText} from "@notnotype/nb-plugin-sdk/text/browser";

import {plugin} from "../shared/contracts";
import type {ChapterText, Match, ReplaceRequest, SearchRequest, SearchResult} from "../shared/contracts";
import {offsetInNodes, positionOf, replacementOf, segmentText, splitBySelection} from "../shared/search";
import type {Attempt, FindPanel} from "./plugin";

const props = defineProps<{context: ViewContext; panel: FindPanel}>();

const text = usePluginText<typeof import("../locales/zh-CN.json")>(plugin.id);

const term = ref("");
const replacement = ref("");
const caseSensitive = ref(false);
const wholeWord = ref(false);
const regex = ref(false);

const result = ref<SearchResult | null>(null);
const searchedTerm = ref("");
const cursor = ref(0);
const busy = ref(false);
const confirming = ref(false);
const failure = ref<{code: string; detail: string} | null>(null);
const receipt = ref<string | null>(null);
const editorNote = ref<string | null>(null);
/** 每次状态变化加一，给 aria-live 区域换 key，读屏才会重读。 */
const revision = ref(0);

/** 面板里显示的那一章正文，以及鼠标划出来（或点中命中词）的那一段。 */
const chapter = ref<ChapterText | null>(null);
const chapterLoading = ref(false);
const textRef = ref<HTMLElement | null>(null);
const selection = ref<{address: string; start: number; end: number; text: string} | null>(null);
/** 刚改完的那一段：正文里单独标出来，让人一眼看到改成什么样了。 */
const justChanged = ref<{address: string; start: number; end: number} | null>(null);
/** 划选之后直接敲下来的字：敲了就是它，没敲才用「替换为」里的。 */
const typed = ref("");
const typingRef = ref<HTMLTextAreaElement | null>(null);
/** 命中列表：自己可滚，回顶按钮把它的滚动位置归零。 */
const listRef = ref<HTMLElement | null>(null);
const matchesRef = ref<HTMLElement | null>(null);

const matches = computed<readonly Match[]>(() => result.value?.matches ?? []);
const current = computed<Match | null>(() => matches.value[cursor.value] ?? null);
const hitChapters = computed(() => (result.value?.chapters ?? []).filter((item) => item.count > 0));
const canSearch = computed(() => term.value.trim() !== "" && !busy.value);
const canReplaceOne = computed(() => current.value !== null && !busy.value);
const canReplaceAll = computed(() => (result.value?.total ?? 0) > 0 && !busy.value);
const canReplaceSelection = computed(() => selection.value !== null && !busy.value && chapter.value !== null);
/** 真正要写进去的字：划选后敲的优先，否则用「替换为」。 */
const pendingReplacement = computed(() => replacementOf(typed.value, replacement.value));

/** 这一章里的命中：带上它在全清单里的下标，点底色块时才知道该跳到哪一处。 */
const chapterHits = computed(() => {
    const shown = chapter.value;
    if (shown === null) return [];
    return matches.value
        .map((hit, index) => ({hit, index}))
        .filter((item) => item.hit.address === shown.address);
});

/** 正文按命中切成「文字 + 命中」交替的段；没查过或这一章没有命中时，就是一整段原文。 */
const segments = computed(() => {
    const shown = chapter.value;
    if (shown === null) return [];
    return segmentText(shown.text, chapterHits.value.map((item) => item.hit));
});

/** 正文渲染用的段：命中的词带底色，鼠标划中的那段再叠一层高亮（原生选区在焦点移走后就不显示了）。 */
const pieces = computed(() => {
    const marked = selection.value ?? justChanged.value;
    return splitBySelection(segments.value, marked === null ? -1 : marked.start, marked === null ? -1 : marked.end);
});

/** 高亮段是「划选/点中的待改目标」还是「刚改完的地方」，两者用不同颜色。 */
const highlightingChange = computed(() => selection.value === null && justChanged.value !== null);

const selectionNote = computed(() => {
    const picked = selection.value;
    const shown = chapter.value;
    if (picked === null || shown === null) return null;
    const where = positionOf(shown.text, picked.start);
    return text("find.selectionInfo", {line: where.line, column: where.column, count: picked.end - picked.start});
});

const summary = computed(() => {
    const found = result.value;
    if (found === null) return null;
    if (found.total === 0) return text("find.summaryNone", {term: searchedTerm.value});
    if (found.truncated) {
        return text("find.summaryTruncated", {total: found.total, shown: found.matches.length});
    }
    return text("find.summaryFound", {total: found.total, chapters: hitChapters.value.length});
});

function query(): SearchRequest {
    return {
        term: term.value,
        caseSensitive: caseSensitive.value,
        wholeWord: wholeWord.value,
        regex: regex.value,
    };
}

function failureText(code: string, detail: string): string {
    const reason = detail === "" ? code : detail;
    if (code === "bad-regex") return text("find.errorBadRegex", {reason});
    if (code === "empty-query") return text("find.errorEmptyQuery");
    if (code === "query-too-long") return text("find.errorQueryTooLong");
    if (code === "folder-missing") return text("find.errorFolderMissing", {name: detail});
    if (code === "list-failed") return text("find.errorListFailed", {name: detail});
    if (code === "no-chapters") return text("find.errorNoChapters");
    if (code === "stale-match") return text("find.errorStale");
    if (code === "not-a-chapter") return text("find.errorNotAChapter", {name: detail});
    if (code === "read-failed") return text("find.errorReadFailed", {reason});
    if (code === "selection-mismatch") return text("find.errorSelectionMismatch");
    if (code === "write-failed") return text("find.errorWriteFailed", {reason});
    return text("find.errorSearchFailed", {reason});
}

function editorText(code: string, detail: string): string {
    if (code === "editor-unavailable") return text("find.errorEditorUnavailable");
    return text("find.errorEditorOpenFailed", {reason: detail === "" ? code : detail});
}

function note<T>(outcome: Attempt<T>): T | null {
    if (outcome.ok) return outcome.value;
    failure.value = {code: outcome.code, detail: outcome.detail};
    revision.value += 1;
    return null;
}

async function runSearch(): Promise<void> {
    if (!canSearch.value) return;
    busy.value = true;
    failure.value = null;
    receipt.value = null;
    editorNote.value = null;
    confirming.value = false;
    const asked = query();
    const found = note(await props.panel.search(asked));
    busy.value = false;
    if (found === null) return;
    result.value = found;
    searchedTerm.value = asked.term;
    cursor.value = 0;
    revision.value += 1;
    // 查到了就把第一处所在的章节读出来：清单之外还要能真看到正文。
    const first = found.matches[0];
    if (first !== undefined) await openChapter(first.address);
}

/**
 * 把当前这一处滚到正文框的中间：面板里看得到，才叫真的「跳转」。
 *
 * 只动正文框自己的 scrollTop，不用 scrollIntoView：后者会连带把整个面板滚走，
 * 点一下列表里的某一条就把人甩到面板最底下，要再滑很久才回得到列表。
 */
function revealCurrent(): void {
    void nextTick(() => {
        const host = textRef.value;
        if (host === null) return;
        const mark = host.querySelector("[data-find-mark-current]");
        if (!(mark instanceof HTMLElement)) return;
        const box = host.getBoundingClientRect();
        const target = mark.getBoundingClientRect();
        host.scrollTop += target.top - box.top - (host.clientHeight - target.height) / 2;
    });
}

/** 命中列表回顶：先让列表自己回到第一条，再把面板带回列表顶部。 */
function scrollListToTop(): void {
    const list = listRef.value;
    if (list !== null) list.scrollTop = 0;
    const section = matchesRef.value;
    if (section !== null) section.scrollIntoView({block: "start"});
}

async function openChapter(address: string): Promise<void> {
    selection.value = null;
    justChanged.value = null;
    if (chapter.value !== null && chapter.value.address === address) {
        revealCurrent();
        return;
    }
    chapterLoading.value = true;
    const got = note(await props.panel.read(address));
    chapterLoading.value = false;
    if (got === null) return;
    chapter.value = got;
    revision.value += 1;
    revealCurrent();
}

function closeChapter(): void {
    chapter.value = null;
    selection.value = null;
    revision.value += 1;
}

function step(delta: number): void {
    const size = matches.value.length;
    if (size === 0) return;
    cursor.value = (cursor.value + delta + size) % size;
    revision.value += 1;
    const hit = current.value;
    if (hit !== null) void openChapter(hit.address);
}

function focusMatch(index: number): void {
    if (index < 0 || index >= matches.value.length) return;
    cursor.value = index;
    revision.value += 1;
    const hit = current.value;
    if (hit !== null) void openChapter(hit.address);
}

/**
 * 点正文里带底色的命中词：既跳到这一处，也把它当成待改的一段，
 * 接下来直接敲键盘就能改（和划选同一条路，不用先划词）。
 *
 * 正文与命中对不上（期间被改过）就不让它改，免得改错位置。
 */
function focusMark(position: number): void {
    const item = chapterHits.value[position];
    if (item === undefined) return;
    focusMatch(item.index);
    const shown = chapter.value;
    if (shown === null) return;
    // 拖选松手时 mouseup 已经把划选记下来了；这次点击别把它覆盖掉。
    const picked = window.getSelection();
    if (picked !== null && !picked.isCollapsed) return;
    const hit = item.hit;
    if (hit.start < 0 || hit.end <= hit.start || hit.end > shown.text.length) return;
    if (shown.text.slice(hit.start, hit.end) !== hit.text) return;
    takeTarget({address: shown.address, start: hit.start, end: hit.end, text: hit.text});
}

/** 记下一段待改的字：清掉已敲的内容，把焦点交给输入框。 */
function takeTarget(next: {address: string; start: number; end: number; text: string}): void {
    failure.value = null;
    justChanged.value = null;
    selection.value = next;
    typed.value = "";
    revision.value += 1;
    void nextTick(() => {
        const box = typingRef.value;
        if (box === null) return;
        box.value = "";
        box.focus({preventScroll: true});
    });
}

/**
 * 改完之后刷新：正文就地重读（不换章、不动面板滚动），把改后的那段标出来，
 * 清单重查（偏移变了）但光标留在同一章里，不把人弹回列表第一处。
 */
async function refreshAfterEdit(address: string, changed: {start: number; end: number; text: string}): Promise<void> {
    selection.value = null;
    typed.value = "";
    justChanged.value = {address, start: changed.start, end: changed.start + changed.text.length};
    busy.value = true;
    const got = note(await props.panel.read(address));
    if (got !== null) {
        chapter.value = got;
        // 正文框内部滚到改后的那一段：只在正文框里滚，面板不动。
        void nextTick(() => {
            const host = textRef.value;
            if (host === null) return;
            const mark = host.querySelector("[data-find-changed]");
            if (!(mark instanceof HTMLElement)) return;
            const box = host.getBoundingClientRect();
            const target = mark.getBoundingClientRect();
            host.scrollTop += target.top - box.top - (host.clientHeight - target.height) / 2;
        });
    }
    if (result.value !== null && term.value.trim() !== "") {
        const asked = query();
        const found = note(await props.panel.search(asked));
        if (found !== null) {
            result.value = found;
            searchedTerm.value = asked.term;
            const same = found.matches
                .map((hit, index) => ({hit, index}))
                .filter((item) => item.hit.address === address);
            const after = same.find((item) => item.hit.start >= justChanged.value!.end) ?? same[0];
            cursor.value = after === undefined ? 0 : after.index;
        }
    }
    busy.value = false;
    revision.value += 1;
}

/**
 * 读鼠标划选：把 DOM 里的选区换算成正文里的字符偏移。
 * 正文原样放在 <pre> 里，文本节点的长度之和就是正文的字符数；两者对不上就说明显示的不是正文，
 * 这时宁可取消划选，也不去改一段算错位置的文字。
 */
function readSelection(): void {
    const host = textRef.value;
    const shown = chapter.value;
    if (host === null || shown === null) return;
    const picked = window.getSelection();
    if (picked === null || picked.rangeCount === 0) return;
    const range = picked.getRangeAt(0);
    // 选区不在正文里（比如焦点已经进了下面的输入区）就原样不动：
    // 划选已经记下来了，不能因为点了一下别处就把它清掉。
    if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return;
    // 只是点了一下（没有拖出范围）就原样不动：已经记下的划选不能被一次点击清掉。
    if (range.collapsed) return;
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null) {
        nodes.push(node as Text);
        node = walker.nextNode();
    }
    const lengths = nodes.map((item) => item.data.length);
    const total = lengths.reduce((sum, value) => sum + value, 0);
    if (total !== shown.text.length) {
        failure.value = {code: "selection-mismatch", detail: ""};
        revision.value += 1;
        return;
    }
    const from = nodes.indexOf(range.startContainer as Text);
    const to = nodes.indexOf(range.endContainer as Text);
    if (from < 0 || to < 0) return;
    let start = offsetInNodes(lengths, from, range.startOffset);
    let end = offsetInNodes(lengths, to, range.endOffset);
    if (start > end) {
        const swap = start;
        start = end;
        end = swap;
    }
    // 划选常带上前后的空白与换行：收掉它们，只留真正要改的字。
    const body = shown.text;
    while (start < end && /\s/.test(body.charAt(start))) start += 1;
    while (end > start && /\s/.test(body.charAt(end - 1))) end -= 1;
    if (end <= start) return;
    // 划完就把焦点交给输入区：这样接下来敲的字（中文输入法也算）直接进这里，
    // 不用再绕到「替换为」框。偏移已经算完了，焦点移走不会影响它。
    takeTarget({address: shown.address, start, end, text: body.slice(start, end)});
}

function clearSelection(): void {
    selection.value = null;
    justChanged.value = null;
    typed.value = "";
    const box = typingRef.value;
    if (box !== null) {
        box.value = "";
        box.blur();
    }
    revision.value += 1;
}

/**
 * 松开鼠标才结算划选，而且挂在 document 上：鼠标可能拖到面板外才松手，
 * 只听正文区自己的 mouseup 会漏掉。
 *
 * 不在拖动过程中结算：划中的高亮要靠重新渲染正文来画，拖到一半重渲染会把浏览器选区打掉。
 */
function onPointerUp(): void {
    if (chapter.value === null) return;
    readSelection();
}

onMounted(() => {
    document.addEventListener("mouseup", onPointerUp);
});

onBeforeUnmount(() => {
    document.removeEventListener("mouseup", onPointerUp);
});

function onTyped(event: Event): void {
    const box = event.target as HTMLTextAreaElement | null;
    typed.value = box === null ? "" : box.value.slice(0, 500);
    revision.value += 1;
}

function onTypedKey(event: KeyboardEvent): void {
    if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void replaceSelection();
        return;
    }
    if (event.key === "Escape") {
        event.preventDefault();
        clearSelection();
    }
}

async function replaceSelection(): Promise<void> {
    const picked = selection.value;
    if (picked === null || busy.value) return;
    busy.value = true;
    failure.value = null;
    receipt.value = null;
    const request: ReplaceRequest = {
        ...query(),
        replacement: pendingReplacement.value,
        scope: "span",
        address: picked.address,
        start: picked.start,
        end: picked.end,
        text: picked.text,
    };
    const done = note(await props.panel.replace(request));
    busy.value = false;
    if (done === null) return;
    receipt.value = done.total === 0
        ? text("find.summaryReplacedNone")
        : text("find.summaryReplaced", {total: done.total, files: done.files.length});
    // 偏移已经变了：正文就地重读并标出改后的那段，清单也重查，但不弹回列表第一处。
    await refreshAfterEdit(picked.address, {
        start: picked.start,
        end: picked.end,
        text: pendingReplacement.value,
    });
}

async function replaceOne(): Promise<void> {
    const hit = current.value;
    if (hit === null || busy.value) return;
    busy.value = true;
    failure.value = null;
    receipt.value = null;
    const request: ReplaceRequest = {
        ...query(),
        replacement: replacement.value,
        scope: "one",
        address: hit.address,
        start: hit.start,
        end: hit.end,
    };
    const done = note(await props.panel.replace(request));
    busy.value = false;
    if (done === null) return;
    receipt.value = done.total === 0
        ? text("find.summaryReplacedNone")
        : text("find.summaryReplaced", {total: done.total, files: done.files.length});
    // 偏移已经变了：清单必须重查，否则后面的「替换这一处」会打在错位的字上；
    // 但正文就地重读并标出改后的那段，不把人弹回列表第一处。
    await refreshAfterEdit(hit.address, {start: hit.start, end: hit.end, text: replacement.value});
}

async function replaceAll(): Promise<void> {
    if (busy.value) return;
    confirming.value = false;
    busy.value = true;
    failure.value = null;
    receipt.value = null;
    const request: ReplaceRequest = {...query(), replacement: replacement.value, scope: "all"};
    const done = note(await props.panel.replace(request));
    busy.value = false;
    if (done === null) return;
    receipt.value = done.total === 0
        ? text("find.summaryReplacedNone")
        : text("find.summaryReplaced", {total: done.total, files: done.files.length});
    // 全书都改了：已打开的那一章就地重读并标出改动处，清单重查。
    const shown = chapter.value;
    if (shown !== null) {
        const kept = justChanged.value;
        await refreshAfterEdit(shown.address, kept === null
            ? {start: 0, end: 0, text: ""}
            : {start: kept.start, end: kept.end, text: shown.text.slice(kept.start, kept.end)});
        return;
    }
    await runSearch();
}

async function openEditor(): Promise<void> {
    const hit = current.value;
    if (hit === null || busy.value) return;
    editorNote.value = null;
    const outcome = await props.panel.openInEditor(hit.address);
    if (!outcome.ok) {
        editorNote.value = editorText(outcome.code, outcome.detail);
        revision.value += 1;
    }
}

async function openChapterInEditor(): Promise<void> {
    const shown = chapter.value;
    if (shown === null || busy.value) return;
    editorNote.value = null;
    const outcome = await props.panel.openInEditor(shown.address);
    if (!outcome.ok) {
        editorNote.value = editorText(outcome.code, outcome.detail);
        revision.value += 1;
    }
}
</script>

<template>
    <div class="find">
        <Field :label="text('find.termLabel')">
            <template #default="{inputId, ariaDescribedby, invalid}">
                <Input
                    :id="inputId"
                    v-model="term"
                    type="search"
                    clearable
                    :maxlength="200"
                    :placeholder="text('find.termPlaceholder')"
                    :aria-describedby="ariaDescribedby"
                    :invalid="invalid"
                    data-find-term
                    @keydown.enter="runSearch"
                />
            </template>
        </Field>

        <Field :label="text('find.replacementLabel')">
            <template #default="{inputId, ariaDescribedby, invalid}">
                <Input
                    :id="inputId"
                    v-model="replacement"
                    clearable
                    :maxlength="500"
                    :placeholder="text('find.replacementPlaceholder')"
                    :aria-describedby="ariaDescribedby"
                    :invalid="invalid"
                    data-find-replacement
                />
            </template>
        </Field>

        <div class="find__options">
            <Checkbox v-model="caseSensitive" :label="text('find.caseSensitive')" data-find-case />
            <Checkbox v-model="wholeWord" :label="text('find.wholeWord')" data-find-whole />
            <Checkbox v-model="regex" :label="text('find.regex')" data-find-regex />
        </div>
        <p v-if="regex" class="find__hint" data-find-regex-hint>{{ text("find.regexHint") }}</p>

        <div class="find__actions">
            <Button variant="primary" :disabled="!canSearch" :loading="busy" data-find-search @click="runSearch">
                {{ busy ? text("find.searching") : text("find.search") }}
            </Button>
            <Button variant="secondary" :disabled="matches.length === 0" data-find-prev @click="step(-1)">
                {{ text("find.prev") }}
            </Button>
            <Button variant="secondary" :disabled="matches.length === 0" data-find-next @click="step(1)">
                {{ text("find.next") }}
            </Button>
        </div>

        <p v-if="failure !== null" class="find__error" role="alert" data-find-error>{{ failureText(failure.code, failure.detail) }}</p>
        <p v-if="editorNote !== null" class="find__note" role="status" data-find-editor-note>{{ editorNote }}</p>

        <div class="find__live" aria-live="polite" :key="revision">
            <p v-if="summary !== null" class="find__summary" data-find-summary>{{ summary }}</p>
            <p v-if="receipt !== null" class="find__receipt" data-find-receipt>{{ receipt }}</p>
        </div>

        <template v-if="result !== null">
            <Separator />
            <div class="find__current">
                <p v-if="current !== null" class="find__position" data-find-current>
                    <Badge tone="accent" :label="text('find.positionBadge')" />
                    <strong class="find__where">{{ text("find.currentPosition", {line: current.line, column: current.column, chapter: current.chapterTitle}) }}</strong>
                </p>
                <p v-else class="find__position find__position--muted" data-find-current>{{ text("find.summaryReplacedNone") }}</p>
                <Button
                    variant="secondary"
                    size="sm"
                    :disabled="current === null || busy"
                    data-find-open-editor
                    @click="openEditor"
                >
                    {{ text("find.openEditor") }}
                </Button>
            </div>
            <p class="find__hint">{{ text("find.openEditorHint") }}</p>

            <div class="find__replace">
                <Button variant="secondary" :disabled="!canReplaceOne" data-find-replace-one @click="replaceOne">
                    {{ text("find.replaceOne") }}
                </Button>
                <Button
                    v-if="!confirming"
                    variant="danger"
                    :disabled="!canReplaceAll"
                    data-find-replace-all
                    @click="confirming = true"
                >
                    {{ text("find.replaceAll") }}
                </Button>
                <template v-else>
                    <Button variant="danger" :disabled="busy" data-find-confirm @click="replaceAll">
                        {{ text("find.replaceAllConfirm") }}
                    </Button>
                    <Button variant="ghost" :disabled="busy" data-find-cancel @click="confirming = false">
                        {{ text("find.replaceAllCancel") }}
                    </Button>
                </template>
            </div>

            <section v-if="result.chapters.length > 0" class="find__chapters">
                <h3 class="find__heading">{{ text("find.chaptersTitle") }}</h3>
                <ul class="find__chapter-items">
                    <li v-for="item in result.chapters" :key="item.address" class="find__chapter" data-find-chapter>
                        <span class="find__chapter-title">{{ item.title }}</span>
                        <span class="find__chapter-side">
                            <Badge tone="neutral" :count="item.count" />
                            <Button variant="ghost" size="sm" data-find-open-chapter @click="openChapter(item.address)">
                                {{ text("find.openChapter") }}
                            </Button>
                        </span>
                    </li>
                </ul>
            </section>

            <!-- 正文区放在命中列表之前：点哪一条，正文就在列表上方就地展开，
                 不用滚到面板最底下才看得到。 -->
            <section v-if="chapter !== null" class="find__text" data-find-text>
            <div class="find__text-head">
                <h3 class="find__heading">{{ text("find.chapterTextTitle", {chapter: chapter.title}) }}</h3>
                <span class="find__text-side">
                    <Button variant="ghost" size="sm" :disabled="busy" data-find-chapter-editor @click="openChapterInEditor">
                        {{ text("find.openEditor") }}
                    </Button>
                    <Button variant="ghost" size="sm" data-find-close-chapter @click="closeChapter">
                        {{ text("find.closeChapter") }}
                    </Button>
                </span>
            </div>
            <p class="find__hint">{{ text("find.chapterTextHint") }}</p>
            <p v-if="chapter.truncated" class="find__hint" data-find-truncated>
                {{ text("find.chapterTruncated", {limit: chapter.text.length}) }}
            </p>
            <pre ref="textRef" class="find__body" data-find-body @keyup="readSelection"><template v-for="piece in pieces" :key="piece.start"><mark v-if="piece.hit >= 0" class="find__body-mark" :class="{'find__body-mark--current': chapterHits[piece.hit].index === cursor, 'find__body-mark--selected': piece.selected, 'find__body-mark--changed': piece.selected && highlightingChange}" :data-find-mark-current="chapterHits[piece.hit].index === cursor ? 'true' : undefined" :data-find-mark-selected="piece.selected ? 'true' : undefined" :data-find-changed="piece.selected && highlightingChange ? 'true' : undefined" data-find-mark @click="focusMark(piece.hit)">{{ piece.text }}</mark><span v-else :class="{'find__body-selected': piece.selected, 'find__body-changed': piece.selected && highlightingChange}" :data-find-selected="piece.selected ? 'true' : undefined" :data-find-changed="piece.selected && highlightingChange ? 'true' : undefined">{{ piece.text }}</span></template></pre>

            <textarea
                ref="typingRef"
                class="find__typing"
                :aria-label="text('find.typingLabel')"
                :disabled="busy"
                :placeholder="text('find.typingPlaceholder')"
                data-find-typing
                @input="onTyped"
                @keydown="onTypedKey"
            ></textarea>

            <div class="find__selection">
                <p v-if="selectionNote !== null" class="find__selection-info" data-find-selection>{{ selectionNote }}</p>
                <p v-else class="find__hint" data-find-selection-empty>{{ text("find.selectionNone") }}</p>
                <p v-if="selection !== null" class="find__selection-info" data-find-pending>
                    {{ text("find.pendingText", {text: pendingReplacement === "" ? text("find.pendingEmpty") : pendingReplacement}) }}
                </p>
                <div class="find__replace">
                    <Button variant="primary" :disabled="!canReplaceSelection" data-find-replace-selection @click="replaceSelection">
                        {{ text("find.replaceSelection") }}
                    </Button>
                    <Button variant="ghost" :disabled="selection === null" data-find-clear-selection @click="clearSelection">
                        {{ text("find.clearSelection") }}
                    </Button>
                </div>
                <p class="find__hint">{{ text("find.selectionHint") }}</p>
            </div>
            </section>
            <p v-else-if="chapterLoading" class="find__hint" data-find-chapter-loading>{{ text("find.chapterLoading") }}</p>

            <section v-if="matches.length > 0" ref="matchesRef" class="find__matches">
                <div class="find__matches-head">
                    <h3 class="find__heading">{{ text("find.matchesTitle") }}</h3>
                    <Button
                        variant="ghost"
                        size="sm"
                        :title="text('find.backToTop')"
                        :aria-label="text('find.backToTop')"
                        data-find-scroll-top
                        @click="scrollListToTop"
                    >
                        ↑
                    </Button>
                </div>
                <ul ref="listRef" class="find__match-items" data-find-matches>
                    <li v-for="(hit, position) in matches" :key="hit.index" class="find__match-wrap">
                        <button
                            type="button"
                            class="find__match"
                            :class="{'find__match--current': position === cursor}"
                            :aria-current="position === cursor ? 'true' : 'false'"
                            data-find-match
                            @click="focusMatch(position)"
                        >
                            <span class="find__match-where">{{ text("find.matchPosition", {chapter: hit.chapterTitle, line: hit.line, column: hit.column}) }}</span>
                            <span class="find__match-context">
                                <span>{{ hit.before }}</span><mark class="find__mark">{{ hit.text }}</mark><span>{{ hit.after }}</span>
                            </span>
                        </button>
                    </li>
                </ul>
            </section>

            <p v-if="result.warnings.length > 0" class="find__hint" data-find-warnings>
                {{ text("find.warnings", {count: result.warnings.length}) }}
            </p>
        </template>

        <EmptyState
            v-else
            icon-class="i-lucide-search"
            :title="text('find.emptyTitle')"
            :description="text('find.emptyDescription')"
        />

    </div>
</template>

<style scoped>
.find {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
}

.find__options {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
}

.find__actions,
.find__replace {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
}

.find__hint {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
}

.find__error {
    margin: 0;
    color: var(--status-danger);
    font-size: var(--text-sm);
}

.find__note {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-sm);
}

.find__live {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
}

.find__summary,
.find__receipt,
.find__position {
    margin: 0;
    font-size: var(--text-sm);
}

.find__position {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2);
}

.find__where {
    font-size: var(--text-md);
    font-weight: 600;
}

.find__position--muted {
    color: var(--text-muted);
}

.find__current {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.find__heading {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
}

.find__chapter-items,
.find__matches-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

/* 命中可能上百条：列表自己滚动，面板不被撑得老长，回顶箭头也才有意义。 */
.find__match-items {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    max-height: 40vh;
    overflow: auto;
}

.find__chapter {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--text-sm);
}

.find__chapter-side {
    display: flex;
    align-items: center;
    gap: var(--space-1);
}

.find__chapter-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.find__match {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    color: inherit;
    text-align: start;
    cursor: pointer;
}

.find__match:hover {
    background: color-mix(in srgb, var(--accent-main) 8%, transparent);
}

.find__match--current {
    border-color: var(--accent-main);
    background: color-mix(in srgb, var(--accent-main) 12%, transparent);
}

.find__match-where {
    color: var(--text-muted);
    font-size: var(--text-sm);
}

.find__match-context {
    font-size: var(--text-sm);
    word-break: break-all;
}

.find__mark {
    background: color-mix(in srgb, var(--accent-main) 24%, transparent);
    color: inherit;
    border-radius: var(--radius-sm);
    padding: 0 2px;
}

.find__text {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-2);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
}

.find__text-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.find__text-side {
    display: flex;
    align-items: center;
    gap: var(--space-1);
}

/* 面板整体允许划选：有些外壳会给插件面板默认 user-select: none，
   那会让输入框和正文都拖不出选区，查找/替换这类功能直接没法用。 */
.find {
    user-select: text;
    -webkit-user-select: text;
}

.find__body {
    margin: 0;
    max-height: 40vh;
    overflow: auto;
    padding: var(--space-2);
    border-radius: var(--radius-control);
    background: var(--bg-main);
    color: var(--text-main);
    font-family: inherit;
    font-size: var(--text-sm);
    line-height: 1.7;
    white-space: pre-wrap;
    word-break: break-word;
}

.find__body-mark {
    background: color-mix(in srgb, var(--accent-main) 20%, transparent);
    color: inherit;
    border-radius: var(--radius-sm);
    cursor: pointer;
}

.find__body-mark--current {
    background: color-mix(in srgb, var(--accent-main) 45%, transparent);
    outline: 1px solid var(--accent-main);
}

.find__body-mark--selected {
    outline: 2px solid var(--accent-main);
}

.find__body-selected {
    background: color-mix(in srgb, var(--accent-main) 32%, transparent);
    color: inherit;
    border-radius: var(--radius-sm);
}

/* 刚改完的那一段：和「待改的目标」用不同颜色，让人一眼看到改成什么样了。 */
.find__body-changed {
    background: color-mix(in srgb, var(--status-success) 32%, transparent);
    color: inherit;
    border-radius: var(--radius-sm);
}

.find__body-mark--changed {
    background: color-mix(in srgb, var(--status-success) 32%, transparent);
    outline: 2px solid var(--status-success);
}

.find__typing {
    user-select: text;
    -webkit-user-select: text;
    cursor: text;
    width: 100%;
    min-height: 2.4em;
    padding: var(--space-2);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-control);
    background: var(--bg-main);
    color: var(--text-main);
    font-family: inherit;
    font-size: var(--text-sm);
    resize: vertical;
}

.find__selection {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
}

.find__selection-info {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: 600;
}
</style>
