<a id="top"></a>

<div align="center">

# 🎯 Pi Precision Router

**Per-step model and thinking-level routing for [Pi](https://pi.dev/docs/extensions), powered by TypeSafe Jev.**

[![CI](https://github.com/theogrillat/pi-precision-router/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/theogrillat/pi-precision-router/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/pi-precision-router)](https://www.npmjs.com/package/pi-precision-router)
[![npm downloads](https://img.shields.io/npm/dm/pi-precision-router)](https://www.npmjs.com/package/pi-precision-router)
[![Node](https://img.shields.io/node/v/pi-precision-router)](package.json)
[![TypeScript](https://img.shields.io/badge/types-TypeScript-3178c6)](tsconfig.json)
[![License](https://img.shields.io/npm/l/pi-precision-router)](LICENSE)

[**Why**](#-why) · [**Install**](#-install) · [**Use**](#-use) · [**How it works**](#-how-it-works)

</div>

---

## 🤔 Why

> **One model and one thinking level rarely fit every step of a session.**
> Hard reasoning deserves your strongest model; routine follow-ups after tool calls do not.

This extension asks TypeSafe Jev to choose a model and thinking level before each agent step, including follow-ups after tool calls. You define the candidates and your priorities; Jev picks among them.

---

## 📦 Install

Install the published [npm package](https://www.npmjs.com/package/pi-precision-router). Requires Pi 0.87.1+ and Node 22.19+. CI covers Pi 0.87.1 and 1.10.0.

```sh
pi install npm:pi-precision-router
```

🔑 For direct Jev routing (default), export your TypeSafe API key, start Pi, then run the setup skill:

```sh
export TYPESAFE_API_KEY="your-api-key"
```

```text
/skill:precision-router-setup
```

The agent discovers available providers and models, helps choose your model/effort roster, and asks before saving a global or project config. If Pi is already running, use `/reload` to discover the installed skill.

Prefer manual setup? Copy [the example config](examples/pi-precision-router.json) to `~/.pi/agent/pi-precision-router.json` and replace the placeholders.

---

## 🧭 Use

Routing starts enabled. Manual model selection does not pause routing.

| Command                          | Action                           |
| -------------------------------- | -------------------------------- |
| `/precision-router off`          | Pause routing.                   |
| `/precision-router on`           | Resume routing.                  |
| `/precision-router feedback on`  | Show per-turn routing decisions. |
| `/precision-router feedback off` | Hide per-turn routing decisions. |

Feedback commands override `notifyDecisions` for the current session without changing your config or pausing routing. A new session or extension reload restores the config default.

### Pause a provider

If you're close to your Claude limit and your roster contains only Anthropic and OpenAI, pause Anthropic to route only to OpenAI:

```text
/precision-router pause anthropic 5h
/precision-router pauses
/precision-router resume anthropic
```

The first command pauses every `anthropic` model for five hours. Use a positive whole number with `s`, `m`, `h`, or `d`. The second lists active pauses and local reset times. The third ends a pause early. Pauses apply across projects and restarts, separately from your config, in `~/.pi/agent/pi-precision-router-pauses/` (or under `PI_CODING_AGENT_DIR`). `openai` and `openai-codex` are separate providers.

While routing is on, a provider HTTP 429 or a recognized failed usage-limit response pauses that provider automatically. The router uses `Retry-After` or a recognized reset time, otherwise five minutes. For example, a failed Claude response saying `You've used 86%% of your weekly limit • resets Dec 21, 10pm (Europe/Paris)` pauses Anthropic until that Paris time. The router doesn't poll quotas or act on percentages in successful replies. Detection depends on the errors Pi exposes; some transports don't report HTTP headers.

On Pi 1.10, after Pi's own retries finish, a failed usage-limit request automatically continues with the first available unpaused provider in config order. The router omits the failed response from model context and keeps earlier tool results. It won't retry a provider that already failed during this run. Manual pauses only filter future choices. If the active provider is paused and classification fails, the router uses the first eligible model in config order, mapping the current effort label if configured or the first label otherwise. **If no eligible model remains, the router warns and leaves Pi's current model unchanged.** Pi may still send the request to that model.

### Configuration

There are no built-in model choices. Your config defines:

| Field             | Purpose                                                              |
| ----------------- | -------------------------------------------------------------------- |
| `models`          | Provider, model ID, description, and `effortMap` for each candidate. |
| `efforts`         | Effort labels and descriptions Jev chooses between.                  |
| `preferences`     | Your routing priorities.                                             |
| `classifier`      | Optional Pi-managed classifier (global config only).                 |
| `jevModel`        | TypeSafe evaluator model; defaults to `jev-latest`.                  |
| `notifyDecisions` | Show a notification for every routing attempt; defaults to `false`.  |

Each model's `effortMap` must cover every effort label and use thinking levels that model supports: `off`, `minimal`, `low`, `medium`, `high`, or `xhigh`. For models without reasoning, map every label to `off`.

> [!TIP]
> Project settings in `.pi/pi-precision-router.json` override global settings. Arrays and objects are replaced, not merged. Config is reread each turn. `PI_CODING_AGENT_DIR` overrides the global config directory.

---

## Optional: use Pi-managed authentication

On Pi 1.10.0, to use Pi's classifier registry instead of direct HTTP, add this field to your **global** router config:

```json
{
  "classifier": { "provider": "typesafe", "id": "jev-latest" }
}
```

Pi handles provider authentication. The router ignores `jevModel` in this mode. Choose a registered classifier that returns probabilities for all three choice questions (model, effort, benefit). If it fails or is unavailable, the router never retries via direct HTTP. Project configs cannot set `classifier`. Remove the field to restore direct Jev routing.

## 🔍 How it works

Before each agent step, the router sends the classifier a routing request and applies the chosen model and effort without confidence thresholds. Only configured, available, unpaused models can be selected. Missing configuration leaves your current settings unchanged. Invalid responses and classifier timeouts do too, except for the paused-provider fallback above.

The router checks every available candidate's effort map before sending any excerpts. An unsupported mapping skips routing for that step. For example, Pi 1.10.0 supports `low` through `xhigh` on GPT-6.3 Astra with both OpenAI providers, but not `off`.

The router waits up to two seconds for a decision. An already-started Pi model switch can take longer and cannot be cancelled by the extension.

Each routing request sends the classifier provider (TypeSafe by default) excerpts of your current request, recent messages (including tool results), system/project instructions, model descriptions, and preferences. Images and reasoning blocks are excluded.

> [!WARNING]
> **These excerpts may contain private code or instructions.** Use this extension only where sending that content to that provider is acceptable.

<div align="center">

<sub>Released under the [MIT License](LICENSE) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)</sub>

<a href="#top">⬆ Back to top</a>

</div>
