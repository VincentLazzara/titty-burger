// assistant-tag (WP-6.4, LIB-10): suggested attributes for one auction lot or library item, from
// its text and up to two images that the device downloaded and sends as base64. Claude Haiku 5.5
// with a JSON schema; the result is validated before it goes back. The device writes it into
// auction_lots.attributes or item_attributes.attributes; this function writes only the call log.

import {
  authenticate,
  json,
  readBody,
  UUID,
} from "../_shared/assistant/auth.ts";
import { costUsd, log, peek } from "../_shared/assistant/budget.ts";
import { type Claude, MODELS, textOf } from "../_shared/assistant/claude.ts";
import { isListingUrl } from "../_shared/assistant/policy.ts";
import { type FetchFn, RpcError } from "../_shared/assistant/rpc.ts";
import schema from "./schema.json" with { type: "json" };
import { SYSTEM, type TagInput, userText } from "./prompt.ts";

export interface Deps {
  env: { supabaseUrl: string; anonKey: string };
  fetch: FetchFn;
  claude: Claude;
  now?: () => Date;
}

export const MAX_BODY = 4 * 1024 * 1024;
export const MAX_IMAGES = 2;
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const ROOMS = new Set(schema.properties.room.enum);

type Image =
  | { type: "base64"; media_type: string; data: string }
  | { type: "url"; url: string };

/** The request, checked. A string is the error code. */
function parseRequest(body: Record<string, unknown>):
  | {
    target: { kind: "lot" | "item"; id: string };
    input: TagInput;
    images: Image[];
  }
  | string {
  const target = body.target as { kind?: unknown; id?: unknown } | undefined;
  if (
    !target || (target.kind !== "lot" && target.kind !== "item") ||
    typeof target.id !== "string" || !UUID.test(target.id)
  ) return "invalid_target";
  const text = (k: string, max: number) => {
    const v = body[k];
    return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
  };
  const price = typeof body.price === "number" && Number.isFinite(body.price)
    ? body.price
    : null;
  const wish = Array.isArray(body.wish_list)
    ? body.wish_list.filter((w): w is string => typeof w === "string").slice(
      0,
      50,
    )
      .map((w) => w.slice(0, 200))
    : [];
  const images: Image[] = [];
  for (const raw of Array.isArray(body.images) ? body.images : []) {
    const img = raw as { media_type?: unknown; data?: unknown };
    if (
      typeof img?.media_type !== "string" || !IMAGE_TYPES.has(img.media_type) ||
      typeof img.data !== "string" || !/^[A-Za-z0-9+/=]+$/.test(img.data)
    ) return "invalid_image";
    images.push({ type: "base64", media_type: img.media_type, data: img.data });
  }
  for (const raw of Array.isArray(body.image_urls) ? body.image_urls : []) {
    if (typeof raw !== "string" || !/^https:\/\//i.test(raw)) {
      return "invalid_image";
    }
    // Listing sites are read on the device only: their images arrive as bytes.
    if (isListingUrl(raw)) return "listing_image_url";
    images.push({ type: "url", url: raw });
  }
  if (images.length > MAX_IMAGES) return "too_many_images";
  const input: TagInput = {
    title: text("title", 500),
    description: text("description", 4000),
    site_category: text("site_category", 300),
    price,
    currency: text("currency", 3),
    wish_list: wish,
  };
  if (!input.title && !input.description && images.length === 0) {
    return "empty_listing";
  }
  return { target: { kind: target.kind, id: target.id }, input, images };
}

/** The model's answer, checked against schema.json; null when it does not match. */
export function validAttributes(
  value: unknown,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const words = (x: unknown) =>
    Array.isArray(x) && x.every((w) => typeof w === "string");
  const level = (x: unknown) =>
    Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 5;
  const rug = v.rug as Record<string, unknown> | undefined;
  const ok = typeof v.category === "string" && v.category.trim() !== "" &&
    typeof v.room === "string" && ROOMS.has(v.room) &&
    words(v.style) && words(v.finish) && words(v.color) &&
    level(v.visual_weight) &&
    !!rug && typeof rug.is_rug === "boolean" &&
    typeof rug.round === "boolean" &&
    typeof rug.size_text === "string" && level(rug.pattern_complexity) &&
    typeof v.junk === "boolean" && typeof v.wish_suggested === "boolean" &&
    typeof v.confidence === "number" && v.confidence >= 0 && v.confidence <= 1;
  if (!ok) return null;
  const lower = (
    xs: string[],
  ) => [...new Set(xs.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const out: Record<string, unknown> = {
    category: (v.category as string).trim().toLowerCase(),
    room: v.room,
    style: lower(v.style as string[]).slice(0, 3),
    finish: lower(v.finish as string[]),
    color: lower(v.color as string[]),
    visual_weight: v.visual_weight,
    junk: v.junk,
    wish_suggested: v.wish_suggested,
    confidence: Math.round((v.confidence as number) * 100) / 100,
  };
  if (rug.is_rug) {
    out.rug = {
      round: rug.round,
      size_text: rug.size_text,
      pattern_complexity: rug.pattern_complexity,
    };
  }
  return out;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const caller = await authenticate(req, deps);
  if (!caller) return json(401, { error: "unauthorized" });
  const body = await readBody(req, MAX_BODY);
  if (!body) return json(400, { error: "invalid_body" });
  const request = parseRequest(body);
  if (typeof request === "string") return json(400, { error: request });

  try {
    const spend = await peek(deps, caller.jwt);
    if (spend.month_usd >= spend.cap_usd) {
      return json(402, { error: "budget_exhausted", ...spend });
    }
  } catch (e) {
    if (e instanceof RpcError) {
      return json(502, { error: "budget_unavailable" });
    }
    throw e;
  }

  const model = MODELS.tag;
  const content: unknown[] = request.images.map((source) => ({
    type: "image",
    source,
  }));
  content.push({ type: "text", text: userText(request.input) });
  let message;
  try {
    message = await deps.claude.create({
      model,
      max_tokens: 2000,
      system: SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content }],
    });
  } catch (e) {
    console.error("assistant-tag: claude failed", e);
    return json(502, { error: "model_unavailable" });
  }
  const cost = costUsd(model, message.usage);
  const spend = await log(deps, caller.jwt, {
    mode: "tag",
    model,
    usage: message.usage,
    cost_usd: cost,
    target_kind: request.target.kind,
    target_id: request.target.id,
  }).catch(() => null);
  if (message.stop_reason === "refusal") return json(422, { error: "refused" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(textOf(message));
  } catch {
    parsed = null;
  }
  const attributes = validAttributes(parsed);
  if (!attributes) return json(502, { error: "model_output_invalid" });
  attributes.model = model;
  attributes.tagged_at = (deps.now?.() ?? new Date()).toISOString();
  return json(200, {
    status: "ok",
    target: request.target,
    attributes,
    cost_usd: cost,
    month_usd: spend?.month_usd ?? null,
  });
}
