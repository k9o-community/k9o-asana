# Asana

Asana receives Asana webhook event batches at a signed ingress path of your project, records them in tables of the project (every event, and the last event seen for each task and each project), and reads and writes tasks, comments, projects and sections through the Asana API.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

1. Install the extension and bind the `asana-api` role ([Install and configure](#4-install-and-configure)).
2. Call a function from server code.

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
import { createClient } from "@k9o/core";

const k9o = createClient({
  baseUrl: "<gateway-url>",
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const workspaces = await k9o.extensions.get("asana").functions.getWorkspaces({});
console.log(workspaces);
```

The same call with curl is [get-workspaces.sh](snippets/illustrative/get-workspaces.sh). The samples for every function are listed in the [API reference](api-reference.md#6-api-functions).

To receive events, enter the webhook signing secret for the path `/asana` in the Console and send a signed batch to `<webhook-url>`, as in [Receive and check an event batch](usage-guide.md#1-receive-and-check-an-event-batch) and `snippets/illustrative/send-test-batch.sh`. The batch produces rows in `asana_events` and `asana_tasks`.

## 2. What it does and does not do

It:

- Declares one webhook ingress path, `/asana`, with the signature scheme `generic-hmac-sha256` on the header `x-hook-signature`. The gateway verifies the signature before it passes a delivery to the extension.
- Runs one sandbox function, `receive_webhook` (runtime `bun`), which handles each verified delivery.
- Reads the body as JSON of the form `{ "events": [ ... ] }` and normalises each event to a resource id, resource type, resource subtype, action, changed field and creation time.
- Appends each new event to `asana_events`.
- Keeps the last event seen for each task in `asana_tasks` and for each project in `asana_projects`, and does not let an older event overwrite a newer one.
- Handles a redelivered batch without adding event rows (see The ingress path below).
- Serves ten functions that call the Asana API through the platform's authenticated-send route with the `asana-api` role. The extension never holds the Asana token.

It does not:

- Answer Asana's subscription handshake itself. The handshake and the signature check run in the gateway.
- Create the Asana webhook subscription. No function of the extension does.
- Install through OAuth, or hold an Asana token or a webhook secret. The manifest declares no settings.
- Serve the other paths listed in the OpenAPI file (`/install`, `/uninstall`, `/oauth/complete`, `/sync/status`, `/tasks`, `/tasks/{task_id}`, `/projects`); the package registers no handler for them.
- Publish the `asana.task.*` or `asana.project.changed` events named in its `webhooks` permission, and does not start Pathmaker Workflows. It writes rows and nothing else.
- Fill the `processed_at` column of `asana_events`. It stays empty.
- Write an audit event of its own, and does not declare a feature flag.
- Store events for sections, stories, attachments or tags in `asana_tasks` or `asana_projects`. Those events appear in `asana_events` only.
- Delete rows. It has no retention job.

### Functions

| Function | Input |
|---|---|
| `get_workspaces` | none |
| `get_task` | `taskGid` |
| `create_task` | `name`; optional `workspace`, `projects`, `notes`, `assignee`, `due_on`, `followers`, `parent` |
| `update_task` | `taskGid`, `updates` (`name`, `notes`, `completed`, `assignee`, `due_on`) |
| `create_subtask` | `parentTaskGid`, `params` (`name`; optional `notes`, `assignee`, `due_on`) |
| `add_comment` | `taskGid`, `text` |
| `get_project` | `projectGid` |
| `get_project_tasks` | `projectGid`; optional `limit` |
| `get_sections` | `projectGid` |
| `add_task_to_section` | `sectionGid`, `taskGid` |

### The ingress path

| | |
|---|---|
| Declared path | `/asana` |
| Method | `POST` |
| Signature scheme | `generic-hmac-sha256` |
| Signature header | `x-hook-signature` |
| Enabled | yes |
| Handler | `receive_webhook` |

The signature is the hex HMAC-SHA256 of the request body, keyed with the shared secret. The gateway checks it. A delivery that fails the check does not reach the function.

**The handshake.** Asana opens a subscription by posting an empty body with an `X-Hook-Secret` header and expects the same value back. The gateway handles this step; the extension holds no secret and has no code for it. A request with an empty body that reaches the function is refused with status 400 and the message `asana webhook refused: invalid JSON body`.

**A batch.** For a body `{ "events": [ ... ] }` the function handles each event in order:

1. An event with no `resource.gid`, or with a `created_at` that is not a readable date, is counted as skipped and not stored.
2. An event whose resource id, creation instant, action, changed field and resource type match a stored row in `asana_events` is ignored.
3. Otherwise the event is inserted into `asana_events`.
4. For a `task` event, `asana_tasks` is upserted on `gid`, unless the stored `last_event_at` is later than the event's instant.
5. For a `project` event, `asana_projects` is upserted on `gid` by the same rule.

The function returns `{ "events": <count in the batch>, "recorded": <inserted>, "skipped": <not storable> }`.

An event with no `created_at` takes the time of receipt as its creation instant. A redelivery of such an event has a different instant, so it is inserted again.

A body that is valid JSON and has no `events` array is accepted with `{ "events": 0, "recorded": 0, "skipped": 0 }`.

## 3. Requirements

- A project with the extension installed.
- Consent at install for the permissions in [Install and configure](#4-install-and-configure).
- A credential role named `asana-api` (shape `bearer`), bound to an Asana token, for the host `app.asana.com` and the path prefix `/api/1.0`.
- The webhook signing secret for the path `/asana`. The extension never sees it.
- An Asana webhook whose target is your project's address for the path, signing with the same secret.
- Versions: `@k9o/extension-runtime` and `@k9o/extension-manifest` `^1.7.0`; the extension version is `1.2.3`.

## 4. Install and configure

The manifest declares no settings, no schedules and no feature flags. Bind the `asana-api` role, and for event delivery set the signing secret of the ingress path in the Console, per path; the gateway keeps it. The extension's code has no field for it.

The install asks for these permissions:

| Domain | Action | Qualifier |
|---|---|---|
| `webhooks` | `subscribe` | `asana.task.added`, `asana.task.changed`, `asana.task.removed`, `asana.task.deleted`, `asana.task.completed`, `asana.project.changed` |
| `tables` | `write` | `_self` |
| `egress` | `authenticated_send` | `asana-api` |

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Status 400, `asana webhook refused: invalid JSON body` | The body is empty or is not JSON, for example a handshake request | Send a JSON body of the form `{ "events": [ ... ] }` |
| Status 400, `asana webhook refused: body must be a JSON object` | The body is JSON but is an array, `null`, a string or a number | Send an object |
| A delivery is refused before the function runs | The `x-hook-signature` header is missing or does not match the secret entered in the Console | Sign the raw body with the same secret and send the hex digest in `x-hook-signature` |
| The response says `recorded: 0` and `skipped` equals `events` | The events carry no `resource.gid`, or `created_at` is not a date | Send events with both fields |
| The response says `recorded: 0` and `skipped: 0` | Every event matched a stored row: the batch was delivered before | None; this is the redelivery path |
| Event rows exist and `asana_tasks` has no row for them | The resource type is not `task`, or a later event for the same task is stored | Look in `asana_events`; only `task` and `project` events reach the other tables |
| `asana_tasks` shows an older action than Asana's UI | An event with a later `created_at` was stored first; an earlier event never replaces it | Compare `last_event_at` with the event times in `asana_events` |
| The same event appears twice in `asana_events` | The event had no `created_at`, so each delivery used its receipt time | Asana sends `created_at` on each event; check the sender |
| `ASANA_TOKEN_INVALID` or `ASANA_FORBIDDEN` | Asana answered 401 or 403 | Check the token bound to `asana-api` and its access |
| `ASANA_RESOURCE_NOT_FOUND` | Asana answered 404 | Check the gid |
| `ASANA_API_RATE_LIMITED` | Asana answered 429 | Wait, then call again |
| `ASANA_VALIDATION_ERROR` | An input is invalid, or Asana answered 400 or 422 | Read the message |
| `ASANA_API_ERROR` | Another error status, or a body that is not the expected JSON | Read the status |
| `ASANA_CREDENTIAL_BROKER_UNAVAILABLE` | The platform's authenticated send did not complete | Check that `asana-api` is bound for `app.asana.com` |

## 6. What it stores and where it sends data

The extension creates three tables in the project's schema for the extension, from one migration (`20260516000001_init`).

| Table | Written by the code | Holds |
|---|---|---|
| `asana_events` | yes, append only | one row per stored event: resource id, type, subtype, action, changed field, creation time, receipt time |
| `asana_tasks` | yes, upsert on `gid` | the last event seen for each task |
| `asana_projects` | yes, upsert on `gid` | the last event seen for each project |

The receiver stores no user id and no field value from an event. The code stores no Asana token and no signing secret.

Rows stay until an operator deletes them. The extension has no retention period.

Where it sends data: `app.asana.com`, under `/api/1.0`, with the fields you pass to a function. The receiver makes no outbound call. The request builders carry no credential header; the platform places the bearer credential.

## 7. Limits

| Limit | Value |
|---|---|
| Duplicate check | looks at up to 100 stored events with the same resource id and creation instant |
| Stale check | reads 1 row of `asana_tasks` or `asana_projects` per event |
| Batch size | not enforced by the extension |
| Body size | not enforced by the extension |
| Retention | none |

The function `get_project_tasks` takes an integer `limit` from 1 to 100, 50 when omitted.

## 8. Placeholders

| Placeholder | Stands for | Where to find it |
|---|---|---|
| `<gateway-url>` | Base URL of your platform API | From the operator of your deployment |
| `<org-slug>` | Your organization's slug | Your organization settings |
| `<project-slug>` | The project the extension is installed in | Your project settings |
| `<webhook-url>` | The address your gateway serves for the ingress path `/asana` of this extension in your project | From your gateway |
| `<webhook-signing-secret>` | The signing secret of the path. Read it from the environment, never write it in a file | The value you entered in the Console |
| `K9O_API_KEY` | Environment variable holding the API key the samples send | Read it from the environment, never write it in a file |
| `<task-gid>`, `<project-gid>`, `<section-gid>`, `<workspace-gid>` | Asana ids of a task, project, section and workspace | Asana |
| `<task-name>`, `<comment-text>` | The text you send | You choose it |
| `WEBHOOK_SIGNING_SECRET` | Environment variable holding the signing secret of the path | The value you entered for the path |
| `WEBHOOK_URL` | Environment variable holding the `<webhook-url>` | From your gateway |

## 9. Where to go next

- [Usage guide](usage-guide.md): receive a batch, read the rows, check redelivery, rotate the signing secret, remove the data.
- [API reference](api-reference.md): the ingress path, the function, the tables, the error messages and the outbound builders.
