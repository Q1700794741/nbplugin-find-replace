/**
 * 纯函数：Markdown 转纯文本、章名与排序。不碰文件服务，也不依赖 Vue，方便单独跑测试。
 */

export interface Chapter {
    /** 从 1 起的章序，与文件里的顺序一致。 */
    order: number;
    /** 章名：正文第一个 Markdown 标题，没有时取文件名。 */
    title: string;
    /** 章节正文的资源地址，例如 project://正文/第1章.md。 */
    address: string;
    /** 正文的字数（非空白字符数）。 */
    words: number;
}

/** 活页夹清单里的一章：编号是稳定身份，卷决定合并时插不插卷名。 */
export interface BinderChapter {
    id: string;
    title: string;
    group: string | null;
}

/** 转文本的开关，与设置里的两项一一对应。 */
export interface TextOptions {
    indent: boolean;
    dropTitleLine: boolean;
}

const FENCE = /^\s*(```|~~~)/;
const ATX = /^(#{1,6})\s+(.*)$/;
const QUOTE = /^\s*>\s?/;
const UL = /^\s*[-*+]\s+/;
const OL = /^\s*([0-9]+)[.)]\s+/;
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const SETEXT = /^\s*(=+|-+)\s*$/;
const TABLE_SEP = /^\s*\|?[\s:|-]{3,}$/;
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;
const CODE_SPAN = /`([^`]+)`/g;
const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK = /\[([^\]]+)\]\([^)]*\)/g;
const LINK_REF = /\[([^\]]+)\]\[[^\]]*\]/g;
const STRONG = /(\*\*|__)([\s\S]+?)\1/g;
const EMPHASIS = /(\*|_)([\s\S]+?)\1/g;
const STRIKE = /~~([^~]+)~~/g;
const TAG = /<[^>]+>/g;

const ENTITIES: readonly (readonly [RegExp, string])[] = [
    [/&lt;/g, "<"],
    [/&gt;/g, ">"],
    [/&quot;/g, "\""],
    [/&#39;/g, "'"],
    [/&nbsp;/g, " "],
    [/&amp;/g, "&"],
];

/** 行内记号去掉：图片与链接只留文字，强调与删除线去记号，行内代码去反引号，HTML 标签去掉、实体还原。 */
export function inlineText(source: string): string {
    let text = source;
    text = text.replace(IMAGE, "$1");
    text = text.replace(LINK, "$1");
    text = text.replace(LINK_REF, "$1");
    text = text.replace(CODE_SPAN, "$1");
    text = text.replace(STRIKE, "$1");
    text = text.replace(STRONG, "$2");
    text = text.replace(EMPHASIS, "$2");
    text = text.replace(TAG, "");
    for (const [pattern, replacement] of ENTITIES) text = text.replace(pattern, replacement);
    return text;
}

/** 一行 ATX 标题（# 开头）：给出去掉井号的文字；不是标题时 null。 */
function atxTitle(line: string): string | null {
    const heading = ATX.exec(line);
    if (heading === null) return null;
    return inlineText(heading[2]).replace(/#+$/, "").trim();
}

/**
 * Markdown 转纯文本。逐行处理：围栏代码块的内容原样保留（只去围栏），标题去井号，引用去大于号，列表去记号，
 * 分隔线换成一行破折号，表格去掉竖线；行内记号交给 inlineText。空行压成一个，段落之间留一个空行。
 */
export function markdownToText(markdown: string, options: TextOptions): string {
    const source = plainBody(markdown);
    const lines = source.split("\n");
    const out: string[] = [];
    let fenced = false;
    let headings = 0;
    let paragraphs = 0;
    for (let index = 0; index < lines.length; index += 1) {
        const raw = lines[index] ?? "";
        if (FENCE.test(raw)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) {
            out.push(raw.replace(/\s+$/, ""));
            continue;
        }
        const atx = atxTitle(raw);
        if (atx !== null) {
            headings += 1;
            // 正文第一行的一级标题通常就是章节名：文件名已经有它，默认不留。
            if (options.dropTitleLine && headings === 1 && paragraphs === 0) continue;
            out.push(atx);
            if (paragraphs === 0) paragraphs += 1;
            continue;
        }
        // 老式标题：一行文字 + 下一行全是等号或连字符（Markdown 里这比分隔线优先）。
        const underline = lines[index + 1];
        if (raw.trim() !== "" && !raw.trimStart().startsWith("|") && underline !== undefined && SETEXT.test(underline)) {
            index += 1;
            const title = inlineText(raw).trim();
            if (title !== "") {
                headings += 1;
                if (options.dropTitleLine && headings === 1 && paragraphs === 0) continue;
                out.push(title);
                if (paragraphs === 0) paragraphs += 1;
                continue;
            }
        }
        if (HR.test(raw)) {
            out.push("———");
            continue;
        }
        let line = raw.replace(QUOTE, "").replace(UL, "").replace(OL, "$1. ");
        if (TABLE_SEP.test(line)) continue;
        if (line.trimStart().startsWith("|")) line = line.replace(/\|/g, " ").replace(/\s+/g, " ");
        line = inlineText(line).replace(/\s+$/, "");
        if (line.trim() !== "") paragraphs += 1;
        out.push(line);
    }
    const shaped: string[] = [];
    for (const line of out) {
        const trimmed = line.trim();
        if (trimmed === "") {
            shaped.push("");
            continue;
        }
        if (options.indent && trimmed !== "———" && !trimmed.startsWith("　　")) shaped.push("　　" + trimmed);
        else shaped.push(trimmed);
    }
    // 收尾不用 trim()：它会连段首缩进的全角空格（U+3000）一起吃掉，只去掉多余的换行。
    return shaped.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").replace(/\n+$/, "");
}

/** 字数：非空白字符数。中文按字、西文按字符，只给一个大小感，不当统计口径。 */
export function countWords(text: string): number {
    let count = 0;
    for (const char of text) if (!/\s/.test(char)) count += 1;
    return count;
}

/** 去掉 BOM、把换行统一成 \n、去掉 YAML 前言。 */
function plainBody(markdown: string): string {
    return markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(FRONT_MATTER, "");
}

/** 正文里的第一个 Markdown 标题；没有时 null。跳过 YAML 前言与代码围栏。 */
export function headingOf(markdown: string): string | null {
    const lines = plainBody(markdown).split("\n");
    let fenced = false;
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        if (FENCE.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) continue;
        const atx = atxTitle(line);
        if (atx !== null && atx !== "") return atx;
        const underline = lines[index + 1];
        if (line.trim() !== "" && !line.trimStart().startsWith("|") && underline !== undefined && SETEXT.test(underline)) {
            const title = inlineText(line).trim();
            if (title !== "") return title;
        }
    }
    return null;
}

/** 文件名当章名：去目录、去扩展名、去开头编号（00001-、01_、12.）和“第10章”这类中文章序。 */
export function titleFromFileName(name: string): string {
    const base = name.split("/").pop() ?? name;
    const stem = base.replace(/\.(md|markdown|mdown)$/i, "").trim();
    const numbered = stem.replace(/^\d{2,6}[-_.、\s]*/, "").trim();
    const ordered = numbered.replace(/^第\s*[0-9〇零一二三四五六七八九十百千万两]+\s*[章节回卷篇部集]\s*[·、.:：\-—]?\s*/, "").trim();
    const title = stripped(stem, numbered, ordered);
    return title === "" ? "未命名" : title;
}

/** 从宽到窄取第一个非空的剥法结果：剥完就空了说明文件名本身就是编号，退回原始名。 */
function stripped(stem: string, numbered: string, ordered: string): string {
    if (ordered !== "") return ordered;
    if (numbered !== "") return numbered;
    return stem;
}

/** 解析 binder.xml：分组（卷）里的章节按出现顺序给出，id 归一成不带前导零的数字串。 */
export function parseBinderManifest(xml: string): {chapters: readonly BinderChapter[]; groups: readonly string[]} {
    const chapters: BinderChapter[] = [];
    const groups: string[] = [];
    let group: string | null = null;
    const pattern = /<(\/?)(group|chapter)\b([^>]*?)(\/?)>/g;
    let match = pattern.exec(xml);
    while (match !== null) {
        const closing = match[1] === "/";
        const tag = match[2];
        const attributes = match[3] ?? "";
        const selfClosing = match[4] === "/";
        if (tag === "group") {
            if (closing) group = null;
            else {
                const title = attribute(attributes, "title");
                if (title !== null && title !== "") {
                    group = title;
                    groups.push(title);
                }
                if (selfClosing) group = null;
            }
        } else if (!closing) {
            const id = attribute(attributes, "id");
            if (id !== null && id !== "") {
                chapters.push({id: normaliseId(id), title: attribute(attributes, "title") ?? "", group});
            }
        }
        match = pattern.exec(xml);
    }
    return {chapters, groups};
}

/** 读一个 XML 属性；双引号与单引号都认，没有时 null。 */
function attribute(source: string, name: string): string | null {
    const pattern = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')");
    const match = pattern.exec(source);
    if (match === null) return null;
    return match[2] ?? match[3] ?? "";
}

/** 清单里的编号：有前导零时去掉，其它原样。 */
function normaliseId(id: string): string {
    return /^\d+$/.test(id) ? String(Number(id)) : id;
}

const DIGITS: Readonly<Record<string, number>> = {
    "〇": 0, "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
};

const UNITS: Readonly<Record<string, number>> = {"十": 10, "百": 100, "千": 1000};

/** 中文数字转数：十五、二十、一百零五、三百二十一都认；认不出时 null。 */
export function chineseNumber(source: string): number | null {
    let total = 0;
    let current = 0;
    let seen = false;
    for (const char of source) {
        const digit = DIGITS[char];
        if (digit !== undefined) {
            current = digit;
            seen = true;
            continue;
        }
        const unit = UNITS[char];
        if (unit === undefined) return null;
        total += (current === 0 ? 1 : current) * unit;
        current = 0;
        seen = true;
    }
    return seen ? total + current : null;
}

const collator = new Intl.Collator("zh-CN", {numeric: true, sensitivity: "base"});

/** 文件名开头的编号：00001-章 → 1。 */
function leadingNumber(name: string): number | null {
    const match = /^\d{1,6}(?=[^\d]|$)/.exec(name);
    return match === null ? null : Number(match[0]);
}

/** 「第X章」里的章序：阿拉伯数字与中文数字都认。 */
function chapterNumber(name: string): number | null {
    const match = /第\s*([0-9〇零一二三四五六七八九十百千两]+)\s*[章节回卷篇部集]/.exec(name);
    if (match === null) return null;
    const raw = match[1];
    return /^\d+$/.test(raw) ? Number(raw) : chineseNumber(raw);
}

/** 同一章拆成几段时的记号：上/中/下、续、终，以及「上篇」「中卷」这类后缀。 */
const SUB_MARKERS: Readonly<Record<string, number>> = {
    "上": 1, "上篇": 1, "上部": 1, "上卷": 1, "上集": 1,
    "中": 2, "中篇": 2, "中部": 2, "中卷": 2, "中集": 2,
    "下": 3, "下篇": 3, "下部": 3, "下卷": 3, "下集": 3,
    "续": 4, "续篇": 4, "续卷": 4, "后篇": 5, "终": 6, "终篇": 6, "完结": 6, "完": 6,
};

/** 名字末尾的括注：（上）（中）（下）、（一）（二）（三）、【上】、[2]。 */
const BRACKET_TAIL = /[（(【\[]\s*([^（）()【】\[\]]{1,10}?)\s*[）)】\]]\s*$/;

/** 名字里任意位置的括注：和上面同一个形状，只是不要求它落在末尾（章节名常跟在括注后面）。 */
const BRACKET_ANY = /[（(【\[]\s*([^（）()【】\[\]]{1,10}?)\s*[）)】\]]/g;

/** 「第5章上」「第三回·下篇」这种不带括号的写法：只认紧跟在章/节/回后面的记号。 */
const CHAPTER_TAIL_MARK = /[章节回卷篇部集]\s*[·、.：:]?\s*(上|中|下|续|终)(?:篇|部|卷|集)?\s*$/;

/**
 * 同一章拆成几段时的次序号：（上）=1、（中）=2、（下）=3、（一）=1、（2）=2、第5章上=1。
 * 认不出时 null。排序靠它把「第五章（上）（中）（下）」排成上、中、下，而不是按拼音 上(shang)、下(xia)、中(zhong)。
 */
export function volumeRank(name: string): number | null {
    const stem = name.replace(/\.(md|markdown|mdown)$/i, "").trim();
    const bracket = BRACKET_TAIL.exec(stem);
    if (bracket !== null) {
        const ranked = markRank(bracket[1] ?? "");
        if (ranked !== null) return ranked;
    }
    // 括注后面还跟着章节名（「第五章（上）夜路」）时，末尾那条认不出来；
    // 退一步：在章号标记之后的任意位置找第一个能当分卷记号的括注。
    BRACKET_ANY.lastIndex = anchorEnd(stem);
    let found = BRACKET_ANY.exec(stem);
    while (found !== null) {
        const ranked = markRank(found[1] ?? "");
        if (ranked !== null) return ranked;
        found = BRACKET_ANY.exec(stem);
    }
    const marked = CHAPTER_TAIL_MARK.exec(stem);
    if (marked !== null) {
        const ranked = markRank(marked[1] ?? "");
        if (ranked !== null) return ranked;
    }
    return null;
}

/**
 * 章号标记结束的位置：分卷括注必须出现在章号之后（「第五章（上）夜路」），
 * 免得把正文里别处的括号数字当成分卷记号。没有章号时从头找。
 */
function anchorEnd(stem: string): number {
    const chapter = /第\s*[0-9〇零一二三四五六七八九十百千两]+\s*[章节回卷篇部集]/.exec(stem);
    if (chapter !== null) return chapter.index + chapter[0].length;
    const leading = /^\d{1,6}(?=[^\d]|$)/.exec(stem);
    if (leading !== null) return leading[0].length;
    return 0;
}

/** 记号本身换成数：先查表，再当阿拉伯数字，最后当中文数字。 */
function markRank(token: string): number | null {
    const cleaned = token.replace(/[\s·・.、：:]/g, "");
    if (cleaned === "") return null;
    const named = SUB_MARKERS[cleaned];
    if (named !== undefined) return named;
    if (/^\d+$/.test(cleaned)) return Number(cleaned);
    if (/^[〇零一二三四五六七八九十百千两]+$/.test(cleaned)) return chineseNumber(cleaned);
    return null;
}

/**
 * 目录里的名字按章序排：先比章号（第X章、开头编号），章号相同再比分段记号（上 < 中 < 下 < 续 < 终），
 * 最后交给中文排序（数字按数值比）。普通文件夹里文件名的顺序不可信，这里给出一个和读者预期一致的顺序。
 */
export function compareNames(left: string, right: string): number {
    const a = chapterNumber(left) ?? leadingNumber(left);
    const b = chapterNumber(right) ?? leadingNumber(right);
    if (a !== null && b !== null && a !== b) return a - b;
    if (a !== null && b === null) return -1;
    if (a === null && b !== null) return 1;
    const av = volumeRank(left) ?? 0;
    const bv = volumeRank(right) ?? 0;
    if (av !== bv) return av - bv;
    return collator.compare(left, right);
}

/** Windows 与项目地址都不接受的文件名：留着会写出一个打不开的文件。 */
export function safeFileName(name: string): string {
    const cleaned = name
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^\.+/, "")
        .trim()
        .slice(0, 80)
        .trim();
    return cleaned === "" ? "未命名" : cleaned;
}

/** 分章文件名的序号前缀：三位，过千时四位，按名字排序就是章序。 */
export function indexPrefix(order: number, total: number): string {
    const width = total >= 1000 ? 4 : 3;
    return String(order).padStart(width, "0") + "-";
}

/**
 * 多选格式的切换：选中就去掉，没选就加上。允许全部取消到空数组——界面会把导出按钮禁用并提示，
 * 但不再拦着「最后一个不许取消」（0.6.0 里这个守卫让用户从默认两种 TXT 换到 EPUB/MOBI 时点不动）。
 */
export function toggleFormat<T extends string>(current: readonly T[], format: T): T[] {
    return current.includes(format) ? current.filter((item) => item !== format) : [...current, format];
}
