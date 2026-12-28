# Source Shorts Player (phone)

Streams short online videos to MemoMind glasses: grayscale picture on the lenses, sound from the phone's audio route, browsing with the glasses button or a ring. Needs the [glasses plugin](../../../GlassSDK/examples/shorts_player/README.md).

## Feeds

| Feed | Needs | Notes |
| --- | --- | --- |
| My feed (default) | Nothing | A mix of the sources chosen in Settings |
| Wikimedia Commons | Nothing | Openly licensed portrait videos; author and license are shown |
| Bluesky | Nothing | Popular videos, the top 100 for a topic, or all videos of an `@account` |
| PeerTube | Nothing | Short videos from independent sites, vertical ones first; author, site and license are shown |
| Pexels | Your free API key | Stock clips, portrait filter |
| My links | Direct `https` video links or a `.json` list | The host must allow cross-origin reads (CORS) |
| Videos on this phone | Files | |

Commons offers WebM and MOV. WebKit, used by iPhone and Desktop Studio on a Mac, plays the WebM files but does not let a page read their pixels, so the player switches to MOV there.

Bluesky is read without signing in. Signed-out search gives one page of 100 and refuses the next, so a topic ends there; without a topic the feed continues with the public Discover feed. Labelled posts (adult, graphic) and authors who opted out of signed-out viewing are left out; unlabelled ones can get through. The files are the uploaded MP4s from each author's own server, which sees the phone's IP address. `searchPostsV2` is not a documented promise: if Bluesky closes it, topics stop working and the feed falls back to Discover.

PeerTube videos are found through the public index [Sepia Search](https://sepiasearch.org), then loaded from the site that hosts each one, so that site sees the phone's IP address. Videos marked sensitive are left out, but every site moderates itself and unmarked ones can get through. The feed also leaves out videos whose site is down, refuses cross-origin reads, or stores the sound in a separate file. Without a topic it mixes everyday topics.

TikTok, YouTube and Instagram are not feeds: their players run in cross-origin frames whose pixels a web page cannot read.

## What it does

| Area | Details |
| --- | --- |
| Picture (`picture.js`) | Looks: Automatic, Natural, High contrast, Sharp. Noise reduction, tone curve with protected blacks and highlights, local contrast, sharpening and scene cuts. Separate from Smoothness, which chooses between detail and frame rate |
| Framing (`framing.js`) | Whole picture, Smart crop, Fill. Smart crop follows skin-colored areas, movement and detail. It uses the browser's face detector where there is one; iPhones have none, so a hand can be taken for a face. Text at the bottom widens the view again |
| Captions (`captions.js`) | Subtitle files from PeerTube, Bluesky and Wikimedia. Most Bluesky videos have none. Hidden when text stays at the bottom of the picture |
| Caption service | Off by default. Sends videos without captions to an address and key you enter under Advanced (OpenAI-style `audio/transcriptions`). Tested only with a stand-in, not a real service |
| Recommendations (`recommend.js`) | Likes, dislikes, time watched, skips, rewatches, people followed, language, length, source and age. Every fourth video ignores the profile, neighbours differ, repeats are removed, and "This video" says why it was chosen. Runs on the phone and can be turned off or forgotten |
| Library (`library.js`) | Saved, liked, history, offline, people followed or hidden, and your own feeds |
| Offline (`offline.js`) | Only where the source allows it: Wikimedia, Pexels, and PeerTube videos marked downloadable. Not Bluesky, which does not say. Credit is kept. Limit of 100 MB to 1 GB; the least recently played go first |
| Playback | Speed 0.75 to 2, position, up to two videos loaded ahead for people who skip, sound timing per source, reminders, data saving, and fewer frames when the glasses are below 20% |
| Filters | Sensitive videos hidden by default, language filter, words, single videos and people. Unlabelled videos can still get through |

Settings of earlier versions are read and repaired by `settings.js`.

"Playing on your glasses" appears only after the glasses report the current video, its state and a drawn picture. When the glasses are lost, suspended or show a call, the video pauses, and continues if that took less than a minute. Closing the app on the glasses pauses it until you press play.

The watch screen stays rendered under the others, because browsers stop delivering frames of a hidden video. `tokens.css` holds the MemoMind design tokens. The release report and store images are in `PhoneSDK/publish/shorts-player`, outside the package.

## Not possible with this SDK

- Recognising speech on the phone: the SDK has no such function, and its microphone access is for the glasses' microphone, not a video's sound.
- Knowing whether an iPhone is on Wi-Fi. The app asks before a download instead.
- Reading the phone's battery. Only the glasses' level is known.
- Playing on after the phone is locked: iOS can suspend web pages.

## Pocket use

Start a feed, tap **Pocket mode**, and leave the phone unlocked with the app open. The cover ignores touches until held for one second. iOS can suspend web pages when the phone is locked, so locking may stop the video.

## How it works

`player.js` rotates three video elements so the next video is already buffering. `link.js` encodes a frame only when the link has room, lowers picture detail before frame rate, and does not send a picture that has not changed. The glasses clock is synchronised by ping, each frame carries its due time, and Web Audio delays the sound by the same amount.

## Tests

```sh
node --test PhoneSDK/tools/test/shorts-player*.test.mjs            # needs a C compiler; SHORTS_SOAK=5 for five simulated minutes
PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs CHROMIUM_EXECUTABLE=/path/to/chrome \
  node PhoneSDK/tools/verify-shorts-player-browser.mjs commons 60  # or: features, sync, mix, bluesky, peertube, links
node PhoneSDK/tools/bench-shorts-picture.mjs <clips> <output> off,natural,contrast,sharp,auto 45   # needs ffmpeg
node PhoneSDK/tools/bench-shorts-link.mjs <clips> <result.json> 10,20,30,45,60 after=PhoneSDK/examples/shorts-player
```

The tests and the link benchmark run the actual glasses C code on a computer with a modelled link. They show that the software works; they do not measure Bluetooth, the iPhone or the glasses.

## Benchmark on real glasses

1. Start a feed and let it play for 20 seconds.
2. Open **Settings > Advanced**, choose **Real glasses**, tap **Run benchmark** and keep the phone still for about one minute.
3. Copy the result text. Repeat once with Wi-Fi off (cellular data only), and once with the phone in a pocket.

It records shown frames per second, skipped and lost frames, encode, decode and draw time, Bluetooth throughput by message size, round trip, full-screen and video-area draw rate, and the largest free memory block.
