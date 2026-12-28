# Source Shorts Player (glasses)

Receives a live video stream from the [phone plugin](../../../PhoneSDK/examples/shorts-player/README.md), shows each frame at its due time through the direct framebuffer, and sends browse controls back. Sound plays on the phone's audio route; the glasses ABI has no audio output.

Build: `python3 GlassSDK/build.py build --example shorts_player`

## Screens

The video has the display to itself. Title and credit show for three seconds when a video starts and again while it is paused, beside the picture and never on it. A stall is mentioned after 0.6 s. A press is never announced as done: if the phone has not answered after 1.2 s the glasses say so.

| State from the phone | Shown |
| --- | --- |
| idle, loading, empty, failed, end, blocked | One icon, one line, one hint, and "Hold to exit" |
| playing | Only the video, and captions when there are any: beside a tall video, on a strip under a wide one |
| buffering, loading the next video | A small status beside the last picture |
| paused | Title, credit and a menu: Play, Next video, Like, Save, Dislike, Not for me, Exit. If the menu is turned off, what the button does |
| no phone, or none heard for 6 s | "Phone disconnected" or "Phone not responding" |

Wide videos fill the display, so their status is a small card in the middle. Text uses the Host's MiSans fonts, measured before layout, at 150% line height. Interface levels are 0, 1, 4, 10 and 15; video uses all 16. `generate_icons.py` draws the 28 x 28 icons in `icons.h`; firmware without LVGL image support shows the text alone.

## Controls

| Action | Glasses button | Ring, remote or keyboard | Head (optional) |
| --- | --- | --- | --- |
| Next | Double press | Wheel down, Down, Right, Page Down, Next | Turn right |
| Previous | Triple press (needs firmware support) | Wheel up, Up, Left, Page Up, Previous | Turn left |
| Pause or resume | Press | Select, Play/Pause, tap | Nod |
| Exit | Long press | Back, Home | |

In the pause menu, a double press or a scroll moves the outline and a press chooses. Holding always exits.

Audit against the SDK headers: press, double press and hold need nothing special. `TRIPLE` exists but depends on the firmware and must not be the only way to do something, so Previous is also a scroll up and a button on the phone. Nod and head turns are documented events and stay optional; head raise and lower are not used, to stay clear of system functions.

One swipe can arrive as several wheel steps, so scrolling is limited to one video per 350 ms. How a particular ring reports its gestures has to be checked on the device; the phone app shows the last control received.

## Protocol `gm.shorts-player` 3.0

Channels: `0x5356` to the glasses, `0x5357` to the phone. Little endian. Header: `version u8, op u8, epoch u16, sequence u32`. The field layouts are in `protocol.js` and `shorts_player.c`; both sides must change together.

- `FRAME` carries a GSV2 picture with size, scale, key flag and the due time in glasses milliseconds. Frames of another epoch are ignored. After a gap or decode error the glasses drop frames until a key frame and set `needKey` in the report.
- `OPEN` and `STATE` carry a state code, and every report returns it with the epoch. The phone treats a change as done only then, and repeats a message that got lost.
- `CAPTION` carries a due time, a size flag and up to 200 bytes of text; an empty text ends it. `MARKS` says whether the video is liked or saved, so the menu shows only what the phone has confirmed.
- Reports are sent every 100 ms while playing: queue, arrival slack, received, presented, skipped, dropped, decode and draw time, and the battery level.

## The GSV2 codec

Made for this screen: 16 green levels, small pictures, little memory. `codec.js` encodes, `gsv_decode.h` decodes, and a test compares every pixel of the two.

- The reference picture has 8 bits per pixel. It is dithered to 16 levels only when it is drawn, so no bits are spent on dither patterns.
- 16x16 macroblocks: unchanged, moved, moved with a correction, or predicted from their neighbours. Quarter-pixel motion for the whole block or its four quarters, at most 31 rows up. Diagonal positions are bilinear.
- 8x8 or 4x4 integer transform, adaptive binary range coder whose statistics carry over between frames, deblocking in the loop.
- The finest quantiser is just under one level of the display. More precision would not be visible.
- Still areas get sharper with spare bytes. A picture that did not change costs one byte.
- An 8-bit mark ends each frame. A damaged frame passes it about once in 256.

The decoder works in rows of 16 lines. `on_loop` stops after an estimated 3 million instructions and decodes one frame ahead, because Plugin Studio aborts a call at about 5 million and a real display task should not be blocked either. Pictures shown at double size are interpolated, unless drawing takes more than 14 ms.

The phone fits its frames to the decoding speed. It uses the busy time from the reports, or the number of late pictures if the clock does not show any (as in Studio). It then sends fewer bytes, prefers unchanged blocks, and finally sends a quarter of the pixels.

Memory: a 24-48 KB queue and one picture of 8 bits per pixel plus three spare rows of macroblocks, allocated in blocks of four rows (about 76 KB for 192x344).
