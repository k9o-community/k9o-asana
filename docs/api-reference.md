# Asana API reference

Everything the extension exposes: eleven functions, one ingress path and three tables. The manifest declares no settings, no schedules and no feature flags, so those headings are omitted.

## Contents

1. [Functions](#1-functions)
2. [Routes and webhooks](#2-routes-and-webhooks)
3. [Tables](#3-tables)
4. [Events the extension writes](#4-events-the-extension-writes)
5. [Errors](#5-errors)
6. [API functions](#6-api-functions)

## 1. Functions

The ten functions that call the Asana API are in [section 6](#6-api-functions).

### `receive_webhook`

Handles one verified Asana event batch and records it in `asana_events`, `asana_tasks` and `asana_projects`.

| | |
|---|---|
| Called by | the gateway, for a delivery on the ingress path `/asana` that passed signature verification. Not callable from a client |
| Needs | the `tables` permission `write` with qualifier `_self`; it acts in the project that owns the delivery |
| Idempotent | yes: an event is skipped when `asana_events` holds a row with the same resource id, creation instant, action, changed field and resource type |
| Limits | duplicate check reads up to 100 rows; no batch or body cap in the extension |
| Runtime | `bun`, tier `sandbox`, entry point `src/background.ts` |

**Input**: the delivery body, as text.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `events` | array of object | no | none | An object without `events`, or with a value that is not an array, is accepted and yields no events |
| `events[].resource.gid` | string | no | `""` | An event with an empty id is skipped |
| `events[].resource.resource_type` | string | no | `""` | `task` and `project` also update `asana_tasks` and `asana_projects` |
| `events[].resource.resource_subtype` | string | no | `""` | Stored as null when empty |
| `events[].action` | string | no | `""` | Stored as received, for example `added`, `changed`, `removed`, `deleted`, `undeleted` |
| `events[].change.field` | string | no | none | Stored in `changed_field` when present and not empty |
| `events[].created_at` | string | no | time of receipt | An event whose value is not a readable date is skipped |

**Output**

| Field | Type | Notes |
|---|---|---|
| `events` | integer | Number of events in the batch |
| `recorded` | integer | Events inserted into `asana_events` |
| `skipped` | integer | Events with no resource id or no readable `created_at` |

Events found already stored are counted in `events` and in neither `recorded` nor `skipped`.

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| none (message `asana webhook refused: invalid JSON body`) | 400 | The body is not JSON, including an empty body | Send JSON |
| none (message `asana webhook refused: body must be a JSON object`) | 400 | The body is JSON and is not an object | Send an object |

Both refusals write nothing. The code of the response is set by the gateway and is not set by the extension.

**Example**: `snippets/illustrative/send-test-batch.sh`

## 2. Routes and webhooks

### `POST /asana` (webhook ingress)

| | |
|---|---|
| Called by | Asana, through your webhook subscription |
| Needs | a valid `x-hook-signature`: the hex HMAC-SHA256 of the body, keyed with the signing secret that an operator entered in the Console for this path |
| Idempotent | yes, per event (see `receive_webhook`) |
| Limits | none set by the extension |

| Property | Value |
|---|---|
| `path` | `/asana` |
| `signature_scheme` | `generic-hmac-sha256` |
| `signature_header` | `x-hook-signature` |
| `enabled` | `true` |
| Handler | `receive_webhook` (declared as `surfaces.runtime_api.function`) |

The full URL is your gateway's address for this path in your project: `<webhook-url>`.

**Input**: see `receive_webhook`.

**Output**: see `receive_webhook`.

**Errors**: see `receive_webhook`. A delivery whose signature fails verification is refused by the gateway before the function runs.

**The `X-Hook-Secret` handshake.** The extension has no handler that returns the `X-Hook-Secret` value in a response header. An empty handshake body that reaches the function is refused with 400 and the message `asana webhook refused: invalid JSON body`.

**Routes in the OpenAPI file.** `openapi.yaml` declares `POST /install`, `POST /uninstall`, `POST /oauth/complete`, `POST /asana`, `GET /sync/status`, `POST /tasks`, `PUT /tasks/{task_id}` and `GET /projects`, each with a free-form object body. The package registers a handler for the ingress path `/asana` only. The ten API functions are called as functions, not through these paths.

## 3. Tables

All three tables are created by the migration `20260516000001_init` in the project's schema for the extension. The function writes them through the project's tables route.

### `asana_events`

One row per stored event. Append only.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | bigserial | no | sequence | Primary key |
| `resource_gid` | text | no | none | `resource.gid` |
| `resource_type` | text | no | none | `resource.resource_type` |
| `resource_subtype` | text | yes | none | `resource.resource_subtype`; null when empty |
| `action` | text | no | none | `action` |
| `changed_field` | text | yes | none | `change.field` |
| `created_at_asana` | timestamptz | no | none | `created_at` of the event as an ISO 8601 instant |
| `received_at` | timestamptz | no | `NOW()` | Time of receipt, set by the function |
| `processed_at` | timestamptz | yes | none | Never written |

Indexes: `idx_asana_events_resource` on `(resource_type, resource_gid)`; `idx_asana_events_unprocessed` on `(received_at)` where `processed_at IS NULL`.

Retention: none. Page size: the duplicate check reads up to 100 rows per event.

### `asana_tasks`

The last event seen for each task. Upserted on `gid`.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | bigserial | no | sequence | Primary key |
| `gid` | text | no | none | Task id, unique |
| `resource_subtype` | text | yes | none | Subtype of the last event; null when empty |
| `last_action` | text | no | none | `action` of the last event |
| `last_changed_field` | text | yes | none | `change.field` of the last event; null when absent |
| `last_event_at` | timestamptz | no | none | Instant of the last event |

The row is replaced when the event's instant is equal to or later than `last_event_at`. An event with an earlier instant leaves it unchanged.

### `asana_projects`

The last event seen for each project. Upserted on `gid`, by the same rule as `asana_tasks`.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | bigserial | no | sequence | Primary key |
| `gid` | text | no | none | Project id, unique |
| `last_action` | text | no | none | `action` of the last event |
| `last_changed_field` | text | yes | none | `change.field` of the last event |
| `last_event_at` | timestamptz | no | none | Instant of the last event |

The event's actor and any new field value are not read into any table.

## 4. Events the extension writes

The extension writes no audit event, and declares none in its manifest. The `webhooks` permission lists `asana.task.added`, `asana.task.changed`, `asana.task.removed`, `asana.task.deleted`, `asana.task.completed` and `asana.project.changed`; the function does not publish them.

## 5. Errors

`receive_webhook` sets no `ASANA_*` code; its two refusals are in section 1. The ten API functions (section 6) raise these codes:

| Code | Status of the Asana response | When | Retry can succeed |
|---|---|---|---|
| `ASANA_TOKEN_INVALID` | 401 | Asana rejects the credential | after the credential is fixed |
| `ASANA_FORBIDDEN` | 403 | Asana refuses the operation | no, without a permission change |
| `ASANA_RESOURCE_NOT_FOUND` | 404 | The task, project, section or workspace does not exist | no |
| `ASANA_API_RATE_LIMITED` | 429 | Asana rate limit | yes, later |
| `ASANA_VALIDATION_ERROR` | 400, 422, or a local check | Asana refuses the input, or a gid is empty, a name is empty, `updates` has no field, text is empty, or `limit` is outside 1 to 100 | after the input is fixed |
| `ASANA_API_ERROR` | any other non-2xx, or a 2xx body that is not JSON or has no `data` member | Unexpected response | depends on the status |
| `ASANA_CREDENTIAL_BROKER_UNAVAILABLE` | none (no Asana response) | The platform's authenticated send did not complete. The exported entry points `installStart`, `installComplete`, `handleWebhook`, `recordWebhookSecret`, `verifyHookSignature` and `refreshTokens` always raise it; no function or route calls them | after the binding of `asana-api` is fixed |

An Asana error message is the first `errors[].message` of the response body, cut to 500 characters followed by `...`, or `HTTP <status>` when the body has none.

## 6. API functions

Ten sandbox functions (runtime `bun`, entry point `src/background.ts`) call the Asana API. Each needs `egress.authenticated_send` for the role `asana-api` and sends its request through the platform's authenticated-send route with a path-relative URL under `https://app.asana.com`, the headers `Content-Type` and `Accept` set to `application/json`, and no credential. The platform places the bearer token. The inputs are in the [README](README.md#2-what-it-does-and-does-not-do). A payload that is not a JSON object is refused with `ASANA_VALIDATION_ERROR` (`get_workspaces` takes none). `add_task_to_section` returns `{ "added": true }`.

| Function | Method and URL | Local checks |
|---|---|---|
| `get_workspaces` | `GET /api/1.0/workspaces` | none |
| `get_task` | `GET /api/1.0/tasks/{gid}` with `opt_fields=gid,name,notes,completed,assignee,due_on,projects,workspace` | non-empty gid |
| `create_task` | `POST /api/1.0/tasks` | non-empty `name` |
| `update_task` | `PUT /api/1.0/tasks/{gid}` | non-empty gid, at least one field |
| `create_subtask` | `POST /api/1.0/tasks/{gid}/subtasks` | non-empty gid and `name` |
| `add_comment` | `POST /api/1.0/tasks/{gid}/stories` | non-empty gid and text |
| `get_project` | `GET /api/1.0/projects/{gid}` with `opt_fields=gid,name,archived,members,workspace` | non-empty gid |
| `get_project_tasks` | `GET /api/1.0/projects/{gid}/tasks` with `limit` | non-empty gid; integer `limit` 1 to 100, 50 when omitted |
| `get_sections` | `GET /api/1.0/projects/{gid}/sections` | non-empty gid |
| `add_task_to_section` | `POST /api/1.0/sections/{gid}/addTask` | non-empty gids |

Illustrative samples for each function:

| Function | SDK | curl |
|---|---|---|
| `get_workspaces` | [get-workspaces.ts](snippets/illustrative/get-workspaces.ts) | [get-workspaces.sh](snippets/illustrative/get-workspaces.sh) |
| `get_task` | [get-task.ts](snippets/illustrative/get-task.ts) | [get-task.sh](snippets/illustrative/get-task.sh) |
| `create_task` | [create-task.ts](snippets/illustrative/create-task.ts) | [create-task.sh](snippets/illustrative/create-task.sh) |
| `update_task` | [update-task.ts](snippets/illustrative/update-task.ts) | [update-task.sh](snippets/illustrative/update-task.sh) |
| `create_subtask` | [create-subtask.ts](snippets/illustrative/create-subtask.ts) | [create-subtask.sh](snippets/illustrative/create-subtask.sh) |
| `add_comment` | [add-comment.ts](snippets/illustrative/add-comment.ts) | [add-comment.sh](snippets/illustrative/add-comment.sh) |
| `get_project` | [get-project.ts](snippets/illustrative/get-project.ts) | [get-project.sh](snippets/illustrative/get-project.sh) |
| `get_project_tasks` | [get-project-tasks.ts](snippets/illustrative/get-project-tasks.ts) | [get-project-tasks.sh](snippets/illustrative/get-project-tasks.sh) |
| `get_sections` | [get-sections.ts](snippets/illustrative/get-sections.ts) | [get-sections.sh](snippets/illustrative/get-sections.sh) |
| `add_task_to_section` | [add-task-to-section.ts](snippets/illustrative/add-task-to-section.ts) | [add-task-to-section.sh](snippets/illustrative/add-task-to-section.sh) |
