/**
 * Complexity router: registers the virtual model `router/auto`.
 *
 * On each user turn the model currently loaded on the local server (router.config.json `local`) rates the request with the rubric in
 * .agents/skills/complexity-routing/references/rubric.md, and the score picks Claude Haiku, Sonnet or
 * Opus 5.5 (see router.config.json). Tool-call continuations and retries stay on the model that
 * handled the turn so prompt caches stay valid.
 *
 * Usage: pi --model router/auto
 * Env: ROUTER_DRY_RUN=1 dispatches to the local model instead (decisions are still logged),
 *      ROUTER_FORCE_TIER=haiku|sonnet|opus skips classification, ROUTER_MAX_TOKENS caps output,
 *      LOCAL_BASE_URL, LOCAL_MODEL.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isTier, loadConfig, type Tier, TIERS } from "../../../src/config.ts";
import { getLoadedModel } from "../../../src/local.ts";
import { decide, logDecision, type RouterState } from "../../../src/router.ts";

const PROVIDER = "router";
const LOCAL_PROVIDER = "local-router";

export default async function (pi: ExtensionAPI) {
	const config = loadConfig();
	let pinned: Tier | null = null;
	let last: (RouterState & { dispatched: string }) | undefined;

	let localModelId: string | undefined;
	try {
		const local = await getLoadedModel(config);
		localModelId = local.id;
		pi.registerProvider(LOCAL_PROVIDER, {
			baseUrl: `${config.local.baseUrl}/v1`,
			api: "openai-completions",
			apiKey: "local",
			models: [
				{
					id: local.id,
					name: `${local.id} (local)`,
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: local.contextWindow ?? 128_000,
					maxTokens: 16_384,
				},
			],
		});
	} catch {
		// Local server is down: routing falls back to config.fallbackTier and dry runs fail with an error.
	}

	function target(ctx: ExtensionContext, tier: Tier) {
		if (config.dryRun) {
			const model = localModelId && ctx.modelRegistry.find(LOCAL_PROVIDER, localModelId);
			if (!model) throw new Error(`ROUTER_DRY_RUN needs a chat model loaded at ${config.local.baseUrl}`);
			return { model, thinkingLevel: "off" as const };
		}
		const { provider, model: id, thinkingLevel } = config.tiers[tier];
		const model = ctx.modelRegistry.find(provider, id);
		if (!model) throw new Error(`${provider}/${id} for tier ${tier} is not in the model catalog`);
		if (!ctx.modelRegistry.hasConfiguredAuth(model)) {
			const fix = provider === "amazon-bedrock" ? "run through scripts/with-bedrock.sh" : `run \`pi auth login ${provider}\``;
			throw new Error(`No credentials for ${provider}; ${fix} or set ROUTER_DRY_RUN=1`);
		}
		return { model, thinkingLevel };
	}

	function showStatus(ctx: ExtensionContext, state: RouterState) {
		if (!ctx.hasUI) return;
		const score = state.score === null ? state.source : `${state.score}/10`;
		ctx.ui.setStatus("router", `route: ${state.tier} (${score})${config.dryRun ? " dry-run" : ""}`);
	}

	pi.registerVirtualModel<RouterState>({
		provider: PROVIDER,
		id: "auto",
		name: "Auto (complexity router)",
		contextWindow: 200_000,
		maxTokens: 64_000,
		async route(request, ctx) {
			if (request.reason === "direct") return target(ctx, config.directTier);

			const sticky = request.reason === "retry" ? request.failed ?? request.previous : request.previous;
			if (request.reason !== "user" && request.state && sticky) {
				return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? "medium" };
			}

			const decision = await decide(config, request.messages, request.state, pinned, request.signal);
			let route: ReturnType<typeof target> | undefined;
			let dispatchError: string | undefined;
			try {
				route = target(ctx, decision.tier);
			} catch (error) {
				dispatchError = error instanceof Error ? error.message : String(error);
			}
			const dispatched = route ? `${route.model.provider}/${route.model.id}` : "none";
			last = { ...decision.state, dispatched };
			logDecision(config, {
				...decision.state,
				requestReason: request.reason,
				signals: decision.classification?.signals,
				classifier: decision.classification?.classifier,
				classifierMs: decision.classification?.latencyMs,
				intended: `${config.tiers[decision.tier].provider}/${config.tiers[decision.tier].model}`,
				dispatched,
				dryRun: config.dryRun,
				error: decision.error ?? dispatchError,
			});
			if (!route) throw new Error(dispatchError);
			showStatus(ctx, decision.state);
			if (decision.error && ctx.hasUI) ctx.ui.notify(`Router fell back to ${decision.tier}: ${decision.error}`, "warning");
			return { ...route, state: decision.state };
		},
	});

	// Routes resolve the model from the catalog, so the output cap is applied to the final payload instead.
	const cap = config.maxTokens;
	if (cap) {
		pi.on("before_provider_request", (event) => {
			const payload = event.payload as Record<string, any> | undefined;
			if (!payload || typeof payload !== "object") return undefined;
			const clamp = (n: unknown) => (typeof n === "number" ? Math.min(n, cap) : cap);
			if (payload.inferenceConfig) return { ...payload, inferenceConfig: { ...payload.inferenceConfig, maxTokens: clamp(payload.inferenceConfig.maxTokens) } };
			if ("max_tokens" in payload) return { ...payload, max_tokens: clamp(payload.max_tokens) };
			return undefined;
		});
	}

	pi.registerCommand("route", {
		description: "Show the last routing decision, or pin a tier: /route haiku|sonnet|opus|auto",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "auto") pinned = null;
			else if (isTier(arg)) pinned = arg;
			else if (arg) return ctx.ui.notify(`Usage: /route ${[...TIERS, "auto"].join("|")}`, "warning");

			const mode = pinned ? `pinned to ${pinned}` : config.forceTier ? `forced to ${config.forceTier}` : "auto";
			const lastText = last
				? `last: ${last.tier} (${last.score ?? last.source}) -> ${last.dispatched}: ${last.reason}`
				: "no turns routed yet";
			ctx.ui.notify(`Router ${mode}${config.dryRun ? ", dry run" : ""}. ${lastText}`, "info");
		},
	});
}
