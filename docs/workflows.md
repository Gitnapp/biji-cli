# 0.6.0 操作指南

[返回项目](../README.md) · [功能进度与验收](progress.md) · [开发约定](../AGENTS.md)

示例中的 `TOPIC` 代表 `biji kb list --all` 返回的知识库别名，`NOTE_ID`、`DIR_ID`、`RESOURCE_ID`、`TAG_ID` 和 `FOLLOW_ID` 是不同对象的标识。请把 ID 当字符串传递，不要在脚本里转换成长整型浮点数。

默认使用 `biji auth login` 的网页登录态。语义检索和显式 `--openapi` 使用[官方开放平台](https://www.biji.com/openapi?tab=docs&doc=mcp-integration)的应用凭据，从环境变量 `BIJI_API_KEY` 与 `BIJI_CLIENT_ID` 读取。用系统凭据管理工具注入，不要在代码、命令历史或日志中记录真实值。未配置时会在发送前报错。MCP 客户端启动的进程也需要相应的环境变量。

## 找到一批笔记

```bash
biji list --since 2026-12-01 --until 2027-01-01 --sort created-asc --all --json
biji list --time edited --since 2026-12-01T00:00:00+08:00 --sort edited-desc -n 20 --json
biji list --type audio --source getseed --json
biji list --cursor CURSOR --type audio --source getseed --json
```

时间区间包含起点、排除终点。单独日期按本地零点解释，精确时刻须带时区。时间筛选默认按创建时间，排序字段独立指定。排序支持 `created-asc`、`created-desc`、`edited-asc`、`edited-desc`。类型可选 `text`、`audio`、`image`、`link`、`recorder` 或 `all`。来源按网页的来源标识传递，多个值用逗号分隔。

默认读取 20 条，`-n` 取值 1–100。`--all` 会读取到末页，此时 `-n` 是每次请求的条数。续读时沿用原来的条件和返回的 `next_cursor`。`count` 表示此次返回数量，`total_items` 是服务端报告的总数，可能尚未应用本地时间条件。

## 加标签与查回收站

```bash
biji tag list --all --json
biji tag search 读书
biji tag notes TAG_ID --all
biji tag add 读书 101 102 --tag 复盘 --dry-run --json
biji tag add 读书 --file note-ids.txt --tag 复盘 --json
biji tag remove TAG_ID 101 102 --dry-run
biji recycle list --query 会议
```

ID 文件每行一条，跳过空行和以 `#` 开头的注释。添加前合并已有标签，遇到不认识的结构停止该条写入。报告中 `changed`、`skipped`、`failed`、`deferred` 分别表示完成、已具备、失败和未执行。失败时退出码为 1。`tag create NAME` 新建手动标签，`write --tag NAME` 可以重复指定，`tag suggest NOTE_ID` 会发起 AI 请求。

`tag remove` 只解除指定笔记的标签绑定，`tag delete TAG_ID` 删除标签本身。实际移除和删除均需 `--yes`。

## 搜索和问小步

```bash
biji search 预算 --scope all --json
biji search 复盘 --scope works --work-type journal
biji search 计划 --scope chats --page 2
biji kb search TOPIC 读书 --recursive --type note
biji search "怎样避免重复工作" --semantic --limit 5
biji search "上次的结论" --semantic --topic TOPIC --json
biji chat "比较两次会议的结论" --note 101 --note 102 --kb TOPIC --dry-run
```

- 普通 `search` 保留旧版笔记搜索。`--scope` 支持 `notes`、`files`、`kb`、`works`、`chats`、`books` 和 `all`。`kb` 搜索自建库名称。`works` 支持 `work`、`seed`、`journal`、`report`。多范围搜索按类别保留记录。部分失败会保留其他类别的结果，同时返回 `partial`、`errors` 和退出码 1。检查 `pages` 的 `has_more` 和 `omitted`，避免将截取的一页当作全量。
- `kb search` 只在指定知识库的资源名称和可见笔记摘要中匹配。`--semantic` 使用[语义召回](https://www.biji.com/openapi?tab=docs&doc=recall-global)，默认 3 条、最多 10 条。`--topic` 限制到指定库。结果是片段，用 `get ID` 或 `get ID --original` 另取内容。文件命中不一定有笔记 ID。
- 限定问答会先读回选定笔记与知识库。任一项无法确认都会停止。`--dry-run` 到此结束，移除后才会创建会话并发起 AI 请求。`--note` 和 `--kb` 可重复，`--topic` 是知识库别名选项。指定资料时关闭自动选源和全笔记检索，默认新开会话。显式复用 `--session` 时仍可能带入旧上下文。`--web`、`--dedao` 和 `--scholar` 会主动扩展来源。

## 图片转笔记与文件入库

```bash
biji image ./page.png ./next.jpg --ocr --dry-run
biji image ./page.png --topic TOPIC --prompt "提取表格并保留单位" --json
biji image ./page.png --openapi --no-wait --request-id REQUEST_ID --json
biji image-status TASK_ID --json
biji kb upload TOPIC ./report.pdf --directory DIR_ID --dry-run
biji kb upload TOPIC ./report.pdf --directory DIR_ID --json
biji kb file-status TOPIC RESOURCE_ID
```

`image` 把 1–10 张 JPEG、PNG 或 WebP 作为同一篇 AI 图片笔记输入。网页模式每张上限 20 MiB，`--ocr`、`--prompt` 和 `--template` 三选一。识别文本由模型生成，关键数字需校对。开放平台模式另查账号能力，支持异步任务。受理后优先用 `image-status` 取回结果，不要因为等待超时又创建一次。创建请求的幂等标识不保证上传凭据和其他接口都可重复申请。

`kb upload` 保存文件原件。网页模式支持 PDF、DOC/DOCX、PPT/PPTX、XLSX、CSV、HTML、TXT、Markdown、JPG、PNG，并受服务端实际策略限制。`--openapi` 根据[文件能力](https://www.biji.com/openapi?tab=docs&doc=knowledge-file-capabilities)检查格式和大小。`accepted` 或处理中表示尚未确认解析完成。将 Markdown 创建为可编辑笔记请用 `kb add TOPIC -f note.md`。`upload` 仍用于音视频。

## 管理目录与批量下载

```bash
biji kb dir list TOPIC --recursive --json
biji kb dir create TOPIC 资料 --parent DIR_ID --dry-run
biji kb dir rename TOPIC DIR_ID 项目资料 --dry-run
biji kb dir move TOPIC DIR_ID --parent NEW_PARENT_ID --dry-run
biji kb resources TOPIC --recursive --type file --sort name-asc --json
biji kb move-files TOPIC RESOURCE_ID --directory DIR_ID --dry-run
biji kb download TOPIC --recursive --out ./files --dry-run --json
biji kb download TOPIC --recursive --out ./files --limit 5
```

目录变更预览只解析归属，不执行写入。`kb dir delete TOPIC DIR_ID` 需 `--yes`，根目录受保护。库内移动使用资源 ID。`kb download TOPIC ID1 ID2 --out ./files` 可限定文件，不给 ID 则处理所选目录中的文件。`--recursive` 递归处理。已有非空普通文件会跳过，权限不足、缺少原件、空文件或不安全的存储地址会列入报告。`--limit` 只限制新增下载。存储地址不会附带笔记 API 的认证头。输出目录需要支持硬链接。

## 整库备份和增量同步

```bash
biji backup --out ./archive --dry-run --limit 10 --json
biji backup --out ./archive
biji sync --out ./archive --json
biji backup --topic TOPIC --out ./kb-archive
biji sync --out ./kb-archive --dry-run
```

首次没有 `--topic` 时备份个人笔记，指定后递归备份单个知识库。不同账号、不同范围应使用独立目录。`sync` 与 `backup` 共用单向拉取逻辑，已有完整清单时沿用其范围。不会回写或传播删除。每次枚举目录元数据，按条目版本和本地校验值跳过未变内容。缺少可用版本时需重新取详情核对。请预留足够磁盘空间，备份包含隐私内容。

- `index.html` 提供本地浏览入口。`manifest.json` 记录最近一次完整备份、范围、校验值和覆盖选项。旧版本保留在原目录，远端不再出现的项目只统计在 `absent` 中。
- `notes/ID/版本/` 下分开保存元数据、正文、适用的原文和可访问的附件。`files/ID/版本/` 保存知识库文件，其他资源保存可见元数据。未展开外部博主、直播及动态网页的完整历史。`--no-attachments` 和 `--no-originals` 可缩小备份范围。
- 元数据预览不下载详情或原件。`--limit` 导致截断或发生失败时，`complete` 为假，上一份完整清单保持不变。失败后用同一命令重试，已校验的版本可直接复用。若本地文件被手改，先另存修改并选择新的输出目录。恢复以文件读取为主，暂不向远端批量回灌。

## 博主和直播

```bash
biji blogger list TOPIC --all --json
biji blogger posts TOPIC FOLLOW_ID --all
biji blogger detail TOPIC POST_ID
biji live list TOPIC --json
biji live detail TOPIC LIVE_ID --openapi
biji blogger follow TOPIC BLOGGER_URL --platform douyin --dry-run
biji live follow TOPIC LIVE_URL --platform dedao --dry-run
biji live unfollow TOPIC FOLLOW_ID --dry-run
```

`follow`、`unfollow` 也可写为 `subscribe`、`unsubscribe`。订阅可能占用权益，逐次确认后用 `--yes` 替换 `--dry-run`。网页模式博主平台有 `douyin`、`shipinhao` 和 `wepub`，后两种需要 `--name`。直播平台有 `dedao` 和 `shipinhao`。网页取消操作会先复核所在库、类型和绑定 ID。开放平台提供抖音博主与得到直播的订阅和查询，直播列表限已完成的直播，取消请使用网页模式的绑定 ID。
