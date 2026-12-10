import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TIERS = ["haiku", "sonnet", "opus"] as const;
export type Tier = (typeof TIERS)[number];

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface TierTarget {
	provider: string;
	model: string;
	thinkingLevel: ThinkingLevel;
}

export interface RouterConfig {
	/** OpenAI-compatible local server (LM Studio, model-machine, llama.cpp, ...) that runs the classifier. */
	local: {
		baseUrl: string;
		/** Model id on the local server; null uses whichever chat model is currently loaded. */
		model: string | null;
		reasoningEffort: string | null;
		timeoutMs: number;
	};
	/** Minimum score for each tier above haiku. */
	thresholds: { sonnet: number; opus: number };
	tiers: Record<Tier, TierTarget>;
	/** Tier used when the classifier fails. */
	fallbackTier: Tier;
	/** Tier for requests outside the agent loop, such as compaction summaries. */
	directTier: Tier;
	rubric: string;
	log: string | null;
	/** Dispatch to the local model instead of the tier target, keeping the decision. */
	dryRun: boolean;
	/** Skip classification and always use this tier. */
	forceTier: Tier | null;
	/** Output token cap applied to every dispatched model; null keeps each model's own limit. */
	maxTokens: number | null;
}

export const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));

export function isTier(value: unknown): value is Tier {
	return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

function truthy(value: string | undefined): boolean {
	return value !== undefined && /^(1|true|yes|on)$/i.test(value);
}

export function projectPath(path: string): string {
	return isAbsolute(path) ? path : resolve(PROJECT_ROOT, path);
}

/** Load router.config.json, then apply ROUTER_* and LOCAL_* environment overrides. */
export function loadConfig(path = process.env.ROUTER_CONFIG ?? "router.config.json"): RouterConfig {
	const file = JSON.parse(readFileSync(projectPath(path), "utf8")) as Omit<RouterConfig, "dryRun" | "forceTier" | "maxTokens">;
	const env = process.env;
	const forceTier = env.ROUTER_FORCE_TIER?.toLowerCase() || undefined;
	if (forceTier !== undefined && !isTier(forceTier)) throw new Error(`ROUTER_FORCE_TIER must be one of ${TIERS.join(", ")}`);
	const maxTokens = env.ROUTER_MAX_TOKENS ? Number(env.ROUTER_MAX_TOKENS) : null;
	if (maxTokens !== null && !(Number.isInteger(maxTokens) && maxTokens > 0)) throw new Error("ROUTER_MAX_TOKENS must be a positive integer");
	return {
		...file,
		local: {
			...file.local,
			baseUrl: (env.LOCAL_BASE_URL ?? file.local.baseUrl).replace(/\/+$/, "").replace(/\/v1$/, ""),
			model: env.LOCAL_MODEL ?? file.local.model,
		},
		dryRun: truthy(env.ROUTER_DRY_RUN),
		forceTier: forceTier ?? null,
		maxTokens,
	};
}

export function tierForScore(score: number, config: RouterConfig): Tier {
	if (score >= config.thresholds.opus) return "opus";
	if (score >= config.thresholds.sonnet) return "sonnet";
	return "haiku";
}
