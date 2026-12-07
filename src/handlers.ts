/**
 * The sandbox functions for asana: the ten REST operations of src/outbound.ts, each taking its payload and the route sender built
 * for the call (src/background.ts). The credential is placed by the platform from the `asana` issuer (the bearer
 * placement comes from the role's binding); no handler receives, reads or forwards it.
 */
import {
  addComment,
  addTaskToSection,
  createSubtask,
  createTask,
  getProject,
  getProjectTasks,
  getSections,
  getTask,
  getWorkspaces,
  updateTask,
  type AuthenticatedSender,
  type CreateSubtaskParams,
  type CreateTaskParams,
  type UpdateTaskParams,
} from "./outbound.ts";
import { AsanaErrorCode, ExtensionError } from "./error.ts";

export type HandlerContext = { sender: AuthenticatedSender };

function object(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ExtensionError(AsanaErrorCode.VALIDATION_ERROR, "The payload must be a JSON object.");
  }
  return payload as Record<string, unknown>;
}

export const handlers = {
  get_workspaces: (_payload: unknown, ctx: HandlerContext) => getWorkspaces(ctx.sender),
  get_task: (payload: unknown, ctx: HandlerContext) => getTask(object(payload)["taskGid"] as string, ctx.sender),
  create_task: (payload: unknown, ctx: HandlerContext) => createTask(object(payload) as unknown as CreateTaskParams, ctx.sender),
  update_task: (payload: unknown, ctx: HandlerContext) => {
    const p = object(payload);
    return updateTask(p["taskGid"] as string, p["updates"] as UpdateTaskParams, ctx.sender);
  },
  create_subtask: (payload: unknown, ctx: HandlerContext) => {
    const p = object(payload);
    return createSubtask(p["parentTaskGid"] as string, p["params"] as CreateSubtaskParams, ctx.sender);
  },
  add_comment: (payload: unknown, ctx: HandlerContext) => {
    const p = object(payload);
    return addComment(p["taskGid"] as string, p["text"] as string, ctx.sender);
  },
  get_project: (payload: unknown, ctx: HandlerContext) => getProject(object(payload)["projectGid"] as string, ctx.sender),
  get_project_tasks: (payload: unknown, ctx: HandlerContext) => {
    const p = object(payload);
    return getProjectTasks(p["projectGid"] as string, p["limit"] === undefined ? undefined : (p["limit"] as number), ctx.sender);
  },
  get_sections: (payload: unknown, ctx: HandlerContext) => getSections(object(payload)["projectGid"] as string, ctx.sender),
  add_task_to_section: async (payload: unknown, ctx: HandlerContext) => {
    const p = object(payload);
    await addTaskToSection(p["sectionGid"] as string, p["taskGid"] as string, ctx.sender);
    return { added: true };
  },
} as const;

export type HandlerName = keyof typeof handlers;

/** The API's fixed origin. The binding is held to this host (manifest `destination_hosts`) and to `/api/1.0`. */
export const ASANA_ORIGIN = "https://app.asana.com";
