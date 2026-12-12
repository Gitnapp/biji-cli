import { analyzeLink, BijiApiError, noteIdOf, resolveKbTopic, uploadLocalMedia, type SseOptions } from "@gitnapp/biji-client";
import type { JobResult, LinkPayload, UploadPayload } from "./types.js";

/**
 * Resolve a KB topic alias (or numeric id-as-string) to the ids needed by the
 * note-creation endpoints. Cached for the lifetime of the worker process to
 * avoid hitting the topic-list endpoint on every job.
 */
const kbTopicCache = new Map<string, { topic_id: string; topic_directory_id: string }>();

async function cachedKbTopic(alias?: string, signal?: AbortSignal): Promise<{ topic_id?: string; topic_directory_id?: string }> {
  if (!alias) return {};
  const hit = kbTopicCache.get(alias);
  if (hit) return hit;
  const meta = await resolveKbTopic(alias, signal);
  const resolved = { topic_id: meta.topic_id, topic_directory_id: meta.topic_directory_id };
  kbTopicCache.set(alias, resolved);
  return resolved;
}

function completedParse(result: { note_id?: string; content: string }) {
  const id = noteIdOf(result.note_id);
  if (!id) throw new BijiApiError("Parse returned no note_id");
  if (!result.content?.trim()) throw new BijiApiError("Parse returned empty content", undefined, id);
  return { note_id: id, content_length: result.content.length };
}

export async function runLinkJob(payload: LinkPayload, opts: SseOptions = {}): Promise<JobResult> {
  const meta = await cachedKbTopic(payload.topic_alias, opts.signal);
  const result = await analyzeLink(payload.url, {
    ...opts,
    prompt: payload.prompt,
    topic_id: meta.topic_id,
    topic_directory_id: meta.topic_directory_id,
  });
  return {
    ...completedParse(result),
    title: result.title,
    link_title: result.link_title,
  };
}

export async function runUploadJob(payload: UploadPayload, opts: SseOptions = {}): Promise<JobResult> {
  const meta = await cachedKbTopic(payload.topic_alias, opts.signal);
  const result = await uploadLocalMedia(payload.file, {
    ...opts,
    kind: payload.kind,
    duration_ms: payload.duration_ms,
    prompt: payload.prompt,
    topic_id: meta.topic_id,
    topic_directory_id: meta.topic_directory_id,
  });
  return {
    ...completedParse(result),
    title: result.title,
    oss_url: result.oss_url,
    file_id: result.file_id,
  };
}
