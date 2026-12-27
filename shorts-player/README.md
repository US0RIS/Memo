# Source Shorts Player 1.2.0

Plays short online videos on MemoMind One glasses: the phone streams the video and plays the sound, the glasses show the picture. A ring or the glasses button changes videos.

Tested on a Mac only (Plugin Studio, Chrome and simulations), not yet on real glasses. The final 1.2.0 tuning has not been checked in Plugin Studio.

## Install

Ready-made packages are in [packages](packages/). Always use both from the same version.

- `shorts-player-1.2.0.mmpkg`: phone app
- `shorts_player-1.2.0.gmp`: glasses app

## Source

The folders match the [MemoMind Plugin Open Platform SDK](https://github.com/memomind-open/plugin-open-platform), which is needed to build and test. Copy `GlassSDK` and `PhoneSDK` over a copy of the SDK (made with commit `56b1f10`):

```sh
git clone https://github.com/memomind-open/plugin-open-platform.git
cp -R GlassSDK PhoneSDK plugin-open-platform/
cd plugin-open-platform
python3 GlassSDK/build.py build --example shorts_player
cd PhoneSDK && npm ci
node tools/build-mmpkg.mjs examples/shorts-player dist/shorts-player-1.2.0.mmpkg
node --test tools/test/shorts-player*.test.mjs
```

- [Phone app](PhoneSDK/examples/shorts-player/README.md): features, video sources, limits
- [Glasses app](GlassSDK/examples/shorts_player/README.md): controls, protocol, video codec
- [Release report](PhoneSDK/publish/shorts-player/README.md): measurements, known limits, checklists
