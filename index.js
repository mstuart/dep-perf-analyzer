import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const workerScript = `
import {performance} from 'node:perf_hooks';
import {writeSync} from 'node:fs';

const packageName = process.argv[2];

const memBefore = process.memoryUsage();
const startTime = performance.now();

await import(packageName);

const endTime = performance.now();
const memAfter = process.memoryUsage();

const result = {
	startupTime: endTime - startTime,
	memoryDelta: {
		rss: memAfter.rss - memBefore.rss,
		heapUsed: memAfter.heapUsed - memBefore.heapUsed,
		heapTotal: memAfter.heapTotal - memBefore.heapTotal,
	},
	eventLoopBlock: 0,
};

// Measure the excess delay of each timer independently.
const intervalMs = 1;
const intervals = [];
const sampleCount = 9;

function measure() {
	const start = performance.now();
	setTimeout(() => {
		intervals.push(Math.max(0, performance.now() - start - intervalMs));
		if (intervals.length < sampleCount) {
			measure();
			return;
		}
		result.eventLoopBlock = intervals.reduce((a, b) => a + b, 0) / sampleCount;
		writeSync(3, JSON.stringify(result));
		process.exit(0);
	}, intervalMs);
}

measure();
`;

function createWorkerFile() {
  const filename = path.join(tmpdir(), `dep-perf-worker-${randomUUID()}.mjs`);
  writeFileSync(filename, workerScript);
  return filename;
}

const stringEntryOptions = new Set([
  "-e",
  "--eval",
  "-p",
  "--print",
  "--input-type",
]);

function getWorkerExecArguments() {
  const args = [];
  for (let index = 0; index < process.execArgv.length; index += 1) {
    const argument = process.execArgv[index];
    const [option] = argument.split("=", 1);
    if (stringEntryOptions.has(option)) {
      // With a separate value, the next entry is part of this option.
      if (option === argument) {
        index += 1;
      }
    } else {
      args.push(argument);
    }
  }
  return args;
}

function runWorker(packageName, workerFile) {
  return new Promise((resolve, reject) => {
    // A dedicated pipe keeps module stdout separate from metrics. Close fires
    // after every stream is drained, so the result is complete before parsing.
    const child = fork(workerFile, [packageName], {
      execArgv: getWorkerExecArguments(),
      stdio: ["ignore", "pipe", "pipe", "pipe", "ipc"],
    });

    let resultOutput = "";
    let stdout = "";
    let stderr = "";
    child.stdio[3].on("data", (chunk) => {
      resultOutput += chunk;
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", reject);

    child.on("close", (code, signal) => {
      if (signal) {
        const diagnostics = stderr.trim();
        const message = `Worker terminated by signal ${signal}`;
        reject(new Error(diagnostics ? `${message}: ${diagnostics}` : message));
        return;
      }
      if (code !== 0) {
        reject(new Error(`Worker exited with code ${code}: ${stderr.trim()}`));
        return;
      }

      try {
        resolve(JSON.parse(resultOutput));
      } catch {
        reject(
          new Error(
            `Worker produced no parseable result: ${stdout.trim() || stderr.trim()}`
          )
        );
      }
    });
  });
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

async function runIterations(packageName, workerFile, iterations) {
  if (iterations <= 0) {
    return [];
  }

  const result = await runWorker(packageName, workerFile);
  const remaining = await runIterations(
    packageName,
    workerFile,
    iterations - 1
  );
  return [result, ...remaining];
}

export default async function analyzeDep(packageName, options = {}) {
  const { iterations = 3, warmup = true } = options;
  if (!Number.isSafeInteger(iterations) || iterations <= 0) {
    throw new TypeError("iterations must be a positive safe integer");
  }

  const packageSpecifier = import.meta.resolve(packageName);
  const workerFile = createWorkerFile();

  try {
    if (warmup) {
      await runWorker(packageSpecifier, workerFile);
    }

    const results = await runIterations(
      packageSpecifier,
      workerFile,
      iterations
    );

    return {
      eventLoopBlock: median(results.map((r) => r.eventLoopBlock)),
      memoryDelta: {
        heapTotal: median(results.map((r) => r.memoryDelta.heapTotal)),
        heapUsed: median(results.map((r) => r.memoryDelta.heapUsed)),
        rss: median(results.map((r) => r.memoryDelta.rss)),
      },
      startupTime: median(results.map((r) => r.startupTime)),
    };
  } finally {
    try {
      unlinkSync(workerFile);
    } catch {
      // The worker file may already have been removed after a failed run.
    }
  }
}

async function analyzeSequentially(packageNames, options, index, results) {
  if (index >= packageNames.length) {
    return results;
  }

  const packageName = packageNames[index];
  results.set(packageName, await analyzeDep(packageName, options));
  return analyzeSequentially(packageNames, options, index + 1, results);
}

export function analyzeMultiple(packageNames, options = {}) {
  const { iterations = 3 } = options;
  if (!Number.isSafeInteger(iterations) || iterations <= 0) {
    return Promise.reject(
      new TypeError("iterations must be a positive safe integer")
    );
  }

  return analyzeSequentially(packageNames, options, 0, new Map());
}

export function formatReport(results) {
  let packageWidth = 30;
  for (const name of results.keys()) {
    packageWidth = Math.max(packageWidth, name.length + 1);
  }
  const reportWidth = packageWidth + 45;
  const lines = [
    "Package Performance Report",
    "=".repeat(reportWidth),
    "",
    padRight("Package", packageWidth) +
      padRight("Startup (ms)", 15) +
      padRight("Heap (KB)", 15) +
      padRight("Loop (ms)", 15),
    "-".repeat(reportWidth),
  ];

  for (const [name, result] of results) {
    const startup = result.startupTime.toFixed(2);
    const heap = (result.memoryDelta.heapUsed / 1024).toFixed(1);
    const eventLoop = result.eventLoopBlock.toFixed(2);
    lines.push(
      padRight(name, packageWidth) +
        padRight(startup, 15) +
        padRight(heap, 15) +
        padRight(eventLoop, 15)
    );
  }

  lines.push("");
  return lines.join("\n");
}

function padRight(string_, length) {
  return string_.padEnd(length);
}
