import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";
import { handlers } from "../src/handlers.ts";
import { createRouteSender } from "../src/route-sender.ts";
import type { AuthenticatedSender, SenderRequest } from "../src/outbound.ts";

const CRED = /authorization|api[-_]?key|access_token|token=|secret|bearer/i;

function fake(body: string, status = 200) {
  const seen: { role: string; request: SenderRequest }[] = [];
  const sender: AuthenticatedSender = {
    async send(role, request) {
      seen.push({ role, request });
      return { status, headers: {}, body };
    },
  };
  return { sender, seen };
}

const DATA = JSON.stringify({ data: [] });
const ONE = JSON.stringify({ data: { gid: "1" } });

describe("asana credential route", () => {
  test("requires pins the asana-api role on the asana issuer with the bearer shape, exactly", () => {
    expect(manifest.requires).toEqual([
      { role: "asana-api", issuer: "asana", shape: "bearer", destination_hosts: ["app.asana.com"], destination_path_prefix: "/api/1.0" },
    ]);
    expect(JSON.stringify(manifest.requires)).not.toContain("purpose");
  });

  test("the egress grant list is exactly one authenticated_send for asana-api; the other grants are unchanged", () => {
    expect(manifest.permissions.filter((p) => p.domain === "egress")).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["asana-api"] }]);
    expect(manifest.permissions.filter((p) => p.domain !== "egress").map((p) => `${p.domain}:${p.action}`)).toEqual(["webhooks:subscribe", "tables:write"]);
  });

  test("the receiver plus the ten operations are the declared sandbox functions, all on src/background.ts", () => {
    const fns = manifest.surfaces.background_logic!.functions!;
    expect(fns.map((f) => f.name)).toEqual(["receive_webhook", ...Object.keys(handlers)]);
    expect(Object.keys(handlers)).toHaveLength(10);
    expect(fns.every((f) => f.tier === "sandbox" && f.runtime === "bun" && f.entry_point === "src/background.ts")).toBe(true);
  });

  test("no request any handler makes carries a key in URL, header or body", async () => {
    const calls: [keyof typeof handlers, unknown, string][] = [
      ["get_workspaces", {}, DATA],
      ["get_task", { taskGid: "11" }, ONE],
      ["create_task", { name: "t", workspace: "1" }, ONE],
      ["update_task", { taskGid: "11", updates: { completed: true } }, ONE],
      ["create_subtask", { parentTaskGid: "11", params: { name: "s" } }, ONE],
      ["add_comment", { taskGid: "11", text: "hi" }, ONE],
      ["get_project", { projectGid: "22" }, ONE],
      ["get_project_tasks", { projectGid: "22", limit: 5 }, DATA],
      ["get_sections", { projectGid: "22" }, DATA],
      ["add_task_to_section", { sectionGid: "33", taskGid: "11" }, ONE],
    ];
    expect(calls.map((c) => c[0]).sort()).toEqual(Object.keys(handlers).sort());
    for (const [name, payload, body] of calls) {
      const { sender, seen } = fake(body);
      await handlers[name](payload, { sender });
      expect(seen).toHaveLength(1);
      const { role, request } = seen[0]!;
      expect(role).toBe("asana-api");
      expect(request.url.startsWith("/api/1.0/")).toBe(true);
      expect(request.url).not.toContain("://");
      expect(request.url).not.toMatch(CRED);
      for (const h of Object.keys(request.headers ?? {})) expect(h.toLowerCase()).not.toMatch(CRED);
      expect(Object.keys(request.headers ?? {}).map((h) => h.toLowerCase()).sort()).toEqual(["accept", "content-type"]);
      expect(request.body ?? "").not.toMatch(CRED);
    }
  });

  test("a non-object payload is refused before any request", () => {
    const { sender, seen } = fake(ONE);
    expect(() => handlers.get_task(null, { sender })).toThrow();
    expect(() => handlers.update_task([], { sender })).toThrow();
    expect(seen).toHaveLength(0);
  });

  test("the route sender posts only method, url, headers, body to the platform route; the host is fixed", async () => {
    const posts: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
    const sender = createRouteSender(
      { baseUrl: "https://api.example.test", projectSlug: "p", extensionSlug: "asana", pluginToken: "plugin-token" },
      "https://app.asana.com",
      async (url, init) => {
        posts.push({ url, init });
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: { status: 200, headers: {}, body: ONE, bodyEncoding: "utf8" } }) };
      },
    );
    await handlers.create_task({ name: "t" }, { sender });
    expect(posts[0]!.url).toBe("https://api.example.test/@p/extensions/asana/credentials/asana-api/send");
    const sent = JSON.parse(posts[0]!.init.body);
    expect(Object.keys(sent).sort()).toEqual(["body", "headers", "method", "url"]);
    expect(sent.url).toBe("https://app.asana.com/api/1.0/tasks");
    expect(JSON.stringify(sent)).not.toMatch(CRED);
  });

  test("the route sender refuses a target naming a host before any call", async () => {
    let called = false;
    const sender = createRouteSender({ baseUrl: "https://x.test", projectSlug: "p", extensionSlug: "asana", pluginToken: "t" }, "https://app.asana.com", async () => {
      called = true;
      return { ok: true, status: 200, text: async () => "{}" };
    });
    await expect(sender.send("asana-api", { method: "GET", url: "//evil.test/x" })).rejects.toThrow();
    expect(called).toBe(false);
  });
});
