---
name: dsh-knowledge
description: "Local knowledge base (dsh-knowledge): an offline full-text index of the user's documents (markdown, notes, configs, source code) PLUS an experience library distilled from your own conversations. Search with kb_search and cite the source path; ACTIVELY call kb_remember when the conversation produces a reusable solution (bug fixed, config worked, tricky setup) — never wait to be asked. Use kb_ingest_session to backfill from past sessions; check kb_stats before claiming something is in the KB."
---

# dsh-knowledge — 本地知识库 + 经验库

**纯本地、零依赖**的知识库,两部分:

1. **文档知识库**:用户导入的文档(markdown/笔记/配置/源码)建成 SQLite FTS5 全文索引
2. **经验库(二期)**:把对话中**现场解决的实战问题**沉淀成可检索条目——你修过的 bug、调通的配置、踩过的坑

完全离线,不调 embedding API,中文用 trigram 分词,无需外部分词器。

## 何时使用(主动判断)

- 用户问的像是**他自己的资料**:他的笔记、项目 README/文档、配置、过去的决定、导入过的文件。
- 用户说"查一下知识库"、"按我笔记里的说法"、"上次我们是怎么解决的"。
- 你不确定答案是否在用户文档里——一次 `kb_search` 成本很低,而且有据可依。

## 主动记录经验(二期最重要的一条)

**由你主动发起,不要等用户要求:**

- 当对话**产生了可复用的解决方案**——修好了 bug、某个配置终于调通、棘手的搭建成功、工作流验证通过(尤其是经过调试/试错后)——**在同一回复里,答完立刻调用 `kb_remember`**。把问题和具体可用的解法(命令、配置键、精确步骤、坑点)提炼成简洁自包含的条目。
- 不要滥用:只记**真正可复用**的经验,日常问答/闲聊不记。一个已解决问题记一次。
- 用户显式要求("记一下"、"把这个存进知识库")同样处理。
- **`kb_ingest_session`** 读取**历史会话**(不带参数=列会话清单;带 sessionId=读转写),用于把过去的对话补录进经验库。
- **`kb_experiences`** 列出已记录的经验。经验条目和文档一样能被 `kb_search` 搜到。

## 使用流程

1. **`kb_search`** 传关键词(中文英文都行),例:`{"query": "UE4.27 MCP 配置"}` 或 `{"query": "deskbuddy hotkey", "limit": 8}`
2. 读返回的片段,每个片段带**来源路径、标题、行号区间**(经验条目则带 `🧠 经验 #id`)。
3. **必须引用来源**:`来源: <path> 第 <n>-<m> 行`。不要把检索到的内容冒充自己的知识。
4. 检索不到就明说"知识库中没有相关内容",再用通用知识回答,**不要编造文件路径**。
5. **扩充知识库**:`kb_add` 传文件或文件夹路径,文件夹默认递归。导入后再 `kb_search` 确认能搜到。
6. **`kb_stats`** 看库里有什么——在向用户保证"知识库里有 X"之前先查一下。

## 网页剪藏(三期)

用户看到好文章/教程/API 文档想收藏时,调用 **`kb_add_url`** 传 URL,自动抓正文(去导航/页脚/脚本)转 Markdown 入库(kind=web)。剪完用 `kb_search` 确认可搜。

## 交互面板(三期)

用户想**浏览/搜索**知识库界面时("打开知识库面板"、"搜一下知识库"),输出 `kbquery` 围栏渲染交互面板:

````markdown
```kbquery
{"placeholder":"搜索知识库…"}
```
````

支持 `{"q":"关键词"}` 预填。面板搜索框可实时检索,结果卡片带来源。

## 工具一览

| 工具 | 作用 |
|---|---|
| `kb_search` | 全文检索文档+经验+网页(query/limit/pathFilter),返回带来源的片段 |
| `kb_add` | 导入文件或文件夹(path/recursive) |
| `kb_add_url` | 剪藏网页入库(url) |
| `kb_stats` | 文档数、块数、经验数、类型分布、库路径 |
| `kb_list` | 列出已入库文档 |
| `kb_remember` | **主动**记录一条实战经验(title/problem/solution/tags/source) |
| `kb_ingest_session` | 读取历史会话转写,补录经验(无参=列会话) |
| `kb_experiences` | 列出已记录的经验 |

## 注意事项

- 导入路径**必须在工作区内**(绝对路径也校验),防止越界读取。
- 二进制/PDF/压缩包会被跳过;文件修改后重新 `kb_add` 同路径会自动增量更新(mtime 未变则跳过)。
- 数据库位置:`$DSH_HOME/knowledge/kb.sqlite`(默认 `~/.dsh/knowledge/kb.sqlite`),单文件、可整体备份。
- 会话日志读取:`~/.dsh/sessions/` 下的 JSONL(zstd 多帧压缩),插件按帧解码,只读不写。
