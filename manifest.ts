/**
 * k9o-asana — Asana connector, NOT INSTALLABLE in this version.
 *
 * Pattern B: OAuth-2 install + webhook receiver + bidirectional task/project
 * sync to project collections. WASM runtime. Schema-owning.
 *
 * RETIRED: an extension holds no vendor
 * credential. The in-extension OAuth authorize-URL builder, code exchange,
 * token refresh, token storage and webhook-secret storage are removed; install
 * and webhook handling refuse with ASANA_CREDENTIAL_BROKER_UNAVAILABLE. The
 * package had no outbound Asana operation that used the access token; the
 * ten REST operations ported from root B (below) all go through the
 * authenticated-send seam in src/outbound.ts and take no credential.
 *
 * Ported from root B (src/outbound.ts, role asana-api, urls carry the
 * /api/1.0 prefix): getWorkspaces, getTask, createTask, updateTask,
 * createSubtask, addComment, getProject, getProjectTasks, getSections,
 * addTaskToSection.
 *
 * CREDENTIAL: `requires` declares ONE role, `asana-api`, on the `asana` issuer with the `bearer` shape (the tenant's Asana personal
 * access token), host `app.asana.com`, path prefix `/api/1.0`. The platform places `Authorization: Bearer <token>` from its
 * issuer registry; the extension never holds, names or places the token. The ten operations are the sandbox functions
 * get_workspaces, get_task, create_task, update_task, create_subtask, add_comment, get_project, get_project_tasks, get_sections and
 * add_task_to_section (src/handlers.ts), sent through the route sender (src/route-sender.ts).
 *
 * OAUTH ROLE NOT DECLARED: the `asana` issuer also offers `oauth2_authorization_code` (end user, PKCE, client_secret_post), but these
 * functions run in the project's sandbox with no end-user principal on the call, and the webhook subscription (`POST
 * /api/1.0/webhooks`, which arms the X-Hook-Secret handshake) is sent with the personal access token.
 * One role, not two. The OAuth role is added if an end-user flow is specified for this package.
 *
 * Webhook verification (generic-hmac-sha256, X-Hook-Signature) is the gateway's concern; this package keeps only the pure event
 * normaliser in src/webhook.ts. webhook_ingress is unchanged: the gateway has an `asana-hook-sha256` scheme with the handshake, but
 * the framework validator's scheme list does not know it yet, so the declaration stays `generic-hmac-sha256`.
 *
 * LAUNCH SCOPE: ships WITHOUT `hooks`. The event batch is received by the sandbox
 * function `receive_webhook` (src/background.ts), named as runtime_api.function,
 * through the `webhook_ingress` entry below.
 *
 * CREDENTIAL AND INGRESS STATE: the bearer personal access token is the interim credential. Install-level OAuth
 * (`oauth2_authorization_code`, credential_source `install`) is added before launch. The gateway now has an `asana-hook-sha256`
 * verifier and handles the X-Hook-Secret handshake (30 s window, POST app.asana.com/api/1.0/webhooks, one live arm per path).
 * This package's `webhook_ingress` is still declared `generic-hmac-sha256` on `x-hook-signature`, because the pinned framework's
 * WEBHOOK_INGRESS_SCHEMES does not list `asana-hook-sha256`.
 *
 * Schema (k9o_<proj_id>_ext_asana): declared tables and migrations only; no
 * code in this version writes to them.
 *   - asana_events, asana_tasks, asana_projects
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const manifest: Manifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "asana",
  name: "Asana",
  version: "1.2.3",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Asana task and project management integration: task CRUD with custom fields + section + subtasks, project management — with event webhooks syncing task updates to project collections and Pathmaker Workflow triggers.",
  permissions: [
    {
      domain: "webhooks",
      action: "subscribe",
      qualifier: [
        "asana.task.added",
        "asana.task.changed",
        "asana.task.removed",
        "asana.task.deleted",
        "asana.task.completed",
        "asana.project.changed",
      ],
    },
    { domain: "tables", action: "write", qualifier: "_self" },
    { domain: "egress", action: "authenticated_send", qualifier: ["asana-api"] },
  ],
  requires: [
    {
      role: "asana-api",
      issuer: "asana",
      shape: "bearer",
      destination_hosts: ["app.asana.com"],
      // The REST API only: the binding is held to the versioned API path.
      destination_path_prefix: "/api/1.0",
    },
  ],
  surfaces: {
    console: null,
    runtime_api: { spec: "./openapi.yaml", function: "receive_webhook" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        {
          name: "receive_webhook",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Receives the gateway-verified Asana event batch and records it in asana_events, asana_tasks and asana_projects.",
        },
        {
          name: "get_workspaces",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Lists the workspaces the Asana credential can see (GET /workspaces).",
        },
        {
          name: "get_task",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Reads one task (GET /tasks/{gid}).",
        },
        {
          name: "create_task",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Creates a task (POST /tasks).",
        },
        {
          name: "update_task",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Updates fields of a task (PUT /tasks/{gid}).",
        },
        {
          name: "create_subtask",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Creates a subtask under a task (POST /tasks/{gid}/subtasks).",
        },
        {
          name: "add_comment",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Adds a comment to a task (POST /tasks/{gid}/stories).",
        },
        {
          name: "get_project",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Reads one project (GET /projects/{gid}).",
        },
        {
          name: "get_project_tasks",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Lists the tasks of a project, one page of 1 to 100 (GET /projects/{gid}/tasks).",
        },
        {
          name: "get_sections",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Lists the sections of a project (GET /projects/{gid}/sections).",
        },
        {
          name: "add_task_to_section",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Moves a task into a section (POST /sections/{gid}/addTask).",
        },
      ],
    },
  },
  // Asana signs each batch with HMAC-SHA256 in X-Hook-Signature. The gateway verifies it against the per-path secret the operator
  // sets; no secret is named here. The gateway's `asana-hook-sha256` verifier and handshake are not usable from this declaration until the
  // pinned framework's WEBHOOK_INGRESS_SCHEMES lists that scheme.
  webhook_ingress: [
    {
      path: "/asana",
      signature_scheme: "generic-hmac-sha256",
      signature_header: "x-hook-signature",
      enabled: true,
    },
  ],
  schema: {
    tables: ["asana_events", "asana_tasks", "asana_projects"],
    migrations: "./migrations/",
  },
  personal_data: [
    { table: "asana_tasks", no_personal_data: true },
    { table: "asana_projects", no_personal_data: true },
    // asana_events stores only resource gid/type/subtype, action, changed field name and times. The actor (user gid) and any new value are not stored; Asana events carry no email.
    { table: "asana_events", no_personal_data: true },
  ],
  attribution: {
    built_by: "Kilimanjaro",
    function_category: "content-search-storage",
  },
};
