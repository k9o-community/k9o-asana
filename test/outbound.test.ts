import { describe, expect, test } from "bun:test";
import {
  ASANA_API_ROLE,
  refusingSender,
  getWorkspaces,
  getTask,
  createTask,
  updateTask,
  createSubtask,
  addComment,
  getProject,
  getProjectTasks,
  getSections,
  addTaskToSection,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "../src/outbound.ts";
import { AsanaErrorCode, ExtensionError } from "../src/error.ts";

type Fake = AuthenticatedSender & { calls: { role: string; req: SenderRequest }[] };

function fake(res: Partial<SenderResponse> | ((req: SenderRequest) => SenderResponse) = {}): Fake {
  const calls: Fake["calls"] = [];
  return {
    calls,
    async send(role, req) {
      calls.push({ role, req });
      if (typeof res === "function") return res(req);
      return { status: 200, headers: {}, body: JSON.stringify({ data: { gid: "1" } }), ...res };
    },
  };
}

const withData = (data: unknown, status = 200) => fake({ status, body: JSON.stringify({ data }) });

function noSecretHeaders(req: SenderRequest) {
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    expect(/authori|token|api-?key|bearer/i.test(k)).toBe(false);
    expect(/bearer|token/i.test(v)).toBe(false);
  }
  expect(req.url.startsWith("/api/1.0/")).toBe(true);
  expect(req.url).not.toContain("://");
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExtensionError);
    return (e as ExtensionError).code;
  }
  throw new Error("expected rejection");
}

describe("operation shapes", () => {
  test("getWorkspaces", async () => {
    const s = withData([{ gid: "w1", name: "W" }]);
    const out = await getWorkspaces(s);
    expect(out).toEqual([{ gid: "w1", name: "W" }]);
    expect(s.calls).toHaveLength(1);
    const { role, req } = s.calls[0]!;
    expect(role).toBe(ASANA_API_ROLE);
    expect(req.method).toBe("GET");
    expect(req.url).toBe("/api/1.0/workspaces");
    expect(req.body).toBeUndefined();
    expect(req.headers).toEqual({ "Content-Type": "application/json", Accept: "application/json" });
    noSecretHeaders(req);
  });

  test("getTask encodes the gid and requests opt_fields", async () => {
    const s = withData({ gid: "a/b", name: "T" });
    const out = await getTask("a/b c", s);
    expect(out.name).toBe("T");
    const { req } = s.calls[0]!;
    expect(req.method).toBe("GET");
    expect(req.url).toBe(
      "/api/1.0/tasks/a%2Fb%20c?opt_fields=gid,name,notes,completed,assignee,due_on,projects,workspace",
    );
    noSecretHeaders(req);
  });

  test("createTask posts {data: params}", async () => {
    const s = withData({ gid: "t9", name: "N" });
    const params = { name: "N", workspace: "w", projects: ["p1"], due_on: "2026-10-12" };
    const out = await createTask(params, s);
    expect(out.gid).toBe("t9");
    const { req } = s.calls[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/api/1.0/tasks");
    expect(JSON.parse(req.body!)).toEqual({ data: params });
    noSecretHeaders(req);
  });

  test("updateTask puts {data: updates}", async () => {
    const s = withData({ gid: "t1" });
    await updateTask("t 1", { completed: true, assignee: null }, s);
    const { req } = s.calls[0]!;
    expect(req.method).toBe("PUT");
    expect(req.url).toBe("/api/1.0/tasks/t%201");
    expect(JSON.parse(req.body!)).toEqual({ data: { completed: true, assignee: null } });
    noSecretHeaders(req);
  });

  test("createSubtask posts to the parent's subtasks", async () => {
    const s = withData({ gid: "st" });
    await createSubtask("p/1", { name: "Sub", notes: "n" }, s);
    const { req } = s.calls[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/api/1.0/tasks/p%2F1/subtasks");
    expect(JSON.parse(req.body!)).toEqual({ data: { name: "Sub", notes: "n" } });
    noSecretHeaders(req);
  });

  test("addComment posts {data:{text}} to stories", async () => {
    const s = withData({ gid: "s1", type: "comment", text: "hi" });
    const out = await addComment("t1", "hi", s);
    expect(out.text).toBe("hi");
    const { req } = s.calls[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/api/1.0/tasks/t1/stories");
    expect(JSON.parse(req.body!)).toEqual({ data: { text: "hi" } });
    noSecretHeaders(req);
  });

  test("getProject", async () => {
    const s = withData({ gid: "pr", name: "P" });
    const out = await getProject("pr 1", s);
    expect(out.name).toBe("P");
    const { req } = s.calls[0]!;
    expect(req.method).toBe("GET");
    expect(req.url).toBe("/api/1.0/projects/pr%201?opt_fields=gid,name,archived,members,workspace");
    noSecretHeaders(req);
  });

  test("getProjectTasks defaults limit to 50 and honours an explicit limit", async () => {
    const s = withData([{ gid: "t" }]);
    await getProjectTasks("pr", undefined, s);
    expect(s.calls[0]!.req.method).toBe("GET");
    expect(s.calls[0]!.req.url).toBe(
      "/api/1.0/projects/pr/tasks?opt_fields=gid,name,completed,assignee,due_on&limit=50",
    );
    const s2 = withData([]);
    await getProjectTasks("a/b", 100, s2);
    expect(s2.calls[0]!.req.url).toBe(
      "/api/1.0/projects/a%2Fb/tasks?opt_fields=gid,name,completed,assignee,due_on&limit=100",
    );
    noSecretHeaders(s2.calls[0]!.req);
  });

  test("getSections", async () => {
    const sec = { gid: "s", name: "S", project: { gid: "pr", name: "P" } };
    const s = withData([sec]);
    const out = await getSections("pr", s);
    expect(out).toEqual([sec]);
    const { req } = s.calls[0]!;
    expect(req.method).toBe("GET");
    expect(req.url).toBe("/api/1.0/projects/pr/sections?opt_fields=gid,name,project");
    noSecretHeaders(req);
  });

  test("addTaskToSection posts {data:{task}} and accepts 200 and 204", async () => {
    const s = fake({ status: 204, body: "" });
    const out = await addTaskToSection("sec/1", "t 1", s);
    expect(out).toBeUndefined();
    const { req } = s.calls[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/api/1.0/sections/sec%2F1/addTask");
    expect(JSON.parse(req.body!)).toEqual({ data: { task: "t 1" } });
    noSecretHeaders(req);
    await addTaskToSection("s", "t", fake({ status: 200, body: '{"data":{}}' }));
  });
});

describe("status mapping", () => {
  const cases: [number, string][] = [
    [401, AsanaErrorCode.TOKEN_INVALID],
    [403, AsanaErrorCode.FORBIDDEN],
    [404, AsanaErrorCode.RESOURCE_NOT_FOUND],
    [429, AsanaErrorCode.API_RATE_LIMITED],
    [400, AsanaErrorCode.VALIDATION_ERROR],
    [422, AsanaErrorCode.VALIDATION_ERROR],
    [500, AsanaErrorCode.API_ERROR],
    [503, AsanaErrorCode.API_ERROR],
  ];
  for (const [status, want] of cases) {
    test(`HTTP ${status} -> ${want}`, async () => {
      const s = fake({ status, body: JSON.stringify({ errors: [{ message: "boom" }] }) });
      expect(await code(getTask("t", s))).toBe(want);
      expect(await code(addTaskToSection("s", "t", fake({ status, body: "" })))).toBe(want);
    });
  }

  test("404 message names the resource type", async () => {
    const e = await getProject("p", fake({ status: 404, body: '{"errors":[{"message":"nope"}]}' })).catch((x) => x);
    expect(e.message).toContain("project not found");
    expect(e.message).toContain("nope");
    const e2 = await getSections("p", fake({ status: 404, body: "" })).catch((x) => x);
    expect(e2.message).toContain("section not found");
    const e3 = await getWorkspaces(fake({ status: 404, body: "" })).catch((x) => x);
    expect(e3.message).toContain("workspace not found");
    const e4 = await getTask("t", fake({ status: 404, body: "" })).catch((x) => x);
    expect(e4.message).toContain("task not found");
    expect(e4.message).toContain("HTTP 404");
  });

  test("error carries status in details; long error bodies are truncated", async () => {
    const long = "x".repeat(2000);
    const e = await getTask("t", fake({ status: 500, body: JSON.stringify({ errors: [{ message: long }] }) })).catch((x) => x);
    expect(e.details).toEqual({ status: 500 });
    expect(e.message.length).toBeLessThan(700);
  });

  test("non-JSON 2xx and a 2xx without data are API_ERROR", async () => {
    expect(await code(getTask("t", fake({ status: 200, body: "<html>" })))).toBe(AsanaErrorCode.API_ERROR);
    expect(await code(getWorkspaces(fake({ status: 200, body: "{}" })))).toBe(AsanaErrorCode.API_ERROR);
    expect(await code(getWorkspaces(fake({ status: 200, body: "null" })))).toBe(AsanaErrorCode.API_ERROR);
  });
});

describe("2xx range", () => {
  test("only 200-299 succeed", async () => {
    for (const status of [199, 300, 304, 399]) {
      const s = fake({ status, body: '{"data":{"gid":"1"}}' });
      expect(await code(getTask("t", s))).toBe(AsanaErrorCode.API_ERROR);
    }
    for (const status of [200, 201, 299]) {
      expect((await getTask("t", fake({ status, body: '{"data":{"gid":"1"}}' }))).gid).toBe("1");
    }
  });

  test("non-JSON message says so", async () => {
    const e = await getTask("t", fake({ status: 200, body: "<html>" })).catch((x) => x);
    expect(e.message).toContain("non-JSON");
  });
});

describe("validation (no request is sent)", () => {
  test("gids must be non-empty strings", async () => {
    const s = fake();
    for (const bad of ["", "   ", undefined as unknown as string, 5 as unknown as string]) {
      expect(await code(getTask(bad, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(updateTask(bad, { name: "x" }, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(createSubtask(bad, { name: "x" }, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(addComment(bad, "x", s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(getProject(bad, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(getProjectTasks(bad, 10, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(getSections(bad, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(addTaskToSection(bad, "t", s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
      expect(await code(addTaskToSection("s", bad, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    }
    expect(s.calls).toHaveLength(0);
  });

  test("names, comment text, updates and limit", async () => {
    const s = fake();
    expect(await code(createTask({ name: "" }, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    expect(await code(createTask({ name: "  " }, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    expect(await code(createSubtask("p", { name: "" }, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    expect(await code(addComment("t", "", s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    expect(await code(updateTask("t", {}, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    for (const bad of [0, 101, 1.5, Number.NaN]) {
      expect(await code(getProjectTasks("p", bad, s))).toBe(AsanaErrorCode.VALIDATION_ERROR);
    }
    expect(s.calls).toHaveLength(0);
  });
});

describe("default refusingSender", () => {
  test("every operation rejects with the typed broker-unavailable error, no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (() => {
      fetched++;
      return Promise.reject(new Error("no network"));
    }) as unknown as typeof fetch;
    try {
      const want = AsanaErrorCode.CREDENTIAL_BROKER_UNAVAILABLE;
      expect(want).toBe("ASANA_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(await code(getWorkspaces())).toBe(want);
      expect(await code(getTask("t"))).toBe(want);
      expect(await code(createTask({ name: "n" }))).toBe(want);
      expect(await code(updateTask("t", { name: "n" }))).toBe(want);
      expect(await code(createSubtask("t", { name: "n" }))).toBe(want);
      expect(await code(addComment("t", "x"))).toBe(want);
      expect(await code(getProject("p"))).toBe(want);
      expect(await code(getProjectTasks("p"))).toBe(want);
      expect(await code(getSections("p"))).toBe(want);
      expect(await code(addTaskToSection("s", "t"))).toBe(want);
      expect(await code(refusingSender.send("r", { method: "GET", url: "/x" }))).toBe(want);
      expect(fetched).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
