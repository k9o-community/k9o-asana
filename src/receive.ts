/**
 * Registers the verified Asana webhook handler on the `webhookIngress` namespace. Split from src/background.ts, which starts a
 * server on import, so the handler can be driven in tests with a fake client.
 *
 * The gateway verifies the signature (`generic-hmac-sha256`, header X-Hook-Signature) before it enqueues the delivery and never
 * gives this code the secret. Asana's one-time handshake (X-Hook-Secret echoed back on an empty, unsigned POST) is not handled
 * here: the gateway has an arm for it (`asana-hook-sha256`, a 30 s window around the webhook create, one live arm per path). This
 * manifest still declares `generic-hmac-sha256` on `x-hook-signature` because the framework this package is validated against
 * does not list `asana-hook-sha256` as an ingress scheme yet; the declaration changes when it does.
 *
 * Delivery is at-least-once and Asana batches events, so each event is idempotent: `asana_events` has no unique key, so an event
 * is looked up by resource, time, action and field before it is inserted; a task or project row is written only when the event is
 * not older than the row it would replace. A body that is not a JSON object is refused with a 4xx, which the gateway does not retry.
 */
import { HookRejectedError, type ExtensionClient, type WebhookIngressNamespace } from "@k9o/extension-runtime";
import { extractProjectRow, extractTaskRow, normaliseWebhookEvents, type AsanaWebhookEvent } from "./webhook.ts";

export const WEBHOOK_PATH = "/asana";
export const EVENTS_TABLE = "asana_events";
export const TASKS_TABLE = "asana_tasks";
export const PROJECTS_TABLE = "asana_projects";

export type ReceiverTables = Pick<ExtensionClient["tables"], "upsert" | "insert" | "query">;

/** Asana's `created_at` as an instant, or null when it is not a date. */
function instant(createdAt: string): string | null {
  const ms = new Date(createdAt).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function alreadyRecorded(tables: ReceiverTables, e: AsanaWebhookEvent, at: string): Promise<boolean> {
  const { rows } = await tables.query(EVENTS_TABLE, { resource_gid: e.resourceGid, created_at_asana: at }, { limit: 100 });
  return rows.some((r) => r["action"] === e.action && (r["changed_field"] ?? null) === (e.changedField ?? null) && r["resource_type"] === e.resourceType);
}

async function isStale(tables: ReceiverTables, table: string, gid: string, at: string): Promise<boolean> {
  const { rows } = await tables.query(table, { gid }, { limit: 1 });
  const last = rows[0]?.["last_event_at"];
  if (typeof last !== "string" && !(last instanceof Date)) return false;
  const lastMs = new Date(last).getTime();
  return Number.isFinite(lastMs) && lastMs > new Date(at).getTime();
}

export async function receiveAsanaEvents(delivery: { body: string }, tables: ReceiverTables, now: () => Date = () => new Date()): Promise<{ events: number; recorded: number; skipped: number }> {
  const out = normaliseWebhookEvents(delivery.body);
  if (out.type === "reject") throw new HookRejectedError(`asana webhook refused: ${out.reason}`, 400);
  const parsed = JSON.parse(delivery.body);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new HookRejectedError("asana webhook refused: body must be a JSON object", 400);

  let recorded = 0;
  let skipped = 0;
  for (const e of out.events) {
    const at = instant(e.createdAt);
    // An event with no resource or no readable time cannot be keyed or ordered; it is counted, not stored.
    if (e.resourceGid === "" || at === null) {
      skipped++;
      continue;
    }
    if (await alreadyRecorded(tables, e, at)) continue;
    await tables.insert(EVENTS_TABLE, {
      resource_gid: e.resourceGid,
      resource_type: e.resourceType,
      resource_subtype: e.resourceSubtype === "" ? null : e.resourceSubtype,
      action: e.action,
      changed_field: e.changedField ?? null,
      created_at_asana: at,
      received_at: now().toISOString(),
    });
    recorded++;

    const task = extractTaskRow(e);
    if (task !== null && !(await isStale(tables, TASKS_TABLE, task.gid, at))) {
      await tables.upsert(
        TASKS_TABLE,
        { gid: task.gid, resource_subtype: task.resourceSubtype === "" ? null : task.resourceSubtype, last_action: task.action, last_changed_field: task.changedField, last_event_at: at },
        { conflictTarget: ["gid"] },
      );
    }
    const project = extractProjectRow(e);
    if (project !== null && !(await isStale(tables, PROJECTS_TABLE, project.gid, at))) {
      await tables.upsert(
        PROJECTS_TABLE,
        { gid: project.gid, last_action: project.action, last_changed_field: project.changedField, last_event_at: at },
        { conflictTarget: ["gid"] },
      );
    }
  }
  return { events: out.events.length, recorded, skipped };
}

export function registerReceiver(webhookIngress: WebhookIngressNamespace, tablesFor: (ctx: { client: object }) => ReceiverTables): void {
  webhookIngress.handle(WEBHOOK_PATH, (delivery, ctx) => receiveAsanaEvents({ body: delivery.body }, tablesFor(ctx)));
}
