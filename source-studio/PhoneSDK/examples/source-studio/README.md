# Source Studio, phone app

Builds, keeps and runs widgets, and sends what they show to the glasses app `source_studio`.

- `plugin.js`, `app.js`, `pages.js`, `dom.js`: the app and its pages
- `runtime/`: widget format, validator, expressions, resolver, layout for the preview
- `services/`: requests, permissions, credentials, cache, companion
- `llm/`, `agent/`: AI providers and the agent
- `gallery/`: example widgets with saved example data
- `core/`: copies from the Core Library

Permissions: network, storage, messages to the glasses, connection events, location (only for widgets that ask for it).

Everything runs while the app is open. The SDK does not promise background work.
