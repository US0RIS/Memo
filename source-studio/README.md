# Source Studio 1.0.0

Widgets for MemoMind One glasses, made by describing them. You name a service and say what you want to see. An AI model of your choice reads the service's documentation, builds the widget, tests it and shows a preview. You approve its permissions, and it runs on the glasses without further AI requests.

Tested on a Mac only, not yet on real glasses, an iPhone or a ring. The [release report](PhoneSDK/publish/source-studio/README.md) says what was tested and how.

- **Bring your own AI:** Anthropic, OpenAI, Google Gemini, any OpenAI-compatible service, or a local model with Ollama or llama.cpp
- **Change with words,** compare versions, go back, repair a widget when its service changes
- **Ten examples** that need no AI: weather, GitHub, developer dashboard, local AI, system monitor, news, calendar, aircraft, Home Assistant, earthquakes
- **Permissions** for every host, for the home network and for anything that changes something
- **Sharing** as a file without keys or personal data

## Install

Ready-made packages are in [packages](packages/). Install both:

- `source-studio-1.0.0.mmpkg`: phone app
- `source_studio-1.gmp`: glasses app

In MemoMind Plugin Studio, select **Source Studio** and scan the QR code with the MemoMind app. Then see [Setup and help](docs/SETUP.md).

## Companion

An optional program for your own computer. It keeps keys encrypted, reaches services that refuse phone apps, and offers local models and the computer's status. It needs Node.js 20 or newer:

```sh
node companion/source-companion.mjs start --lan
```

## Documents

- [Setup and help](docs/SETUP.md), [AI providers](docs/PROVIDERS.md)
- [Writing widgets by hand](docs/AUTHORING.md), [format](docs/FORMAT.md), [schema](docs/source.widget-1.schema.json)
- [Architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md)
- [Release notes](docs/RELEASE-NOTES.md), [local models compared](docs/LOCAL-MODELS.md)
- [Release report](PhoneSDK/publish/source-studio/README.md): results, compatibility, limits, hardware checklist

## Build and test

The folders match the [MemoMind Plugin Open Platform SDK](https://github.com/memomind-open/plugin-open-platform) (made with commit `56b1f10`):

```sh
git clone https://github.com/memomind-open/plugin-open-platform.git
cp -R GlassSDK PhoneSDK plugin-open-platform/
export GM_SDK=$PWD/plugin-open-platform
node --test --test-force-exit tests/*.test.mjs
cd plugin-open-platform
python3 GlassSDK/build.py build --example source_studio
cd PhoneSDK && npm ci
node tools/build-mmpkg.mjs examples/source-studio dist/source-studio-1.0.0.mmpkg
```

`tools/try-gallery.mjs` loads the examples with live data. `tools/try-agent.mjs` runs the agent with a real model.
