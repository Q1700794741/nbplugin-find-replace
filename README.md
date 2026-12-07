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
- **不查词也能改**：在正文里点一下带底色的词、或者用鼠标拖出一段，直接敲键盘就改。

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
6. 替换完成后**正文就地刷新**，改过的那一段用绿色标出来，面板不弹回列表；清单也重新查找一次，行号立刻是新的。
7. 命中列表自己可滚；标题右边有个「↑」箭头，点一下回到列表顶部。

### 不先查词也能改

面板里显示章节正文后，有两种改法：

- **点一下带底色的词**：它就成了待改目标，焦点自动落到正文下方的输入框，直接敲字、回车提交。
- **用鼠标拖出一段文字**：同一套流程。鼠标拖到面板外面才松手也算数。

蓝色高亮 = 待改的目标；绿色高亮 = 刚改完的地方，一眼能看出改成什么样了。

- 敲了字就用敲的；一个都没敲，才退回「替换为」框里的字；两边都空就是删掉这一段。
- 回车提交，Esc 取消选中。
- 仍然可以不用这个输入框：选中后去填「替换为」再点「替换选中的这段」，效果一样。
- 选中替换不看「查找内容」，也不做正则：替换串按字面量写入（`$1` 就是字面的 `$1`）。
- 选中的两端空白与换行会自动收掉，只改真正选中的字。
- 正文在期间被别人改过、那一段已经不是原来那段时，面板会报「正文在这期间被改过了」并且不写文件。
- 在正文里只是**点一下**不会清掉已经记下的选中；要重来就按 Esc 或点「取消选中」。
- 一章超过 40 万字符时只显示前 40 万字符，截断部分不能选中替换。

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
| `shared/search.ts` | 查找与替换的纯函数：编译查询、扫命中算行列、单处替换、全部替换、展开捕获组、按命中切段、选中偏移换算 |
| `shared/chapters.ts` | 章节识别用到的纯函数：章名、排序、活页夹清单 |
| `shared/encoding.ts` | 读正文时的编码识别 |
| `backend/plugin.ts` | 项目入口：找正文目录、收章节、查找、写回（带基线条件写与分组） |
| `web/plugin.ts` | 浏览器入口：视图与调用项目入口 |
| `web/FindView.vue` | 查找替换面板（含章节正文与选中替换） |
| `locales/` | 界面文字（zh-CN / en-US） |
| `scripts/selftest.ts` | 自测（83 项） |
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
(the latter asks for confirmation). After a replace the text refreshes in place and the changed passage is
highlighted in green, so you can see the result without being thrown back to the list.

**Edit without searching** — click a highlighted word, or drag the mouse over any passage, then just type:
the caret goes to the input box under the text, Enter applies, Esc cancels. Blue means "about to change",
green means "just changed".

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
