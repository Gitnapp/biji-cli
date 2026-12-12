import { Command } from "commander";
import { VERSION } from "../version.js";

export function registerMcpCommand(program: Command): void {
  program
    .command("mcp")
    .description("Run the MCP server on stdio (what `biji setup add <client>` registers)")
    .action(async () => {
      // Keep the server and its schema library out of ordinary CLI startup.
      const { startMcpServer } = await import("@gitnapp/biji-mcp");
      await startMcpServer(VERSION);
    });
}
