import { describe, expect, test, beforeEach } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import * as main from "../src/main.ts";
import {
  installStart,
  installComplete,
  uninstall,
  handleWebhook,
  recordWebhookSecret,
  verifyHookSignature,
  refreshTokens,
  processEvent,
  normaliseWebhookEvents,
  RETIRED_MESSAGE,
} from "../src/main.ts";
import { AsanaErrorCode, ExtensionError } from "../src/error.ts";
import { refusingSender, ASANA_API_ROLE } from "../src/outbound.ts";

beforeEach(() => {
  uninstall();
});

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

describe("asana manifest", () => {
  test("slug is 'asana'", () => {
    expect(manifest.slug).toBe("asana");
  });

  test("attribution.trailblazer is omitted (platform-assigned)", () => {
    expect(manifest.attribution?.trailblazer).toBeUndefined();
  });

  test("declares 3-table schema", () => {
    expect(manifest.schema?.tables).toHaveLength(3);
    expect(manifest.schema?.tables).toContain("asana_events");
  });

  test("declares webhook subscribe for task lifecycle events", () => {
    const wh = manifest.permissions.find((p) => p.domain === "webhooks");
    expect(wh?.qualifier).toContain("asana.task.changed");
    expect(wh?.qualifier).toContain("asana.task.completed");
  });

  test("declares no hooks; webhookIngress is declared and covered by test/receive.test.ts", () => {
    const m = manifest as unknown as Record<string, unknown>;
    expect(m["hooks"]).toBeUndefined();
    expect(m["webhook_ingress"]).toHaveLength(1);
  });

  test("declares the asana-api role on the asana issuer (bearer); no PENDING text remains", () => {
    expect(manifest.requires?.map((r) => r.role)).toEqual(["asana-api"]);
    const src = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(src).not.toContain("PENDING platform support");
    expect(src).toContain("oauth2_authorization_code");
  });
});

// ---------------------------------------------------------------------------
// Retired entry points
// ---------------------------------------------------------------------------

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected rejection");
}

describe("asana retired entry points", () => {
  const ARGS: unknown[][] = [
    [],
    [{ config: { ASANA_OAUTH_CLIENT_ID: "cid", ASANA_OAUTH_CLIENT_SECRET: "csecret" }, state: "s" }],
    [{ code: "auth-code", state: "s" }],
  ];

  test("async entry points reject with ASANA_CREDENTIAL_BROKER_UNAVAILABLE", async () => {
    for (const fn of [installStart, installComplete, handleWebhook, verifyHookSignature, refreshTokens]) {
      for (const args of ARGS) {
        const e = await rejection((fn as (...a: unknown[]) => Promise<never>)(...args));
        expect(e).toBeInstanceOf(ExtensionError);
        expect((e as ExtensionError).code).toBe("ASANA_CREDENTIAL_BROKER_UNAVAILABLE");
        expect((e as ExtensionError).message).toBe(RETIRED_MESSAGE);
      }
    }
  });

  test("recordWebhookSecret throws and keeps nothing", () => {
    let err: unknown;
    try {
      recordWebhookSecret("shared-secret-xyz");
    } catch (e) {
      err = e;
    }
    expect((err as ExtensionError).code).toBe(AsanaErrorCode.CREDENTIAL_BROKER_UNAVAILABLE);
    expect(String((err as ExtensionError).message)).not.toContain("shared-secret-xyz");
  });

  test("a handshake request is refused, not echoed", async () => {
    const e = await rejection(handleWebhook({ headers: { "x-hook-secret": "hs-abc" }, rawBody: "" }));
    expect((e as ExtensionError).code).toBe("ASANA_CREDENTIAL_BROKER_UNAVAILABLE");
    expect(JSON.stringify(e)).not.toContain("hs-abc");
  });

  test("uninstall is a harmless no-op", () => {
    expect(uninstall()).toBeUndefined();
  });

  test("main.ts exposes no oauth/authorize helper", () => {
    for (const k of ["authorizationUrl", "exchangeCode", "classifyAndParseWebhook"]) {
      expect((main as Record<string, unknown>)[k]).toBeUndefined();
    }
    for (const k of ["refusingSender", "ASANA_API_ROLE", "normaliseWebhookEvents"]) {
      expect((main as Record<string, unknown>)[k]).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Credential seam
// ---------------------------------------------------------------------------

describe("asana refusingSender (production default)", () => {
  test("rejects with ASANA_CREDENTIAL_BROKER_UNAVAILABLE and makes no fetch", async () => {
    expect(ASANA_API_ROLE).toBe("asana-api");
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const e = await rejection(refusingSender.send(ASANA_API_ROLE, { method: "GET", url: "/users/me" }));
      expect((e as ExtensionError).code).toBe("ASANA_CREDENTIAL_BROKER_UNAVAILABLE");
      expect((e as ExtensionError).message).toContain("authenticated-send");
      expect((e as ExtensionError).message).toContain("not available yet");
      expect((e as ExtensionError).message).toContain("No request was made");
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

// ---------------------------------------------------------------------------
// Pure normaliser (no secret, no signature check)
// ---------------------------------------------------------------------------

describe("asana normaliseWebhookEvents", () => {
  test("normalises an event envelope", () => {
    const body = JSON.stringify({
      events: [
        {
          resource: { gid: "task-gid-001", resource_type: "task", resource_subtype: "default_task" },
          action: "changed",
          change: { field: "name", new_value: "New title" },
          user: { gid: "user-gid-001" },
          created_at: "2026-05-16T10:00:00Z",
        },
      ],
    });
    const out = normaliseWebhookEvents(body);
    expect(out.type).toBe("events");
    if (out.type === "events") {
      expect(out.events).toEqual([
        {
          resourceGid: "task-gid-001",
          resourceType: "task",
          resourceSubtype: "default_task",
          action: "changed",
          changedField: "name",
          createdAt: "2026-05-16T10:00:00Z",
        },
      ]);
    }
  });

  test("does not require or check a signature", () => {
    const out = normaliseWebhookEvents('{"events":[{"resource":{"gid":"p1","resource_type":"project"},"action":"added","created_at":"t"}]}');
    expect(out.type).toBe("events");
  });

  test("empty envelope yields no events; bad JSON is rejected", () => {
    expect(normaliseWebhookEvents("{}")).toEqual({ type: "events", events: [] });
    expect(normaliseWebhookEvents("null")).toEqual({ type: "events", events: [] });
    expect(normaliseWebhookEvents("not json")).toEqual({ type: "reject", reason: "invalid JSON body" });
  });
});

describe("asana processEvent", () => {
  test("extracts task row for task event", () => {
    const event = {
      resourceGid: "task-001",
      resourceType: "task" as const,
      resourceSubtype: "default_task",
      action: "changed" as const,
      changedField: "completed",
      createdAt: "2026-05-16T10:00:00Z",
    };
    const { taskRow, projectRow } = processEvent(event);
    expect(taskRow?.gid).toBe("task-001");
    expect(taskRow?.changedField).toBe("completed");
    expect(projectRow).toBeNull();
  });

  test("extracts project row for project event", () => {
    const event = {
      resourceGid: "proj-001",
      resourceType: "project" as const,
      resourceSubtype: "",
      action: "changed" as const,
      createdAt: "2026-05-16T10:00:00Z",
    };
    const { taskRow, projectRow } = processEvent(event);
    expect(projectRow?.gid).toBe("proj-001");
    expect(taskRow).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// No credential custody in src
// ---------------------------------------------------------------------------

describe("no vendor-credential custody in src", () => {
  const srcDir = join(import.meta.dir, "..", "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));

  test("src has files to check", () => {
    expect(files).toContain("outbound.ts");
    expect(files).not.toContain("oauth.ts");
  });

  test("no src file mentions kibo, client_secret, refresh_token, Authorization or process.env", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), "utf8");
      const needles = f === "route-sender.ts" ? [/kibo/i, /client_secret/i, /refresh_token/i, /process\.env/] : [/kibo/i, /client_secret/i, /refresh_token/i, /authorization/i, /process\.env/];
      for (const needle of needles) {
        if (needle.test(text)) offenders.push(`${f}: ${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("only the webhook receiver files import the extension SDK; none imports webhook-verify or calls fetch", () => {
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), "utf8");
      if (f !== "background.ts" && f !== "receive.ts") expect(text).not.toContain("@k9o/extension-runtime");
      expect(text).not.toContain("webhook-verify");
      expect(/\bfetch\s*\(/.test(text)).toBe(false);
    }
  });
});
