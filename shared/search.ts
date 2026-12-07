/**
 * 查找与替换的纯函数：编译查询、定位命中、算行号列号与上下文、生成替换后的新文本。
 *
 * 全部按「字符偏移」工作，偏移是 JS 字符串的下标（UTF-16 码元）。窗口里显示的行列号由这里算，
 * 写回文件时也用同一套偏移，所以「看到的第几行第几列」与「实际改的那一段」是同一个位置。
 *
 * 三个选项：
 * - 大小写敏感：关掉时用 i 标志。
 * - 全词匹配：命中两侧不能紧挨着「字母 / 数字 / 下划线」（含汉字，汉字也算词字符）。
 * - 正则：把输入当正则用；替换串里支持 $1..$9、$&、$$。
 *
 * 已知边界：替换一律把整章按 UTF-8（无 BOM）写回。
 */

/** 一次命中的位置与上下文。 */
export interface Span {
    readonly start: number;
    readonly end: number;
    readonly groups: readonly string[];
}

export interface Match {
    readonly start: number;
    readonly end: number;
    readonly line: number;
    readonly column: number;
    readonly before: string;
    readonly text: string;
    readonly after: string;
}

export interface SearchOptions {
    readonly caseSensitive: boolean;
    readonly wholeWord: boolean;
    readonly regex: boolean;
}

export type CompiledQuery =
    | {readonly ok: true; readonly pattern: RegExp}
    | {readonly ok: false; readonly code: string; readonly detail: string};

/** 一次最多保留多少个命中：超过就标 truncated，界面提示「只列了前 N 个」。 */
export const MAX_MATCHES = 2000;

/** 上下文半径（字符）上下限：设置项在这个区间里取值。 */
export const MIN_RADIUS = 5;
export const MAX_RADIUS = 200;

/** 词字符：字母、数字、下划线；汉字属于 \p{L}，所以「中国人」里的「中国」在全词模式下不算命中。 */
const WORD = "[\\p{L}\\p{N}_]";

const SPECIAL_CHARS = new Set(["\\", "^", "$", ".", "*", "+", "?", "(", ")", "[", "]", "{", "}", "|"]);

/** 按字面量转义：不用正则字面量里的字符类，逐字符判断更直观也更好读。 */
export function escapeRegExp(value: string): string {
    let out = "";
    for (const ch of value) out += SPECIAL_CHARS.has(ch) ? "\\" + ch : ch;
    return out;
}

/** 把输入编译成可执行的正则；输入不合法时返回失败码，界面按码给提示。 */
export function compileQuery(term: string, options: SearchOptions): CompiledQuery {
    if (term === "") return {ok: false, code: "empty-query", detail: ""};
    if (term.length > 200) return {ok: false, code: "query-too-long", detail: String(term.length)};
    let source = options.regex ? term : escapeRegExp(term);
    if (options.wholeWord) source = "(?<!" + WORD + ")(?:" + source + ")(?!" + WORD + ")";
    const flags = options.caseSensitive ? "gu" : "giu";
    try {
        return {ok: true, pattern: new RegExp(source, flags)};
    } catch (error) {
        return {ok: false, code: "bad-regex", detail: error instanceof Error ? error.message : String(error)};
    }
}

/** 偏移 → 行号与列号（都从 1 起）。只用于单个命中，批量时用 findMatches 里的单趟扫描。 */
export function positionOf(text: string, offset: number): {line: number; column: number} {
    let line = 1;
    let lineStart = 0;
    const end = Math.min(offset, text.length);
    for (let i = 0; i < end; i++) {
        if (text.charCodeAt(i) === 10) {
            line += 1;
            lineStart = i + 1;
        }
    }
    return {line, column: end - lineStart + 1};
}

/** 上下文里的换行压成一个可见记号，避免列表里出现多行。 */
function flatten(value: string): string {
    return value.replace(/\r/g, "").replace(/\n/g, " ⏎ ").replace(/\t/g, " ");
}

/**
 * 扫出所有命中的偏移。零宽命中（例如正则 a*）会被跳过并前移一位，
 * 否则 exec 的 lastIndex 不动，循环会卡死。
 */
export function scanSpans(text: string, pattern: RegExp, limit: number): Span[] {
    const flags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g";
    const re = new RegExp(pattern.source, flags);
    const spans: Span[] = [];
    let guard = 0;
    while (spans.length < limit && guard < 1000000) {
        guard += 1;
        const hit = re.exec(text);
        if (hit === null) break;
        const start = hit.index;
        const end = start + hit[0].length;
        if (end === start) {
            if (start + 1 > text.length) break;
            re.lastIndex = start + 1;
            continue;
        }
        spans.push({start, end, groups: hit.map((value) => value ?? "")});
    }
    return spans;
}

/** 命中列表：带行号、列号与前后文。行号用一趟扫描算完，不在每个命中上重扫全文。 */
export function findMatches(text: string, pattern: RegExp, radius: number, limit: number = MAX_MATCHES): Match[] {
    const spans = scanSpans(text, pattern, limit);
    const matches: Match[] = [];
    let cursor = 0;
    let line = 1;
    let lineStart = 0;
    for (const span of spans) {
        for (let i = cursor; i < span.start; i++) {
            if (text.charCodeAt(i) === 10) {
                line += 1;
                lineStart = i + 1;
            }
        }
        cursor = span.start;
        matches.push({
            start: span.start,
            end: span.end,
            line,
            column: span.start - lineStart + 1,
            before: flatten(text.slice(Math.max(0, span.start - radius), span.start)),
            text: text.slice(span.start, span.end),
            after: flatten(text.slice(span.end, Math.min(text.length, span.end + radius))),
        });
    }
    return matches;
}

/**
 * 展开替换串：非正则模式按字面量用（$1 就是字面的 $1）；
 * 正则模式下 $1..$9 取捕获组、$& 取整段命中、$$ 是一个美元符。
 */
export function expandReplacement(replacement: string, groups: readonly string[], matched: string, regex: boolean): string {
    if (!regex) return replacement;
    let out = "";
    for (let i = 0; i < replacement.length; i++) {
        const ch = replacement[i];
        if (ch !== "$" || i + 1 >= replacement.length) {
            out += ch;
            continue;
        }
        const next = replacement[i + 1];
        if (next === "$") {
            out += "$";
            i += 1;
            continue;
        }
        if (next === "&") {
            out += matched;
            i += 1;
            continue;
        }
        if (next >= "0" && next <= "9") {
            out += groups[Number(next)] ?? "";
            i += 1;
            continue;
        }
        out += ch;
    }
    return out;
}

/** 单处替换：按偏移切三段再拼回去。调用方负责确认这一段还是原来那段。 */
export function replaceAt(text: string, start: number, end: number, replacement: string): string {
    return text.slice(0, start) + replacement + text.slice(end);
}

/** 正文被切成的一段：命中处单独成段，界面据此加高亮。 */
export interface Segment {
    readonly text: string;
    readonly start: number;
    readonly end: number;
    /** 命中序号（对应 spans 的下标）；不是命中的那段是 -1。 */
    readonly hit: number;
}

/** 一次最多把正文切成多少段：命中太多时不再切，免得面板卡住。 */
export const MAX_SEGMENTS = 4000;

/**
 * 把正文按命中切成「普通文字 + 命中」交替的段，段与段拼起来必须还是原文。
 * 命中之间重叠或乱序时按给定顺序去重，界面上宁可少高亮，也不能把文字拼错。
 */
export function segmentText(text: string, spans: readonly {readonly start: number; readonly end: number}[]): Segment[] {
    const segments: Segment[] = [];
    let cursor = 0;
    for (let i = 0; i < spans.length && segments.length < MAX_SEGMENTS; i++) {
        const span = spans[i];
        if (span.start < cursor || span.end <= span.start || span.end > text.length) continue;
        if (span.start > cursor) segments.push({text: text.slice(cursor, span.start), start: cursor, end: span.start, hit: -1});
        segments.push({text: text.slice(span.start, span.end), start: span.start, end: span.end, hit: i});
        cursor = span.end;
    }
    if (cursor < text.length || segments.length === 0) {
        segments.push({text: text.slice(cursor), start: cursor, end: text.length, hit: -1});
    }
    return segments;
}

/** 正文渲染用的一段：比 Segment 多一个「是否被鼠标划中」的标记。 */
export interface Piece {
    readonly text: string;
    readonly start: number;
    readonly end: number;
    readonly hit: number;
    readonly selected: boolean;
}

/**
 * 在已有分段上再叠一层「划选」高亮：把与 [start, end) 相交的段切开。
 *
 * 浏览器原生的选区在焦点移走之后就不显示高亮了，而划完字必须把焦点交给输入框，
 * 所以划中的这一段要自己渲染出来，不能指望原生选区。
 * start/end 不合法（没划选、越界、空段）时原样返回，只是全都不带高亮。
 */
export function splitBySelection(segments: readonly Segment[], start: number, end: number): Piece[] {
    const plain = segments.map((item) => ({...item, selected: false}));
    if (start < 0 || end <= start) return plain;
    const pieces: Piece[] = [];
    for (const item of segments) {
        const from = Math.max(item.start, start);
        const to = Math.min(item.end, end);
        if (to <= from) {
            pieces.push({...item, selected: false});
            continue;
        }
        if (from > item.start) {
            pieces.push({text: item.text.slice(0, from - item.start), start: item.start, end: from, hit: item.hit, selected: false});
        }
        pieces.push({text: item.text.slice(from - item.start, to - item.start), start: from, end: to, hit: item.hit, selected: true});
        if (to < item.end) {
            pieces.push({text: item.text.slice(to - item.start), start: to, end: item.end, hit: item.hit, selected: false});
        }
    }
    return pieces;
}

/**
 * 由「各文本节点的长度」算出某个节点内偏移对应的整体字符偏移。
 * 划选时先在 DOM 里数出文本节点，这里把节点内偏移换算成正文里的偏移——
 * 界面把正文原样放进 <pre>，文本节点的长度之和就是正文的字符数，所以两者一一对应。
 */
export function offsetInNodes(lengths: readonly number[], nodeIndex: number, nodeOffset: number): number {
    if (nodeIndex < 0 || nodeIndex >= lengths.length) return -1;
    let total = 0;
    for (let i = 0; i < nodeIndex; i++) total += lengths[i];
    return total + Math.max(0, Math.min(nodeOffset, lengths[nodeIndex]));
}

/**
 * 划选后实际要写进去的字：用户在正文里直接敲的字优先，
 * 没敲过才退回「替换为」输入框里的字。两者都空就是删掉这一段。
 */
export function replacementOf(typed: string, fallback: string): string {
    return typed === "" ? fallback : typed;
}

/** 全部替换：从左到右拼，偏移不会因为前面变长而错位。返回新文本与替换处数。 */
export function replaceAllIn(
    text: string,
    pattern: RegExp,
    replacement: string,
    regex: boolean,
    limit: number = MAX_MATCHES,
): {text: string; count: number} {
    const spans = scanSpans(text, pattern, limit);
    let out = "";
    let cursor = 0;
    let count = 0;
    for (const span of spans) {
        const matched = text.slice(span.start, span.end);
        out += text.slice(cursor, span.start) + expandReplacement(replacement, span.groups, matched, regex);
        cursor = span.end;
        count += 1;
    }
    out += text.slice(cursor);
    return {text: out, count};
}
