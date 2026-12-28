# Source Web Browser (phone)

A web browser for MemoMind glasses. The phone loads and prepares pages; the [glasses plugin](../../../GlassSDK/examples/web_browser/README.md) lays out text, scrolls, picks links and takes text entry, so the phone can stay in a pocket.

## Views

| View | What it does |
| --- | --- |
| Reader | The article, reflowed by the glasses, with headings, links and pictures |
| Interactive | Every link, menu, search box, field and button as one list |
| Visual | The page's own layout, drawn in 16 green levels, with links that can be picked |

By default the page decides: articles open in Reader, front pages, search results and forms in Interactive. A choice made for a site is remembered, except in private tabs.

## How pages are loaded

A web view may only read sites that allow it, and most do not. In this order:

1. **Your own computer**, if you connected it (below).
2. **Directly**: Wikipedia, GitHub projects, New York Times and ESPN headlines and sections (from their public feeds; articles take the normal route), and any site that allows other pages to read it.
3. **Reader service** (Jina, `r.jina.ai`), only after you agree. It is free without an account for 20 pages a minute, runs the page's scripts, and sees the addresses you visit, also those from private tabs. Private network addresses are never sent to it.

Images that a site does not share go through `weserv.nl`; this is off in private tabs and can be turned off.

Some sites refuse the reader service: in our tests Reddit, Stack Overflow, DuckDuckGo. The New York Times does so some of the time ("Please enable JS and disable any ad blocker" is its robot check, not a setting). ESPN articles and Tesla were refused too; ESPN works through your own computer, Tesla did not.

YouTube's search, channel and video pages are shown as lists, read from the data in the page. Videos do not play. Its front page is empty for anyone signed out, so it offers a search instead.

Backgrounds are not drawn: black is see-through on the glasses, so the page floats inside a thin outline that shows where the window is. Plain white backgrounds of pictures are left out too, and other bright pictures are darkened. **Clear bright pictures** in Settings turns off the part about pictures. The browser says so and offers the phone or your own computer. It does not try to get around refusals, logins, paywalls or certificate errors.

## Your own computer (optional)

`node PhoneSDK/tools/web-browser-helper.mjs` opens pages in a real Chrome with a separate profile. Sign-ins, forms that send data, and web apps then work. It prints an address and a key for Settings, and listens only on that computer unless you pass `--host`. The phone may refuse an unencrypted address on the local network, so an iPhone may need an `https` address in front of it. That has not been tested on a phone.

## Controls

| Input | Standard action |
| --- | --- |
| Ring scroll | Scroll, or move between links and choices |
| Press | Pick a link; press again to open it |
| Press twice | Menu: address, back, forward, view, find, bookmarks, tabs, zoom, send to phone |
| Press three times, nod, turn head | Configurable; head gestures are off by default |
| Hold | Close |
| Bluetooth keyboard | Typing, arrows, Enter, Escape |

Every input can be given another action, but one always closes the app. The head cursor has speed, reversed axes and recentring. Text can be entered with the ring, on the phone, with a Bluetooth keyboard, or by speech.

## Not possible, or limited

- **Speech** needs a transcription service that you enter in Settings. The SDK records sound but does not recognise speech.
- **Cookies and sign-ins** exist only with your own computer. Pages loaded in other ways are always signed out.
- **Scripts** of a page never run on the phone. The reader service and your own computer run them before the page arrives.
- **Downloads** are handed to the phone's browser as a link.
- **Two text sizes** exist on the glasses. Visual has free zoom.
- **Locking the phone** can stop the app, because iOS suspends web pages. Use Pocket mode.

## Files

`net.js` loading, `page.js` views and forms, `visual.js` page drawing, `strip.js` picture compression, `link.js` what is sent when, `browser.js` tabs, menus and history, `store.js` saved data, `helper.js` own computer, `voice.js` dictation, `plugin.js` phone screens.

## Tests

```sh
node --test PhoneSDK/tools/test/web-browser.test.mjs           # phone code with the real glasses C code
node PhoneSDK/tools/verify-web-browser.mjs 30 out features      # every feature in Chrome, practice site
node PhoneSDK/tools/verify-web-browser.mjs 30 out https://www.bbc.com/news   # live sites
```

The last two need `playwright-core` (`PLAYWRIGHT_MODULE`) and Chrome (`CHROMIUM_EXECUTABLE`). Results are in the [release report](../../publish/web-browser/README.md).
