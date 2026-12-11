import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Bridge } from "./bridge.ts";

export default function goalSubagentsBridge(pi: ExtensionAPI): void {
  // Ambient extensions can be loaded in detached children; only the parent owns this bridge.
  if (process.env.PI_SUBAGENT_CHILD === "1" || Number(process.env.PI_SUBAGENT_DEPTH) > 0) return;
  let context: ExtensionContext | undefined;
  const bridge = new Bridge(pi.events, {
    warn: (message) => context?.ui.notify(message, "warning"),
  });

  pi.on("session_start", (_event, ctx) => {
    context = ctx;
    bridge.start(ctx.sessionManager.getSessionId());
  });
  pi.on("session_tree", (_event, ctx) => {
    context = ctx;
    return bridge.flush();
  });
  pi.on("tool_execution_end", (event) => {
    if (event.toolName.startsWith("subagent")) return bridge.flush();
  });
  // Unlike agent_settled, this runs before every goal scheduler's settled handler,
  // regardless of extension load order. It never asks Pi to continue.
  pi.on("agent_before_settle", () => bridge.barrier());
  pi.on("session_shutdown", () => {
    bridge.stop();
    context = undefined;
  });
  pi.registerCommand("goal-subagents-bridge", {
    description: "Refresh and inspect the goal/subagents bridge (no model call)",
    handler: async (_args, ctx) => {
      await bridge.flush();
      const state = bridge.snapshot();
      ctx.ui.notify(
        state.connected
          ? `Goal/subagents bridge: connected; ${state.active} active fleet entries. Goal-x owns continuation and pause policy.`
          : `Goal/subagents bridge: inactive (${state.error ?? "no session"}). No hold applied.`,
        state.connected ? "info" : "warning",
      );
    },
  });
}
