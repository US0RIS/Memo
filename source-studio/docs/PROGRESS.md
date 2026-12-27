# Source Studio: plan and progress

Working notes, so that the work can be picked up at any point. Newest state at the top of each list.

## Decisions
- One glasses app draws every widget. Widgets are JSON (`source.widget/1`), never code.
- The phone evaluates data and expressions and sends a small tree of drawing nodes; the glasses lay it out with their own fonts. The phone has the same layout in JavaScript for the preview; a test compares both.
- Expressions: own parser and evaluator with step limits, no `eval`.
- AI providers: the phone calls them directly (all large ones allow it, checked with preflight requests on 2026-12-27). Keys stay in memory only. With the companion, keys are in its encrypted vault and never reach the phone again.
- Local models go through the companion: Ollama refuses requests from other origins.
- The companion is one Node program without dependencies. Requests are sealed with AES-GCM using a key agreed by a one-time pairing code, because the address is plain http on the home network.

## Verified limits of the SDK
- No language model API, no secure storage, no notifications while the phone app is closed, no background execution promised.
- Glasses apps have no network, two font sizes, no storage.
- WebSocket through the SDK is `wss` only.

## Order of work
1. [x] expressions, specification, validator, resolver, layout
2. [x] service engine: permissions, credentials, cache, retries
3. [x] glasses runtime and link
4. [x] companion: vault, pairing, proxy, telemetry
5. [x] AI adapters
6. [x] agent, tools, prompts, budgets
7. [x] phone app
8. [x] example widgets
9. [x] editing, versions, repair, sharing
10. [ ] Plugin Studio check: someone has to choose Source Studio in its list. All else is done, see the release report
