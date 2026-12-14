# @gitnapp/biji-mcp (internal)

The 0.6.0 release includes filtered `list_notes`, `global_search`, `semantic_search`, `batch_add_note_tags`, scoped `yoda_chat_stream`, `recognize_images`, `upload_kb_document`, `search_kb_catalog`, `download_kb_files`, `move_topic_directory`, `backup_library`, `kb_subscriptions`, `kb_subscription_detail` and `change_kb_subscription`.

New file transfers, backup, folder moves and batch tags default to `dry_run: true`. Subscription changes require `confirm: true`. For chat, set `dry_run: true` explicitly to resolve IDs without sending a question. Semantic recall requires OpenAPI credentials in the server environment. See the [workflow guide](../../docs/workflows.md).

The Get笔记 stdio server ships with `@gitnapp/biji-cli` and starts with `biji mcp`. Its nine queue tools share the CLI's worker and SQLite database. `queue_pause` and `queue_resume` apply to all batches. `queue_status` and `queue_retry` accept a batch filter. `src/index.ts` exports `createMcpServer()` and `startMcpServer()`.
