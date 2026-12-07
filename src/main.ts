/**
 * k9o-asana: install and webhooks are not handled here.
 *
 * No extension holds a vendor credential at install, at rest or at use. The
 * OAuth consent step, code exchange, token refresh and token storage belong
 * to the platform; the platform's OAuth provider registry does not offer an
 * Asana provider yet. Until it does, install and webhook handling refuse
 * rather than store a client secret, token or webhook secret.
 *
 * What remains here is credential-free: the outbound seam and operations
 * (outbound.ts), the event normaliser and row extractors (webhook.ts), and
 * processEvent.
 */

import { AsanaErrorCode, ExtensionError } from "./error.ts";
import {
  normaliseWebhookEvents,
  extractTaskRow,
  extractProjectRow,
  type AsanaWebhookEvent,
  type NormaliseOutcome,
} from "./webhook.ts";

/** Why every credential-handling entry point refuses. */
export const RETIRED_MESSAGE =
  "Asana install and webhook handling are retired until the platform's OAuth provider support is available. An extension may not hold a client secret, OAuth token or webhook secret, so the OAuth consent step, code exchange, token refresh and webhook verification must run in the platform, which does not offer them for Asana yet (ruling 2026-10-10/11).";

// Re-exported for tests
export { normaliseWebhookEvents, extractTaskRow, extractProjectRow };
export type { AsanaWebhookEvent, NormaliseOutcome };

// Outbound seam and operations (refuse by default).
export {
  refusingSender,
  ASANA_API_ROLE,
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
} from "./outbound.ts";

function retired(): ExtensionError {
  return new ExtensionError(AsanaErrorCode.CREDENTIAL_BROKER_UNAVAILABLE, RETIRED_MESSAGE);
}

/** Retired: refuses. See RETIRED_MESSAGE. */
export async function installStart(..._args: unknown[]): Promise<never> {
  throw retired();
}

/** Retired: refuses. See RETIRED_MESSAGE. */
export async function installComplete(..._args: unknown[]): Promise<never> {
  throw retired();
}

/** Retired: nothing is held, so there is nothing to clear. */
export function uninstall(): void {}

/** Retired: refuses. At runtime the gateway performs the handshake and verifies signatures. */
export async function handleWebhook(..._args: unknown[]): Promise<never> {
  throw retired();
}

/** Retired: refuses. No webhook secret is stored by this package. */
export function recordWebhookSecret(..._args: unknown[]): never {
  throw retired();
}

/** Retired: refuses. Signature verification runs in the gateway. */
export async function verifyHookSignature(..._args: unknown[]): Promise<never> {
  throw retired();
}

/** Retired: refuses. Token refresh is a platform responsibility. */
export async function refreshTokens(..._args: unknown[]): Promise<never> {
  throw retired();
}

/**
 * processEvent — derive materialised entity rows from a normalised event.
 * Pure: no network, no credential.
 */
export function processEvent(event: AsanaWebhookEvent): {
  rawRow: AsanaWebhookEvent;
  taskRow: ReturnType<typeof extractTaskRow>;
  projectRow: ReturnType<typeof extractProjectRow>;
} {
  return {
    rawRow: event,
    taskRow: extractTaskRow(event),
    projectRow: extractProjectRow(event),
  };
}
