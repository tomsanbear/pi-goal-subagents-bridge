// Compatibility test against unmodified, installed upstream implementations.
// Never launches a child or calls a model. Only test-owned goal state is mutated.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { Bridge } from "../src/bridge.ts";

const goalRoot = process.env.GOAL_X_ROOT;
const subRoot = process.env.SUBAGENTS_ROOT;
assert.ok(
  goalRoot && subRoot,
  "Set GOAL_X_ROOT and SUBAGENTS_ROOT to installed packages/checkouts",
);
// Pi supplies peer aliases to extensions. Reproduce that loading environment,
// not the user's settings, sessions, tokens, or provider registry.
const alias = {};
for (const name of ["pi-coding-agent", "pi-agent-core", "pi-tui"]) {
  for (const scope of ["@earendil-works", "@mariozechner"]) {
    alias[`${scope}/${name}`] = fileURLToPath(import.meta.resolve(`@earendil-works/${name}`));
  }
}
const hostDir = path.dirname(alias["@earendil-works/pi-coding-agent"]);
for (const scope of ["@earendil-works", "@mariozechner"]) {
  for (const suffix of ["", "/compat"])
    alias[`${scope}/pi-ai${suffix}`] = path.join(
      hostDir,
      "core/extensions/pi-ai-extension-view.js",
    );
  for (const suffix of ["/models", "/oauth", "/providers/all"])
    alias[`${scope}/pi-ai${suffix}`] = fileURLToPath(
      import.meta.resolve(`@earendil-works/pi-ai${suffix}`),
    );
}
for (const name of ["typebox", "typebox/compile", "typebox/value"])
  alias[name] = fileURLToPath(import.meta.resolve(name));
const loader = createJiti(import.meta.url, { alias, fsCache: false });
const { GoalScheduler } = await loader.import(path.join(goalRoot, "extensions/goal-scheduler.ts"));
const { createGoal } = await loader.import(path.join(goalRoot, "extensions/goal-record.ts"));
const { newGoalScheduler } = await loader.import(
  path.join(goalRoot, "extensions/goal-scheduler-state.ts"),
);
const { invalidateGoalSettingsCache } = await loader.import(
  path.join(goalRoot, "extensions/settings/files.ts"),
);
const rpcPath = ["src/extension/rpc.js", "src/extension/rpc.ts"]
  .map((name) => path.join(subRoot, name))
  .find(existsSync);
assert.ok(rpcPath);
const { registerSubagentRpcBridge } = await loader.import(rpcPath);

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "pi-bridge-contract-"));
  const names = [
    "PI_GOAL_GLOBAL_SETTINGS_FILE",
    "PI_GOAL_SETTINGS_FILE",
    "PI_GOAL_STRICT_EXECUTION_CONTRACT",
    "PI_GOAL_IDLE_CONTINUATION_BACKOFF",
    "PI_GOAL_MAX_AUTONOMOUS_RUNS",
  ];
  const previous = names.map((name) => process.env[name]);
  process.env.PI_GOAL_GLOBAL_SETTINGS_FILE = path.join(root, "no-global.json");
  process.env.PI_GOAL_SETTINGS_FILE = path.join(root, "no-project.json");
  process.env.PI_GOAL_STRICT_EXECUTION_CONTRACT = "false";
  process.env.PI_GOAL_IDLE_CONTINUATION_BACKOFF = "false";
  delete process.env.PI_GOAL_MAX_AUTONOMOUS_RUNS;
  invalidateGoalSettingsCache();
  const listeners = new Map();
  const bus = {
    on(name, fn) {
      const set = listeners.get(name) ?? new Set();
      set.add(fn);
      listeners.set(name, set);
      return () => set.delete(fn);
    },
    emit(name, data) {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(data);
    },
  };
  const notifications = [];
  const ctx = {
    cwd: root,
    sessionManager: { getSessionId: () => "parent", getSessionFile: () => undefined },
    ui: { notify: (msg) => notifications.push(msg) },
  };
  const goal = createGoal({ objective: "Fixture only", autoContinue: true, sisyphus: false });
  goal.scheduler = newGoalScheduler("parent");
  const sent = [];
  const core = {
    pi: { events: bus },
    state: { goal },
    loadedCommands: undefined,
    reconcileFocusedGoalFromDisk() {},
    updateUI() {},
    clearActiveAccounting() {},
    interruption: { isHeld: () => false },
    goalService: {
      flushForAudit: () => undefined,
      isTurnBuffered: () => false,
      apply(_ctx, { mutate }) {
        core.state.goal = mutate(core.state.goal);
        return { ok: true, goal: core.state.goal };
      },
    },
    runtime: {
      clearContinuationState() {},
      clearContinuationTimer() {},
      queueContinuation() {
        const details = scheduler.claim(ctx);
        if (details)
          sent.push({
            role: "custom",
            customType: "pi-goal-event",
            details: { ...details, version: 3, kind: "checkpoint", goalId: core.state.goal.id },
          });
      },
    },
  };
  const scheduler = new GoalScheduler(core);
  scheduler.attach(ctx);
  const state = {
    currentSessionId: "parent",
    statusProjectionSessionId: "parent",
    foregroundControls: new Map(),
    asyncJobs: new Map(),
  };
  const rpc = registerSubagentRpcBridge({
    events: bus,
    getContext: () => ctx,
    state,
    execute: () => {
      throw new Error("Unexpected executor-backed RPC");
    },
  });
  const bridge = new Bridge(bus);
  const add = (id, sessionId = "parent") =>
    state.asyncJobs.set(id, {
      asyncId: id,
      sessionId,
      mode: "workflow",
      status: "running",
      startedAt: Date.now(),
    });
  t.after(() => {
    scheduler.shutdown();
    bridge.stop();
    rpc.dispose();
    for (let i = 0; i < names.length; i++) {
      if (previous[i] === undefined) delete process.env[names[i]];
      else process.env[names[i]] = previous[i];
    }
    invalidateGoalSettingsCache();
    rmSync(root, { recursive: true, force: true });
  });
  return { ctx, state, core, bus, sent, scheduler, bridge, add };
}

test("negative control: real goal-x requeues and pauses despite real subagents active work", (t) => {
  const h = fixture(t);
  h.add("job");
  h.scheduler.begin(h.ctx);
  h.scheduler.settled(h.ctx);
  assert.equal(h.sent.length, 1);
  for (let i = 0; i < 4; i++) {
    h.scheduler.begin(h.ctx);
    h.scheduler.message(h.ctx, h.sent.at(-1));
    h.scheduler.settled(h.ctx);
  }
  assert.equal(h.sent.length, 4);
  assert.equal(h.core.state.goal.status, "paused");
  assert.match(h.core.state.goal.pauseReason, /no tool call in 4/);
});

test("real upstream RPC + scheduler: hold, partial completion, one final release", async (t) => {
  const h = fixture(t);
  h.add("one");
  h.add("two");
  h.add("unrelated", "other-session");
  h.bridge.start("parent");
  await h.bridge.flush();
  assert.equal(h.bridge.snapshot().active, 2);
  h.scheduler.begin(h.ctx);
  await h.bridge.barrier();
  h.scheduler.settled(h.ctx);
  assert.equal(h.sent.length, 0);
  assert.equal(h.core.state.goal.status, "active");
  h.state.asyncJobs.delete("one");
  h.bus.emit("subagent:jobs-changed", { version: 1 });
  await h.bridge.flush();
  assert.equal(h.sent.length, 0);
  h.state.asyncJobs.delete("two");
  h.bus.emit("subagent:jobs-changed", { version: 1 });
  await h.bridge.flush();
  assert.equal(h.sent.length, 1);
  await h.bridge.flush();
  assert.equal(h.sent.length, 1);
});

test("native completion turn consumes release without a second dispatch", async (t) => {
  const h = fixture(t);
  h.add("job");
  h.bridge.start("parent");
  await h.bridge.flush();
  h.scheduler.begin(h.ctx);
  h.scheduler.settled(h.ctx);
  assert.equal(h.sent.length, 0);
  h.scheduler.begin(h.ctx);
  h.scheduler.message(h.ctx, { role: "custom", customType: "subagent-notify" });
  h.state.asyncJobs.clear();
  await h.bridge.barrier();
  assert.equal(h.sent.length, 0);
  h.scheduler.settled(h.ctx);
  assert.equal(h.sent.length, 1);
});

test("completion never resumes a paused goal", async (t) => {
  const h = fixture(t);
  h.add("job");
  h.bridge.start("parent");
  await h.bridge.flush();
  h.scheduler.begin(h.ctx);
  h.scheduler.settled(h.ctx);
  h.core.state.goal.status = "paused";
  h.core.state.goal.autoContinue = false;
  h.state.asyncJobs.clear();
  await h.bridge.flush();
  assert.equal(h.sent.length, 0);
  assert.equal(h.core.state.goal.status, "paused");
});
