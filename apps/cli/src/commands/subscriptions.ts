import type { Command } from "commander";
import {
  changeSubscription,
  followId,
  subscriptionDetail,
  subscriptions,
  type SubscriptionOptions,
} from "@gitnapp/biji-client";

export function registerSubscriptions(program: Command) {
  for (const kind of ["blogger", "live"] as const) {
    const cmd = program
      .command(kind)
      .description(
        kind === "blogger" ? "Manage bloggers and read posts in a topic" : "Manage live subscriptions in a topic",
      );
    async function list(topic: string, opts: SubscriptionOptions & { json?: boolean }, account?: string) {
      const result = await subscriptions(kind, topic, opts, account);
      if (opts.json) return void console.log(JSON.stringify(result, null, 2));
      for (const row of result.items) {
        const id = account ? (row.post_id_alias ?? row.id) : kind === "live" ? (row.live_id ?? row.id) : followId(row);
        console.log(
          [
            id,
            row.account_name ?? row.post_name ?? row.name,
            row.status ?? row.subscription,
            account ? "" : "follow=" + followId(row),
          ].join("\t"),
        );
      }
      if (result.has_more) console.log("Next page: " + result.next_page);
    }
    const paging = (c: Command) =>
      c
        .option("--all", "fetch every page")
        .option("--page <n>", "start page", Number)
        .option("--openapi", "use OpenAPI, completed streams for live list")
        .option("--json", "JSON output");
    paging(cmd.command("list <topic>").description("List subscriptions in this knowledge base")).action((topic, opts) =>
      list(topic, opts),
    );
    if (kind === "blogger")
      paging(cmd.command("posts <topic> <followId>").description("List one blogger's posts")).action(
        (topic, id, opts) => list(topic, opts, id),
      );
    cmd
      .command("detail <topic> <id>")
      .description(kind === "live" ? "Read a live record (OpenAPI takes live_id)" : "Read a post by post ID")
      .option("--openapi", "use OpenAPI")
      .option("--json", "JSON response")
      .action(async (topic, id, opts) => {
        console.log(JSON.stringify(await subscriptionDetail(kind, topic, id, opts.openapi), null, 2));
      });
    const follow = cmd
      .command("follow <topic> <link>")
      .alias("subscribe")
      .description("Subscribe in a KB (may use account quota)")
      .option("--platform <platform>", kind === "blogger" ? "douyin | shipinhao | wepub" : "dedao | shipinhao")
      .option("--openapi", "use OpenAPI for Douyin bloggers or Dedao streams");
    if (kind === "blogger") follow.option("--name <name>", "WeChat account nickname");
    const unfollow = cmd
      .command("unfollow <topic> <followId>")
      .alias("unsubscribe")
      .description("Remove an existing subscription by its web follow ID");
    for (const c of [follow, unfollow])
      c.option("--dry-run", "local preview only")
        .option("-y, --yes", "confirm change")
        .option("--json", "JSON output")
        .action(async (topic, value, opts) => {
          const result = await changeSubscription(kind, topic, c === follow ? "follow" : "unfollow", value, opts);
          console.log(JSON.stringify(result, null, 2));
        });
  }
}
