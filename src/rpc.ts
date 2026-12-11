import { randomUUID } from "node:crypto";

/** Public Pi event bus; no imports from either plugin's internals. */
export interface EventBus {
  on(name: string, listener: (data: unknown) => void): () => void;
  emit(name: string, data: unknown): void;
}

export const REQUEST = "subagents:rpc:v1:request";
export const READY = "subagents:rpc:v1:ready";
export const BUSY = "pi-goal:busy";
export const SOURCE = "pi-goal-subagents-bridge";

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export class ProtocolError extends Error {}

/** Subscribe before emitting: replies may be synchronous. Always remove listeners. */
export function request(
  bus: EventBus,
  method: "ping" | "status",
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ProtocolError("cancelled"));
      return;
    }
    const requestId = randomUUID();
    let settled = false;
    let off = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, data?: unknown) => {
      if (settled) return;
      settled = true;
      off();
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(data);
    };
    const abort = () => finish(new ProtocolError("cancelled"));
    off = bus.on(`subagents:rpc:v1:reply:${requestId}`, (raw) => {
      const reply = record(raw);
      if (reply?.requestId !== requestId) return;
      if (reply.version !== 1 || typeof reply.success !== "boolean") {
        finish(new ProtocolError("invalid RPC reply"));
      } else if (!reply.success) {
        // Do not echo provider errors: they can contain private task/path data.
        finish(new ProtocolError(`${method} RPC failed`));
      } else {
        finish(undefined, reply.data);
      }
    });
    signal.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => finish(new ProtocolError(`${method} RPC timed out`)), timeoutMs);
    timer.unref();
    try {
      bus.emit(REQUEST, { version: 1, requestId, method });
    } catch {
      finish(new ProtocolError(`${method} RPC delivery failed`));
    }
  });
}

const EVENT_KEYS = [
  "jobsChanged",
  "asyncStarted",
  "childStatus",
  "asyncComplete",
  "processTerminal",
];

export function discover(data: unknown, sessionId: string): string[] {
  const ping = record(data);
  const session = record(ping?.session);
  const capabilities = record(ping?.capabilities);
  const events = record(ping?.events);
  if (
    ping?.version !== 1 ||
    record(capabilities?.fleetStatus)?.version !== 1 ||
    session?.sessionId !== sessionId
  ) {
    throw new ProtocolError("incompatible or different-session subagents RPC");
  }
  const names = EVENT_KEYS.map((key) => events?.[key]);
  if (
    names.some(
      (name) => typeof name !== "string" || !name.startsWith("subagent:") || name.length > 128,
    )
  ) {
    throw new ProtocolError("missing lifecycle event capabilities");
  }
  return [...new Set(names as string[])];
}

export function activeCount(data: unknown): number {
  const fleet = record(record(data)?.fleet);
  const count = fleet?.totalActive;
  if (
    fleet?.version !== 1 ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0
  ) {
    throw new ProtocolError("invalid fleet count");
  }
  // Do not count bounded entries: totalActive includes omitted entries and workflows.
  return count;
}
