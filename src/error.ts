/**
 * ExtensionError — typed error envelope per broadcast-011 Rule 2 cement.
 *
 * Extension-emitted errors carry a typed `ASANA_*` code. Gateway-substrate
 * errors use the `K9O_*` prefix (this extension does not emit those).
 */

export class ExtensionError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = "ExtensionError";
  }
}

/**
 * ASANA_* codes emitted by this package: the credential-seam refusal and the
 * outbound operations (src/outbound.ts). Values other than
 * CREDENTIAL_BROKER_UNAVAILABLE keep the strings root B used.
 */
export const AsanaErrorCode = {
  /** HTTP 401 from Asana (credential rejected by the platform-held binding). */
  TOKEN_INVALID: "ASANA_TOKEN_INVALID",
  /** HTTP 403. */
  FORBIDDEN: "ASANA_FORBIDDEN",
  /** HTTP 404. */
  RESOURCE_NOT_FOUND: "ASANA_RESOURCE_NOT_FOUND",
  /** HTTP 429. */
  API_RATE_LIMITED: "ASANA_API_RATE_LIMITED",
  /** Local input validation failure, or HTTP 400/422. */
  VALIDATION_ERROR: "ASANA_VALIDATION_ERROR",
  /** Any other non-2xx, or a 2xx body that is not the expected JSON. */
  API_ERROR: "ASANA_API_ERROR",
  CREDENTIAL_BROKER_UNAVAILABLE: "ASANA_CREDENTIAL_BROKER_UNAVAILABLE",
} as const;
