import { existsSync, readFileSync } from "node:fs";
import { projectPath, type RouterConfig, type Tier } from "../src/config.ts";

export interface LogEntry {
	ts: string;
	tier: Tier;
	score: number | null;
	reason: string;
	source: string;
	intended: string;
	dispatched: string;
	dryRun: boolean;
	error?: string;
}

/** Entries of the routing log, oldest first. */
export function readLog(config: RouterConfig): LogEntry[] {
	if (!config.log) throw new Error("router.config.json has no log path; the pipeline tests need it");
	const path = projectPath(config.log);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as LogEntry);
}
