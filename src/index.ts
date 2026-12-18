import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, modelKey } from "./config.ts";
import { mappedEffort } from "./effort.ts";
import { retryDeadline, usageFailure } from "./limits.ts";
import { activePauses, pauseCommand, pauseOnLimit } from "./pauses.ts";
import { buildRequest, evaluate, excerpt, parseDecision, text } from "./jev.ts";

export default function precisionRouter(pi: ExtensionAPI): void {
  let enabled = true;
  let feedbackOverride: boolean | undefined;
  let generation = 0;
  let active: AbortController | undefined;
  let activeRequest = "";
  const failed = new Set<string>();
  let rateLimited: string | undefined;
  let retryModel: string | undefined;
  const warned = new Set<string>();
  const warn = (ctx: ExtensionContext, text: string) => {
    if (ctx.hasUI && !warned.has(text)) {
      warned.add(text);
      ctx.ui.notify(`precision-router: ${text}`, "warning");
    }
  };
  const status = (ctx: ExtensionContext) => {
    if (ctx.hasUI)
      ctx.ui.setStatus(
        "precision-router",
        `precision-router:${enabled ? "on" : "off"} · ${ctx.model?.id ?? "none"} · ${pi.getThinkingLevel()}`,
      );
  };
  const invalidate = () => {
    generation++;
    active?.abort();
    active = undefined;
  };
  pi.on("session_start", (_event, ctx) => {
    invalidate();
    failed.clear();
    rateLimited = undefined;
    retryModel = undefined;
    enabled = true;
    feedbackOverride = undefined;
    activeRequest = "";
    warned.clear();
    status(ctx);
  });
  pi.on("before_agent_start", (event) => {
    // Runs started by pi.sendMessage(..., { triggerTurn: true }) carry a custom
    // message instead of a prompt (newer Pi: messageType "custom").
    const { prompt, message } = event as {
      prompt?: unknown;
      message?: { content?: unknown };
    };
    const request =
      typeof prompt === "string" ? prompt : text(message?.content);
    activeRequest = excerpt(request, 2000);
  });
  pi.on("session_shutdown", () => {
    invalidate();
  });
  pi.on("model_select", (_event, ctx) => {
    status(ctx);
  });
  pi.on("thinking_level_select", (_event, ctx) => {
    status(ctx);
  });
  const limited = (ctx: ExtensionContext, provider: string, reset?: number) => {
    try {
      const message = pauseOnLimit(provider, ctx.cwd, reset);
      if (message && ctx.hasUI)
        ctx.ui.notify(`precision-router: usage limit · ${message}`, "warning");
    } catch (error) {
      warn(ctx, `could not pause ${provider}: ${String(error)}`);
    }
  };
  pi.on("after_provider_response", (event, ctx) => {
    if (!enabled || event.status !== 429 || !ctx.model) return;
    rateLimited = ctx.model.provider;
    const reset = retryDeadline(event.headers["retry-after"], Date.now());
    limited(ctx, ctx.model.provider, reset);
  });
  pi.on("message_end", ({ message }, ctx) => {
    if (
      !enabled ||
      message.role !== "assistant" ||
      message.stopReason !== "error"
    )
      return;
    const failure = usageFailure(message.errorMessage ?? "", Date.now());
    if (failure) limited(ctx, message.provider, failure.reset);
  });
  pi.on("agent_settled", () => {
    failed.clear();
    rateLimited = undefined;
    retryModel = undefined;
  });
  pi.on("agent_before_settle", async (event, ctx) => {
    if (!enabled || event.outcome !== "error" || event.continue) return;
    const entry = event.context.contextEntries.findLast(
      (e) => e.messages.length > 0,
    );
    if (entry?.sourceEntry.type !== "message") return;
    const message = entry.messages[0];
    if (
      message.role !== "assistant" ||
      message.stopReason !== "error" ||
      message.provider !== ctx.model?.provider ||
      (rateLimited !== message.provider &&
        !usageFailure(message.errorMessage ?? "", Date.now()))
    )
      return;

    // Pi has finished its own retries. Never revisit a failed provider
    // during this run, even if its shared pause expires.
    failed.add(message.provider);
    try {
      const config = loadConfig(ctx.cwd);
      const pauses = activePauses();
      const available = ctx.modelRegistry.getAvailable();
      const profile = config.models.find(
        (p) =>
          !failed.has(p.provider) &&
          !pauses.has(p.provider) &&
          available.some((m) => modelKey(m) === modelKey(p)),
      );
      const next =
        profile && available.find((m) => modelKey(m) === modelKey(profile));
      if (!next || !profile) {
        warn(ctx, "no alternative provider available; stopping");
        return;
      }
      const level = pi.getThinkingLevel();
      const effort = mappedEffort(
        Object.hasOwn(config.efforts, level)
          ? level
          : Object.keys(config.efforts)[0],
        profile.effortMap,
        getSupportedThinkingLevels(next),
      );
      const epoch = generation;
      if (!(await pi.setModel(next))) throw new Error("model switch rejected");
      if (epoch !== generation || !enabled) return;
      pi.setThinkingLevel(
        effort as Parameters<ExtensionAPI["setThinkingLevel"]>[0],
      );
      retryModel = modelKey(next);
      if (ctx.hasUI)
        ctx.ui.notify(
          `precision-router: retrying with ${modelKey(next)}`,
          "info",
        );
      // Omit just the failed attempt, retaining prior tool results and input.
      return {
        entries: [
          ...event.entries,
          {
            type: "context_edit" as const,
            targetId: entry.sourceEntry.id,
            replacement: null,
          },
        ],
        continue: true,
      };
    } catch (error) {
      warn(ctx, `failover stopped: ${String(error)}`);
    }
  });
  pi.registerCommand("precision-router", {
    description:
      "Precision routing on|off, feedback on|off, pause <provider> 5h, resume <provider>, pauses",
    handler: async (args, ctx) => {
      const value = args.trim();
      if (/^(pause|resume|pauses)\b/.test(value)) {
        try {
          const message = pauseCommand(value, ctx.cwd);
          if (value !== "pauses") invalidate();
          if (ctx.hasUI) ctx.ui.notify(`precision-router: ${message}`, "info");
        } catch (error) {
          if (ctx.hasUI)
            ctx.ui.notify(`precision-router: ${String(error)}`, "warning");
        }
        return;
      }
      const feedback = /^feedback\s+(on|off)$/.exec(value);
      if (feedback) {
        feedbackOverride = feedback[1] === "on";
        if (ctx.hasUI)
          ctx.ui.notify(
            `precision-router: feedback ${feedback[1]} (this session)`,
            "info",
          );
        return;
      }
      if (value !== "on" && value !== "off") {
        warn(
          ctx,
          "usage: /precision-router on|off, feedback on|off, pause <provider> 5h, resume <provider>, pauses",
        );
        return;
      }
      invalidate();
      enabled = value === "on";
      status(ctx);
    },
  });
  pi.on("turn_start", async (_event, ctx) => {
    rateLimited = undefined;
    const retry = retryModel;
    retryModel = undefined;
    if (!enabled || !ctx.model) return;
    // Keep the selected fallback for this request, then resume normal routing.
    if (
      retry === modelKey(ctx.model) &&
      !activePauses().has(ctx.model.provider)
    )
      return;
    invalidate();
    const epoch = generation;
    const controller = new AbortController();
    active = controller;
    const timer = setTimeout(
      () => controller.abort(new Error("routing timed out (2s)")),
      2000,
    );
    const signal = ctx.signal
      ? AbortSignal.any([controller.signal, ctx.signal])
      : controller.signal;
    const previousModel = ctx.model;
    const previousEffort = pi.getThinkingLevel();
    let abortHandler: (() => void) | undefined;
    const started = Date.now();
    let notifyDecisions = false;
    let outcome = "skipped";
    let proposal = "no validated decision";
    let reason = "settings changed while routing";
    try {
      signal.throwIfAborted();
      const config = loadConfig(ctx.cwd);
      notifyDecisions = config.notifyDecisions;
      const available = ctx.modelRegistry.getAvailable();
      const pauses = activePauses();
      const candidates = config.models.filter(
        (p) => !pauses.has(p.provider) && !failed.has(p.provider),
      );
      const profiles = candidates.filter((profile) => {
        const model = available.find(
          (item) => modelKey(item) === modelKey(profile),
        );
        if (!model) return false;
        const supported = getSupportedThinkingLevels(model);
        for (const label of Object.keys(config.efforts))
          mappedEffort(label, profile.effortMap, supported, modelKey(profile));
        return true;
      });
      const missing = candidates.filter(
        (profile) => !profiles.includes(profile),
      );
      if (missing.length)
        warn(ctx, `unavailable: ${missing.map(modelKey).join(", ")}`);
      if (!profiles.length)
        throw new Error(
          candidates.length < config.models.length
            ? "no unpaused models available; keeping current settings"
            : "no configured models available",
        );
      const request = buildRequest(
        ctx,
        config,
        profiles,
        previousEffort,
        activeRequest,
      );
      const aborted = new Promise<never>((_resolve, reject) => {
        abortHandler = () =>
          reject(signal.reason ?? new Error("routing aborted"));
        signal.addEventListener("abort", abortHandler, { once: true });
      });
      let decision: ReturnType<typeof parseDecision> | undefined;
      try {
        const raw = await Promise.race([
          evaluate(request, ctx.modelRegistry, config.classifier, signal),
          aborted,
        ]);
        signal.throwIfAborted();
        decision = parseDecision(raw, request);
      } catch (error) {
        if (!pauses.has(previousModel.provider)) throw error;
        reason = `classifier failed (${error instanceof Error ? error.message : "unknown error"}); avoiding paused ${previousModel.provider}`;
      }
      clearTimeout(timer);
      if (
        ctx.signal?.aborted ||
        epoch !== generation ||
        !enabled ||
        ctx.model !== previousModel ||
        pi.getThinkingLevel() !== previousEffort
      )
        return;
      // Another Pi session may have paused the proposed provider meanwhile.
      const latest = activePauses();
      const eligible = profiles.filter((p) => !latest.has(p.provider));
      const selected = eligible.find(
        (p) => modelKey(p) === decision?.model.choice,
      );
      if (!selected && !latest.has(previousModel.provider))
        throw new Error(
          "selected provider is paused; keeping current settings",
        );
      const profile = selected ?? eligible[0];
      if (!profile)
        throw new Error(
          "no unpaused models available; keeping current settings",
        );
      const proposed = modelKey(profile);
      const effective = available.find((model) => modelKey(model) === proposed);
      if (!effective) throw new Error("selected model unavailable");
      let requestedEffort: string;
      if (decision && selected) {
        requestedEffort = decision.effort.choice;
        proposal = `${proposed} · ${requestedEffort} (confidence model ${decision.model.confidence.toFixed(2)}, effort ${decision.effort.confidence.toFixed(2)}) · benefit: ${decision.benefit.choice} (${decision.benefit.confidence.toFixed(2)})`;
        reason =
          proposed === modelKey(previousModel)
            ? "top model already active"
            : "following top model choice; benefit is advisory";
      } else {
        if (decision) reason = "selected provider was paused while routing";
        requestedEffort = Object.hasOwn(config.efforts, previousEffort)
          ? previousEffort
          : Object.keys(config.efforts)[0];
        proposal = `fallback: ${proposed} · ${requestedEffort}`;
        warn(ctx, `${reason}; ${proposal}`);
      }
      const effort = mappedEffort(
        requestedEffort,
        profile.effortMap,
        getSupportedThinkingLevels(effective),
      );
      if (effort !== requestedEffort)
        reason += `; effort adapted ${requestedEffort} → ${effort}`;
      if (effective !== previousModel && !(await pi.setModel(effective)))
        throw new Error("model switch rejected");
      if (
        ctx.signal?.aborted ||
        epoch !== generation ||
        !enabled ||
        !ctx.model ||
        modelKey(ctx.model) !== modelKey(effective)
      )
        return;
      pi.setThinkingLevel(
        effort as Parameters<ExtensionAPI["setThinkingLevel"]>[0],
      );
      outcome = effective !== previousModel ? "switched" : "held";
      if (
        effective === previousModel &&
        pi.getThinkingLevel() !== previousEffort
      )
        outcome = "held model, updated effort";
    } catch (error) {
      outcome = "rejected";
      reason = error instanceof Error ? error.message : "routing failed";
      if (
        epoch === generation &&
        !ctx.signal?.aborted &&
        !(feedbackOverride ?? notifyDecisions)
      )
        warn(ctx, reason);
    } finally {
      clearTimeout(timer);
      if (abortHandler) signal.removeEventListener("abort", abortHandler);
      if (epoch === generation) {
        active = undefined;
        status(ctx);
        if (
          (feedbackOverride ?? notifyDecisions) &&
          enabled &&
          ctx.hasUI &&
          !ctx.signal?.aborted
        ) {
          ctx.ui.notify(
            `precision-router: ${outcome} · effective: ${ctx.model ? modelKey(ctx.model) : "none"} · ${pi.getThinkingLevel()}\nproposed: ${proposal}\n${reason} · ${Date.now() - started}ms`,
            outcome === "rejected" ? "warning" : "info",
          );
        }
      }
    }
  });
}
