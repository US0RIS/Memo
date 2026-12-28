# Source Web Browser 1.0.5: release report

New in 1.0.5 (glasses app version 3): only the name on the screens. The results below are from 1.0.4.

Use phone app 1.0.4 with glasses app version 2 (with version 1 everything works, but there is no outline). New in 1.0.4: backgrounds are not drawn at all, and the glasses app (version 2) draws an outline around the window. New in 1.0.3: YouTube search, channel and video pages show their lists (videos do not play); ESPN headlines from its public feeds; white backgrounds and bright pictures are dimmed (can be turned off). New in 1.0.2, for Visual: stylesheets load when a short address leads to `www` (in Apple's web engine they hung and the page was drawn bare), one stuck stylesheet no longer blocks the rest, words waiting for a script to fade them in are shown, words over pictures get a dark ground, and menu and search buttons get their icon. Checked in Apple's web engine with the front pages of Apple, CNN, Stripe, Microsoft, Nike and GitHub. ESPN articles and Tesla refused the reader service; ESPN opened through the computer helper, Tesla refused that too. New in 1.0.1: New York Times headlines from its public feeds, and robot-check pages are reported as blocked on every route instead of shown as the page.

Everything here was measured on a Mac. **Nothing has run on real glasses, an iPhone or a ring.**

## Evidence

| Check | Where | Result |
| --- | --- | --- |
| 25 browser tests: layout, picking, typing, head cursor, calls, damaged messages, slow links, reconnects, privacy rules | Phone code with the real glasses C code, memory checks on | Pass |
| 431 other PhoneSDK tests, `npm run check` | Node | Pass |
| Feature run: find, forms, tabs, private tabs, bookmarks, Visual links, sign-in through the helper | Chrome, practice site, simulated 30 KB/s link | Pass |
| Page loading, views and drawing of five live sites | Apple's web engine on macOS | Pass; a sixth (Stack Overflow) refused and was reported |
| Pairing metadata | `check_pair.py --delivery` | Pass |
| Introduction, start page, Reader, Interactive, Visual, links, menu, ring typing, phone settings and tabs | Plugin Studio, live Wikipedia pages, reader service off | Pass: 28 fps display loop, 142.1 KiB peak memory in Visual, no errors in the glasses or phone log |
| Reader service, sign-in, running a find, head cursor, voice, private tabs, hold to close | Plugin Studio | **Not tried there** |
| Real glasses, iPhone, ring, Bluetooth keyboard | | **Not done** |

## Live sites

Chrome, simulated 30 KB/s link, one to three runs each on 26 December 2026.

| Site | Opens in | Loaded through | Page load |
| --- | --- | --- | --- |
| Wikipedia | Reader | Directly | 0.2-1.0 s |
| GitHub project | Reader | Directly | 0.8-1.0 s |
| react.dev | Interactive | Directly | 0.2 s |
| NPR | Interactive | Directly | 3.4 s |
| BBC News | Interactive | Reader service | 0.7-0.8 s |
| The Guardian | Interactive | Reader service | 2.6 s |
| AP News | Interactive | Reader service | 2.4 s |
| NASA | Interactive | Reader service | 0.5-0.8 s |
| Hacker News | Interactive | Reader service | 0.5 s |
| MDN | Reader | Reader service | 0.7 s |
| Project Gutenberg | Reader | Reader service | 0.6 s |
| Bing search | Interactive | Reader service | 0.8-0.9 s |
| Reddit, Stack Overflow, DuckDuckGo | - | Refused the reader service | - |

BBC builds its styles with scripts, which are lost on the way, so Visual shows it with a plain style.

## Speed on a simulated link

Time until a full screen is on the glasses after the page is ready.

| Link | Text | Visual (BBC page) | Slowest scroll step, text / Visual |
| --- | --- | --- | --- |
| 10 KB/s | 0.24 s | 1.30 s | 0.02 / 1.46 s |
| 20 KB/s | 0.22 s | 0.94 s | 0.02 / 0.02 s |
| 30 KB/s | 0.20 s | 0.80 s | 0.02 / 0.02 s |
| 60 KB/s | 0.20 s | 0.68 s | 0.02 / 0.02 s |

Scrolling one step every 0.4 s or slower. The link model sends one message at a time with 25 ms delay each way; real Bluetooth will differ.

## Approaches compared

Bytes for one 600 x 350 screen of real pages:

| Approach | Size |
| --- | --- |
| Text laid out by the glasses (Reader, Interactive) | about 0.4 KB |
| Own strip coder, 16 levels (Visual) | 7.5-16.2 KB |
| Own strip coder, 4 levels | 3.9-9.0 KB |
| SDK LZ4 | 10-33 KB |

So text is sent as text, and pictures as strips that the glasses keep. An unchanged page sends nothing.

Glasses package 19.8 KB, static memory 5.1 KB, peak working memory 140 KB in Visual (native test host). Plugin Studio showed (glasses app version 1) 18.5 KiB ROM and a 142.1 KiB peak.

The Studio check found two text faults, both fixed: phonetic letters the glasses font lacks left gaps and now become ordinary letters, and a separator left alone on a line is dropped.

## Before using it on real glasses

1. Text size and contrast, and Visual's smallest letters.
2. Ring scroll direction, press and back. Settings shows the last control received.
3. Speed: Settings, Measurements, after opening a long page in Visual.
4. Head cursor direction and drift; the axes are assumptions.
5. Bluetooth keyboard keys.
6. Whether the phone app reaches a computer running the helper.
7. Pocket mode for ten minutes.

## Before publishing

- An app ID of your own; `com.memomind.example.web-browser` is an example ID.
- A privacy text naming Jina and weserv.nl, and a check of their terms for a public app.
- MemoMind's own review rules, which are not public.

## Pictures

`screenshots/glasses-*.png` are drawn by `build_assets.mjs` from positions reported by the glasses app. The letters use a stand-in font. `phone-*.png` are captures from Chrome.
