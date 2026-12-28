# Source Shorts Player: release report, store images and checklists

`python3 build_assets.py` (needs Pillow) rebuilds the images. Nothing here is packaged with the plugin.

| File | Use | Size |
| --- | --- | --- |
| `phone-icon.png` | Phone app icon | 192 x 192, transparent |
| `glasses-icon.png` | Glasses launcher icon | 192 x 192, transparent |
| `promo.png` | Promotional image | 700 x 526 |
| `glasses-screenshot.png` | Glasses screen used in the promotional image | 600 x 350, transparent |
| `icons/*.svg` | Interface icons | 48 x 48 grid |
| `screenshots/` | Before and after, and the phone screens, from Chrome with the real glasses code; `glasses-studio.png` is from Plugin Studio | |

The glasses screenshot is a frame decoded by the glasses plugin, not a drawing. Sources, both CC0: [Empty cozy café](https://commons.wikimedia.org/wiki/File:Empty_cozy_caf%C3%A9_(Unsplash).jpg) and [Fountain in Ueno Park](https://commons.wikimedia.org/wiki/File:MOV_20240116_Fountain_in_Ueno_Park.webm).

## Release 1.2.1 (2026-12-27)

Only the name on the screens changed. The results below are from 1.2.0.

## Release 1.2.0 (2026-12-26): own video codec

GSV2 replaces the 1.1.0 codec. It is described in the [glasses README](../../../GlassSDK/examples/shorts_player/README.md). Measured on a Mac; **nothing here describes real Bluetooth, an iPhone or real glasses.** Both packages must be updated together (protocol 3.0).

### Same byte limit, old and new encoder

Similarity (SSIM) of the coded to the prepared picture and bytes used per frame, frames 15 to 90 of each clip, Automatic look.

| Clip | 1.1.0, limit 600 | 1.2.0, limit 600 | 1.1.0, limit 1200 | 1.2.0, limit 1200 |
| --- | --- | --- | --- | --- |
| Speaker | 0.915, 554 B | 0.939, 83 B | 0.929, 474 B | 0.943, 82 B |
| Speaker, square | 0.932, 467 B | 0.941, 86 B | 0.937, 430 B | 0.950, 87 B |
| Animation | 0.869, 587 B | 0.929, 279 B | 0.938, 953 B | 0.946, 305 B |
| Animation, washed out | 0.879, 583 B | 0.935, 233 B | 0.939, 863 B | 0.947, 229 B |
| Fast animation, wide | 0.681, 577 B | 0.761, 358 B | 0.807, 1041 B | 0.884, 602 B |
| Fast animation, tall | 0.653, 586 B | 0.737, 320 B | 0.809, 1005 B | 0.878, 546 B |
| Fast animation, dark | 0.799, 503 B | 0.825, 299 B | 0.888, 944 B | 0.891, 520 B |
| Test pattern | 0.973, 586 B | 0.965, 494 B | 0.983, 1176 B | 0.979, 841 B |

The signal-to-noise ratio is better on five clips and slightly worse on the fast and dark ones, where the old codec spent about twice the bytes.

[Comparison](screenshots/codec-before-after.png): 1.1.0, 1.2.0, not compressed; limit 600 bytes. Extracts, converted to gray and processed, from "WikiConference North America 2025 - Gabriel Abdul-Brooks" (CC BY 4.0) and "Big Buck Bunny Trailer" (Blender Foundation, CC BY 3.0).

### Modelled link, final code, the same eight clips

| Link KB/s | Average fps (slowest clip) | Sent KB/s | Similarity |
| --- | --- | --- | --- |
| 10 | 28.1 (25.8) | 6.3 | 0.933 |
| 20 | 29.4 (28.7) | 10.3 | 0.936 |
| 30 | 29.6 (28.5) | 12.9 | 0.945 |
| 45 | 29.6 (27.8) | 14.5 | 0.953 |
| 60 | 29.3 (27.4) | 15.9 | 0.957 |

No frames were lost. These clips are not the ones of the 1.1.0 table below, so the two tables cannot be compared line by line. Phone work is 6 to 7 ms per frame (about 4 before).

### Decoding work on the glasses

This is the price. The decoder needs about 0.3 to 2.3 million processor instructions per frame on average, up to 6 million for a key frame (counted on compiled RV32 code), many times the old one. The speed of the real processor is not documented. With modelled glasses that manage 90, 60, 45 and 30 million instructions per second, the player showed 30, 27, 26 and 22 fps in a demanding test, the slower ones with a quarter of the pixels.

### Checks

- All 431 PhoneSDK tests pass, 60 of them for this app. All pixels of the C decoder match the encoder. 30,000 damaged frames caused no crash (before the decoder was split into steps; a smaller test runs with every build).
- Chrome with the real glasses code: Wikimedia 29.1 fps, 27.3 KB/s, nothing lost, 0.2 s from swipe to moving picture. All features passed.
- Plugin Studio: 137.7 KiB peak memory (134.5 before), 25.8 KiB package. The first version decoded too slowly there: about 15 pictures per second with detailed video. Fitting the frames to the decoding speed brought 28.4, but with too coarse a picture. The final tuning is **not yet seen in Studio**; it was tested in Chrome and in simulation.

## Release 1.1.0 (2026-12-26)

The features are listed in the [phone README](../../examples/shorts-player/README.md). Everything below was measured on a Mac. **No figure here describes real Bluetooth, an iPhone or real glasses.**

### Speed before and after

Eight clips (speaker, animation, pouring liquid, map with text, dark, washed out, panning, square) through the real glasses code and a modelled link. Average frames per second, slowest clip in brackets. "Before" is the checkpoint `shorts-player-1.0.0-checkpoint`; "after" uses the Automatic look.

| Link KB/s | Before | After | Sent before | Sent after |
| --- | --- | --- | --- | --- |
| 10 | 25.9 (24.9) | 27.5 (26.8) | 8.2 | 8.2 |
| 20 | 28.9 (27.2) | 29.0 (27.2) | 17.1 | 16.1 |
| 30 | 29.0 (28.2) | 28.8 (27.8) | 23.5 | 23.6 |
| 45 | 28.8 (27.2) | 28.9 (27.6) | 33.1 | 32.9 |
| 60 | 28.6 (27.2) | 28.8 (27.6) | 41.6 | 41.5 |

No frames were lost. Phone work per frame rose from about 3.4 to 4.1 ms at 30 KB/s and above. Similarity of the coded to the prepared picture fell by about 0.01 to 0.02, because the prepared picture holds more contrast.

Plugin Studio: 26-28 fps and 134.5 KiB with tall videos (1.0.0: 27-28 fps, 133.6 KiB). The glasses package uses 17.1 KiB (15.3 before).

Tried and dropped: sending fewer frames on slow links (at 10 KB/s 15 instead of 26 fps, and no better pictures), and dithering on the phone (worse coding, up to 2.4 times the flicker). Dithering stays in the glasses decoder.

### Looks

Average of the eight clips at 45 KB/s. "Edges in daylight" is the share of the original's edges that keep enough contrast when bright surroundings shine through. It is a model, not a test with people.

| Look | Edges in daylight | KB/s | Flicker | Processing |
| --- | --- | --- | --- | --- |
| Unprocessed | 0.58 | 32.0 | 0.031 | 0.2 ms |
| Natural | 0.67 | 31.9 | 0.026 | 0.2 ms |
| High contrast | 0.83 | 36.5 | 0.035 | 1.2 ms |
| Sharp | 0.76 | 35.7 | 0.030 | 0.8 ms |
| Automatic | 0.78 | 35.5 | 0.031 | 0.9 ms |

Pictures: [wide clips](screenshots/picture-looks-wide.png), [tall clip](screenshots/picture-looks-portrait.png). Extracts, converted to gray and processed, from Wikimedia Commons: "WikiConference North America 2025 - Gabriel Abdul-Brooks" (CC BY 4.0), "Big Buck Bunny Trailer" (Blender Foundation, CC BY 3.0), "GL Map tuto-exchange maps-roads" (CC BY-SA 4.0), "Louche effect grapefruit-cello" by Grendelkhan (CC BY-SA 3.0). The two comparison images are shared under CC BY-SA 4.0.

### Regression report

- PhoneSDK tests: all pass, 56 of them for this app. They cover damaged subtitles, settings and library data, failed and cut-off downloads, lost connections, restarts and old settings.
- Five simulated minutes of constant skipping with stalls and lost connections: passed.
- Chrome with the real glasses code: introduction, all settings, captions, pause menu, like, save, download, playing offline with the video site blocked, hiding a person, smart crop, speed and fast skipping. Live: My feed 24, Wikimedia 28, Bluesky 29, PeerTube 23 fps (it depends on the clip).
- Plugin Studio: start, pause menu, scroll in the menu, Automatic look, PeerTube, settings kept from 1.0.0. It exposed glowing noise around subjects on black, now fixed and tested.
- Not seen in Studio: captions, the menu over a wide video, smart crop, downloads and the glasses button.
- Studio sometimes shows a blank phone after **Refresh repository**. Its logs show the same with 0.1.0 and 1.0.0; refreshing again helps.

### Known limitations

- See "Not possible with this SDK" in the phone README.
- Smart crop is a simple method, not real face recognition, and enlarges wide videos only moderately.
- The caption service has not been tried with a real provider.
- Downloads use the web view's storage, which iOS may clear when space is low.

## Design checklist

"Test" means an automated check, "seen" means looked at in a browser.

| Requirement | State | Evidence |
| --- | --- | --- |
| Glasses UI stays in 600 x 350; nothing clipped, overlapping or on a portrait video | Done | Test, with estimated glyph widths |
| System fonts, measured, 150% line height | Done | Host font handles; checked with the real font in Plugin Studio on the screens listed below |
| Interface levels 0, 1, 4, 10, 15; full range for video | Done | Test |
| 28 x 28 icons inside their drawing areas, one stroke width | Done | `generate_icons.py` checks the 22-pixel limit |
| 20 px list spacing, 20 x 10 px card padding, outlined focus | Done | Test, code |
| Loading, playing, paused, empty, failure, disconnected, end of feed | Done | Test |
| Only the video while playing | Done | Test |
| Ring, press, double press, calls and exit unchanged | Done | Test |
| Phone colors, type scale, radii and spacing from tokens | Done | `tokens.css`, seen |
| MiSans on the phone | Partly | Named first in the font list, not bundled: whether the MemoMind app provides it, and whether it may be redistributed, is not confirmed |
| Phone icons 48 grid, 40 safe area, 4 px stroke | Done | `icons.js`, seen |
| Diagnostics only under Advanced | Done | Seen |
| Actions shown as done only after the glasses confirm | Done | Test |
| Store icons and promotional image to the given sizes | Done | `build_assets.py` checks the safe area |

Exceptions to the color palette: the pocket cover and the area around a video are black.

## Before submitting

In Plugin Studio (done 2026-12-26, simulator only, not hardware):

- 27-28 fps, 133.6 KiB peak RAM, 15.3 KiB ROM (0.1.0: 27 fps, 133.5 KiB, 8.5 KiB).
- Version 1.1.0 is covered in the regression report above. The rest of this list is about 1.0.0.
- Seen with the real font, nothing clipped: welcome, loading, just started, playing, paused, ready to watch, phone not responding.
- Worked: ring scroll next and previous, ring Back to exit, pause and resume from the phone, pocket mode, settings, advanced, reopening either app.
- Not seen there, covered only by automated tests: no videos, failure, end of feed, wide videos, buffering, disconnected, and the glasses button (Studio did not register simulated clicks on it).

On real glasses and an iPhone:

- Installation, start, stop and restart; update from an older version.
- Text sharpness, brightness and edge visibility while worn.
- Frame rate, Bluetooth speed and delay: **Settings > Advanced > Run benchmark**.
- Decode time, draw time and "Decoding work" on the same page while a detailed video plays. This shows whether the glasses are fast enough for full size.
- Sound timing on the audio route you use.
- Every ring gesture, triple press, head gestures, and the pause menu with your ring.
- Each look indoors and outdoors in daylight; captions in both sizes.
- Smart crop, 1.5x speed and a downloaded video in airplane mode with Bluetooth on.
- Whether downloads survive closing the app and restarting the phone.
- Fewer frames below 20% battery, and a session reminder.
- A phone call, a Bluetooth drop, a locked phone, Low Power Mode, and 30 minutes of playback for heat and battery.

For the submission:

- The submission form and review rules: neither this repository nor the public documentation describes them.
- Your own app ID. `com.memomind.example.shorts-player` is an example ID, used in both manifests.
- The name. "Shorts" is closely tied to YouTube, so check it, or choose another, before publishing.
- A privacy policy, support contact and description, if asked for. The app sends topics, interests and followed names to the chosen video sources; likes, history and settings stay on the phone; an optional caption service receives videos.
- How moderation is judged: the sensitive filter relies on labels and titles, and Wikimedia Commons has no such labels.
- English only; other languages are not translated yet.
