/**
 * End-to-end pipeline through the pi SDK: load the router extension, select `router/auto`, send
 * prompts in one session, and check the routing decision and the physical model that answered.
 *
 * Usage: npm run test:sdk                 # real routing to Claude (needs `pi auth login anthropic`)
 *        ROUTER_DRY_RUN=1 npm run test:sdk # answers come from the local model; checks the routing decision
 */
import { join } from "node:path";
import {
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, PROJECT_ROOT, type Tier } from "../src/config.ts";
import { readLog } from "./log.ts";

interface Case {
	prompt: string;
	expect: Tier;
}

// The last case is a short follow-up: it should inherit the tier of the work it continues.
const CASES: Case[] = [
	{ prompt: "In one sentence: what does `git stash pop` do?", expect: "haiku" },
	{
		prompt:
			"Add a --json flag to a Python argparse CLI's `export` subcommand so it prints rows as JSON instead of a table. Show only the changed function. Do not use tools.",
		expect: "sonnet",
	},
	{
		prompt:
			"We see an intermittent deadlock in a job scheduler, only under production load, involving a worker pool, a lock manager and a retry queue. Outline in at most five bullets how you would find the root cause. Do not use tools.",
		expect: "opus",
	},
	{ prompt: "Go ahead with your first bullet: list three concrete log lines you would add. Do not use tools.", expect: "opus" },
];

const config = loadConfig();
const modelRuntime = await ModelRuntime.create();
const resourceLoader = new DefaultResourceLoader({
	cwd: PROJECT_ROOT,
	agentDir: getAgentDir(),
	noExtensions: true,
	additionalExtensionPaths: [join(PROJECT_ROOT, ".pi/extensions/complexity-router/index.ts")],
});
await resourceLoader.reload();

const { session } = await createAgentSession({
	cwd: PROJECT_ROOT,
	modelRuntime,
	resourceLoader,
	sessionManager: SessionManager.inMemory(),
	tools: ["read", "ls"],
});

const router = modelRuntime.getModel("router", "auto");
if (!router) throw new Error("router/auto is not registered; did the extension load?");
await session.setModel(router);
console.log(`mode: ${config.dryRun ? "dry run (local model answers)" : "live (Claude answers)"}\n`);

let failures = 0;
try {
	for (const [i, c] of CASES.entries()) {
		const logStart = readLog(config).length;
		const started = Date.now();
		await session.prompt(c.prompt);
		const decision = readLog(config).slice(logStart).at(0);
		const reply = session.messages.filter((m) => m.role === "assistant").at(-1);
		const dispatched = reply?.role === "assistant" ? `${reply.provider}/${reply.model}` : "none";
		const errored = reply?.role === "assistant" && reply.stopReason === "error";
		const ok = decision?.tier === c.expect && decision.dispatched === dispatched && !errored;
		if (!ok) failures++;

		const score = decision?.score ?? decision?.source ?? "?";
		console.log(`${ok ? "ok  " : "FAIL"} case ${i + 1}: expect ${c.expect}, routed ${decision?.tier ?? "?"} (${score}) -> ${dispatched} in ${Date.now() - started}ms`);
		console.log(`     why: ${decision?.reason ?? "no routing log entry"}`);
		if (errored) console.log(`     error: ${reply.errorMessage}`);
		else console.log(`     reply: ${session.getLastAssistantText()?.replace(/\s+/g, " ").slice(0, 140)}`);
	}
} finally {
	session.dispose();
}

console.log(failures ? `\n${failures} of ${CASES.length} case(s) failed` : `\nall ${CASES.length} cases passed`);
process.exit(failures ? 1 : 0);
