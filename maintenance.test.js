import { execFile } from "node:child_process";
import process from "node:process";
import { promisify } from "node:util";
import test from "ava";
import analyzeDep, { analyzeMultiple } from "./index.js";

const execFileAsync = promisify(execFile);

test("a module-eval caller can start a file-based measurement worker", async (t) => {
  const moduleUrl = new URL("./index.js", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    import analyzeDep from ${JSON.stringify(moduleUrl)};
    const result = await analyzeDep("node:path", { iterations: 1, warmup: false });
    assert.ok(Number.isFinite(result.startupTime));
    console.log("measurement completed");
  `;

  const { stdout } = await execFileAsync(process.execPath, [
    "--input-type=module",
    "--eval",
    script,
  ]);
  t.is(stdout.trim(), "measurement completed");
});

test("module stdout cannot corrupt measurement results", async (t) => {
  const result = await analyzeDep(
    new URL("./fixtures/noisy.mjs", import.meta.url).href,
    {
      iterations: 1,
      warmup: false,
    }
  );
  t.true(Number.isFinite(result.startupTime));
  t.true(Number.isFinite(result.memoryDelta.heapUsed));
});

test("completed measurement exits despite a module's live timer", async (t) => {
  const result = await analyzeDep(
    new URL("./fixtures/live-timer.mjs", import.meta.url).href,
    {
      iterations: 1,
      warmup: true,
    }
  );
  t.true(Number.isFinite(result.startupTime));
});

test("reports the signal when a measurement worker is terminated", async (t) => {
  const fixture = new URL("./fixtures/terminated.mjs", import.meta.url).href;
  await t.throwsAsync(() => analyzeDep(fixture, { warmup: false }), {
    message: "Worker terminated by signal SIGTERM",
  });
});

test("counts a timer delay only on the interval where it occurred", async (t) => {
  const fixture = new URL("./fixtures/timer-delay.mjs", import.meta.url).href;
  const result = await analyzeDep(fixture, { iterations: 1, warmup: false });
  t.is(result.eventLoopBlock, 1);
});

test("rejects unsafe iteration counts before importing dependencies", async (t) => {
  const fixture = new URL("./fixtures/terminated.mjs", import.meta.url).href;
  const options = { iterations: 2 ** 54, warmup: false };
  await t.throwsAsync(() => analyzeDep(fixture, options), {
    instanceOf: TypeError,
  });
  await t.throwsAsync(() => analyzeMultiple([], options), {
    instanceOf: TypeError,
  });
});
