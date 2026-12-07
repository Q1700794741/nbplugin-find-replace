<script setup lang="ts">
/**
 * 查找替换视图：像 Word 那样，先查出一份命中清单，再在清单里逐处走、逐处替换，或者一次全换。
 *
 * 这里只画界面与记住「现在走到第几处」；读正文与写正文都经 panel 交给项目入口。
 *
 * 正文区是一个完整的纯文本编辑面（textarea），不是「只读正文里挖一个可编辑小坑」：
 * 1. 编辑面里只有两份文本：磁盘上已落盘的 baseline，和用户眼前的 draft。
 * 2. 每次输入都用 diffText(baseline, draft) 求出唯一一处增删，发一条 edit 写回；
 *    偏移来自字符串 diff，不靠 DOM 选区换算，所以不存在「光标落在哪、偏移算到哪」两份状态打架。
 * 3. 撤回栈直接由 diff 记录：把改后的那段换回改前的字，删掉的词也能撤回来。
 * 4. 命中列表负责定位：点一条就在编辑面里把那一处选中并滚到眼前。
 */

import {computed, nextTick, onBeforeUnmount, onMounted, ref} from "vue";
import type {ViewContext} from "@notnotype/nb-plugin-sdk/workbench";
import {Badge, Button, Checkbox, EmptyState, Field, Input, Separator} from "@notnotype/nb-plugin-sdk/components";
import {usePluginText} from "@notnotype/nb-plugin-sdk/text/browser";

import {plugin} from "../shared/contracts";
import type {ChapterText, Match, ReplaceRequest, SearchRequest, SearchResult} from "../shared/contracts";
import {
    centeredScrollTop,
    centeringIsCurrent,
    diffText,
    lineTopFromHeight,
    mergeUndo,
    positionOf,
    relocateSpan,
    scrollDrifted,
    sizeChanged,
} from "../shared/search";
import type {UndoEntry} from "../shared/search";
import type {Attempt, FindPanel} from "./plugin";

const props = defineProps<{context: ViewContext; panel: FindPanel}>();

/** 定位之后连续复查多少帧：浏览器自己的最小滚动可能晚几帧才落下来。 */
const SCROLL_SETTLE_FRAMES = 12;
/** 定位令牌：每发一次定位加一，旧的那次循环看到令牌过期就立刻收手（根治「点得越多越偏下」）。 */
let centeringToken = 0;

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

/** 面板里显示的那一章。 */
const chapter = ref<ChapterText | null>(null);
const chapterLoading = ref(false);
/** 磁盘上已落盘的那一章文本：写入成功后推进到 draft。 */
const baseline = ref("");
/** 编辑面里眼前的文本：用户敲字只改它，落盘由 commitEdit 负责。 */
const draft = ref("");
const editorRef = ref<HTMLTextAreaElement | null>(null);
/** 与编辑面同样式、不可见的测量层：用来算「某个偏移在编辑面里的第几行」，好把它滚到眼前。 */
const mirrorRef = ref<HTMLTextAreaElement | null>(null);
/** 中文输入法正在组字：组字期间不写文件，等 compositionend 再写。 */
const composing = ref(false);
/** 已经写进文件的改动，撤回时从最后一条往回退。 */
const undoStack = ref<UndoEntry[]>([]);
/** 写文件必须串行：上一个没写完就发下一个，偏移会互相踩。 */
let writeChain: Promise<void> = Promise.resolve();
/** 清单重查的排队号：只认最后一次发出去的那次结果。 */
let listSeq = 0;
/** 命中列表：自己可滚，回顶按钮把它的滚动位置归零。 */
const listRef = ref<HTMLElement | null>(null);
const matchesRef = ref<HTMLElement | null>(null);
/**
 * 清单是否已经过期：只要在正文里直接打字落了盘，清单里的偏移就不再可信，
 * 必须重查之后再按「那一段字」重新定位，否则点列表会落到错的位置。
 */
const staleList = ref(false);
/** 编辑面里当前选中的范围（字符偏移）：只用于显示「选中了什么」，不参与写入计算。 */
const picked = ref<{start: number; end: number} | null>(null);
/**
 * 最近一次定位到的那一处：面板尺寸一变（侧边栏被拖宽拖窄、最大化/还原），
 * 正文会重新折行、那一处会挪位置，就拿它重新居中一次。
 * 用户自己动手之后（打字、换章、关掉正文）就清掉，绝不和用户抢位置。
 */
const recenter = ref<{from: number; to: number} | null>(null);
/** 面板根元素：它一直在，尺寸变化要观察它（编辑面是按需出现的）。 */
const rootRef = ref<HTMLElement | null>(null);
/** 编辑面上一次被观察到的可见尺寸：用来判断「尺寸真的变了」。 */
let lastSize: {width: number; height: number} | null = null;
/** 尺寸变化只在一帧里处理一次：拖动侧边栏时 ResizeObserver 会连着报很多次。 */
let resizeFrame = 0;
/** 上一次定位落位的时刻：刚定位完的 400ms 内，布局抖动引起的尺寸变化不重滚（那次量到的是中间态）。 */
let lastCenteredAt = 0;

const matches = computed<readonly Match[]>(() => result.value?.matches ?? []);
const current = computed<Match | null>(() => matches.value[cursor.value] ?? null);
const hitChapters = computed(() => (result.value?.chapters ?? []).filter((item) => item.count > 0));
const canSearch = computed(() => term.value.trim() !== "" && !busy.value);
const canReplaceOne = computed(() => current.value !== null && !busy.value);
const canReplaceAll = computed(() => (result.value?.total ?? 0) > 0 && !busy.value);
const canUndo = computed(() => undoStack.value.length > 0 && !busy.value);
/** 这一章能不能在面板里直接改：被截断的章节不行，写回会丢掉截断之后的内容。 */
const editable = computed(() => chapter.value !== null && chapter.value.truncated === false);

const selectionNote = computed(() => {
    const range = picked.value;
    const shown = chapter.value;
    if (range === null || shown === null) return null;
    const where = positionOf(baseline.value, range.start);
    return text("find.selectionInfo", {line: where.line, column: where.column, count: range.end - range.start});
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

/**
 * 把某个偏移滚到编辑面正中间：只动编辑面自己的 scrollTop。
 *
 * 0.5.8 起只有一把尺子、一个主人：
 * - 尺子只有测量层。它和编辑面同为 textarea、同一套字号行高内边距，宽度按编辑面 clientWidth 现设，
 *   所以「正文前 N 个字排出来多高」量得准；不靠浏览器 reveal 的滚动读数（那个读数受壳影响，
 *   0.5.5~0.5.7 三版都在跟它来回抢，越抢越偏）。
 * - 主人只有最新一次定位。每次定位领一个令牌，旧循环一发现令牌过期就立刻收手 ——
 *   之前点列表点得快时，上一次定位的「连续几帧压回目标」还没跑完，新定位已经开始，
 *   两个循环各自压各自的 scrollTop，旧循环晚到一步就把新位置顶掉，累积成「点得越多越偏下」。
 * - 不再做 blur/focus 那一套：它会额外触发一次浏览器自己的滚动，正是漂移的来源之一。
 */
function scrollEditorToOffset(from: number, to: number): void {
    const editor = editorRef.value;
    const mirror = mirrorRef.value;
    if (editor === null || mirror === null) return;
    centeringToken += 1;
    const token = centeringToken;
    const size = baseline.value.length;
    const at = Math.max(0, Math.min(from, size));
    const end = Math.max(at, Math.min(to, size));
    const lineHeightOf = (): number => {
        const style = window.getComputedStyle(editor);
        // line-height 写成 normal 时拿不到数字：退成字号 × 1.7（与样式表里的行高一致）。
        const fontSize = Number.parseFloat(style.fontSize);
        const measured = Number.parseFloat(style.lineHeight);
        return Number.isFinite(measured) && measured > 0
            ? measured
            : (Number.isFinite(fontSize) ? fontSize * 1.7 : 0);
    };
    /** 量「光标所在那一行的顶边」离内容顶端有多高：测量层是唯一权威。 */
    const caretTop = (lineHeight: number): number | null => {
        // clientWidth 含内边距、不含边框与滚动条：测量层照它设宽，文字区才真正等宽。
        mirror.style.width = editor.clientWidth + "px";
        const padBottom = Number.parseFloat(window.getComputedStyle(mirror).paddingBottom);
        // 多塞一个字：光标在第 N 个字之前，它落在哪一行要看那一个字排在哪一行。
        // 但下一个字如果是换行，光标其实停在上一行末尾，多塞会多量出一行空白。
        const after = baseline.value.charAt(at);
        const probe = after === "\n" || after === "\r" ? at : Math.min(at + 1, size);
        mirror.value = baseline.value.slice(0, probe);
        // 镜像层残留的 scrollTop 会污染 scrollHeight 读数：量之前先归零，量两遍、读数一致才算数。
        mirror.scrollTop = 0;
        const first = mirror.scrollHeight;
        mirror.scrollTop = 0;
        const second = mirror.scrollHeight;
        if (first !== second) return null;
        // 在编辑面自己身上再量一遍做对照：把前 N 个字临时放进编辑面、读高度、原样还原。
        // 真实壳开了缩放时镜像与编辑面的像素口径可能不一致，以编辑面的读数为准。
        const mirrorTop = lineTopFromHeight(first, lineHeight, padBottom);
        const keepValue = editor.value;
        const keepTop = editor.scrollTop;
        const keepFrom = editor.selectionStart;
        const keepTo = editor.selectionEnd;
        editor.value = baseline.value.slice(0, probe);
        const selfHeight = editor.scrollHeight;
        editor.value = keepValue;
        editor.setSelectionRange(keepFrom, keepTo);
        editor.scrollTop = keepTop;
        const selfPad = Number.parseFloat(window.getComputedStyle(editor).paddingBottom);
        const selfTop = lineTopFromHeight(selfHeight, lineHeight, selfPad);
        if (selfTop === null) return mirrorTop;
        return selfTop;
    };
    let frames = 0;
    let desired: number | null = null;
    let stop = false;
    // 编辑面刚铺开/面板刚改尺寸时高度是布局中间值：等它连续两帧不变再量，量的才是真折行。
    let lastHeight = -1;
    let stableFrames = 0;
    const cancel = (): void => {
        stop = true;
    };
    // 用户自己拨滚轮时立刻让路，绝不和用户抢滚动条。
    editor.addEventListener("wheel", cancel, {passive: true, once: true});
    const done = (): void => {
        editor.removeEventListener("wheel", cancel);
    };
    const tick = (): void => {
        // 令牌过期 = 已经有更新的定位在跑：这一轮立刻收手，绝不再动 scrollTop。
        if (stop || !centeringIsCurrent(token, centeringToken)) return done();
        if (editorRef.value !== editor || mirrorRef.value !== mirror) return done();
        frames += 1;
        const lineHeight = lineHeightOf();
        if (lineHeight <= 0) {
            if (frames >= 8) return done();
            requestAnimationFrame(tick);
            return;
        }
        if (desired === null) {
            // 等高度稳定：连续两帧 clientHeight 相同才开量（最多等 6 帧）。
            const height = editor.clientHeight;
            if (height !== lastHeight && frames < 6) {
                lastHeight = height;
                stableFrames = 0;
                requestAnimationFrame(tick);
                return;
            }
            lastHeight = height;
            const top = caretTop(lineHeight);
            desired = top === null
                ? null
                : centeredScrollTop(top, editor.clientHeight, editor.scrollHeight);
            if (desired !== null) {
                editor.setSelectionRange(at, end);
                editor.scrollTop = desired;
                lastCenteredAt = performance.now();
            }
        } else if (scrollDrifted(editor.scrollTop, desired)) {
            // 浏览器设完选区会自己再滚一次（把光标勉强露出来），晚几帧才落下来：压回正中间。
            editor.scrollTop = desired;
        }
        if (frames >= SCROLL_SETTLE_FRAMES) {
            return done();
        }
        requestAnimationFrame(tick);
    };
    tick();
}



/**
 * 在编辑面里选中一段并滚到眼前：点命中列表、撤回、替换之后都用它标出「改的是这里」。
 *
 * 清单里的偏移可能是过期的（正文被直接改过），所以给了 wanted（那一段字）时先按字在眼前正文里
 * 重新定位：原偏移上还是那段字就直接用，不是就取全文里离原处最近的同一段字。
 */
function selectRange(start: number, end: number, wanted?: string): void {
    const editor = editorRef.value;
    const size = baseline.value.length;
    let from = Math.max(0, Math.min(start, size));
    let to = Math.max(from, Math.min(end, size));
    if (wanted !== undefined && wanted !== "") {
        const moved = relocateSpan(baseline.value, from, to, wanted);
        if (moved !== null) {
            from = moved.start;
            to = moved.end;
        }
    }
    picked.value = {start: from, end: to};
    // 记住这一处：面板尺寸一变（侧边栏被拖宽拖窄）就拿它重新居中。
    recenter.value = {from, to};
    if (editor === null) return;
    editor.focus({preventScroll: true});
    editor.setSelectionRange(from, to);
    scrollEditorToOffset(from, to);
}

/** 编辑面是按需出现的：章节铺开之后才把它也纳入尺寸观察。 */
function watchEditor(): void {
    const box = editorRef.value;
    if (observer === null || box === null) return;
    observer.observe(box);
}

/** 把读回来的章节铺进编辑面。 */
function showChapter(got: ChapterText): void {
    chapter.value = got;
    baseline.value = got.text;
    draft.value = got.text;
    picked.value = null;
    recenter.value = null;
    void nextTick(watchEditor);
}

/** 重新读一章：写入失败或撤回之后用，保证屏幕上的字与磁盘一致。 */
async function reloadChapter(address: string): Promise<void> {
    const got = note(await props.panel.read(address));
    if (got === null) return;
    showChapter(got);
    revision.value += 1;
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
    staleList.value = false;
    cursor.value = 0;
    revision.value += 1;
    // 查到了就把第一处所在的章节读出来：清单之外还要能真看到正文。
    const first = found.matches[0];
    if (first !== undefined) await openChapter(first.address, first.start, first.end, first.text);
}

/** 命中列表回顶：先让列表自己回到第一条，再把面板带回列表顶部。 */
function scrollListToTop(): void {
    const list = listRef.value;
    if (list !== null) list.scrollTop = 0;
    const section = matchesRef.value;
    if (section !== null) section.scrollIntoView({block: "start"});
}

/**
 * 打开一章的正文（已经在看这一章就只做定位）。
 * 换章之前先把编辑面里还没落盘的字写完，否则它会跟着旧章节一起被换掉。
 */
async function openChapter(address: string, start?: number, end?: number, wanted?: string): Promise<void> {
    await commitEdit();
    // 上一笔还没落盘就定位，光标会落在改动之前的旧位置上。
    await writeChain;
    // 正文被直接改过：清单里那一处的偏移已经不可信，先重查再按「那一段字」重新定位。
    if (staleList.value) await refreshList(address, start ?? 0);
    if (chapter.value !== null && chapter.value.address === address) {
        if (start !== undefined && end !== undefined) {
            await nextTick();
            selectRange(start, end, wanted);
        }
        return;
    }
    chapterLoading.value = true;
    const got = note(await props.panel.read(address));
    chapterLoading.value = false;
    if (got === null) return;
    showChapter(got);
    revision.value += 1;
    await nextTick();
    if (start !== undefined && end !== undefined) selectRange(start, end, wanted);
}

async function closeChapter(): Promise<void> {
    await commitEdit();
    chapter.value = null;
    baseline.value = "";
    draft.value = "";
    picked.value = null;
    recenter.value = null;
    revision.value += 1;
}

function step(delta: number): void {
    const size = matches.value.length;
    if (size === 0) return;
    cursor.value = (cursor.value + delta + size) % size;
    revision.value += 1;
    const hit = current.value;
    if (hit !== null) void openChapter(hit.address, hit.start, hit.end, hit.text);
}

function focusMatch(index: number): void {
    if (index < 0 || index >= matches.value.length) return;
    cursor.value = index;
    revision.value += 1;
    const hit = current.value;
    if (hit !== null) void openChapter(hit.address, hit.start, hit.end, hit.text);
}

/**
 * 把编辑面里现在的字写进文件。打字即生效：每次输入都落盘，不等提交。
 *
 * 写文件必须串行：上一个没写完就发下一个，偏移会互相踩。diff 在真正轮到这一笔时才算，
 * 所以连着敲一串字也不会因为上一笔还没写完而报过期——没落盘的字会被这一笔一并写进去。
 */
async function commitEdit(): Promise<void> {
    if (composing.value) return;
    const address = chapter.value?.address;
    if (address === undefined || !editable.value) return;
    const job = async (): Promise<void> => {
        const shown = chapter.value;
        if (shown === null || shown.address !== address) return;
        const change = diffText(baseline.value, draft.value);
        if (change === null) return;
        const request: ReplaceRequest = {
            ...query(),
            replacement: change.after,
            scope: "edit",
            address,
            start: change.start,
            before: change.before,
        };
        const done = await props.panel.replace(request);
        if (!done.ok) {
            // 写不进去就不能让屏幕上留着没落盘的字：报出来，并把正文重新读一遍。
            failure.value = {code: done.code, detail: done.detail};
            revision.value += 1;
            // 写失败后正文被重读回磁盘上的样子：清单里的偏移同样不能信。
            staleList.value = true;
            await reloadChapter(address);
            return;
        }
        baseline.value = draft.value;
        // 正文被直接改过：清单里的偏移全部作废，点列表之前必须重查并按「那一段字」重新定位。
        staleList.value = true;
        undoStack.value = mergeUndo(undoStack.value, {
            address,
            start: change.start,
            before: change.before,
            after: change.after,
        });
        receipt.value = text("find.summaryEdited", {count: undoStack.value.length});
        revision.value += 1;
    };
    writeChain = writeChain.then(job, job);
    await writeChain;
}

function onEditorInput(event: Event): void {
    // 用户动手改字了：那一处的位置不再由我们管，别在尺寸变化时把他拉回去。
    recenter.value = null;
    const input = event as InputEvent;
    if (composing.value || input.isComposing === true) return;
    void commitEdit();
}

/** 用户自己点进编辑面或按键：位置归他管，之后尺寸变化不再自动居中。 */
function onEditorIntent(): void {
    recenter.value = null;
}

function onComposeStart(): void {
    composing.value = true;
}

function onComposeEnd(): void {
    composing.value = false;
    void commitEdit();
}

/** 记下编辑面里选中了什么：只给界面显示用，写入一律走 diff。 */
function onEditorSelect(): void {
    const editor = editorRef.value;
    if (editor === null) {
        picked.value = null;
        return;
    }
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    picked.value = end > start ? {start, end} : null;
}

/** 撤回上一次改动：把那一段换回改动前的字，正文就地重读并把那段选中给人看。 */
async function undoLast(): Promise<void> {
    if (!canUndo.value) return;
    await commitEdit();
    await writeChain;
    const stack = [...undoStack.value];
    const entry = stack.pop();
    if (entry === undefined) return;
    undoStack.value = stack;
    busy.value = true;
    failure.value = null;
    const request: ReplaceRequest = {
        ...query(),
        replacement: entry.before,
        scope: "edit",
        address: entry.address,
        start: entry.start,
        before: entry.after,
    };
    const done = note(await props.panel.replace(request));
    busy.value = false;
    if (done === null) return;
    receipt.value = text("find.summaryUndone");
    if (chapter.value !== null && chapter.value.address === entry.address) {
        await reloadChapter(entry.address);
        await nextTick();
        selectRange(entry.start, entry.start + entry.before.length);
    }
    await refreshList(entry.address, entry.start);
}

/** 改动之后清单要重查（偏移变了），但光标留在同一章里，不把人弹回列表第一处。 */
async function refreshList(address: string, after: number): Promise<void> {
    if (result.value === null || term.value.trim() === "") {
        staleList.value = false;
        return;
    }
    const asked = query();
    const ticket = ++listSeq;
    const found = note(await props.panel.search(asked));
    if (found === null) return;
    // 两次重查叠在一起时只认最后一次：旧结果会把刚算好的光标覆盖回错的地方。
    if (ticket !== listSeq) return;
    result.value = found;
    searchedTerm.value = asked.term;
    staleList.value = false;
    const same = found.matches
        .map((hit, index) => ({hit, index}))
        .filter((item) => item.hit.address === address);
    const next = same.find((item) => item.hit.start >= after) ?? same[0];
    cursor.value = next === undefined ? 0 : next.index;
    revision.value += 1;
}

async function replaceOne(): Promise<void> {
    const hit = current.value;
    if (hit === null || busy.value) return;
    await commitEdit();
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
    await settleAfterWrite(hit.address, hit.start, replacement.value.length);
}

async function replaceAll(): Promise<void> {
    if (busy.value) return;
    confirming.value = false;
    await commitEdit();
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
    const shown = chapter.value;
    if (shown === null) {
        await runSearch();
        return;
    }
    await settleAfterWrite(shown.address, 0, 0);
}

/** 写完之后：正文就地重读、把改后的那段选中、清单重查但光标留在同一章。 */
async function settleAfterWrite(address: string, start: number, length: number): Promise<void> {
    if (chapter.value !== null && chapter.value.address === address) {
        await reloadChapter(address);
        await nextTick();
        selectRange(start, start + length);
    }
    await refreshList(address, start + length);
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

/**
 * 面板尺寸变了（侧边栏被拖宽拖窄、最大化/还原）：正文重新折行，
 * 之前居中的那一处会挪位置，按记住的范围重新居中一次。
 * 一帧只处理一次，拖动时 ResizeObserver 连着报很多次也只算最后一次。
 */
function onEditorResize(): void {
    const editor = editorRef.value;
    if (editor === null) {
        lastSize = null;
        return;
    }
    const now = {width: editor.clientWidth, height: editor.clientHeight};
    if (lastSize !== null && !sizeChanged(lastSize, now)) return;
    lastSize = now;
    const target = recenter.value;
    if (target === null) return;
    // 刚定位完就来的尺寸变化，多半是布局抖动而不是用户拖面板：这时的尺寸是中间态，量不准，不重滚。
    if (performance.now() - lastCenteredAt < 400) return;
    if (resizeFrame !== 0) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        const box = editorRef.value;
        const again = recenter.value;
        if (box === null || again === null) return;
        // 尺寸刚变完，下一帧才重新量：这一帧里量到的是旧折行。
        box.setSelectionRange(again.from, again.to);
        scrollEditorToOffset(again.from, again.to);
    });
}

let observer: ResizeObserver | null = null;

onMounted(() => {
    if (typeof ResizeObserver === "undefined") return;
    observer = new ResizeObserver(() => {
        onEditorResize();
    });
    // 观察面板根元素：它一直在（编辑面是按需出现的），而且它的宽度就是「侧边栏被拖成多宽」。
    const watched = rootRef.value;
    if (watched !== null) observer.observe(watched);
    // 同时观察编辑面自己：根元素被外壳限宽时宽度不再变，只有编辑面会随滚动条出现/消失而变。
    const box = editorRef.value;
    if (box !== null) observer.observe(box);
});

onBeforeUnmount(() => {
    if (resizeFrame !== 0) cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
    observer?.disconnect();
    observer = null;
});
</script>

<template>
    <div ref="rootRef" class="find">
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
                    :maxlength="5000"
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
                <Button variant="secondary" :disabled="!canUndo" data-find-undo @click="undoLast">
                    {{ text("find.undo") }}
                </Button>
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
                <div class="find__editor-wrap">
                    <textarea
                        ref="editorRef"
                        v-model="draft"
                        class="find__editor"
                        :readonly="!editable"
                        spellcheck="false"
                        wrap="soft"
                        :aria-label="text('find.editorLabel')"
                        data-find-editor
                        @input="onEditorInput"
                        @compositionstart="onComposeStart"
                        @compositionend="onComposeEnd"
                        @select="onEditorSelect"
                        @keyup="onEditorSelect"
                        @mouseup="onEditorSelect"
                        @pointerdown="onEditorIntent"
                        @wheel.passive="onEditorIntent"
                    ></textarea>
                    <textarea
                        ref="mirrorRef"
                        class="find__editor-mirror"
                        aria-hidden="true"
                        tabindex="-1"
                        readonly
                        wrap="soft"
                    ></textarea>
                </div>
                <div class="find__selection">
                    <p v-if="selectionNote !== null" class="find__selection-info" data-find-selection>{{ selectionNote }}</p>
                    <p v-else class="find__hint" data-find-selection-empty>{{ text("find.selectionNone") }}</p>
                    <p class="find__hint">{{ text("find.editHint") }}</p>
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
    /* 面板整体允许划选：有些外壳会给插件面板默认 user-select: none，
       那会让输入框和正文都拖不出选区，查找/替换这类功能直接没法用。 */
    user-select: text;
    -webkit-user-select: text;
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

.find__matches-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

/* 各章命中：一章一行、竖排；章多时列表自己滚动，右侧「打开正文」始终点得到。 */
.find__chapter-items {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    max-height: 40vh;
    overflow: auto;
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

.find__editor-wrap {
    position: relative;
}

/* 整章正文就是一个纯文本编辑面：选中再打字就是替换选区，光标由浏览器自己管，不会被打掉。 */
.find__editor {
    display: block;
    width: 100%;
    box-sizing: border-box;
    min-height: 12rem;
    max-height: 40vh;
    overflow: auto;
    /* 滚动条槽位常驻：否则内容一不溢出滚动条就消失，clientWidth 凭空多出十几像素，
       测量层按旧宽度量出来的折行与编辑面差一整行——侧边栏拉到最大宽度时最容易踩到。 */
    scrollbar-gutter: stable;
    margin: 0;
    padding: var(--space-2);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-control);
    background: var(--bg-main);
    color: var(--text-main);
    font-family: inherit;
    font-size: var(--text-sm);
    line-height: 1.7;
    white-space: pre-wrap;
    word-break: break-word;
    resize: vertical;
    cursor: text;
}

.find__editor:focus-visible {
    outline: var(--focus-outline);
    outline-offset: 1px;
}

.find__editor[readonly] {
    color: var(--text-muted);
    cursor: default;
}

/*
 * 测量层：和编辑面一样是一个 textarea（同一个排版引擎，断行、连续空格、tab 宽度完全一致），
 * 不可见、不能聚焦、不能滚动，只用来量「正文前 N 个字」排出来有多高。
 *
 * 为什么必须是 textarea 而不是 div：div 走的是另一套断行规则，和 textarea 的换行位置会差，
 * 之前两版「滚不到正中间、光标偏下」就是拿 div 量 textarea 排版量出来的。尺子必须和被量的东西同一种。
 */
.find__editor-mirror {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    /* 高度压成 0：textarea 的 scrollHeight 报的是「内容真实高度」，与盒子本身多高无关，
       所以这样才能量到整段文字排出来有多高。 */
    height: 0;
    box-sizing: border-box;
    margin: 0;
    /* 文字区必须与编辑面逐像素等宽：JS 里把宽度设成编辑面的 clientWidth
       （含内边距、不含边框与滚动条），测量层自己没有边框和滚动条，
       于是「宽度 - 内边距」正好等于编辑面的文字区宽度。折行规则也照抄编辑面。 */
    padding: var(--space-2);
    border: 0;
    resize: none;
    overflow: hidden;
    visibility: hidden;
    pointer-events: none;
    background: transparent;
    font-family: inherit;
    font-size: var(--text-sm);
    line-height: 1.7;
    white-space: pre-wrap;
    word-break: break-word;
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