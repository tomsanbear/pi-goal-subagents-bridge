import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Bridge } from "../src/bridge.ts";
import { BUSY, type EventBus, READY, REQUEST, SOURCE } from "../src/rpc.ts";

class Bus implements EventBus {
  listeners = new Map<string, Set<(data: unknown) => void>>();
  emitted: { name: string; data: unknown }[] = [];
  on(name: string, listener: (data: unknown) => void): () => void {
    const set = this.listeners.get(name) ?? new Set();
    set.add(listener);
    this.listeners.set(name, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(name);
    };
  }
  emit(name: string, data: unknown): void {
    this.emitted.push({ name, data });
    for (const listener of [...(this.listeners.get(name) ?? [])]) listener(data);
  }
}
const events = {
  jobsChanged: "subagent:jobs-changed",
  asyncStarted: "subagent:async-started",
  childStatus: "subagent:child-status",
  asyncComplete: "subagent:async-complete",
  processTerminal: "subagent:process-terminal",
};
type Request = { version: number; requestId: string; method: string };
function setup() {
  const bus = new Bus();
  const state = { count: 0, sessionId: "parent", enabled: true, malformed: false };
  let intercept: ((req: Request) => boolean) | undefined;
  const reply = (req: Request, data: unknown) =>
    bus.emit(`subagents:rpc:v1:reply:${req.requestId}`, {
      version: 1,
      requestId: req.requestId,
      success: true,
      data,
    });
  bus.on(REQUEST, (raw) => {
    const req = raw as Request;
    if (!state.enabled || intercept?.(req)) return;
    reply(
      req,
      req.method === "ping"
        ? {
            version: 1,
            session: { sessionId: state.sessionId },
            capabilities: { fleetStatus: { version: 1 } },
            events,
          }
        : {
            fleet: {
              version: 1,
              entries: [],
              omitted: state.count,
              totalActive: state.malformed ? -1 : state.count,
            },
          },
    );
  });
  const warnings: string[] = [];
  const bridge = new Bridge(bus, {
    timeoutMs: 15,
    debounceMs: 5,
    warn: (message) => warnings.push(message),
  });
  const counts = () =>
    bus.emitted.filter((e) => e.name === BUSY).map((e) => (e.data as { count: number }).count);
  const requests = () =>
    bus.emitted.filter((e) => e.name === REQUEST).map((e) => (e.data as Request).method);
  return {
    bus,
    state,
    bridge,
    counts,
    requests,
    warnings,
    reply,
    intercept: (fn?: typeof intercept) => {
      intercept = fn;
    },
  };
}

test("active work holds across idle barriers; overlapping jobs release only at zero", async () => {
  const h = setup();
  h.state.count = 3;
  h.bridge.start("parent");
  await h.bridge.flush();
  assert.deepEqual(h.counts(), [3]);
  for (let i = 0; i < 6; i++) await h.bridge.barrier();
  assert.ok(h.counts().every((n) => n === 3));
  h.state.count = 2;
  h.bus.emit(events.asyncComplete, {});
  await h.bridge.flush();
  assert.equal(h.counts().at(-1), 2);
  h.state.count = 0;
  h.bus.emit(events.asyncComplete, {});
  await h.bridge.flush();
  assert.equal(h.counts().at(-1), 0);
  const releases = h.counts().filter((n) => n === 0).length;
  h.bus.emit(events.jobsChanged, {});
  await h.bridge.flush();
  assert.equal(h.counts().filter((n) => n === 0).length, releases);
  assert.ok(
    h.bus.emitted
      .filter((e) => e.name === BUSY)
      .every((e) => (e.data as { source: string }).source === SOURCE),
  );
  h.bridge.stop();
});

test("uses authoritative totalActive, not a bounded/empty entries array", async () => {
  const h = setup();
  h.state.count = 100;
  h.bridge.start("parent");
  await h.bridge.flush();
  assert.equal(h.bridge.snapshot().active, 100);
  h.bridge.stop();
});

test("bursts coalesce; no periodic status polling after reconciliation", async () => {
  const h = setup();
  h.bridge.start("parent");
  await h.bridge.flush();
  const before = h.requests().length;
  h.state.count = 1;
  for (let i = 0; i < 50; i++) h.bus.emit(events.jobsChanged, {});
  await delay(25);
  assert.equal(h.requests().length, before + 1);
  await delay(25);
  assert.equal(h.requests().length, before + 1);
  h.bridge.stop();
});

test("change during status read discards stale zero and reconciles again", async () => {
  const h = setup();
  h.state.count = 1;
  h.bridge.start("parent");
  await h.bridge.flush();
  let pending: Request | undefined;
  h.intercept((req) => {
    if (req.method === "status") {
      pending = req;
      return true;
    }
    return false;
  });
  const flush = h.bridge.flush();
  await Promise.resolve();
  assert.ok(pending);
  h.bus.emit(events.asyncStarted, {});
  h.intercept();
  h.state.count = 2;
  h.reply(pending, { fleet: { version: 1, totalActive: 0 } });
  await flush;
  assert.deepEqual(h.counts(), [1, 2]);
  h.bridge.stop();
});

test("late responses cannot affect a replacement session", async () => {
  const h = setup();
  h.state.count = 1;
  h.bridge.start("parent");
  await h.bridge.flush();
  let pending: Request | undefined;
  h.intercept((req) => {
    if (req.method === "status") {
      pending = req;
      return true;
    }
    return false;
  });
  const old = h.bridge.flush();
  await Promise.resolve();
  assert.ok(pending);
  h.bridge.stop();
  h.state.sessionId = "next";
  h.state.count = 2;
  h.intercept();
  h.bridge.start("next");
  await h.bridge.flush();
  h.reply(pending, { fleet: { version: 1, totalActive: 20 } });
  await old;
  assert.equal(h.bridge.snapshot().active, 2);
  assert.deepEqual(h.counts(), [1, 0, 2]);
  h.bridge.stop();
});

test("absence fails open; ready event connects without a timer loop", async () => {
  const h = setup();
  h.state.enabled = false;
  h.bridge.start("parent");
  await Promise.all([h.bridge.flush(), delay(25)]);
  assert.equal(h.bridge.snapshot().connected, false);
  assert.equal(h.bridge.snapshot().active, 0);
  assert.equal(h.warnings.length, 0);
  assert.equal(
    [...h.bus.listeners.keys()].some((key) => key.startsWith("subagents:rpc:v1:reply:")),
    false,
  );
  h.state.enabled = true;
  h.state.count = 1;
  h.bus.emit(READY, {});
  await h.bridge.flush();
  assert.equal(h.bridge.snapshot().active, 1);
  h.bridge.stop();
});

test("invalid counts and RPC failures release an established hold with a warning", async () => {
  const h = setup();
  h.state.count = 1;
  h.bridge.start("parent");
  await h.bridge.flush();
  h.state.malformed = true;
  await h.bridge.flush();
  assert.deepEqual(h.counts(), [1, 0]);
  assert.equal(h.warnings.length, 1);
  h.state.malformed = false;
  await h.bridge.flush();
  assert.equal(h.bridge.snapshot().active, 1);
  h.state.enabled = false;
  await Promise.all([h.bridge.flush(), delay(25)]);
  assert.equal(h.bridge.snapshot().active, 0);
  assert.equal(h.warnings.length, 2);
  h.bridge.stop();
});

test("session-mismatched provider cannot hold this goal", async () => {
  const h = setup();
  h.state.sessionId = "other";
  h.state.count = 9;
  h.bridge.start("parent");
  await h.bridge.flush();
  assert.equal(h.bridge.snapshot().connected, false);
  assert.deepEqual(h.counts(), []);
  h.bridge.stop();
});

test("shutdown cancels pending RPC, timers and lifecycle subscriptions; repeat is safe", async () => {
  const h = setup();
  h.bridge.start("parent");
  await h.bridge.flush();
  h.state.enabled = false;
  const pending = h.bridge.flush();
  h.bridge.stop();
  h.bridge.stop();
  await pending;
  assert.deepEqual([...h.bus.listeners.keys()], [REQUEST]);
  const requests = h.requests().length;
  h.bus.emit(READY, {});
  h.bus.emit(events.jobsChanged, {});
  await delay(25);
  assert.equal(h.requests().length, requests);
});

test("barrier replays hold for a lazily loaded goal subscriber without introducing a zero", async () => {
  const h = setup();
  h.state.count = 2;
  h.bridge.start("parent");
  await h.bridge.flush();
  const seen: unknown[] = [];
  h.bus.on(BUSY, (data) => seen.push(data));
  await h.bridge.barrier();
  assert.deepEqual(seen, [{ source: SOURCE, count: 2 }]);
  h.bridge.stop();
});
