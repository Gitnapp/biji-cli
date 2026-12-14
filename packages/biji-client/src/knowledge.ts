import { createTopicDirectory, editTopicDirectory, deleteTopicDirectory, moveToDirectory } from "./api.js";
import { positive } from "./catalog.js";
import { resolveKbTopic, listAllKbTopicResources } from "./flows.js";

export interface FolderOptions {
  id?: string;
  name?: string;
  parent?: string;
  resources?: string[];
  dryRun?: boolean;
}
type Action = "create" | "rename" | "move" | "delete" | "move-files";

export async function changeFolder(alias: string, action: Action, options: FolderOptions) {
  const name = options.name?.trim();
  if ((action === "create" || action === "rename") && !name) throw new Error("A nonempty folder name is required");
  const id = action === "create" || action === "move-files" ? undefined : positive(options.id, "folder ID");
  if (options.parent !== undefined) positive(options.parent, "parent ID");
  const ids = [...new Set((options.resources ?? []).map((x) => positive(x, "resource ID")))];
  if (action === "move-files" && !ids.length) throw new Error("Pass resource IDs to move");
  const meta = await resolveKbTopic(alias);
  const topic = positive(meta.topic_id, "topic ID");
  const root = positive(meta.topic_directory_id, "root directory");
  const parent = positive(options.parent ?? root, "parent ID");
  if (id === root || (id === parent && action === "move"))
    throw new Error("Cannot change the root or move a folder into itself");
  const plan = {
    action,
    topic_id: topic,
    id,
    name,
    parent_id: action === "rename" || action === "delete" ? undefined : parent,
    resources: ids,
  };
  if (options.dryRun) return { ...plan, dry_run: true };
  switch (action) {
    case "create":
      return createTopicDirectory(topic, name!, parent);
    case "rename":
      return editTopicDirectory(id!, name!, topic);
    case "move":
      return editTopicDirectory(id!, undefined, topic, parent);
    case "delete":
      return deleteTopicDirectory(id!, topic);
    case "move-files":
      return moveToDirectory(ids, parent, topic);
  }
}

export interface LibraryOptions {
  directory?: string;
  recursive?: boolean;
  sort?: string;
  type?: string;
}
export function libraryFilters(opts: LibraryOptions) {
  const filters: Record<string, number> = { all: 0, file: 1, note: 2 };
  const sorts: Record<string, string> = {
    "created-asc": "create_time_asc",
    "created-desc": "create_time_desc",
    "edited-asc": "update_time_asc",
    "edited-desc": "update_time_desc",
    "name-asc": "name_asc",
    "name-desc": "name_desc",
  };
  const type = opts.type ?? "all",
    sort = opts.sort ?? "created-desc";
  if (!Object.hasOwn(filters, type) || !Object.hasOwn(sorts, sort)) throw new Error("Invalid library type or sort");
  if (opts.directory !== undefined) positive(opts.directory, "directory ID");
  return { resourceType: filters[type], sort: sorts[sort] };
}

export async function inventory(alias: string, opts: LibraryOptions = {}) {
  const filters = libraryFilters(opts);
  const meta = await resolveKbTopic(alias);
  const directory = opts.directory ?? meta.topic_directory_id;
  if (!directory) throw new Error("Missing topic root directory");
  const scope = meta.id_alias || alias;
  const result = await listAllKbTopicResources(scope, directory, { ...filters, recursive: opts.recursive });
  return { topic: scope, directory, ...result };
}

export async function searchLibrary(alias: string, query: string, opts: LibraryOptions = {}) {
  const needle = query.trim().toLowerCase();
  if (!needle) throw new Error("Empty KB query");
  const { resources, ...info } = await inventory(alias, opts);
  const hits = resources.filter((r) =>
    [
      r.name,
      r.resource_note_meta_data?.title,
      r.resource_note_meta_data?.content,
      r.resource_note_meta_data?.body_text,
      r.resource_file_meta_data?.name,
    ].some((text) => typeof text === "string" && text.toLowerCase().includes(needle)),
  );
  return { ...info, resources: hits, total: hits.length, coverage: "catalog_fields" };
}
