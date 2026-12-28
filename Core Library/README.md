# Source Core Library

Shared building blocks for MemoMind One apps, taken from [Source Shorts Player](../shorts-player/) and [Source Web Browser](../web-browser/). `phone/` is for the phone app (JavaScript), `glasses/` for the glasses app (C headers).

**Nothing here has run on real glasses, a real iPhone or a real ring yet.** Everything below was tested on a Mac only.

| Area | Phone | Glasses |
| --- | --- | --- |
| Bluetooth transport | `transport/message` message frame · `transport/clock` clock sync · `transport/rate` adapts to the speed of the link · `transport/outbox` sends one message at a time, urgent ones first | `mc_bytes.h` the same message frame, safe text copying |
| Compression | `compression/video` adaptive video codec · `compression/strip` lossless page strips | `mc_video.h` and `mc_strip.h` decoders · `mc_picture.h` picture memory |
| Image processing for a see-through display | `image/video-picture` contrast, noise and sharpness for video · `image/still` clears plain backgrounds, 16 levels, packing | drawn with dithering in `mc_video.h` |
| Drawing | | `mc_ui.h` boxes, labels, measured text, window outline · `mc_draw.h` direct painting, focus frame, pointer |
| Ring, button and gestures | | `mc_input.h` one list of inputs for all of them, scroll steps, keyboard, head pointer |
| Phone interface | `ui/tokens.css`, `ui/components.css`, `ui/icons`; see `ui/preview.html` | |
| Diagnostics and benchmarks | `diagnostics/stats` rates and timings · `diagnostics/benchmark` round trips, throughput, reports, comparison | `mc_stats.h` timings, largest free memory block |

## Use it in an app

An app package can only contain files from its own folder, so each app keeps a copy in `core/`. `add.mjs` copies the modules you name and whatever they need:

```sh
node "Core Library/add.mjs" phone   path/to/phone-app   transport/outbox transport/message ui/components
node "Core Library/add.mjs" glasses path/to/glasses-app mc_ui mc_input
node "Core Library/add.mjs" check   path/to/app     # is the copy current?
node "Core Library/add.mjs" update  path/to/app     # refresh it; stops if the copy was edited
```

```js
import { Outbox } from './core/transport/outbox.js';
import { message, parse } from './core/transport/message.js';
const outbox = new Outbox({ send: bytes => gm.plugin.sendMessage(CHANNEL, bytes), next: () => nextPieceOrNull(), onLost: showDisconnected });
outbox.push(message(HELLO).bytes);   // call outbox.connected() when the glasses answer
```

```c
#include "core/mc_input.h"
static void on_input(void *context, const gm_plugin_input_event_t *e) { use(context, mc_from_event(e)); }
```

`example/glasses` is a small glasses app that uses every header. The tests play the phone's part; there is no phone app for it.

## What is proven, and what is new

- **Unchanged from the apps** (a test compares them): both codecs and their decoders, video picture processing and the design tokens.
- **Split out of app code and generalised:** everything else. The logic comes from the apps, but these versions are only covered by the tests here.
- **The two apps do not use this folder yet.** They still carry their own code.

## Tests

```sh
GM_SDK=/path/to/plugin-open-platform node --test "Core Library/tests/library.test.mjs"
```

Without `GM_SDK` the glasses tests are skipped. With it, the example app is compiled natively with memory checks and driven with messages, ring input, calls and memory shortages; decoded video and strips are compared with the encoder pixel by pixel. To build the example for the glasses, copy `example/glasses` to `GlassSDK/examples/core_demo`, add the modules, and run `python3 GlassSDK/build.py build --example core_demo`.

## Good to know

- Bright is opaque and black is transparent: leave backgrounds black and draw the window outline.
- A Host call on the glasses must stay short. Large video frames have to be decoded a few rows per loop (see `mc_picture_decode`).
- The glasses have no C library and no 64-bit division, and a large `= {0}` needs `memset`.
- Unconfirmed until real hardware: which gestures a ring sends, the axes of the head pointer, and real Bluetooth speed.
- Benchmark reports must say `simulator` or `glasses`, and the two are never compared.

## Not in here

Source Shorts Player's estimate of how much decoding the glasses can keep up with, and its frame scheduling, are tied to that app's own reports and stay there. So do video sources and page layout.
