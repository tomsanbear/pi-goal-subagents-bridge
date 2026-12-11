import { activeCount, BUSY, discover, type EventBus, READY, request, SOURCE } from "./rpc.ts";

export interface BridgeOptions {
  timeoutMs?: number;
  debounceMs?: number;
  warn?: (message: string) => void;
}

/** Session-scoped observer. Owns no jobs, goal records, messages, or model turns. */
export class Bridge {
  private readonly bus: EventBus;
  private readonly timeoutMs: number;
  private readonly debounceMs: number;
  private readonly warn: (message: string) => void;
  private controller = new AbortController();
  private generation = 0;
  private sessionId: string | undefined;
  private connected = false;
  private count = 0;
  private dirty = false;
  private warned = false;
  private lastError: string | undefined;
  private offReady: (() => void) | undefined;
  private offEvents: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flight: Promise<void> | undefined;

  constructor(bus: EventBus, options: BridgeOptions = {}) {
    this.bus = bus;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.debounceMs = options.debounceMs ?? 100;
    this.warn = options.warn ?? (() => {});
  }

  start(sessionId: string): void {
    this.stop();
    this.controller = new AbortController();
    this.sessionId = sessionId;
    this.warned = false;
    this.lastError = undefined;
    this.offReady = this.bus.on(READY, () => {
      this.connected = false;
      this.changed();
    });
    // Defer until every extension's session_start has had a chance to run.
    this.changed();
  }

  stop(): void {
    this.generation++;
    this.sessionId = undefined;
    this.controller.abort();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dirty = false;
    this.flight = undefined;
    this.connected = false;
    this.offReady?.();
    this.offReady = undefined;
    this.clearEvents();
    this.publish(0);
  }

  private clearEvents(): void {
    for (const off of this.offEvents) off();
    this.offEvents = [];
  }

  private publish(count: number, replay = false): void {
    if (count === this.count && !replay) return;
    this.count = count;
    this.bus.emit(BUSY, { source: SOURCE, count });
  }

  private changed(): void {
    if (!this.sessionId) return;
    this.dirty = true;
    if (this.timer || this.flight) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref();
  }

  /** Explicit lifecycle barrier: finish reconciliation before goal-x settles. */
  async barrier(): Promise<void> {
    if (!this.sessionId) return;
    if (this.connected || this.timer || this.flight) await this.flush();
    // Goal-x may have lazily loaded since the last event; replay the current hold.
    if (this.sessionId) this.publish(this.count, true);
  }

  /** Also used after subagent tool execution and by the diagnostic command. */
  async flush(): Promise<void> {
    if (!this.sessionId) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dirty = true;
    if (this.flight) return this.flight;
    const generation = this.generation;
    const sessionId = this.sessionId;
    const signal = this.controller.signal;
    const live = () => generation === this.generation && !signal.aborted;
    this.flight = (async () => {
      try {
        while (live() && this.dirty) {
          this.dirty = false;
          if (!this.connected) {
            const ping = await request(this.bus, "ping", signal, this.timeoutMs);
            if (!live()) return;
            const events = discover(ping, sessionId);
            this.clearEvents();
            for (const event of events)
              this.offEvents.push(this.bus.on(event, () => this.changed()));
            this.connected = true;
          }
          const data = await request(this.bus, "status", signal, this.timeoutMs);
          if (!live()) return;
          const count = activeCount(data);
          // A start/finish during the read invalidates it. Never release on stale zero.
          if (this.dirty) continue;
          this.publish(count);
          this.lastError = undefined;
          this.warned = false;
        }
      } catch (error) {
        if (!live()) return;
        const wasHolding = this.count > 0;
        this.lastError = error instanceof Error ? error.message : "RPC unavailable";
        this.connected = false;
        this.dirty = false;
        // Fail open: unavailable plugins must not strand the user's goal.
        this.publish(0);
        if (wasHolding && !this.warned) {
          this.warned = true;
          this.warn(
            "Goal/subagents bridge lost status; its hold was released. Use /goal-subagents-bridge to inspect.",
          );
        }
      } finally {
        if (live()) this.flight = undefined;
      }
    })();
    return this.flight;
  }

  snapshot(): { connected: boolean; active: number; refreshing: boolean; error?: string } {
    return {
      connected: this.connected,
      active: this.count,
      refreshing: !!this.flight || !!this.timer,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }
}
