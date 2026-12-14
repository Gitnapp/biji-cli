import { openAsBlob, promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, extname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createNoteStream, createTopicNoteStream } from "./api.js";
import { checkApiResponse, LEGACY_API, OPEN_API, request, noteIdOf, decodeApiJson } from "./client.js";
import { dataOf, idOf, object, positive, rowsOf, type Row } from "./catalog.js";
import { resolveKbTopic } from "./flows.js";
import { resourceRequest } from "./openapi.js";

const imageTypes: Record<string, string> = { jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp" };
const docTypes = new Set(["PDF", "DOC", "DOCX", "PPT", "PPTX", "XLSX", "CSV", "HTML", "TXT", "MD", "JPG", "PNG"]);
const extension = (path: string) => extname(path).slice(1).toLowerCase();

export function remoteAsset(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Missing file URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid file URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(aliyuncs\.com|biji\.com|umiwi\.com|luojilab\.com|trytalks\.com|igetget\.com)$/i.test(url.hostname)
  ) {
    throw new Error("Untrusted storage URL");
  }
  return raw;
}

async function media(path: string, image: boolean) {
  const stat = await fs.stat(path);
  if (!stat.isFile() || !stat.size) throw new Error("Expected a non-empty regular file");
  const ext = extension(path);
  const blob = await openAsBlob(path, { type: image ? "image/" + imageTypes[ext] : "application/octet-stream" });
  if (image) {
    if (!Object.hasOwn(imageTypes, ext) || stat.size > 20 * 1024 * 1024)
      throw new Error("Expected JPEG, PNG or WebP up to 20 MiB");
    const header = Buffer.from(await blob.slice(0, 12).arrayBuffer());
    const kind =
      header.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
        ? "png"
        : header.subarray(0, 3).toString("hex") === "ffd8ff"
          ? "jpeg"
          : header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP"
            ? "webp"
            : "unknown";
    if (kind !== imageTypes[ext]) throw new Error("Image format and filename do not match");
  }
  return { blob, ext, name: basename(path), size: stat.size };
}

type LocalFile = Awaited<ReturnType<typeof media>>;
function field(token: Row, k: string, empty = false): string {
  const s = token[k];
  if (typeof s !== "string" || (!empty && !s.trim())) throw new Error("Incomplete upload credential (" + k + ")");
  return s;
}

async function transfer(url: unknown, init: RequestInit) {
  const target = remoteAsset(url);
  const response = await fetch(target, { ...init, redirect: "error", signal: AbortSignal.timeout(600000) }).catch(
    () => {
      throw new Error("Storage transfer failed. Check the upload before retrying.");
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Storage HTTP " + response.status);
  }
  const text = await response.text();
  if (!text.trim().startsWith("{")) return;
  let result: unknown;
  try {
    result = decodeApiJson(text);
  } catch {
    throw new Error("Malformed storage callback");
  }
  checkApiResponse(result);
  return result;
}

async function sendImage(file: LocalFile, token: Row, official: boolean) {
  const url = remoteAsset(token.access_url);
  const form = new FormData();
  form.append("key", field(token, "object_key"));
  form.append("OSSAccessKeyId", field(token, "accessid"));
  form.append("policy", field(token, "policy"));
  form.append(official ? "signature" : "Signature", field(token, "signature"));
  form.append("callback", field(token, "callback"));
  if (official) form.append("Content-Type", field(token, "oss_content_type"));
  else form.append("success_action_status", "201");
  form.append("file", file.blob, file.name);
  await transfer(token.host, { method: "POST", body: form });
  return url;
}

export async function imageTask(taskId: string, waitMs = 0) {
  const deadline = Date.now() + waitMs;
  while (true) {
    const task = await resourceRequest("note/task/progress", { task_id: idOf(taskId) }, "POST");
    if (task.status === "failed") throw new Error("Image task failed: " + taskId);
    if (task.status === "success") {
      const id = idOf(task.note_id, "result note ID");
      const note = object((await resourceRequest("note/detail", { id })).note);
      return { status: "success", note_id: id, content: note.content, task_id: taskId };
    }
    if (!["pending", "processing"].includes(String(task.status))) throw new Error("Unknown image task status");
    if (Date.now() >= deadline) return { status: String(task.status), task_id: taskId };
    await delay(Math.min(1500, deadline - Date.now()));
  }
}

export interface ImageOptions {
  topic?: string;
  directory?: string;
  prompt?: string;
  ocr?: boolean;
  template?: string;
  openapi?: boolean;
  dryRun?: boolean;
  requestId?: string;
  wait?: boolean;
  timeout?: number;
}
export async function recognizeImages(paths: string[], opts: ImageOptions = {}) {
  if (!paths.length || paths.length > 10) throw new Error("Provide 1–10 images");
  if (opts.directory !== undefined && !opts.topic) throw new Error("--directory requires --topic");
  if (opts.openapi && (opts.prompt || opts.ocr || opts.template || opts.directory))
    throw new Error("Custom instructions and directories require web mode");
  if (!opts.openapi && opts.wait === false) throw new Error("--no-wait requires --openapi");
  if ([opts.prompt, opts.ocr, opts.template].filter(Boolean).length > 1)
    throw new Error("Choose one of --ocr, --prompt and --template");
  const timeout = positive(opts.timeout ?? 120000, "timeout");
  const key = opts.requestId ?? randomUUID();
  if (!/^[!-~]{1,128}$/.test(key)) throw new Error("Invalid request ID");
  const files = await Promise.all(paths.map((path) => media(path, true)));
  const info = files.map(({ name, size }) => ({ name, size }));
  if (opts.dryRun) return { dry_run: true, files: info, topic: opts.topic, directory: opts.directory };
  if (opts.openapi) {
    const config = await resourceRequest("image/config");
    const allowed = Array.isArray(config.support_extensions)
      ? config.support_extensions.map((x) => String(x).replace(/^\./, "").toLowerCase())
      : [];
    const max = positive(config.max_size_bytes, "image size limit");
    if (files.some((f) => !allowed.includes(f.ext) || f.size > max))
      throw new Error("Image exceeds account capabilities");
    const urls: string[] = [];
    for (const file of files) {
      const token = await resourceRequest("image/upload_token", { mime_type: file.ext });
      urls.push(await sendImage(file, token, true));
    }
    const result = await resourceRequest(
      "note/save",
      { note_type: "img_text", image_urls: urls, topic_id: opts.topic, client_request_id: key },
      "POST",
    );
    const tasks = rowsOf(result.tasks ?? [], "tasks").map((t) => idOf(t.task_id, "task ID"));
    if (!tasks.length) {
      if (result.result !== "created") throw new Error("No image task returned. Check existing notes before retrying.");
      return { status: "created", note_id: idOf(result.note_id ?? result.id), request_id: key };
    }
    if (opts.wait === false) return { status: "accepted", task_ids: tasks, request_id: key };
    const results = await Promise.all(tasks.map((id) => imageTask(id, timeout)));
    return results.length === 1 ? { ...results[0], request_id: key } : { results, task_ids: tasks, request_id: key };
  }
  const topic = opts.topic ? await resolveKbTopic(opts.topic) : undefined;
  const response = await request<Row>(LEGACY_API, "/voicenotes/web/token/image", {
    method: "POST",
    body: { source: "web", type: files.map((f) => imageTypes[f.ext]).join(",") },
  });
  const raw = response.c ?? response.data;
  const tokens = rowsOf(Array.isArray(raw) ? raw : object(raw).data, "image credentials");
  if (tokens.length !== files.length) throw new Error("Image credential count mismatch");
  const attachments = [];
  for (const [index, file] of files.entries()) {
    attachments.push({ type: "image", size: 100, title: file.name, url: await sendImage(file, tokens[index], false) });
  }
  const send = topic ? createTopicNoteStream : createNoteStream;
  const parsed = await send({
    attachments,
    source: "web",
    entry_type: "ai",
    note_type: "img_text",
    content: opts.ocr ? "请按原顺序逐字识别图片中的文字，保留换行，不要总结。" : (opts.prompt ?? ""),
    prompt_template_id: opts.template ?? "custom",
    client_note_id: key,
    multi_image_mode: files.length > 1 || undefined,
    topic_id: topic?.topic_id,
    topic_directory_id: opts.directory ?? topic?.topic_directory_id,
  });
  const id = noteIdOf(parsed.noteInfo?.note_id);
  if (!id || !parsed.content.trim()) throw new Error("Image analysis incomplete" + (id ? " (note_id=" + id + ")" : ""));
  return {
    status: "success",
    note_id: id,
    content: parsed.content,
    content_kind: opts.ocr ? "ocr" : "analysis",
    request_id: key,
  };
}

export interface DocumentOptions {
  directory?: string;
  openapi?: boolean;
  dryRun?: boolean;
}

export async function uploadDocument(topic: string, path: string, opts: DocumentOptions = {}) {
  const alias = idOf(topic, "topic");
  const file = await media(path, false);
  let type =
    ({ MARKDOWN: "MD", JPEG: "JPG" } as Record<string, string>)[file.ext.toUpperCase()] ?? file.ext.toUpperCase();
  if (!type || !/^[A-Z0-9]+$/.test(type)) throw new Error("Invalid document extension");
  if (!opts.openapi && (!docTypes.has(type) || file.size > 200 * 1024 * 1024))
    throw new Error("Unsupported web document format or size");
  if (opts.directory !== undefined && !/^[1-9]\d*$/.test(opts.directory)) throw new Error("Invalid directory ID");
  const hash = createHash("md5");
  for await (const chunk of file.blob.stream()) hash.update(chunk);
  const md5 = hash.digest("hex");
  if (opts.dryRun)
    return {
      dry_run: true,
      topic: alias,
      directory: opts.directory ?? "root",
      name: file.name,
      file_type: type,
      size: file.size,
      md5,
    };

  const base = "/v1/web/topic/resource/upload/";
  let topicId: string | number, dir: string | number, token: Row;
  if (opts.openapi) {
    const capabilities = await resourceRequest("knowledge/file/capabilities");
    const format = rowsOf(capabilities.formats, "file formats").find((f) =>
      [f.extension, ...(Array.isArray(f.aliases) ? f.aliases : [])].some(
        (e) => String(e).replace(/^\./, "").toLowerCase() === file.ext,
      ),
    );
    if (!format || (format.max_size_bytes != null && file.size > positive(format.max_size_bytes, "file limit"))) {
      throw new Error("File exceeds knowledge base capabilities");
    }
    type = field(format, "extension").replace(/^\./, "").toUpperCase();
    topicId = alias;
    if (opts.directory) dir = opts.directory;
    else {
      const root = object(
        (await resourceRequest("knowledge/directories", { topic_id: alias })).current_directory,
        "root directory, specify --directory",
      );
      dir = idOf(root.id_str ?? root.id, "root directory");
    }
    token = await resourceRequest("knowledge/file/upload_token", { mime_type: type });
  } else {
    const meta = await resolveKbTopic(alias);
    topicId = positive(meta.topic_id, "topic ID");
    dir = positive(opts.directory ?? meta.topic_directory_id, "directory ID");
    token = dataOf(await request(OPEN_API, base + "token/put", { params: { mime_type: type, t: randomUUID() } }));
  }
  const headers: Record<string, string> = {
    "Content-Type": field(token, "put_content_type", true),
    "x-oss-callback": field(token, "put_callback", true),
  };
  if (opts.openapi) headers["Content-MD5"] = field(token, "put_md5", true);
  const callback = await transfer(token.put_sign_url, { method: "PUT", headers, body: file.blob });
  const url = opts.openapi
    ? field(token, "get_url")
    : field(object(dataOf(callback).image, "file upload callback"), "path");
  const payload = { topic_id: topicId, directory_id: dir, file_name: file.name, file_type: type, md5, url };
  const result = opts.openapi
    ? await resourceRequest("knowledge/file/upload", payload, "POST")
    : dataOf(await request(OPEN_API, base + "url", { method: "POST", body: { ...payload, file_size: file.size } }));
  const id = result.id_str ?? result.id ?? result.resource_id;
  const status = String(result.status ?? result.progress ?? "accepted");
  if (/^(failed|failure|error)$/i.test(status)) throw new Error("Document processing failed");
  return {
    resource_id: id == null ? undefined : idOf(id),
    status,
    name: file.name,
    topic: alias,
    directory: String(dir),
  };
}

export async function documentStatus(topic: string, resourceId: string) {
  const meta = await resolveKbTopic(topic);
  const data = dataOf(
    await request(OPEN_API, "/v1/web/topic/resource/upload/progress", {
      params: { topic_id: meta.topic_id, id: idOf(resourceId) },
    }),
  );
  return { resource_id: resourceId, status: data.status ?? data.progress, percent: data.percent };
}
