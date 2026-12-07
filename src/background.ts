/**
 * The packaged sandbox function for asana: one invoke server serving the verified Asana webhook (`receive_webhook`) and the ten
 * REST operations in `handlers` (src/handlers.ts). `bun run build:function` bundles it to dist/function/background.js.
 *
 * The callback client is built per frame from the dispatch context; the registry client is built from an inert boot context and
 * does no I/O. Each REST call builds its own route sender from the frame's plugin token. The credential is bound to the
 * `asana-api` role by the platform, which places it on the request itself; this code never holds it.
 */
import { createExtensionClient, dispatchContextFromFrame, startInvokeServer } from "@k9o/extension-runtime";
import { ASANA_ORIGIN, handlers } from "./handlers.ts";
import { registerReceiver } from "./receive.ts";
import { createRouteSender } from "./route-sender.ts";

const EXTENSION_SLUG = "asana";

const registry = createExtensionClient({
  context: { pluginToken: "boot-inert", baseUrl: "http://127.0.0.1:0", projectId: "boot", projectSlug: "boot" },
});

registerReceiver(registry.webhookIngress, (ctx) => createExtensionClient({ context: ctx.client }).tables);

for (const name of Object.keys(handlers) as (keyof typeof handlers)[]) {
  registry.functions.handle(name, async (req) => {
    const ctx = dispatchContextFromFrame(req.context).client;
    const { baseUrl, projectSlug, pluginToken } = ctx;
    if (baseUrl === undefined || projectSlug === undefined || pluginToken === undefined) {
      throw new Error("dispatch context incomplete: the frame carries no baseUrl, projectSlug or pluginToken");
    }
    const sender = createRouteSender({ baseUrl, projectSlug, extensionSlug: ctx.extensionSlug ?? EXTENSION_SLUG, pluginToken }, ASANA_ORIGIN);
    return handlers[name](req.payload, { sender });
  });
}

startInvokeServer(registry.functions, { bff: registry.bff, hooks: registry.hooks, webhookIngress: registry.webhookIngress });
