import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseAction } from "../scripts/release-registry.mjs";

function fixture(mode, replies = [false]) {
  const calls = [];
  return {
    calls,
    options: {
      mode,
      published: async () => {
        calls.push("read");
        return replies.shift() ?? false;
      },
      stage: async () => {
        calls.push("stage");
      },
      wait: async () => {
        calls.push("wait");
      },
      attempts: 2,
    },
  };
}
test("dry run never reads or mutates the registry", async () => {
  const { calls, options } = fixture("dry-run");
  await releaseAction(options);
  assert.deepEqual(calls, []);
});
test("staging submits once and reports awaiting approval without polling", async () => {
  const { calls, options } = fixture("stage");
  assert.match(await releaseAction(options), /awaiting npm approval/);
  assert.deepEqual(calls, ["read", "stage"]);
});
test("an identical live version is not staged again", async () => {
  const { calls, options } = fixture("stage", [true]);
  assert.match(await releaseAction(options), /already live/);
  assert.deepEqual(calls, ["read"]);
});
test("verification waits for visibility but never stages", async () => {
  const { calls, options } = fixture("verify", [false, true]);
  assert.match(await releaseAction(options), /Verified live/);
  assert.deepEqual(calls, ["read", "wait", "read"]);
});
test("unapproved version fails verification without publishing", async () => {
  const { calls, options } = fixture("verify");
  await assert.rejects(releaseAction(options), /Approve it in npm/);
  assert.deepEqual(calls, ["read", "wait", "read"]);
});
test("registry errors or integrity mismatch block staging", async () => {
  const { calls, options } = fixture("stage");
  options.published = async () => {
    throw new Error("integrity mismatch");
  };
  await assert.rejects(releaseAction(options), /integrity mismatch/);
  assert.deepEqual(calls, []);
});
test("staging failures propagate rather than claiming success", async () => {
  const { options } = fixture("stage");
  options.stage = async () => {
    throw new Error("staging failed");
  };
  await assert.rejects(releaseAction(options), /staging failed/);
});
