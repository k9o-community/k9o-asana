import { describe, expect, test } from "bun:test";
import { makeWebhookIngress, HookRejectedError } from "@k9o/extension-runtime";
import { receiveAsanaEvents, registerReceiver, WEBHOOK_PATH, type ReceiverTables } from "../src/receive.ts";
import { manifest } from "../manifest.ts";

/** In-memory stand-in for the tables route: keyed upsert, append insert, filter-object query (equality on instants by value). */
function fakeTables() {
  const rows = new Map<string, Record<string, unknown>[]>();
  const norm = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v).getTime() : v);
  const tables: ReceiverTables = {
    async query(table, filter) {
      const hit = (rows.get(table) ?? []).filter((r) => Object.entries(filter as Record<string, unknown>).every(([k, v]) => norm(r[k]) === norm(v)));
      return { rows: hit, rowCount: hit.length, cursor: null } as never;
    },
    async insert(table, values) {
      const t = rows.get(table) ?? [];
      rows.set(table, t);
      t.push({ ...(values as Record<string, unknown>) });
      return { rows: [], rowCount: 1 } as never;
    },
    async upsert(table, values, opts) {
      const row = values as Record<string, unknown>;
      const t = rows.get(table) ?? [];
      rows.set(table, t);
      const at = t.find((r) => opts.conflictTarget.every((c) => r[c] === row[c]));
      if (at) Object.assign(at, row);
      else t.push({ ...row });
      return { rows: [], rowCount: 1 } as never;
    },
  };
  return { tables, rows };
}

const ev = (over: Record<string, unknown> = {}) => ({
  resource: { gid: "t-1", resource_type: "task", resource_subtype: "default_task" },
  action: "changed",
  change: { field: "completed", action: "changed" },
  user: { gid: "u-1" },
  created_at: "2026-11-05T08:00:00.000Z",
  ...over,
});
const batch = (...events: unknown[]) => JSON.stringify({ events });

describe("receiveAsanaEvents", () => {
  test("records each event and the task and project it touches", async () => {
    const f = fakeTables();
    const r = await receiveAsanaEvents(
      { body: batch(ev(), ev({ resource: { gid: "p-1", resource_type: "project" }, change: undefined, action: "added", created_at: "2026-11-05T08:00:01.000Z" })) },
      f.tables,
    );
    expect(r).toEqual({ events: 2, recorded: 2, skipped: 0 });
    expect(f.rows.get("asana_events")).toHaveLength(2);
    expect(f.rows.get("asana_tasks")![0]).toMatchObject({ gid: "t-1", last_action: "changed", last_changed_field: "completed", resource_subtype: "default_task" });
    expect(f.rows.get("asana_projects")![0]).toMatchObject({ gid: "p-1", last_action: "added" });
  });

  test("an event row holds no actor and no payload: only the fields the code reads back", async () => {
    const f = fakeTables();
    await receiveAsanaEvents({ body: batch(ev({ change: { field: "name", action: "changed", new_value: "Secret title" } })) }, f.tables);
    const row = f.rows.get("asana_events")![0]!;
    expect(Object.keys(row).sort()).toEqual(["action", "changed_field", "created_at_asana", "received_at", "resource_gid", "resource_subtype", "resource_type"]);
    expect(JSON.stringify(row)).not.toContain("u-1");
    expect(JSON.stringify(row)).not.toContain("Secret title");
  });

  test("a redelivered batch adds no event rows and no new entity rows", async () => {
    const f = fakeTables();
    await receiveAsanaEvents({ body: batch(ev(), ev({ action: "added", created_at: "2026-11-05T08:00:05.000Z" })) }, f.tables);
    const second = await receiveAsanaEvents({ body: batch(ev(), ev({ action: "added", created_at: "2026-11-05T08:00:05.000Z" })) }, f.tables);
    expect(second).toEqual({ events: 2, recorded: 0, skipped: 0 });
    expect(f.rows.get("asana_events")).toHaveLength(2);
    expect(f.rows.get("asana_tasks")).toHaveLength(1);
  });

  test("two events on one resource at one instant with different actions are both kept", async () => {
    const f = fakeTables();
    await receiveAsanaEvents({ body: batch(ev({ action: "changed" }), ev({ action: "added" })) }, f.tables);
    expect(f.rows.get("asana_events")).toHaveLength(2);
  });

  test("an older event does not overwrite a newer task row", async () => {
    const f = fakeTables();
    await receiveAsanaEvents({ body: batch(ev({ action: "changed", created_at: "2026-11-05T09:00:00.000Z" })) }, f.tables);
    await receiveAsanaEvents({ body: batch(ev({ action: "added", created_at: "2026-11-05T07:00:00.000Z" })) }, f.tables);
    expect(f.rows.get("asana_tasks")![0]).toMatchObject({ last_action: "changed" });
    expect(f.rows.get("asana_events")).toHaveLength(2);
  });

  test("an event with no resource id or no readable time is counted as skipped, not stored", async () => {
    const f = fakeTables();
    const r = await receiveAsanaEvents({ body: batch(ev({ resource: {} }), ev({ created_at: "never" })) }, f.tables);
    expect(r).toEqual({ events: 2, recorded: 0, skipped: 2 });
    expect(f.rows.size).toBe(0);
  });

  test("an empty batch is acknowledged", async () => {
    const f = fakeTables();
    expect(await receiveAsanaEvents({ body: JSON.stringify({ events: [] }) }, f.tables)).toEqual({ events: 0, recorded: 0, skipped: 0 });
  });

  test("a body that is not a JSON object is refused with a 4xx and writes nothing", async () => {
    const f = fakeTables();
    for (const body of ["not json", "[1]", "null"]) {
      const err = await receiveAsanaEvents({ body }, f.tables).catch((e) => e);
      expect(err).toBeInstanceOf(HookRejectedError);
    }
    expect(f.rows.size).toBe(0);
  });
});

describe("registration and manifest", () => {
  test("the handler is reachable through the webhookIngress namespace on the declared path", async () => {
    const f = fakeTables();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.tables);
    await ingress.dispatch(WEBHOOK_PATH, { path: WEBHOOK_PATH, deliveryId: "d-1", scheme: "generic-hmac-sha256", body: batch(ev()) }, { kind: "webhook", client: {} } as never, "d-1");
    expect(f.rows.get("asana_events")).toHaveLength(1);
  });

  test("the manifest declares this path with the generic HMAC scheme on X-Hook-Signature, names the host function, and grants tables write", () => {
    const m = manifest as unknown as Record<string, any>;
    expect(m.webhook_ingress).toEqual([{ path: WEBHOOK_PATH, signature_scheme: "generic-hmac-sha256", signature_header: "x-hook-signature", enabled: true }]);
    expect(m.surfaces.runtime_api.function).toBe("receive_webhook");
    expect((m.surfaces.background_logic.functions.map((x: { name: string; tier: string }) => [x.name, x.tier])).slice(0, 1)).toEqual([["receive_webhook", "sandbox"]]);
    expect(m.permissions).toContainEqual({ domain: "tables", action: "write", qualifier: "_self" });
  });
});
