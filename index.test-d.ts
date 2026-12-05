import { expectError, expectType } from "tsd";
import type { AnalysisResult } from "./index.js";
import analyzeDep, { analyzeMultiple, formatReport } from "./index.js";

// AnalyzeDep returns Promise<AnalysisResult>
expectType<Promise<AnalysisResult>>(analyzeDep("node:path"));

// AnalyzeDep with options
expectType<Promise<AnalysisResult>>(
  analyzeDep("node:path", { iterations: 5, warmup: false })
);

// AnalysisResult shape
const result = await analyzeDep("node:path");
expectType<number>(result.startupTime);
expectType<number>(result.memoryDelta.rss);
expectType<number>(result.memoryDelta.heapUsed);
expectType<number>(result.memoryDelta.heapTotal);
expectType<number>(result.eventLoopBlock);

// AnalyzeMultiple returns Map
const results = await analyzeMultiple(["node:path", "node:fs"]);
expectType<Map<string, AnalysisResult>>(results);

// FormatReport returns string
expectType<string>(formatReport(results));

const names = ["node:path", "node:fs"] as const;
expectType<Promise<Map<string, AnalysisResult>>>(analyzeMultiple(names));
const readonlyResults: ReadonlyMap<string, AnalysisResult> = results;
expectType<string>(formatReport(readonlyResults));

// Requires package name
expectError(analyzeDep());
