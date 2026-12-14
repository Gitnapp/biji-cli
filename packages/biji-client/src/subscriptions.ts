import { OPEN_API, request } from "./client.js";
import { dataOf, flag, idOf, positive, rowsOf, type Row } from "./catalog.js";
import { resolveKbTopic } from "./flows.js";
import { resourceRequest } from "./openapi.js";

export type SubscriptionKind = "blogger" | "live";
export interface SubscriptionOptions {
  openapi?: boolean;
  page?: number;
  all?: boolean;
  limit?: number;
  platform?: string;
  name?: string;
  dryRun?: boolean;
  yes?: boolean;
}
type Binding = { alias: string; topicId?: number };
async function binding(topic: string, openapi?: boolean): Promise<Binding> {
  const alias = idOf(topic, "topic");
  if (openapi) return { alias };
  const meta = await resolveKbTopic(alias);
  return { alias: meta.id_alias, topicId: positive(meta.topic_id, "topic ID") };
}

export const followId = (row: Row) => String(row.follow_id_str ?? row.follow_id ?? row.id ?? "");
const typeCode = (kind: SubscriptionKind) => (kind === "blogger" ? "1" : "2");

async function listing(kind: SubscriptionKind, b: Binding, opts: SubscriptionOptions, account?: string) {
  let page = positive(opts.page ?? 1, "page");
  const size = positive(opts.limit ?? 20, "page size", 100);
  const items: Row[] = [];
  let more = false;
  const seen = new Set<string>();
  for (let round = 0; round < 1000; round++, page++) {
    let data: Row, key: string;
    if (opts.openapi) {
      key = account ? "contents" : kind === "blogger" ? "bloggers" : "lives";
      data = await resourceRequest("knowledge/" + (account ? "blogger/contents" : key), {
        topic_id: b.alias,
        page,
        follow_id: account,
      });
    } else if (account) {
      key = "posts";
      data = dataOf(
        await request(OPEN_API, "/v1/web/follow/account/posts", {
          method: "POST",
          body: { topic_id: b.topicId, follow_id: positive(account, "follow ID"), page, page_size: size },
        }),
      );
    } else {
      key = "list";
      data = dataOf(
        await request(OPEN_API, "/v1/web/follow/list", {
          params: {
            topic_id: -1,
            topic_id_alias: b.alias,
            type: typeCode(kind),
            page,
            page_size: size,
          },
        }),
      );
    }
    const rows = rowsOf(data[key] ?? (data.total === 0 || data.has_more === false ? [] : undefined), key);
    const before = items.length;
    for (const row of rows) {
      const id = account
        ? (row.post_id_alias ?? row.post_id ?? row.id)
        : kind === "live"
          ? (row.live_id ?? followId(row))
          : followId(row);
      if (id == null || id === "") throw new Error("Subscription entry without ID");
      if (seen.has(String(id))) continue;
      seen.add(String(id));
      items.push(row);
    }
    more = flag(
      data.has_more ??
        data.has_next ??
        (data.total !== undefined ? page * size < Number(data.total) : rows.length === size),
    );
    if (more && items.length === before) throw new Error("Subscription pagination stalled");
    if (!more || !opts.all) break;
    if (round === 999) throw new Error("Subscription page limit reached");
  }
  return { items, count: items.length, has_more: more, next_page: more ? page + 1 : undefined };
}

export async function subscriptions(
  kind: SubscriptionKind,
  topic: string,
  opts: SubscriptionOptions = {},
  account?: string,
) {
  if (account !== undefined && (kind !== "blogger" || !/^[1-9]\d*$/.test(account)))
    throw new Error("Expected blogger follow ID");
  return listing(kind, await binding(topic, opts.openapi), opts, account);
}

export async function subscriptionDetail(kind: SubscriptionKind, topic: string, id: string, openapi = false) {
  idOf(id, "post or live ID");
  const b = await binding(topic, openapi);
  if (openapi)
    return kind === "live"
      ? resourceRequest("knowledge/live/detail", { topic_id: b.alias, live_id: id })
      : resourceRequest("knowledge/blogger/content/detail", { topic_id: b.alias, post_id: id });
  if (kind === "live") {
    const rows = await listing(kind, b, { all: true });
    const item = rows.items.find((x) => String(x.live_id ?? x.id) === id || followId(x) === id);
    if (!item) throw new Error("Live not found in selected topic");
    if (!item.post_id) return item;
    id = idOf(item.post_id);
  }
  return dataOf(
    await request(OPEN_API, "/v1/web/topic/post/detail", {
      method: "POST",
      body: { topic_id: -1, topic_id_alias: b.alias, post_id: id, load_media_text: true },
    }),
  );
}

export async function changeSubscription(
  kind: SubscriptionKind,
  topic: string,
  action: "follow" | "unfollow",
  value: string,
  opts: SubscriptionOptions = {},
) {
  idOf(topic, "topic");
  if (!opts.yes && !opts.dryRun) throw new Error("Use --dry-run to preview, --yes to confirm a subscription change");
  if (action === "unfollow") {
    if (opts.openapi) throw new Error("OpenAPI has no cancellation endpoint. Use the web mode with its follow ID.");
    const id = positive(value, "web follow ID");
    if (opts.dryRun) return { dry_run: true, kind, action, topic, id };
    const b = await binding(topic);
    const { items } = await listing(kind, b, { all: true });
    if (!items.some((x) => String(x.id) === String(id)))
      throw new Error("Follow ID not found in selected topic and subscription type");
    await request(OPEN_API, "/v1/web/follow/delete", { method: "DELETE", body: { topic_id: b.topicId, id } });
    return { kind, action, topic, id };
  }
  const platform = opts.platform ?? (kind === "blogger" ? "douyin" : "dedao");
  const allowed: Record<string, string> =
    kind === "blogger"
      ? { douyin: "DOUYIN", shipinhao: "SHIPINHAO", wepub: "WEPUB" }
      : { dedao: "DEDAO", shipinhao: "SHIPINHAO_BROADCAST" };
  if (!Object.hasOwn(allowed, platform)) throw new Error("Unsupported platform for " + kind);
  if ((opts.openapi && platform === "shipinhao") || (opts.openapi && platform === "wepub"))
    throw new Error("WeChat sources require web mode");
  if (!URL.canParse(value) || !/^https?:\/\//i.test(value) || new URL(value).username || new URL(value).password)
    throw new Error("Expected a public HTTP(S) link");
  if (kind === "blogger" && platform !== "douyin" && !opts.name?.trim())
    throw new Error("WeChat blogger requires --name");
  if (opts.dryRun) return { dry_run: true, kind, action, topic, platform, host: new URL(value).hostname };
  const b = await binding(topic, opts.openapi);
  const result = opts.openapi
    ? await resourceRequest(
        "knowledge/" + kind + "/follow",
        {
          topic_id: b.alias,
          link: value,
          platform: kind === "blogger" ? platform : undefined,
        },
        "POST",
      )
    : dataOf(
        await request(OPEN_API, "/v1/web/follow/create", {
          method: "POST",
          body: {
            topic_id: b.topicId,
            link: value,
            type: typeCode(kind),
            platform: allowed[platform],
            nick_name: opts.name?.trim(),
          },
        }),
      );
  return {
    kind,
    action,
    topic,
    platform,
    follow_id: followId(result) || undefined,
    status: result.subscription ?? "accepted",
  };
}
