# Architecture

```
 phone app (.mmpkg)                                   glasses app (.gmp)
 ┌──────────────────────────────────────────┐        ┌────────────────────┐
 │ pages, library, sharing                  │        │ one app for all    │
 │ agent ── llm adapters ──┐                │ drawing│ widgets: layout,   │
 │ runtime: spec, expressions, resolver ────┼─nodes─▶│ fonts, focus,      │
 │ services: permissions, cache, requests   │◀─input─┤ scrolling          │
 └───────────┬─────────────┼────────────────┘        └────────────────────┘
      sealed │             │ https
 ┌───────────▼───────────┐ ▼
 │ companion (optional)  │ AI provider, web services
 │ vault, proxy, feeds   ├────────▶ AI provider, web services, local AI
 └───────────────────────┘
```

## Decisions

**One glasses app draws every widget.** Widgets are JSON (`source.widget/1`), never code. Nothing is compiled or installed on the glasses when a widget is added.

**The phone computes, the glasses lay out.** The phone loads data, evaluates expressions and sends a small tree of drawing nodes. The glasses measure text with their own fonts and place everything. The phone has the same layout in JavaScript for its preview; `tests/glasses.test.mjs` compares both. Only changed nodes are sent.

**Expressions are a small language of their own** (`runtime/expr.js`): a parser and an evaluator with step limits. There is no `eval`, no methods and no access to JavaScript objects.

**The AI only builds.** It runs when a widget is made, changed or repaired. A finished widget loads and shows its data without any AI request.

**The agent has narrow tools** (`agent/tools.js`): search and read documentation, make an approved test request, write a definition, validate, preview, test and finish. It has no shell, no files and no free network access. Every result is checked by the same validator that checks imports.

**Providers have separate adapters** (`llm/adapters.js`), because their formats differ in tools, streaming, reasoning and usage. All turn into one form: parts, stop reason, usage. A future Memo Agent interface would be one more adapter. No provider or model is ever exchanged for another automatically.

**The companion is optional.** It exists for what a phone app cannot do: keep keys encrypted, reach services that refuse apps, reach the home network, and read the computer's own status.

## Folders

| Folder | Contents |
| --- | --- |
| `PhoneSDK/examples/source-studio/runtime` | format, validator, expressions, resolver, layout and painting for the preview |
| `…/services` | requests, permissions, credentials, cache, streams, connection to the companion |
| `…/llm`, `…/agent` | providers; agent loop, tools, research, test bench |
| `…/gallery` | example widgets |
| `…/core` | copies from the [Core Library](../../Core%20Library/) |
| `GlassSDK/examples/source_studio` | glasses app |
| `companion` | companion program and the MCP server for other agents |
| `tools`, `tests` | generators, live checks, tests |

## What the SDK does not allow

- There is no language model interface, and no documented way to use Memo Lab's agents.
- `gm.storage` is private to the app but not encrypted, so keys are never written there.
- Background execution and notifications are not promised. Widgets update and notify only while the phone app is open.
- Phone apps follow web rules: a service must allow requests from other origins, otherwise the companion is needed. Plain `http` to the home network may be refused by the phone, which has not been tested on an iPhone.
- Glasses apps have no network, no storage and two font sizes.
