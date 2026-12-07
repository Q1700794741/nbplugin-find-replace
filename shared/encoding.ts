/**
 * 把文件字节解成文字。中文 Windows 上正文 md 常见三种存法：UTF-8（带不带 BOM）、
 * ANSI（GBK，记事本「ANSI」）、UTF-16（记事本「Unicode」）。只按 UTF-8 硬解会把后两种
 * 变成一串 U+FFFD 乱码，而且不报错——所以这里按证据顺序试。
 *
 * 顺序为什么是这样：
 * 1. 有 BOM 就认 BOM，最可靠。
 * 2. 字节里有 0x00 就先当 UTF-16：UTF-8 与 GBK 的正文里都不会出现 0x00（GBK 首字节
 *    0x81–0xFE、尾字节 0x40–0xFE），而 UTF-16 里只要有一个 ASCII 字符（换行、标点、数字、
 *    空格）就必带一个 0x00。这一条必须放在严格 UTF-8 前面：「第」的 UTF-16LE 字节是 2C 7B，
 *    恰好是合法 UTF-8 的「,{」，严格 UTF-8 会「成功」解出一堆乱码而不报错。
 * 3. 严格 UTF-8（fatal 模式，非法字节直接抛，不会静默吐替换符）。
 * 4. 剩下最像的就是中文 ANSI（GBK）。
 * 5. 都不成立才用宽松 UTF-8 兜底：宁可带几个替换符，也不抛错把整章丢掉。
 *
 * 已知边界：没有 BOM、且一个 ASCII 字符都没有的 UTF-16 文件（整篇纯汉字）与 GBK 在字节上
 * 无法区分，只能按 GBK 读。带 BOM 或含换行/标点/空格的 UTF-16 不受影响。
 */

/** 严格 UTF-8 解不出来（非法字节序列）时抛错；解得出来才返回文字。 */
function strictUtf8(bytes: Uint8Array): string {
    return new TextDecoder("utf-8", {fatal: true}).decode(bytes);
}

/** 某个编码在这个运行环境里能不能用（老内核没有 gbk / utf-16be）。 */
function tryDecode(label: string, bytes: Uint8Array): string | null {
    try {
        return new TextDecoder(label).decode(bytes);
    } catch {
        return null;
    }
}

/**
 * 解出来的文字里有多少个「像正文」的字符：ASCII 可打印与换行、中日韩统一表意文字、
 * CJK 标点、全角符号。字节序猜错时这些字符会变成控制符与生僻码位，得分就低。
 */
function readable(text: string): number {
    let score = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        if (code === 0x09 || code === 0x0a || code === 0x0d) score += 1;
        else if (code >= 0x20 && code <= 0x7e) score += 1;
        else if (code >= 0x4e00 && code <= 0x9fff) score += 1;
        else if (code >= 0x3000 && code <= 0x303f) score += 1;
        else if (code >= 0xff00 && code <= 0xffef) score += 1;
        else if (code >= 0x3400 && code <= 0x4dbf) score += 1;
    }
    return score;
}

/**
 * 没有 BOM 时猜是不是 UTF-16：正文里出现 0x00 就只有 UTF-16 这一种解释。
 * LE / BE 两个方向都解一遍，取「像正文」字符更多的那个；都不像就返回 null 交给后面判。
 */
function guessUtf16(bytes: Uint8Array): string | null {
    if (bytes.length < 2 || bytes.length % 2 !== 0) return null;
    let hasNull = false;
    for (let i = 0; i < bytes.length; i += 1) {
        if (bytes[i] === 0x00) {
            hasNull = true;
            break;
        }
    }
    if (!hasNull) return null;
    let best: string | null = null;
    let bestScore = 0;
    for (const label of ["utf-16le", "utf-16be"]) {
        const text = tryDecode(label, bytes);
        if (text === null || text.includes("\uFFFD")) continue;
        const score = readable(text);
        if (score > bestScore) {
            best = text;
            bestScore = score;
        }
    }
    // 一半以上都得是「像正文」的字符，否则宁可交给 GBK / UTF-8 判。
    if (best === null || bestScore < best.length * 0.5) return null;
    return best;
}

/** 字节 → 文字。返回的文字不带 BOM。 */
export function decodeText(bytes: Uint8Array): string {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return strictUtf8(bytes.subarray(3));
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        return tryDecode("utf-16le", bytes.subarray(2)) ?? "";
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return tryDecode("utf-16be", bytes.subarray(2)) ?? "";
    }
    const wide = guessUtf16(bytes);
    if (wide !== null) return wide;
    try {
        return strictUtf8(bytes);
    } catch {
        // 不是合法 UTF-8，继续往下认。
    }
    const gbk = tryDecode("gbk", bytes);
    if (gbk !== null && !gbk.includes("\uFFFD")) return gbk;
    return new TextDecoder("utf-8").decode(bytes);
}
