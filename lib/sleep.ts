import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const SLEEP = "persistent_sleep";
const MAX_SLEEP_MS = 12 * 60 * 60 * 1000;

// Adapted from the Codex monitoring instructions. See third-party/codex/NOTICE.
export const sleepInstructions = `## Waiting for external events

Use \`${SLEEP}\` between checks only when waiting for an external event and no useful work remains in the meantime. Prefer a completion notification when one is available.

Briefly tell the user what you are waiting for and what you will do next. When the wait ends, check whether new input arrived.`;

export function registerSleep(pi: ExtensionAPI, active: (ctx: ExtensionContext) => boolean) {
  pi.registerTool({
    name: SLEEP,
    label: "Persistent sleep",
    description: "Wait for an external event. Wakes early on queued input. Returns elapsed milliseconds.",
    parameters: Type.Object(
      { duration_ms: Type.Integer({ minimum: 1, maximum: MAX_SLEEP_MS }) },
      { additionalProperties: false },
    ),
    defaultActive: false,
    exposure: "model-only",
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
    async execute(_id, { duration_ms }, signal, _update, ctx) {
      if (!active(ctx)) throw new Error("Persistent sleep is inactive in this session");
      if (!Number.isInteger(duration_ms) || duration_ms < 1 || duration_ms > MAX_SLEEP_MS)
        throw new Error(`duration_ms must be between 1 and ${MAX_SLEEP_MS}`);
      const start = performance.now();
      // Pi exposes a queue check, not a subscription. AbortSignal cancels the timer directly.
      let interrupted = false;
      while (true) {
        signal?.throwIfAborted();
        const remaining = duration_ms - (performance.now() - start);
        if (remaining <= 0) break;
        if (!active(ctx) || ctx.hasPendingMessages()) {
          interrupted = true;
          break;
        }
        await delay(Math.min(Math.ceil(remaining), 500), undefined, { signal });
      }
      const result = { elapsed_ms: Math.round(performance.now() - start), interrupted };
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
}
