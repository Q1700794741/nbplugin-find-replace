# Find & Replace for NeuroBook

像在 Word 里那样查找正文里的词、跳到那一处，然后单独替换或者一次全换 —— 只不过它直接在 NeuroBook 的侧栏里做，
改的是你项目里真正的正文 md。

[English](#english) · [中文](#中文)

---

## 中文

### 这是什么

NeuroBook v2 插件。在左侧边栏开一个面板：

- **查找**：列出每一处命中 —— 所在章节、第几行第几列、前后文，命中的词高亮。
- **跳转**：上一处 / 下一处逐处走，或者直接点列表里的一条；那一章的正文就地展开并滚到那一处。
- **替换**：改当前这一处，或者全书一次改完（要二次确认）。
- **不查词也能改**：面板里的正文整体就是一个可以改的文本框。选中一段直接打字就是替换它，每敲一个字立刻写进文件；改错了点「撤回」，删掉的词也能撤回来。

### 安装

1. 到 [Releases](../../releases) 下载 `nb.find-replace-<版本>.zip` 并解压，得到 `nb.find-replace/` 文件夹。
2. 打开 NeuroBook 的插件页，把这个**文件夹**拖进去。
3. 打开任意一本书，左侧边栏多出一个放大镜图标「查找替换」。

> 要拖的是构建产物（根目录有 `package.json`、`browser.js`、`project.js`、`locales/`），
> 不是源码目录 `find-replace/`。源码目录的清单里没有 `engines` 与 `l10n.locales`，拖进去会报
> 「（根）：/：must have required properties engines」和「l10n：/l10n：must have required properties locales」。

### 用法

1. 在「查找内容」里输入词语，点「查找」。
2. 面板列出每一处命中：所在章节、第几行第几列、前后文，命中的词高亮。
3. 「上一处 / 下一处」逐处走，或直接点列表里的某一条；那一章的正文就在**列表上方就地展开**，自动滚到那一处。
4. 「在编辑器中打开」把这一章用源码编辑器在侧边打开（不占掉你正在写的那一屏）。
5. 「替换为」里填新词（留空就是把命中的词删掉），然后：
   - 「替换这一处」只改当前这一处；
   - 「全部替换」改全书，要再点一次「确认全部替换」才动手。
6. 替换完成后**正文就地刷新**，面板不弹回列表；清单也重新查找一次，行号立刻是新的。
7. 命中列表自己可滚；标题右边有个「↑」箭头，点一下回到列表顶部。

### 不先查词也能改

面板里显示章节正文后，那个框**整章都可以直接改**，和 Word 里一样：

- **点一下再打字**：光标落在你点的地方，接着写。
- **拖出一段再打字**：和 Word 里选中再打字一样，敲下的第一个字直接把你拖的那段顶掉 —— 不是追加在后面。
- **点命中列表里的某一条**：那一处会被选中并滚到**编辑面的正中间**，不用自己再拨滚轮找，直接敲字就是替换它。
  位置由测量层先量一遍，再由编辑面自己量一遍为准（0.5.12 起）：测量层和编辑面一样是个 textarea，宽度按编辑面的可见宽度现设，把「正文前 N 个字」塞进去量它排出来多高；然后在系统缩放下测量层会量得偏小（行顶偏低，选中行就落在编辑框下半部分），所以量完会把光标前的正文临时放进编辑面自身再读一次高度，以编辑面的读数为准。0.5.5~0.5.7 曾改成读浏览器自己 reveal 之后的滚动量当尺子，那把尺子受壳影响、要靠 blur/focus 触发，本身还会多带一次浏览器自己的滚动，两把尺子来回抢就越抢越偏。
  **点得再多也不会越偏**（0.5.8 起）：每次定位领一个令牌，上一次定位还没跑完的那几帧复查一看到令牌过期就立刻收手，不会再把滚动条压回旧位置。之前点列表点得快时两个循环各压各的，旧循环晚到一步就把新算好的位置顶掉，累积成「点得越多越偏下」。
  定下位置之后还会连着复查几帧——浏览器设完选区会自己再滚一次，不压回去的话那一处就会落到可见范围最下方；你自己拨滚轮时它立刻让路。编辑面的滚动条槽位固定常驻，避免内容一不溢出滚动条就消失、文字区宽度凭空多出十几像素。
  面板放在侧边栏时宽度会被拖动，宽度一变正文就重新折行、那一处会整体挪走，所以面板尺寸一变会自动按记住的那一处重新居中（0.5.6 起）。你自己点进编辑面、拨滚轮或打字之后，它就不再替你摆位置。
  正文被你直接改过之后，点列表会先重查一遍清单；定位也不只信偏移 —— 按「那一段字」在全文里找离原位置最近的一处，
  找不到就停在原处，不会跳到不相干的地方。

每敲一个字都立刻写进文件，不用再点任何提交按钮。

- **打字即生效**：每次输入都写文件。写是串行的，连着敲一串字不会因为上一笔还没落盘而报过期。
- **中文输入法**：组字期间不写文件，上屏之后才写。
- **撤回**：点「撤回」回到敲字之前。同一处连着敲的字并成一条，一次撤回回到动笔前；
  把选中的词整块删掉也能撤回来。撤回只管本次面板里做的改动，栈存在这次面板会话里，关掉面板就没了。
- **写不进去时**（正文在期间被别人改过）：面板会报出来并且**不写文件**，
  屏幕上不会留着没落盘的字 —— 正文会重新读一遍。
- 直接在正文里改不看「查找内容」，也不做正则：写进去的就是字面量（`$1` 就是字面的 `$1`）。
- 一章超过 40 万字符时只显示前 40 万字符，这个框是只读的，不能直接改。

### 三个开关

| 开关 | 作用 |
| --- | --- |
| 区分大小写 | 默认不区分 |
| 全词匹配 | 只认完整的词，不认词中间的一段 |
| 正则表达式 | 按正则查；替换串里 `$1`…`$9` 指捕获组，`$&` 指整段命中，`$$` 是一个美元符 |

非正则模式下，替换串里的 `$` 按字面量写入。

### 认哪些正文

正文目录名在设置里改（默认「正文」）：

| 目录形态 | 章节从哪来 |
| --- | --- |
| `正文/` | 里面的 .md / .markdown / .mdown 就是章节，递归到 4 层 |
| `正文.content/` | 子目录是内容节点，正文是节点里的 index.md |
| `正文.binder/` | 章节平铺，章名与顺序取 binder.xml |

章名先取正文里的第一个 Markdown 标题，没有时取文件名。章序按章号与分卷括注（第五章（上）（中）（下））排。

### 设置

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 正文文件夹 | 正文 | 在项目根目录下找这个文件夹 |
| 上下文长度 | 40 | 命中列表里每条显示多少个前后文字符（5–200），只影响显示 |

### 已知边界

- **跳转到编辑器是尽力而为。** SDK 只保证 `nbook.view.open` 这一条内置命令，`nbook.editor.*` 不在作者可依赖范围；
  「在编辑器中打开」失败时面板会给出提示，直接在面板里的正文看即可，查找与替换不受影响。
  另外编辑器只打开到这一章，**不会自动把光标落到命中那一行** —— SDK 没有导出文档身份，定位到行的命令构造不出来。
  面板内的定位不依赖编辑器：命中词在正文里带底色，点一下就跳到那一处，当前这一处会滚到中间。
- 面板里的正文是原样显示的 markdown 源码，不是渲染后的排版。
- 替换是直接改写正文 md。写回用的是读文件时拿到的基线做条件写：期间你在编辑器里改过这一章，这一章就不动，
  报「正文在这期间被改过了」，重新查找后再替换。批量替换包在一个分组里，分组不回滚：前面写成功的章节不会退回去。
- 只认 .md / .markdown / .mdown，其余文件不当章节。读不动的章节跳过并给出提示。
- 查找一次最多带回 2000 条命中明细（总数照实显示）；全部替换不受这个上限影响。
- 正文 md 的编码靠 BOM 与 0x00 判：UTF-8（带或不带 BOM）、UTF-16、GBK 都能读；没有 BOM 且整篇一个 ASCII 字符都没有的
  UTF-16 文件与 GBK 无法区分，会按 GBK 读。写回一律是 UTF-8、不带 BOM。

### 目录结构

| 路径 | 干什么 |
| --- | --- |
| `plugin.ts` | 设置项声明，构建时读它生成清单 |
| `shared/contracts.ts` | 插件身份、设置项、远程服务合同（search / replace / read） |
| `shared/search.ts` | 查找与替换的纯函数：编译查询、扫命中算行列、单处替换、全部替换、展开捕获组、编辑面求改动（diff）、撤回栈合并 |
| `shared/chapters.ts` | 章节识别用到的纯函数：章名、排序、活页夹清单 |
| `shared/encoding.ts` | 读正文时的编码识别 |
| `backend/plugin.ts` | 项目入口：找正文目录、收章节、查找、写回（带基线条件写与分组） |
| `web/plugin.ts` | 浏览器入口：视图与调用项目入口 |
| `web/FindView.vue` | 查找替换面板（含章节正文、整章可编辑与撤回） |
| `locales/` | 界面文字（zh-CN / en-US） |
| `scripts/selftest.ts` | 自测（99 项） |
| `scripts/verify-dist.mjs` | 校验构建产物是不是能装 |
| `scripts/release.mjs` | 把 dist 复制成可拖入的安装文件夹并校验 |

### 自己构建

需要 [Bun](https://bun.sh)。

```sh
bun install
bun scripts/selftest.ts                                # 自测
bun node_modules/vue-tsc/bin/vue-tsc.js --noEmit        # 类型检查
bun node_modules/@notnotype/nb-plugin-sdk/cli.js build --clean
bun scripts/verify-dist.mjs dist                        # 清单校验
bun scripts/release.mjs                                 # 生成可拖入的 nb.find-replace/
```

---

## English

A NeuroBook v2 plugin that brings Word-style find & replace into the sidebar, operating on the real manuscript
markdown files in your project.

**Install** — download `nb.find-replace-<version>.zip` from [Releases](../../releases), unzip it, then open
NeuroBook's plugin page and drag the `nb.find-replace/` folder into it. A magnifier icon
appears in the left sidebar. Drag the build output, not the `find-replace/` source directory: the source manifest
has no `engines` and no `l10n.locales`, so importing it fails validation.

**Use** — type a word, press Find. Every hit is listed with its chapter, line, column and surrounding context.
Step through with Previous / Next or click any row: that chapter's text expands in place and scrolls to the match.
Fill in "Replace with" (leave it empty to delete the match) and press *Replace this one* or *Replace all*
(the latter asks for confirmation). After a replace the text refreshes in place, so you can see the result
without being thrown back to the list.

**Edit without searching** — the chapter text in the panel is one editable box, exactly like Word: click and
type to write there, or drag over a passage and type so the first character replaces it (never appended after
it). Every keystroke is written to the file immediately; there is no submit step. **Undo** takes you back to
what it was before you typed — even a deleted word comes back — and Chinese IME input is handled (nothing is
written while composing). A chapter over 400,000 characters is shown truncated and read-only.
Clicking a hit after you have edited the text re-runs the search first, and the caret is placed by locating that
same passage nearest to the old offset — never by trusting a stale offset. The matched passage is scrolled to the
vertical centre of the editor, so no wheel-scrolling is needed to find it. The position is re-checked for a
few frames after the selection is set, because the browser runs its own "barely reveal the caret" scroll that
would otherwise push the passage back down to the bottom edge. The offset is measured with a hidden text box
of the same kind as the editor, so both wrap text identically and the position is not skewed.

**Options** — Match case, Whole word, Regular expression (with `$1`...`$9`, `$&`, `$$` in the replacement).

**Manuscript layouts** — a plain `正文/` folder of .md files, a `正文.content/` content folder (chapters are
`index.md` inside nodes), or a `正文.binder/` binder (order and titles from `binder.xml`). The folder name is
configurable in settings.

**Known limits** — opening the editor is best effort (only `nbook.view.open` is a guaranteed SDK command) and
lands on the chapter, not the matched line; the panel shows raw markdown source, not rendered text; replaces
write straight to the manuscript md with a baseline check, and a batch replace is grouped but not rolled back;
at most 2000 hits are listed (replace-all is not capped); encoding is detected from BOM and NUL bytes
(UTF-8, UTF-16, GBK).

### License

MIT — see [LICENSE](LICENSE).