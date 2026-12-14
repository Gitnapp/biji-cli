import { getNoteFromLegacy } from "./api.js";
import { dataOf, idOf } from "./catalog.js";
import { resolveKbTopic } from "./flows.js";

export interface ChatSelection {
  noteIds?: string[];
  topicAliases?: string[];
  notes?: boolean;
  dedao?: boolean;
  web?: boolean;
  scholar?: boolean;
}

export async function chatScope(input: ChatSelection) {
  const requestedNotes = [...new Set((input.noteIds ?? []).map((v) => idOf(v, "note ID")))];
  const requestedTopics = [...new Set((input.topicAliases ?? []).map((v) => idOf(v, "topic alias")))];
  const selected = new Map<string, Record<string, unknown>>();
  for (const value of requestedNotes) {
    const note = dataOf(await getNoteFromLegacy(value));
    const id = idOf(note.note_id, "assigned note ID");
    if (/^\d+$/.test(value) && value !== id) throw new Error("Returned note ID does not match selection");
    selected.set(id, {
      type: "note",
      resource_type: "note",
      resource_id: id,
      upstream: "US_NOTE",
      source: note.source,
      device_source: note.device_source || note.source,
    });
  }
  const topics = new Set<string>();
  for (const value of requestedTopics) topics.add(idOf((await resolveKbTopic(value)).id_alias, "topic alias"));
  const scoped = selected.size > 0 || topics.size > 0;
  return {
    notes: { select_all: !scoped && input.notes !== false },
    topics: Object.fromEntries([...topics].map((alias) => [alias, { select_all: true }])),
    knowledge: topics.size > 0,
    selected_resources: [...selected.values()],
    web: !!input.web,
    dedao: !!input.dedao,
    scholar: !!input.scholar,
    study: false,
    auto_scope: false,
  };
}
