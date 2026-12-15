# biji-cli

用 `biji` 在终端管理得到大脑（Get笔记）的笔记、知识库和订阅。用 `biji mcp` 给 AI 客户端提供同一套工具。

[0.6.0 操作指南](docs/workflows.md) · [功能缺口与进度](docs/progress.md) · [开发约定](AGENTS.md)

```bash
biji list --sort edited-desc -n 20 --json
biji tag list --all
biji search "复盘" --scope all --json
biji chat "提炼不同观点" --note NOTE_ID --kb TOPIC --dry-run
biji image ./page.png --ocr --dry-run
biji kb upload TOPIC ./report.pdf --dry-run
biji kb dir list TOPIC --recursive
biji kb download TOPIC --out ./files --recursive --dry-run
biji backup --out ./archive --limit 10 --dry-run
biji sync --out ./archive --dry-run
biji blogger list TOPIC
biji live list TOPIC
```

语义搜索和显式 `--openapi` 需要独立的 `BIJI_API_KEY` 和 `BIJI_CLIENT_ID`。默认使用网页账号。问答、图片识别和部分订阅会消耗权益，执行前可先检查 `--dry-run`。查看 [账号接入与各命令的边界](docs/workflows.md)。

```bash
npm i -g @gitnapp/biji-cli     # 需要 Node ≥22.13；或下载单文件二进制（见下文）
biji auth login
biji setup add claude-code     # 把 `biji mcp` 注册进 AI 客户端
```

npm 上只发布 `@gitnapp/biji-cli` 一个包：它是一个零依赖的单文件 bundle（`dist/biji.js`），SDK、队列、MCP server 都打在里面。

## 结构

```
.
├── apps/
│   ├── cli/            @gitnapp/biji-cli     唯一发布的包：`biji` 命令；src/commands/* 每个子命令一个文件，esbuild 打成 dist/biji.js
│   └── mcp/            @gitnapp/biji-mcp     (private) MCP server，src/tools/* 按领域分组，由 `biji mcp` 启动
├── packages/
│   ├── biji-client/    @gitnapp/biji-client  (private) SDK：client.ts (HTTP/SSE) · auth.ts · api.ts (~117 端点)
│   │                                         · flows.ts (跨端复用的业务流程) · markdown.ts (md → TipTap)
│   └── biji-queue/     @gitnapp/biji-queue   (private) 本地 SQLite 队列 + 后台 worker
├── scripts/build-bin.mjs  用 bun 把 dist/biji.js 编译成各平台单文件二进制
├── scripts/capture/    抓包脚本（不在 workspace 内，仅开发用）
├── Dockerfile · compose.yaml · .dockerignore
└── pnpm-workspace.yaml · tsconfig.base.json
```

分层规则：`api.ts` 只放一对一的端点函数；需要多步组合的操作（媒体上传三步、KB 别名解析、note_id → resource_id 映射、markdown 建笔记、链接解析摘要）统一放在 `flows.ts`，CLI / MCP / queue 三端都直接调用它，不各自复制一份。`@gitnapp/biji-mcp`、`@gitnapp/biji-queue` 通过 `workspace:*` 引用 `@gitnapp/biji-client`；`@gitnapp/biji-cli` 把这三个内部包都作为 devDependency，构建时 esbuild 打进同一个文件。新端点都从浏览器抓包逆向得到（见下文「逆向新端点」）。

## 安装与构建

需要 `pnpm@10+` 和 `node@22.13+`（队列用内置的 `node:sqlite`）。

```bash
pnpm install
pnpm -r build          # 拓扑顺序：client → queue → mcp → cli（最后 esbuild 出 apps/cli/dist/biji.js）
```

开发模式（tsx 直接跑源码，内部包需先 `pnpm -r build`）：

```bash
pnpm dev:cli           # tsx apps/cli/src/cli.ts
pnpm dev:mcp           # tsx apps/cli/src/cli.ts mcp
```

### 本地验证

```bash
pnpm install --ignore-scripts --frozen-lockfile
pnpm test              # 完整构建 + CLI mock 回归测试
```

回归测试使用临时队列、模拟接口和合成媒体文件，覆盖原文、摘要、上传、批处理、知识库翻页和导出。不需要登录或消耗解析额度。

### 单文件二进制

不想装 Node 的话，可以把 `dist/biji.js` 编译成一个可执行文件（基于 `bun build --compile`，bun 作为 devDependency 自动安装）：

```bash
pnpm build:bin         # 当前平台 → release/biji-<os>-<arch>
pnpm build:bin:all     # linux-x64/arm64 · darwin-x64/arm64 · windows-x64（交叉编译）
node scripts/build-bin.mjs linux-arm64 darwin-arm64   # 指定目标（需先 pnpm -r build）
```

产物约 60–85MB，无任何运行时依赖。用法：

```bash
./biji-linux-x64 search "关键词"     # 等价于 biji CLI
./biji-linux-x64 mcp                 # stdio MCP server
./biji-linux-x64 setup add claude-code   # 注册成 { command: <二进制绝对路径>, args: ["mcp"] }
```

后台队列 worker 由程序自己以 `biji queue worker --daemon` 拉起（Node 和二进制都一样），不需要额外文件。

## CLI 用法

从源码构建后通过 `node apps/cli/dist/biji.js <command>` 调用，或将其链接为 `biji`：

```bash
npm link --workspace @gitnapp/biji-cli   # 然后直接用 biji
```

### 认证

biji.com 用 JWT + refresh_token，存 `~/.config/get-biji/auth.json`，refresh_token 约 90 天有效，JWT 过期前自动刷新。

```bash
biji auth login          # 引导式（粘贴浏览器导出的 JSON）
biji auth status         # 查看当前 token 状态
biji auth show           # 打印原始 auth 文件
```

也支持环境变量覆盖 `BIJI_TOKEN` / `BIJI_REFRESH_TOKEN`（适合 CI 或服务器场景）。

### 笔记操作

```bash
biji write "今天的灵感..."                  # 写笔记，markdown 自动转 TipTap
biji write -t "标题" -f path/to/file.md
echo "笔记内容" | biji write

biji search "关键词" -n 15                  # 关键词全文搜索
biji get <prime_id>                          # 拉取并打印某条笔记
biji get <note_id> --original --content-only # 原样输出已有原文或逐字稿
biji get <note_id> --original --json         # 只读原文，带笔记 ID 和内容类型
biji edit <id>                               # 用 $EDITOR 编辑
biji rm <prime_id>                           # 删除笔记（进入最近删除）

biji recycle list                            # 列出最近删除（近 90 天）
biji recycle restore <prime_id...>           # 还原笔记
biji recycle delete  <prime_id...> -y        # 永久删除（不可逆）
biji recycle clear   -y                      # 清空回收站（不可逆）

biji link "https://example.com/article"     # 解析链接生成笔记，输出实际原文全文
biji link --quiet --json <url>
biji link summary <url>                   # 显式返回 AI 摘要（流式）
biji link summary -p "用一句话概括" --topic <topic_id> <url>   # 自定义 prompt + 落到 KB
```

解析输出约定（适用于 `link`、`upload`、`kb link`）：

- 默认文本输出实际原文或完整转写，再打印笔记元数据；等待解析 SSE 完成后，从已有的 `/voicenotes/web/notes/<note_id>/original` 接口读取全文。默认不再把 AI 生成的结构化笔记流写到 stdout。
- 只有显式调用 `summary` 子命令才输出 AI 摘要。`--quiet` 只关闭流式输出，仍一次性打印所选全文或摘要；`--json` 禁止流式输出。
- JSON 保留原有笔记/文件元数据字段，`content` 默认改为全文，新增 `content_kind: "fulltext"`、`content_source: "original"`；默认去掉可能含摘要的 `note_data`。摘要 JSON 的 `content_kind` 为 `"summary"`，保留原有结果字段（含链接的 `note_data`）。依赖旧摘要 `content` 的脚本须迁移到 `summary`。
- `summary` 成为解析入口的保留子命令名；同名本地文件可用 `./summary` 指定，同名 KB 别名可改传 numeric topic id。
- 没有 `note_id`、全文为空、接口失败或响应格式不支持时，命令退出码为 1，stderr 明确报 `Full text unavailable`，stdout 不输出摘要。不会通过重新解析自动重试，以免重复创建笔记。
- `--prompt` 仍控制服务端生成笔记的 AI 指令，不能将默认输出切换为摘要。服务端仍会创建结构化笔记；本次改变的是 CLI 返回内容。

全文结构已依据公开网页客户端及公开原文实现核实：链接原文为 `c.content` 文本，录音原文可能是含 `sentence_list` 的 JSON 字符串。CLI 将逐句 `text` 按原序用换行连接，并保留句内换行；未知结构、空句列表或缺失句子文本明确失败，不猜测其他字段。详细依据和限制见 [原文响应契约](docs/original-response.md)；测试 fixture 为合成数据，未读取真实笔记。

### 知识库（KB / 知识库 sidebar）

biji.com 的「知识库」对应 SDK 里的 topic 系统 —— 一组带 `root_dir` 的 topic。CLI 把 `note_id ↔ resource_id` 的映射封装好了，平时只需传 note_id。

```bash
biji kb list                                                 # 列出首批知识库
biji kb list --all --json                                    # 自动翻页，结果在 c.list
biji kb create "新知识库" -d "简介"                          # 新建知识库
biji kb edit <topicIdAlias> -n "新名称" -d "新简介"          # 重命名 / 修改简介
biji kb delete <topicIdAlias> -y                             # 删除知识库（需显式 -y）
biji kb resources <topicIdAlias>                             # 列 topic 内的 resource（单页）
biji kb resources <topicIdAlias> --all --json                # 自动翻页拉取全部内容
biji kb resources <topicIdAlias> --recursive --json          # 递归子目录全量拉取

biji kb add <topicIdAlias> "笔记内容"  -t "标题"             # 新建笔记直接进 KB
biji kb add <topicIdAlias> -f path/to/file.md                # 从 markdown 文件
echo "..." | biji kb add <topicIdAlias>                      # 从 stdin

biji kb link <topicIdAlias> <url>                           # 解析链接落到 KB，输出全文
biji kb link summary <topicIdAlias> <url> -p "AI 提示词"    # 显式输出 AI 摘要
biji kb attach <topicIdAlias> <noteId...>                    # 把已有笔记加入 KB
biji kb remove <topicIdAlias> <noteId...>                    # 移出 KB（笔记本身不删）
biji kb move <fromAlias> <toAlias> <noteId...>               # 在 KB 之间搬运笔记
```

按别名或数字 ID 定位知识库时会自动翻页，找到后立即停止。资源列表会继续处理只有子目录的页面，遇到重复停滞、接口错误或页数上限会报告失败。移动或移除多条资源时，任一项失败都会返回退出码 1，可以用 `--json` 检查各项结果。

### 音视频上传

biji 的上传走 3 步：拿 OSS 预签名 → PUT 原始字节 → POST 触发 AI（ASR + 结构化笔记）。CLI 一条命令封装：

```bash
biji upload podcast.mp3                                      # 输出完整转写，默认进 "全部笔记"
biji upload summary clip.mp4 --topic <topicIdAlias> -p "重点摘要"  # 显式摘要，进 KB topic
biji upload audio.m4a --duration 180000                      # 显式传时长（ms），更稳
biji upload --kind video screen.mkv                          # 强制按视频处理
```

文件扩展名自动识别 audio/video。`--duration` 不传时默认 0，biji 服务端会自己探时长（但对短文件可能失败，建议显式传）。

本地文件分块计算 MD5，随后从同一文件流式上传。空文件、异常时长、上传前发生变更的文件会报错。上传失败不会发起解析。

### 队列任务（后台批处理）

入队时返回任务 ID。队列保存任务和笔记元数据（含生成笔记的 `content_length`），用 `queue export` 按批次另存原文。

一次提交大量 URL，本地常驻 worker 异步跑，提交即返回不阻塞。worker 第一次 `queue add` 时自动 fork 后台进程，5 分钟空闲自动退出，SIGTERM 优雅停（先做完手头的）。

存储在 `~/.config/get-biji/queue/queue.db`（SQLite），多进程读写安全；日志 append 到同目录 `worker.log`。

```bash
# 入队 100 条链接 → worker 自动后台跑（concurrency=3）
biji queue add -f urls.txt --topic some-kb --batch reading-2026q2
biji queue add https://x.com/a https://x.com/b -p "用三句话总结"

# 本地音视频批量上传
biji queue upload ./recordings/*.mp3 --topic podcasts

# 看进度（worker 在跑吗？多少 pending/done/failed）
biji queue status
biji queue list -n 30                     # 最近 30 条
biji queue list --status failed           # 只看失败
biji queue list --batch reading-2026q2    # 按批次

# 实时跟日志
biji queue logs -f

# 失败重试 / 取消 / 清理
biji queue retry --all-failed
biji queue retry mp97cz3w_no3suf mp97cz3x_3nl1kw
biji queue cancel <id...>                 # 只能取消 pending
biji queue clear                          # 删 done
biji queue clear --all                    # 删全部（含 pending/running，慎用）

# 调试 / 控制 worker
biji queue worker                         # 前台跑（debug）
biji queue stop                           # SIGTERM 后台 worker
biji queue show <id>                      # 单 job 完整 JSON
```

#### 暂停、恢复与重试

```bash
biji queue pause
biji queue status --batch reading-2026q2 --json
biji queue resume --no-daemon
biji queue worker --drain
biji queue retry --all-failed --batch reading-2026q2
```

- 暂停影响同一队列的**所有批次**，已领取的任务继续完成。遇到次数上限 `4001` 会自动暂停，重启后仍有效。未分配笔记 ID 的受限任务回到待处理状态，不消耗本次尝试。确认额度恢复后执行 `biji queue resume`。
- `--no-daemon` 只禁止此次操作启动新进程，已有进程仍可领取任务。`worker --drain` 在无任务可领且在途任务全部结束时退出。用 `status` 查看最终结果。
- HTTP 429 和 `40014` 会按 5 秒、10 秒、20 秒逐次退避，最多等待 10 分钟。单任务默认最多尝试 3 次。任务超时（10 分钟）会中止请求并标记失败。发生中断且已拿到笔记 ID 时保留 ID，避免自动重复创建。
- 每次启动会检查停留在运行状态超过 15 分钟的任务。已经开始提交的任务会转为失败，保留 ID 或 `submission_unknown` 供核实。其余回到待处理。
- 提交后断线且尚未收到笔记 ID 时，`submission_unknown` 表示服务端结果未知。批量重试会跳过这类任务。先确认是否已经建笔记，再决定是否按任务 ID 重试。相同任务沿用请求标识，网页服务端能否按该标识去重仍需单独验证。
- 按完整 URL 或入队时的绝对文件路径去重。待处理、运行中、已完成和已有笔记 ID 的失败任务都能阻止重复提交。`retry --all-failed` 跳过已有笔记 ID 或已重新提交的目标。按任务 ID 显式重试或 `--force` 可能重复建笔记。

#### 按批次取回原文

```bash
biji queue export --batch reading-2026q2 --out ./texts --dry-run --json
biji queue export --batch reading-2026q2 --out ./texts --limit 10
biji queue export --batch reading-2026q2 --out ./texts --json
```

队列只存解析元数据。新版的 `done` 表示拿到了笔记 ID 和非空解析内容，原文需要另行取回。旧队列不会批量改写历史状态。用 `--dry-run` 在本地检查已有文件、待取回项和缺失 ID，不请求原文也不创建输出目录。

导出按入队顺序读取已完成或失败任务的原文，每篇保存为 `<note_id>.md`。已有非空普通文件会跳过，空文件和符号链接会保留并报错。写入使用同目录临时文件和硬链接，目标文件系统需要支持硬链接。`--limit` 限制本次新增查询数，重复运行可以接着导出。遇到限流、额度或 HTTP 认证错误时，后续查询记为 `deferred`。

`--json` 的 `counts` 和 `items` 分别给出汇总与明细。`saved` 只计算本次实际落盘的原文，`existing` 表示已有文件，`skipped` 包含等待、运行和已取消的任务。正式导出遇到 `missing_id` 或 `failed` 时退出码为 1。导出不会重新创建笔记，也不会改变原任务状态。

### 队列任务（MCP 端）

MCP 的 9 个队列工具与 CLI 共用 SQLite 队列、暂停状态和后台进程。关闭 MCP 客户端后，已启动的后台进程会继续工作。

| 工具 | 入参 | 说明 |
|---|---|---|
| `queue_add` | `urls[]`, `topic_alias?`, `prompt?`, `batch?`, `max_attempts?`, `force?` | 入队链接 jobs，立即返回 ids；自动 spawn worker |
| `queue_upload` | `files[]`, `topic_alias?`, `prompt?`, `kind?`, `batch?`, `max_attempts?`, `force?` | 入队本地音视频 jobs |
| `queue_status` | `batch?` | 后台进程、暂停原因、各状态计数和日志路径 |
| `queue_pause` | — | 暂停领取新任务，等待在途任务完成 |
| `queue_resume` | `start_worker?` | 恢复所有批次，默认按需启动后台进程 |
| `queue_list` | `status?`, `limit?`, `batch?` | 列 jobs（默认 limit=20） |
| `queue_show` | `id` | 单 job 完整 JSON |
| `queue_retry` | `ids` 或 `all_failed: true` 配合可选 `batch` | 重试指定任务或批次内可重试的失败项 |
| `queue_cancel` | `ids[]` | 取消 pending |

### 导出笔记

支持 `pdf / docx / md / mp3`（mp3 仅对音频类笔记生效）。biji 的导出是异步任务：先创建，再轮询，最后从 OSS presigned URL 下载。

```bash
biji export <noteId...>                                      # 创建任务，打印 task_id
biji export <noteId...> --wait                               # 阻塞到任务完成，打印 access_url
biji export <noteId...> -t md --download /tmp/exports        # 阻塞 + 下载到目录
biji export-status <taskId>                                  # 单独查任务状态
```

### Yoda AI 聊天（语义搜索）

跟 biji 自带的 Yoda AI 对话，自动 RAG 你的全部笔记。

```bash
biji chat list                              # 列出最近会话（带答案预览）
biji chat show <session_id>                 # 看某会话完整历史
biji chat "总结商业相关笔记"                 # oneshot，复用最近会话
biji chat -n "新主题：日本加息"              # 强制新建会话
biji chat -s <session_id> "再展开 AI 投资"   # 在指定会话里追问
biji chat                                   # 进入 REPL 多轮对话
```

REPL 内：`/quit` 退出，`/reset` 清空上下文（重置 parent_id）。

可选范围控制（默认只走笔记 RAG）：

```bash
--no-notes      关闭笔记 RAG
--web           启用 web 搜索
--dedao         启用得到知识库
```

## MCP server 用法

`biji mcp` 启动 stdio MCP server，提供笔记、标签、知识库、Yoda chat、AI 写作、媒体上传、导出、Canvas 和队列工具。

### 一键接入（推荐）

`biji setup` 直接把 `get-biji` server 写进各 AI 客户端的配置文件（自动合并、先备份 `.bak`）：

```bash
biji setup add claude-code        # 也支持 claude-desktop / cursor / windsurf / cline / gemini
biji setup add cursor --npx       # 写成 `npx -y @gitnapp/biji-cli mcp`（默认写当前 biji 的绝对路径）
biji setup list                   # 看所有客户端的配置路径 + 是否已配置
biji setup remove claude-code     # 移除（同样先备份）

# 不在内置清单里的客户端 —— 通用逃生口（顺带打印可手动粘贴的 snippet）
biji setup add --file <config.json> --key mcpServers
```

默认写入的是当前这份 biji 的绝对路径：npm 安装时是「绝对 node 路径 + `.../dist/biji.js mcp`」，单文件二进制时是「二进制路径 + `mcp`」。对 Claude Desktop 这类不继承 shell PATH 的 GUI 应用最稳。不想全局安装的话用 `--npx`，对应：

```bash
npx -y @gitnapp/biji-cli mcp
```

### 手动配置

`~/.config/Claude/claude_desktop_config.json`（或 Claude Code MCP 配置）：

```json
{
  "mcpServers": {
    "get-biji": {
      "command": "npx",
      "args": ["-y", "@gitnapp/biji-cli", "mcp"]
    }
  }
}
```

确保 `~/.config/get-biji/auth.json` 已就绪（先在 CLI 跑 `biji auth login` 即可）。

## 诊断与自助文档

```bash
biji doctor                # 一屏体检：运行时版本 / MCP 启动命令 / auth 有效性 + 活体探测 / auth 文件权限 / queue / 已接入的 MCP 客户端
biji doctor --offline      # 跳过对 biji.com 的活体请求
biji doctor --json         # 机器可读；任一 ✗ 检查则 exit 1（适合 CI / 脚本）

biji --ai                  # 打印面向 AI agent 的精简用法手册（等价 `biji ai`），让助手一次读懂全部命令
```

## Docker

镜像基于 `node:22-bookworm-slim`，里面只有一个 `biji`（即 `dist/biji.js`），默认命令是 `biji mcp`。运行状态（auth.json、队列数据库）统一挂在 `/root/.config/get-biji`，本地文件通过 `/work` 挂载进去。

```bash
docker build -t biji .
# 宿主机开着 Clash/mihomo 等 TUN 代理（fake-ip 模式，域名解析成 198.18.x.x）时，
# 容器走 bridge 网络连不上 npm，构建会卡在 corepack/pnpm install —— 改用宿主网络：
docker build --network=host -t biji .

# CLI：先登录（auth 落到 named volume）
docker run -it --rm -v biji-config:/root/.config/get-biji biji biji auth login
docker run --rm -v biji-config:/root/.config/get-biji biji biji search "关键词"
docker run --rm -v biji-config:/root/.config/get-biji -v "$PWD":/work biji biji upload podcast.mp3

# MCP server（stdio，需要 -i）
docker run -i --rm -v biji-config:/root/.config/get-biji -v "$PWD":/work biji          # 默认即 biji mcp
```

MCP 客户端配置里把 `command` 写成 `docker`、`args` 写成上面那串参数即可。

`compose.yaml` 里有两个服务：`mcp`（`docker compose run --rm mcp biji <cmd>`）和 `worker`。后者是队列的专用常驻进程：容器里 `biji queue add` fork 出来的 worker 会随 PID 1 一起退出，所以必须单独跑一个服务；它空闲 5 分钟自动退出，由 compose 的 `restart: unless-stopped` 拉起。另外 PID 文件不跨容器，从别的容器跑 `biji queue status` 会显示 worker「not running」，这是预期行为。

## 发布到 npm

只发布 `@gitnapp/biji-cli`（npm 用户 `gitnapp` 的个人 scope；不带 scope 的 `biji-cli` 已被他人占用）。它没有任何 `dependencies`：`prepublishOnly` 会先 `tsc --noEmit` 类型检查，再用 esbuild 把 CLI、MCP server、SDK、队列以及 commander / MCP SDK / zod 全部打进 `dist/biji.js`，tarball 里只有这个文件 + README + LICENSE。其余 workspace 包都是 `private`。

- 队列使用内置 `node:sqlite`，要求 **Node ≥22.13**。
- **2FA**：npm 要求发布时通过双重验证，需在交互式终端里执行（按提示在浏览器确认，或加 `--otp=<code>`）。

```bash
npm login
pnpm --filter @gitnapp/biji-cli publish
# dry-run 验证打包内容（不真发）：pnpm --filter @gitnapp/biji-cli pack
```

## @gitnapp/biji-client SDK（仓库内部）

SDK 不单独发布到 npm；在本 monorepo 里的其他包可以通过 `workspace:*` 直接使用：

```ts
import {
  loadAuth, setAuthStorage, FileAuthStorage, MemoryAuthStorage,
  searchNotes, createNote, yodaChatStream,
} from "@gitnapp/biji-client";

// 1. 选择 auth storage（CLI/桌面用 File，HTTP server 用 Memory）
setAuthStorage(new FileAuthStorage());     // 默认就是它
loadAuth();                                 // 从文件 / env 加载 token

// 2. 调任意端点
const res = await searchNotes("商业", 1, 10);

// 3. 流式 Yoda
await yodaChatStream(
  {
    mode: "AUTO",
    notes: { select_all: true },
    web: false, dedao: false, study: false,
    topics: {}, selected_resources: [],
    parent_id: "", question: "总结一下", action: "next",
    session_id: "<existing-session-id>",
  },
  { onChunk: (text) => process.stdout.write(text) },
);
```

`AuthStorage` 可注入自己的实现（比如 Redis 多租户），适配 stdio MCP / HTTP MCP / fly.io 部署等场景。

## 逆向新端点（capture script）

biji.com 没有公开 API 文档，本仓库里的端点都是抓包反推的。`scripts/capture/` 里有一个 Playwright 脚本，用来在你操作 web 端时实时记录所有请求 + body，供后续映射成 SDK 函数。

### 首次准备

```bash
cd scripts/capture
pnpm install                # playwright
pnpm exec playwright install chromium   # 下载 ~92MB Chromium
```

### 抓包流程

```bash
# 1. 起脚本 — Chromium 弹窗，profile 持久化在 /tmp/biji-chromium-profile
node scripts/capture/capture.mjs

# 2. 在 Chromium 里登录 biji.com，导航到要观察的页面
# 3. 在另一个 terminal 里打 marker 分段日志（写到同一个 jsonl）
printf '{"kind":"marker","ts":%s,"label":"before-X"}\n' $(date +%s000) >> /tmp/biji-capture.jsonl
# … 在 web 端做一次目标操作 …
printf '{"kind":"marker","ts":%s,"label":"after-X"}\n' $(date +%s000) >> /tmp/biji-capture.jsonl

# 4. 提取这段的 POST / PUT / DELETE
awk '/"label":"before-X"/{f=1;next} /"label":"after-X"/{f=0} f' /tmp/biji-capture.jsonl \
  | grep -E '"method":"(POST|PUT|DELETE|PATCH)"' \
  | head -20

# 5. Ctrl+C 关脚本
```

请求过滤已经在脚本里写好：只记 `biji.com / trytalks.com / luojilab.com / iget.com` 四个域名的 XHR / fetch / SSE / WebSocket，跳过图片/字体/CSS 噪声。响应体 > 4KB 自动截断。

### 把抓到的端点变成 SDK 函数

观察 capture 输出的 4 个字段：

| 看 | 决定 SDK 里的 |
|------|---------------|
| URL host | 用哪个 base const（`NOTES_API` / `LEGACY_API` / `OPEN_API` / `YODA_API`） |
| URL path | 函数里的 path 字符串 |
| Method + body 形状 | 函数签名 + `request()`/`requestSSE()` 调用 |
| 关键 header（`X-Topic-Scope` / `X-Av` 等） | 传 `extraHeaders` |

历史上踩过的坑：
- 同一个端点在不同 host 上都通（`notes-api.biji.com` ↔ `get-notes.luojilab.com`）—— **以抓包里实际看到的那个为准**，否则可能因为路由策略偶发 4xx。
- `resource_id` 跟 `note_id` 不是一回事：前者是 topic 内的绑定 id（数字），后者是笔记本身的 id（字符串）。涉及 topic 的删除/移动用 `resource_id`。
- 异步任务（导出、上传 SSE、ASR）都有「先 POST 创建 → 再 GET 轮询 → 最后 OSS download」的 3-step 模式，单跑 POST 是不够的。

脚本本身 commit 到仓库，本地抓包产物（profile + jsonl）落在 `/tmp/biji-*`，不会污染工作区。`scripts/capture/node_modules/` 由顶层 `node_modules/` 规则忽略。

## 关键设计

- **流式 SSE 双形态**：`requestSSE(url, path, body, { onChunk })` 既可阻塞聚合 AI 流内容（MCP），也可边收边吐 chunk（CLI 的 summary 子命令），同一份代码两种 host。
- **Auth storage pluggable**：`AuthStorage` 接口 + `FileAuthStorage` / `MemoryAuthStorage`，未来上 fly.io 多租户写个 `RedisAuthStorage` 注入即可。
- **CommonJS + Node16 module resolution**：源码用 `import "./xxx.js"` 写法（即使源是 `.ts`），保持与 MCP/Node 双端的兼容。

## 技术栈

- TypeScript 5.9 (strict, ES2022 target, Node16 module)
- pnpm 10 workspaces
- Node 22.13+ (`fetch` / `ReadableStream` / `node:sqlite` 内置)；单文件二进制用 Bun `--compile`
- `@modelcontextprotocol/sdk` (MCP server)
- `commander` (CLI 框架)
- `zod` (MCP tool schemas)

### 同步发布 npm 和 GitHub Release

在 npm 包设置的 [Trusted publishing](https://docs.npmjs.com/trusted-publishers/) 中绑定 GitHub Actions，填写 `Gitnapp`、`biji-cli`、`release.yml`，环境名留空，允许直接执行 `npm publish`。无需长期 npm 令牌。限制正式版本标签的创建权限，仅允许发布维护者推送。

- 新版本先合入 main，确保 `apps/cli/package.json` 版本已更新，再推送对应的 `vX.Y.Z` 标签。只发布正式版本。
- 手动补发通过 Actions → Publish biji-cli → Run workflow，选择 main 和已有标签。默认预演，确认后取消勾选 dry_run 才正式提交。已有 v0.6.0 会复用原附件。
- npm 完整性验证通过后才公开 GitHub 草稿。失败时使用同一标签重跑，包摘要不一致、缺失已有附件或版本回退时需人工检查。两个平台独立提交，短暂不同步时不要重新打标签。
