/**
 * k9o-asana — webhook receiver.
 *
 * Asana webhooks have a TWO-STAGE auth model:
 *
 *   1. Handshake: Asana POSTs to the configured target with
 *      `X-Hook-Secret: <random>` header and EMPTY body. The receiver MUST
 *      reply 200 OK with the same secret echoed back in the SAME header.
 *      Asana caches this secret for the lifetime of the subscription.
 *
 *   2. Ongoing: Asana POSTs each event batch with
 *      `X-Hook-Signature: <hex-hmac-sha256(secret, body)>` header.
 *
 * Both stages involve the shared webhook secret. This package holds no webhook
 * secret: the handshake and the signature check run in the gateway
 * (`webhookIngress`, generic-hmac-sha256) and not here. What remains is the
 * pure, secret-free event normaliser and row extractors.
 *
 * Event envelope:
 *   { events: [{ resource: { gid, resource_type, resource_subtype },
 *                action: "added"|"changed"|"removed"|"deleted",
 *                change: { field, action, new_value? },
 *                user: { gid, resource_type },   (actor; not read or stored)
 *                created_at: "..." }, ...] }
 */

export type AsanaResourceType = "task" | "project" | "section" | "story" | "attachment" | "tag" | string;

export type AsanaWebhookEvent = {
  resourceGid: string;
  resourceType: AsanaResourceType;
  resourceSubtype: string;
  action: "added" | "changed" | "removed" | "deleted" | "undeleted" | string;
  changedField?: string;
  createdAt: string;
};

export type NormaliseOutcome =
  | { type: "events"; events: AsanaWebhookEvent[] }
  | { type: "reject"; reason: string };

/**
 * normaliseWebhookEvents — parse an already-verified Asana event envelope
 * (`{ events: [...] }`) into normalised events. Pure: performs NO signature
 * check and holds no secret; the gateway verifies before delivery.
 */
export function normaliseWebhookEvents(rawBody: string): NormaliseOutcome {
  let payload: { events?: unknown[] } | null;
  try {
    payload = JSON.parse(rawBody) as { events?: unknown[] } | null;
  } catch {
    return { type: "reject", reason: "invalid JSON body" };
  }
  const events = payload && Array.isArray(payload.events) ? payload.events : [];
  return {
    type: "events",
    events: events.map((e) => normaliseEvent((e ?? {}) as Record<string, unknown>)),
  };
}

function normaliseEvent(raw: Record<string, unknown>): AsanaWebhookEvent {
  const resource = (raw["resource"] as Record<string, unknown> | undefined) ?? {};
  const change = (raw["change"] as Record<string, unknown> | undefined) ?? {};

  return {
    resourceGid: String(resource["gid"] ?? ""),
    resourceType: String(resource["resource_type"] ?? "") as AsanaResourceType,
    resourceSubtype: String(resource["resource_subtype"] ?? ""),
    action: String(raw["action"] ?? "") as AsanaWebhookEvent["action"],
    ...(change["field"] ? { changedField: String(change["field"]) } : {}),
    createdAt: String(raw["created_at"] ?? new Date().toISOString()),
  };
}

// ---------------------------------------------------------------------------
// Entity extractors — for materialised-view inserts
// ---------------------------------------------------------------------------

export type TaskRow = {
  gid: string;
  resourceSubtype: string;
  action: string;
  changedField: string | null;
  lastEventAt: string;
};

export function extractTaskRow(event: AsanaWebhookEvent): TaskRow | null {
  if (event.resourceType !== "task") return null;
  return {
    gid: event.resourceGid,
    resourceSubtype: event.resourceSubtype,
    action: event.action,
    changedField: event.changedField ?? null,
    lastEventAt: event.createdAt,
  };
}

export type ProjectRow = {
  gid: string;
  action: string;
  changedField: string | null;
  lastEventAt: string;
};

export function extractProjectRow(event: AsanaWebhookEvent): ProjectRow | null {
  if (event.resourceType !== "project") return null;
  return {
    gid: event.resourceGid,
    action: event.action,
    changedField: event.changedField ?? null,
    lastEventAt: event.createdAt,
  };
}
