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
