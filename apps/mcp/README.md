# @gitnapp/biji-mcp (internal)

The Get笔记 stdio server ships with `@gitnapp/biji-cli` and starts with `biji mcp`. Its nine queue tools share the CLI's worker and SQLite database. `queue_pause` and `queue_resume` apply to all batches. `queue_status` and `queue_retry` accept a batch filter. `src/index.ts` exports `createMcpServer()` and `startMcpServer()`.
