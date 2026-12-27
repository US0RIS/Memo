# Source Web Browser 1.0.4

A web browser for MemoMind One glasses: the phone loads and simplifies pages, the glasses show them. A ring or the glasses button scrolls, follows links and types.

Tested on a Mac only (Plugin Studio, Chrome, Apple's web engine and simulations), not yet on real glasses, an iPhone or a ring.

Most sites cannot be loaded directly by a phone app. For those the browser can use the reader service Jina (`r.jina.ai`), which sees the addresses you visit and is off until you agree to it. An optional helper program on your own computer is the alternative.

## Install

Ready-made packages are in [packages](packages/). Install these two together: phone app 1.0.4 and glasses app version 2.

- `web-browser-1.0.4.mmpkg`: phone app
- `web_browser-2.gmp`: glasses app

## Source

The folders match the [MemoMind Plugin Open Platform SDK](https://github.com/memomind-open/plugin-open-platform), which is needed to build and test. Copy `GlassSDK` and `PhoneSDK` over a copy of the SDK (made with commit `56b1f10`):

```sh
git clone https://github.com/memomind-open/plugin-open-platform.git
cp -R GlassSDK PhoneSDK plugin-open-platform/
cd plugin-open-platform
python3 GlassSDK/build.py build --example web_browser
cd PhoneSDK && npm ci
node tools/build-mmpkg.mjs examples/web-browser dist/web-browser-1.0.4.mmpkg
node --test tools/test/web-browser.test.mjs
```

- [Phone app](PhoneSDK/examples/web-browser/README.md): features, how pages load, limits
- [Glasses app](GlassSDK/examples/web_browser/README.md): controls and protocol
- [Release report](PhoneSDK/publish/web-browser/README.md): measurements, known limits, checklists
