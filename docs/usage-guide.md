# Asana usage guide

For integrators and operators. Each task is a complete path from a clean project to a result. The terms and fields are defined in the [README](README.md) and the [API reference](api-reference.md).

## Contents

1. [Receive and check an event batch](#1-receive-and-check-an-event-batch)
2. [Check that a redelivery adds nothing](#2-check-that-a-redelivery-adds-nothing)
3. [Follow an event from Asana to your tables](#3-follow-an-event-from-asana-to-your-tables)
4. [Rotate the signing secret](#4-rotate-the-signing-secret)
5. [Stop receiving and remove the data](#5-stop-receiving-and-remove-the-data)

## Placeholders

| Placeholder | Meaning |
|---|---|
| `<webhook-url>` | The address your gateway serves for the declared ingress path `/asana` of this extension in your project. |
| `<webhook-signing-secret>` | The signing secret entered in the Console for the path. Read from the environment. |

## 1. Receive and check an event batch

**Goal.** Send one signed batch and see its rows in `asana_events` and `asana_tasks`.

**Before you start.**

- The extension is installed in the project.
- An operator entered the signing secret for the path `/asana` in the Console.
- You know `<webhook-url>`.
- Bun is available to run the snippet.

**Steps.**

1. Export the address and the secret, so that neither appears in a file:

   ```
   export WEBHOOK_URL=<webhook-url>
   export WEBHOOK_SIGNING_SECRET=<webhook-signing-secret>
   ```

2. Run the snippet. It signs the raw body with the hex HMAC-SHA256 of the secret, sends it in `x-hook-signature`, and prints the status and body.

   `snippets/illustrative/send-test-batch.sh`

   Illustrative: shows the shape of the call. Replace the placeholders for your project.

   ```sh
   # Illustrative: shows the shape of the call. Replace the placeholders for your project.
   # Posts one signed Asana event batch to the extension's ingress path and prints the status and body.
   # Reads the address and the signing secret from the environment. Run: bash send-test-batch.sh
   : "${WEBHOOK_URL:?Set WEBHOOK_URL.}"                       # <webhook-url>
   : "${WEBHOOK_SIGNING_SECRET:?Set WEBHOOK_SIGNING_SECRET.}" # <webhook-signing-secret>

   body='{"events":[{"resource":{"gid":"1200000000000001","resource_type":"task","resource_subtype":"default_task"},"action":"changed","change":{"field":"completed","action":"changed"},"user":{"gid":"1200000000000002"},"created_at":"2026-11-05T08:00:00.000Z"}]}'

   # The signature is the hex HMAC-SHA256 of the raw body, keyed with the signing secret.
   signature="$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$WEBHOOK_SIGNING_SECRET" | awk '{print $NF}')"

   curl -i -X POST "$WEBHOOK_URL" \
     -H "content-type: application/json" \
     -H "x-hook-signature: $signature" \
     --data-binary "$body"

   # Status 400: the function refused the body (invalid JSON, or not a JSON object).
   # Another status that is not 2xx: the gateway refused the delivery before the function ran, for example a signature that does not match.
   ```

**Check.** The function returns `{ "events": 1, "recorded": 1, "skipped": 0 }` for a first delivery. `asana_events` holds one row with `resource_gid` `1200000000000001`, `action` `changed`, `changed_field` `completed`. `asana_tasks` holds one row with `gid` `1200000000000001`, `last_action` `changed`, `last_changed_field` `completed`.

**When it goes wrong.**

- The status is not 2xx and not 400: the gateway refused the delivery before the function ran. Check that the secret in the environment is the one entered in the Console and that the body signed is the exact body sent.
- Status 400 with `asana webhook refused: invalid JSON body`: the body is empty or not JSON.
- `recorded` is 0 and `skipped` is 1: the event has no `resource.gid` or its `created_at` is not a date.

**Next.** Task 2.

## 2. Check that a redelivery adds nothing

**Goal.** Confirm that sending the same batch again adds no row.

**Before you start.** Task 1 is done.

**Steps.**

1. Run the snippet of task 1 again, unchanged.
2. Read the response.

**Check.** The response is `{ "events": 1, "recorded": 0, "skipped": 0 }`. `asana_events` still holds one row for the event, and `asana_tasks` still holds one row for the task. The function treats an event as already stored when `asana_events` has a row with the same `resource_gid`, creation instant, `action`, `changed_field` and `resource_type`. A row for the same resource and instant with a different action is a different event and is stored.

**When it goes wrong.**

- A second row appears: the event had no `created_at`, so each delivery used its time of receipt. Send `created_at` with every event.
- The comparison looks at up to 100 stored events with the same resource id and instant. A batch with more than 100 events for one resource at one instant is outside what the check covers.

**Next.** Task 3.

## 3. Follow an event from Asana to your tables

**Goal.** Know what arrives, where it is stored and what leaves.

**Before you start.** Tasks 1 and 2 are done, and an Asana webhook for your project delivers to `<webhook-url>`.

**What arrives.** Asana posts `{ "events": [ ... ] }`. The gateway verifies `x-hook-signature` and passes the verified body to `receive_webhook`.

**Where it is stored.**

1. Every event with a resource id and a readable `created_at` becomes a row in `asana_events`. The row holds the resource id, type, subtype, action, changed field, creation time and receipt time.
2. A `task` event updates the row of `asana_tasks` with the same `gid`; a `project` event updates the row of `asana_projects`. An event older than the stored `last_event_at` does not replace it, and its `asana_events` row is still written.
3. Events of other resource types (section, story, attachment, tag) stay in `asana_events`.

**What leaves.** Nothing. The receiver makes no outbound call, and the extension holds no Asana credential. The ten API functions of the [API reference](api-reference.md#6-api-functions) are the calls that send data to Asana.

**Check.** Change a task in Asana. After Asana delivers the batch, a new row appears in `asana_events` for the task and `asana_tasks.last_event_at` moves to the event's time.

**When it goes wrong.**

- No delivery arrives: check that Asana completed the subscription. The gateway handles the `X-Hook-Secret` handshake; the extension does not create the subscription.
- Deliveries arrive and are refused with 400: see the troubleshooting table in the README.

**Next.** Task 4.

## 4. Rotate the signing secret

**Goal.** Replace the signing secret for the path.

**Before you start.** An operator can edit the path's secret in the Console, and you can change the secret on the sender side.

**Steps.**

1. Enter the new secret for the path `/asana` in the Console.
2. Change the secret on the sender so that it signs with the new value.
3. Send the batch of task 1 with the new `WEBHOOK_SIGNING_SECRET`.

**Check.** The response is a success again. The extension stores no secret, so no row or setting of the extension changes.

**When it goes wrong.** A delivery signed with the old secret is refused by the gateway before the function runs. Deliveries sent between steps 1 and 2 fail the check.

**Next.** Task 5.

## 5. Stop receiving and remove the data

**Goal.** Stop the intake and delete what the extension stored.

**Before you start.** You are an operator of the project.

**Steps.**

1. Remove the Asana webhook on the Asana side, so that no delivery is sent.
2. Delete the rows you no longer want from `asana_events`, `asana_tasks` and `asana_projects` with the project's table tools. The extension's down migration drops `asana_projects`, `asana_tasks` and `asana_events`, in that order.

**Check.** No new rows appear in `asana_events` after step 1.

**When it goes wrong.** The extension has no retention job and no delete function. Rows stay until you delete them.
