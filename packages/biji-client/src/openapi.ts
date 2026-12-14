import { BijiApiError, decodeApiJson } from "./client.js";
import { object, type Row } from "./catalog.js";

export function hasResourceAuth(): boolean {
  return Boolean(process.env.BIJI_API_KEY?.trim() && process.env.BIJI_CLIENT_ID?.trim());
}

/** The public resource API uses its own application credentials. Never attach a web session. */
export async function resourceRequest(
  path: string,
  params: Row = {},
  method: "GET" | "POST" = "GET",
  extra: { signal?: AbortSignal; requestId?: string } = {},
): Promise<Row> {
  if (!hasResourceAuth()) throw new Error("Set BIJI_API_KEY and BIJI_CLIENT_ID for the OpenAPI resource endpoint");
  if (!/^[a-z0-9_/-]+$/.test(path)) throw new Error("Invalid resource endpoint");
  const url = new URL("https://openapi.biji.com/open/api/v1/resource/" + path);
  const headers: Record<string, string> = {
    Authorization: process.env.BIJI_API_KEY!.trim(),
    "X-Client-ID": process.env.BIJI_CLIENT_ID!.trim(),
    "Content-Type": "application/json",
  };
  if (extra.requestId) headers["Idempotency-Key"] = extra.requestId;
  if (method === "GET") {
    for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
  }
  const response = await fetch(url.toString(), {
    method,
    headers,
    redirect: "error",
    body: method === "POST" ? JSON.stringify(params) : undefined,
    signal: extra.signal ?? AbortSignal.timeout(60000),
  });
  const raw = await response.text();
  if (!response.ok) throw new BijiApiError("OpenAPI " + path + " HTTP " + response.status, response.status);
  let envelope: Row;
  try {
    envelope = object(decodeApiJson(raw));
  } catch {
    throw new Error("OpenAPI returned malformed JSON");
  }
  if (envelope.success !== true) {
    const code = (envelope.error as Row | undefined)?.code;
    const safe = typeof code === "number" || (typeof code === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(code));
    throw new BijiApiError(
      "OpenAPI " + path + " rejected request" + (safe ? " (" + code + ")" : ""),
      typeof code === "number" ? code : undefined,
    );
  }
  return object(envelope.data, path);
}
