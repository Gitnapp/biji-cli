#!/usr/bin/env node
import { Command } from "commander";
import { loadAuth } from "@gitnapp/biji-client";
import { registerAuthCommands } from "./commands/auth.js";
import { registerWriteCommand } from "./commands/write.js";
import { registerLinkCommand } from "./commands/link.js";
import { registerSearchCommand } from "./commands/search.js";
import { registerListCommand } from "./commands/list.js";
import { registerTagCommand } from "./commands/tag.js";
import { registerEditCommand } from "./commands/edit.js";
import { registerGetCommand } from "./commands/get.js";
import { registerRmCommand } from "./commands/rm.js";
import { registerChatCommand } from "./commands/chat.js";
import { registerRecycleCommand } from "./commands/recycle.js";
import { registerKbCommand } from "./commands/kb.js";
import { registerUploadCommand } from "./commands/upload.js";
import { registerImages } from "./commands/ingest.js";
import { registerExportCommand } from "./commands/export.js";
import { registerQueueCommand } from "./commands/queue.js";
import { registerBackupCommand } from "./commands/backup.js";
import { registerSubscriptions } from "./commands/subscriptions.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerSetupCommand } from "./commands/setup.js";
import { registerAiCommand, printAiGuide } from "./commands/ai.js";
import { registerMcpCommand } from "./commands/mcp.js";
import { VERSION } from "./version.js";

// `biji --ai` (top-level, no subcommand) short-circuits before commander parses.
// Match only the LEADING token so `--ai` passed as a positional/option value to a
// subcommand (e.g. `biji write --ai`, `biji search --ai`) is left for commander.
if (process.argv.slice(2)[0] === "--ai") {
  printAiGuide();
  process.exit(0);
}

const program = new Command();
program
  .name("biji")
  .description("CLI for Get笔记 (biji.com): write / link / search / edit / queue / MCP server")
  .version(VERSION)
  .option("--ai", "print an AI-agent oriented usage guide and exit");

loadAuth();

registerAuthCommands(program);
registerWriteCommand(program);
registerLinkCommand(program);
registerSearchCommand(program);
registerListCommand(program);
registerTagCommand(program);
registerEditCommand(program);
registerGetCommand(program);
registerRmCommand(program);
registerChatCommand(program);
registerRecycleCommand(program);
registerKbCommand(program);
registerUploadCommand(program);
registerImages(program);
registerExportCommand(program);
registerQueueCommand(program);
registerBackupCommand(program);
registerSubscriptions(program);
registerDoctorCommand(program);
registerSetupCommand(program);
registerAiCommand(program);
registerMcpCommand(program);

program.parseAsync(process.argv).catch((err) => {
  console.error("Error:", err.message || err);
  process.exit(1);
});
