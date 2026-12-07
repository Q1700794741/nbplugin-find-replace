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
 * 界面把正文原样放进 <pre> 时，文本节点的长度之和就是正文的字符数。
 */
export function offsetInNodes(lengths: readonly number[], nodeIndex: number, nodeOffset: number): number {
    if (nodeIndex < 0 || nodeIndex >= lengths.length) return -1;
    let total = 0;
    for (let i = 0; i < nodeIndex; i++) total += lengths[i];
    return total + Math.max(0, Math.min(nodeOffset, lengths[nodeIndex]));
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

// ---------------------------------------------------------------- 编辑面：diff 与撤回

/**
 * 两份文本之间的一处改动：磁盘上是 before，编辑面里是 after，位置在 start。
 *
 * before 与 after 同时为空表示两份文本一样（diffText 会返回 null，不会造出这种条目）。
 */
export interface Diff {
    readonly start: number;
    readonly before: string;
    readonly after: string;
}

/** 撤回栈里的一条：把 [start, start+after.length) 这一段换回 before。 */
export interface UndoEntry {
    readonly address: string;
    readonly start: number;
    readonly before: string;
    readonly after: string;
}

/** 撤回栈最多留多少条：一章里连着改几千次也不该把内存吃满。 */
export const MAX_UNDO = 200;

/** 高位代理（UTF-16 的前半个码元）：偏移不能落在它后面，否则会把一个字劈成两半。 */
function isHighSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdbff;
}

/**
 * 求「磁盘上的文本」与「编辑面里的文本」之间唯一的一处增删。
 *
 * 为什么只需要公共前缀 + 公共后缀：编辑面是一次一处的输入（敲字、退格、粘贴、替换选区），
 * 两份文本之间只会有一处连续的不同；即便用户连着敲了好几个字还没落盘，
 * 这些字也必然相邻，仍然是一处。
 *
 * 偏移不会落在代理对中间：那样写回文件时会把一个 emoji 劈成两半，读回来直接坏掉。
 * 两份文本完全相同时返回 null。
 */
export function diffText(baseline: string, draft: string): Diff | null {
    if (baseline === draft) return null;
    const limit = Math.min(baseline.length, draft.length);
    let head = 0;
    while (head < limit && baseline.charCodeAt(head) === draft.charCodeAt(head)) head += 1;
    if (head > 0 && isHighSurrogate(baseline.charCodeAt(head - 1))) head -= 1;
    let tail = 0;
    while (tail < limit - head
        && baseline.charCodeAt(baseline.length - 1 - tail) === draft.charCodeAt(draft.length - 1 - tail)) {
        tail += 1;
    }
    // 后缀同样不能从代理对的后半个码元开始。
    if (tail > 0 && isHighSurrogate(baseline.charCodeAt(baseline.length - tail))) tail -= 1;
    return {
        start: head,
        before: baseline.slice(head, baseline.length - tail),
        after: draft.slice(head, draft.length - tail),
    };
}

/**
 * 撤回栈并栈：同一处上连着敲的字并成一条，一次撤回回到敲字之前。
 *
 * 四种合并（都要求同一章）：
 * 1. 在同一处接着改（start 相同、磁盘上那段正是上一条的 after）：合成一条。
 * 2. 紧接上一条之后插入（before 为空、start 正好接在 after 末尾）：接在上一条后面。
 * 3. 从上一条末尾退格（after 为空、删掉的正是上一条 after 的结尾）：把那一截切掉。
 * 4. 合并后 before 与 after 又一样了（敲了又删光）：这一条直接作废。
 * 其余情况另起一条。
 */
export function mergeUndo(stack: readonly UndoEntry[], entry: UndoEntry): UndoEntry[] {
    const out = [...stack];
    const last = out[out.length - 1];
    if (last !== undefined && last.address === entry.address) {
        const end = last.start + last.after.length;
        if (entry.start === last.start && entry.before === last.after) {
            const merged: UndoEntry = {address: last.address, start: last.start, before: last.before, after: entry.after};
            if (merged.before === merged.after) out.pop();
            else out[out.length - 1] = merged;
            return trimUndo(out);
        }
        if (entry.before === "" && entry.start === end) {
            out[out.length - 1] = {address: last.address, start: last.start, before: last.before, after: last.after + entry.after};
            return trimUndo(out);
        }
        if (entry.after === ""
            && entry.before.length <= last.after.length
            && entry.start + entry.before.length === end
            && last.after.endsWith(entry.before)) {
            const kept = last.after.slice(0, last.after.length - entry.before.length);
            const merged: UndoEntry = {address: last.address, start: last.start, before: last.before, after: kept};
            if (merged.before === merged.after) out.pop();
            else out[out.length - 1] = merged;
            return trimUndo(out);
        }
    }
    out.push(entry);
    return trimUndo(out);
}

/** 栈太长就丢掉最早的那几条：撤回只对最近的改动有意义。 */
function trimUndo(stack: UndoEntry[]): UndoEntry[] {
    return stack.length <= MAX_UNDO ? stack : stack.slice(stack.length - MAX_UNDO);
}

/**
 * 清单里的偏移可能已经过期（在正文里直接打字之后）：按「那一段字」在眼前正文里就近重新定位。
 *
 * 先看原偏移上的字是不是还是那一段；不是就在全文里找同一段字的所有出现，取离原偏移最近的一处。
 * 一处都找不到就返回 null，由调用方退回原偏移（宁可停在原处，也不跳到毫不相干的地方）。
 */
export function relocateSpan(
    text: string,
    start: number,
    end: number,
    wanted: string,
): {readonly start: number; readonly end: number} | null {
    if (wanted === "") return null;
    const size = text.length;
    const from = Math.max(0, Math.min(start, size));
    const to = Math.max(from, Math.min(end, size));
    if (text.slice(from, to) === wanted) return {start: from, end: to};
    let best: {start: number; end: number} | null = null;
    let bestDistance = Number.MAX_SAFE_INTEGER;
    let at = text.indexOf(wanted);
    while (at >= 0) {
        const distance = Math.abs(at - from);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = {start: at, end: at + wanted.length};
        }
        at = text.indexOf(wanted, at + 1);
    }
    return best;
}

/**
 * 把某一处滚到视口正中间该用的 scrollTop。
 *
 * 量不到高度（元素还没排版完、或者被藏起来了）时返回 null，让调用方等排版出来再试，
 * 而不是拿 0 当高度把内容顶到别处去。
 */
export function centeredScrollTop(top: number, clientHeight: number, scrollHeight: number): number | null {
    if (!Number.isFinite(top) || clientHeight <= 0 || scrollHeight <= 0) return null;
    const most = Math.max(0, scrollHeight - clientHeight);
    return Math.max(0, Math.min(Math.round(top - clientHeight / 2), most));
}

/**
 * 已知「正文前 N 个字排出来多高」，求光标所在那一行的顶边位置。
 *
 * 测量层和编辑面一样是 textarea：把前 N 个字塞进去，量它的 scrollHeight，
 * 减去最后一行的行高和下内边距，就是光标那一行的顶边。
 * 量不到有效数字（还没排版完、或被藏起来）时返回 null，让调用方等下一帧再量，
 * 绝不拿 0 当高度把内容顶到别处去。
 */
export function lineTopFromHeight(
    height: number,
    lineHeight: number,
    padBottom: number,
): number | null {
    if (!Number.isFinite(height) || !Number.isFinite(lineHeight) || lineHeight <= 0) return null;
    const below = Number.isFinite(padBottom) ? padBottom : 0;
    return Math.max(0, height - lineHeight - below);
}



/**
 * 自动居中之后，滚动位置有没有被别的东西挪走。
 *
 * 浏览器在 setSelectionRange / focus 之后会自己做一次「把光标勉强露出来」的滚动，
 * 那是它自己的最小滚动，会把我们算好的正中间顶掉（症状：光标落在可见范围的最下方）。
 * 所以要连续几帧复查，差超过 1 像素就再压回去，直到稳定。
 */
export function scrollDrifted(current: number, desired: number): boolean {
    if (!Number.isFinite(current) || !Number.isFinite(desired)) return false;
    return Math.abs(current - desired) > 1;
}

/** 一个可滚动盒子的可见尺寸：编辑面被侧边栏拖宽拖窄时，这两个数会变。 */
export interface BoxSize {
    readonly width: number;
    readonly height: number;
}

/**
 * 盒子的可见尺寸有没有变（差 0.5 像素以上才算，浏览器取整不算）。
 *
 * 尺寸一变，正文会重新折行，之前算好的滚动位置就不再对得上那一处 —— 侧边栏里最容易踩这个。
 */
export function sizeChanged(from: BoxSize, to: BoxSize): boolean {
    if (!Number.isFinite(from.width) || !Number.isFinite(from.height)) return false;
    if (!Number.isFinite(to.width) || !Number.isFinite(to.height)) return false;
    return Math.abs(from.width - to.width) > 0.5 || Math.abs(from.height - to.height) > 0.5;
}




/**
 * 一次定位的令牌：每发一次定位令牌加一，旧的那次循环一看到令牌过期就立刻收手。
 *
 * 为什么要它：点列表点得快时，上一次定位的「连续几帧把 scrollTop 压回目标」还没跑完，
 * 新的定位已经开始了。两个循环各自压各自的 scrollTop，旧循环晚到一步就把新算好的位置顶掉，
 * 表现正是「点得越多越偏下」—— 累积漂移，不是单次算错。
 */
export function centeringIsCurrent(token: number, latest: number): boolean {
    return Number.isFinite(token) && Number.isFinite(latest) && token === latest;
}

/** 把一处改动应用到一份文本上（撤回时用：把 after 那一段换回 before）。 */
export function applyDiff(text: string, start: number, before: string, after: string): string {
    return text.slice(0, start) + after + text.slice(start + before.length);
}