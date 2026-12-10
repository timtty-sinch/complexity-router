import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { type Classification, classify } from "./classifier.ts";
import { projectPath, type RouterConfig, type Tier } from "./config.ts";

/** Router state stored on the session branch. */
export interface RouterState {
	tier: Tier;
	score: number | null;
	reason: string;
	source: "classifier" | "forced" | "pinned" | "fallback";
	/** Number of user turns routed on this branch. */
	turn: number;
}

export interface Decision {
	tier: Tier;
	state: RouterState;
	classification?: Classification;
	error?: string;
}

/** Text of each user message, oldest first. */
export function userTexts(messages: readonly { role: string; content?: unknown }[]): string[] {
	return messages
		.filter((m) => m.role === "user")
		.map((m) => {
			if (typeof m.content === "string") return m.content;
			if (!Array.isArray(m.content)) return "";
			return m.content.flatMap((b: { type?: string; text?: string }) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");
		});
}

/** Pick a tier for a new user turn. Never throws: classifier failures fall back to `config.fallbackTier`. */
export async function decide(
	config: RouterConfig,
	messages: readonly { role: string; content?: unknown }[],
	previous: RouterState | undefined,
	pinned: Tier | null,
	signal?: AbortSignal,
): Promise<Decision> {
	const turn = (previous?.turn ?? 0) + 1;
	const forced = config.forceTier ?? pinned;
	if (forced) {
		const source = config.forceTier ? "forced" : "pinned";
		return { tier: forced, state: { tier: forced, score: null, reason: `${source} tier`, source, turn } };
	}
	const texts = userTexts(messages);
	try {
		const classification = await classify(
			config,
			{ message: texts.at(-1) ?? "", priorUserMessages: texts.slice(0, -1), previousTier: previous?.tier },
			signal,
		);
		const { tier, score, reason } = classification;
		return { tier, classification, state: { tier, score, reason, source: "classifier", turn } };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const tier = config.fallbackTier;
		return { tier, error: message, state: { tier, score: null, reason: `classifier failed: ${message}`, source: "fallback", turn } };
	}
}

export function logDecision(config: RouterConfig, entry: Record<string, unknown>): void {
	if (!config.log) return;
	const path = projectPath(config.log);
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
}
