/**
 * k9o-asana — credential seam for outbound Asana REST calls.
 *
 * No code in this file reads, stores, decrypts or forwards a vendor
 * credential. A request is handed to an injected `AuthenticatedSender`
 * which mirrors the platform oracle verb `authenticated_send(role, request)`:
 * the extension builds the canonical request (method, path-relative url,
 * non-secret headers, body); the platform attaches the credential inside its
 * own boundary, sends to the destination the install binds (never one the
 * extension names), and returns only the downstream response.
 *
 * That verb is not extension-callable yet, so the production default
 * (`refusingSender`) refuses every call with
 * ASANA_CREDENTIAL_BROKER_UNAVAILABLE. It performs no network I/O.
 *
 * Operations (ported from root B's asana.ts; all urls are path-relative and
 * carry the `/api/1.0` REST prefix; the install binds the Asana host):
 *   getWorkspaces    GET  /api/1.0/workspaces
 *   getTask          GET  /api/1.0/tasks/{gid}
 *   createTask       POST /api/1.0/tasks
 *   updateTask       PUT  /api/1.0/tasks/{gid}
 *   createSubtask    POST /api/1.0/tasks/{gid}/subtasks
 *   addComment       POST /api/1.0/tasks/{gid}/stories
 *   getProject       GET  /api/1.0/projects/{gid}
 *   getProjectTasks  GET  /api/1.0/projects/{gid}/tasks
 *   getSections      GET  /api/1.0/projects/{gid}/sections
 *   addTaskToSection POST /api/1.0/sections/{gid}/addTask
 * No operation takes a token; the platform attaches the credential.
 */

import { AsanaErrorCode, ExtensionError } from "./error.ts";

/** Credential role the install descriptor will bind for Asana API calls. */
export const ASANA_API_ROLE = "asana-api";

export type SenderRequest = {
  method: string;
  /**
   * Path-relative request target. The destination host is bound by the
   * install; a sender must ignore any host.
   */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** Production default: refuses until the platform verb exists. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new ExtensionError(
      AsanaErrorCode.CREDENTIAL_BROKER_UNAVAILABLE,
      "Asana calls require the platform's authenticated-send verb, which is not available yet. " +
        "No request was made.",
    );
  },
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AsanaRef = { gid: string; name: string };

export type AsanaTask = {
  gid: string;
  name: string;
  notes: string;
  completed: boolean;
  assignee: AsanaRef | null;
  due_on: string | null;
  projects: readonly AsanaRef[];
  workspace: AsanaRef;
};

export type AsanaProject = {
  gid: string;
  name: string;
  archived: boolean;
  members: readonly AsanaRef[];
  workspace: AsanaRef;
};

export type AsanaSection = {
  gid: string;
  name: string;
  project: AsanaRef;
};

export type AsanaStory = {
  gid: string;
  type: "comment" | "system";
  text: string;
  created_at: string;
  created_by: AsanaRef;
};

export type AsanaWorkspace = {
  gid: string;
  name: string;
};

export type CreateTaskParams = {
  name: string;
  workspace?: string;
  projects?: readonly string[];
  notes?: string;
  assignee?: string;
  /** YYYY-MM-DD */
  due_on?: string;
  followers?: readonly string[];
  /** Parent task gid (creates a subtask). */
  parent?: string;
};

export type UpdateTaskParams = Partial<{
  name: string;
  notes: string;
  completed: boolean;
  assignee: string | null;
  due_on: string | null;
}>;

export type CreateSubtaskParams = {
  name: string;
  notes?: string;
  assignee?: string;
  due_on?: string;
};

// ---------------------------------------------------------------------------
// Request helper
// ---------------------------------------------------------------------------

const API_PREFIX = "/api/1.0";
const MAX_ERROR_BODY = 500;
const JSON_HEADERS = { "Content-Type": "application/json", Accept: "application/json" };

type ResourceType = "task" | "project" | "section" | "workspace";

function truncate(text: string): string {
  return text.length > MAX_ERROR_BODY ? `${text.slice(0, MAX_ERROR_BODY)}...` : text;
}

function validation(message: string): ExtensionError {
  return new ExtensionError(AsanaErrorCode.VALIDATION_ERROR, message);
}

/** A gid is interpolated into a path; it must be a non-empty string. */
function requireGid(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw validation(`${label} must be a non-empty string.`);
  }
  return encodeURIComponent(value);
}

function requireName(value: unknown, label: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw validation(`${label} requires a non-empty name.`);
  }
}

function errorMessage(body: string, status: number): string {
  try {
    const json = JSON.parse(body) as { errors?: readonly { message?: unknown }[] };
    const first = json?.errors?.[0]?.message;
    if (typeof first === "string" && first !== "") return truncate(first);
  } catch {
    // fall through
  }
  return `HTTP ${status}`;
}

function mapError(status: number, body: string, resource: ResourceType): ExtensionError {
  const msg = errorMessage(body ?? "", status);
  if (status === 401) {
    return new ExtensionError(AsanaErrorCode.TOKEN_INVALID, `Asana auth failed (HTTP 401): ${msg}`, { status });
  }
  if (status === 403) {
    return new ExtensionError(AsanaErrorCode.FORBIDDEN, `Asana forbidden (HTTP 403): ${msg}`, { status });
  }
  if (status === 404) {
    return new ExtensionError(
      AsanaErrorCode.RESOURCE_NOT_FOUND,
      `Asana ${resource} not found (HTTP 404): ${msg}`,
      { status },
    );
  }
  if (status === 429) {
    return new ExtensionError(AsanaErrorCode.API_RATE_LIMITED, "Asana rate limit (HTTP 429)", { status });
  }
  if (status === 400 || status === 422) {
    return new ExtensionError(
      AsanaErrorCode.VALIDATION_ERROR,
      `Asana validation error (HTTP ${status}): ${msg}`,
      { status },
    );
  }
  return new ExtensionError(AsanaErrorCode.API_ERROR, `Asana API error (HTTP ${status}): ${msg}`, { status });
}

async function call(
  sender: AuthenticatedSender,
  method: "GET" | "POST" | "PUT",
  url: string,
  resource: ResourceType,
  payload?: unknown,
): Promise<SenderResponse> {
  const res = await sender.send(ASANA_API_ROLE, {
    method,
    url,
    headers: { ...JSON_HEADERS },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  if (res.status < 200 || res.status >= 300) throw mapError(res.status, res.body, resource);
  return res;
}

/** Parse a 2xx body and return its `data` member (Asana's envelope). */
function unwrap<T>(res: SenderResponse): T {
  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new ExtensionError(
      AsanaErrorCode.API_ERROR,
      `Asana API returned a non-JSON response (${res.status}).`,
      { status: res.status },
    );
  }
  if (typeof json !== "object" || json === null || !("data" in json)) {
    throw new ExtensionError(
      AsanaErrorCode.API_ERROR,
      `Asana API response had no data member (${res.status}).`,
      { status: res.status },
    );
  }
  return (json as { data: T }).data;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** getWorkspaces: GET /api/1.0/workspaces */
export async function getWorkspaces(
  sender: AuthenticatedSender = refusingSender,
): Promise<readonly AsanaWorkspace[]> {
  return unwrap<AsanaWorkspace[]>(await call(sender, "GET", `${API_PREFIX}/workspaces`, "workspace"));
}

/** getTask: GET /api/1.0/tasks/{gid} */
export async function getTask(
  taskGid: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<AsanaTask> {
  const gid = requireGid(taskGid, "taskGid");
  return unwrap<AsanaTask>(
    await call(
      sender,
      "GET",
      `${API_PREFIX}/tasks/${gid}?opt_fields=gid,name,notes,completed,assignee,due_on,projects,workspace`,
      "task",
    ),
  );
}

/** createTask: POST /api/1.0/tasks */
export async function createTask(
  params: CreateTaskParams,
  sender: AuthenticatedSender = refusingSender,
): Promise<AsanaTask> {
  requireName(params?.name, "createTask");
  return unwrap<AsanaTask>(
    await call(sender, "POST", `${API_PREFIX}/tasks`, "task", { data: params }),
  );
}

/** updateTask: PUT /api/1.0/tasks/{gid} */
export async function updateTask(
  taskGid: string,
  updates: UpdateTaskParams,
  sender: AuthenticatedSender = refusingSender,
): Promise<AsanaTask> {
  const gid = requireGid(taskGid, "taskGid");
  if (typeof updates !== "object" || updates === null || Object.keys(updates).length === 0) {
    throw validation("updateTask requires at least one field to update.");
  }
  return unwrap<AsanaTask>(
    await call(sender, "PUT", `${API_PREFIX}/tasks/${gid}`, "task", { data: updates }),
  );
}

/** createSubtask: POST /api/1.0/tasks/{gid}/subtasks */
export async function createSubtask(
  parentTaskGid: string,
  params: CreateSubtaskParams,
  sender: AuthenticatedSender = refusingSender,
): Promise<AsanaTask> {
  const gid = requireGid(parentTaskGid, "parentTaskGid");
  requireName(params?.name, "createSubtask");
  return unwrap<AsanaTask>(
    await call(sender, "POST", `${API_PREFIX}/tasks/${gid}/subtasks`, "task", { data: params }),
  );
}

/** addComment: POST /api/1.0/tasks/{gid}/stories */
export async function addComment(
  taskGid: string,
  text: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<AsanaStory> {
  const gid = requireGid(taskGid, "taskGid");
  if (typeof text !== "string" || text.trim() === "") {
    throw validation("addComment requires non-empty text.");
  }
  return unwrap<AsanaStory>(
    await call(sender, "POST", `${API_PREFIX}/tasks/${gid}/stories`, "task", { data: { text } }),
  );
}

/** getProject: GET /api/1.0/projects/{gid} */
export async function getProject(
  projectGid: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<AsanaProject> {
  const gid = requireGid(projectGid, "projectGid");
  return unwrap<AsanaProject>(
    await call(
      sender,
      "GET",
      `${API_PREFIX}/projects/${gid}?opt_fields=gid,name,archived,members,workspace`,
      "project",
    ),
  );
}

/** getProjectTasks: GET /api/1.0/projects/{gid}/tasks (limit 1..100, default 50) */
export async function getProjectTasks(
  projectGid: string,
  limit: number = 50,
  sender: AuthenticatedSender = refusingSender,
): Promise<readonly AsanaTask[]> {
  const gid = requireGid(projectGid, "projectGid");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw validation("getProjectTasks limit must be an integer between 1 and 100.");
  }
  return unwrap<AsanaTask[]>(
    await call(
      sender,
      "GET",
      `${API_PREFIX}/projects/${gid}/tasks?opt_fields=gid,name,completed,assignee,due_on&limit=${limit}`,
      "project",
    ),
  );
}

/** getSections: GET /api/1.0/projects/{gid}/sections */
export async function getSections(
  projectGid: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<readonly AsanaSection[]> {
  const gid = requireGid(projectGid, "projectGid");
  return unwrap<AsanaSection[]>(
    await call(
      sender,
      "GET",
      `${API_PREFIX}/projects/${gid}/sections?opt_fields=gid,name,project`,
      "section",
    ),
  );
}

/** addTaskToSection: POST /api/1.0/sections/{gid}/addTask (no response body used) */
export async function addTaskToSection(
  sectionGid: string,
  taskGid: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<void> {
  const section = requireGid(sectionGid, "sectionGid");
  requireGid(taskGid, "taskGid");
  await call(sender, "POST", `${API_PREFIX}/sections/${section}/addTask`, "section", {
    data: { task: taskGid },
  });
}
