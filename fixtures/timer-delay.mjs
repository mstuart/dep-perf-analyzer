import { performance } from "node:perf_hooks";

let time = 0;
let extraDelay = 9;
Object.defineProperty(performance, "now", { value: () => time });

// Advance the clock by the requested interval, plus one initial delay.
globalThis.setTimeout = (callback, milliseconds) => {
  time += milliseconds + extraDelay;
  extraDelay = 0;
  queueMicrotask(callback);
};
