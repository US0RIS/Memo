# Source Web Browser (glasses)

The glasses half of [Source Web Browser](../../../PhoneSDK/examples/web-browser/README.md). Protocol `gm.web-browser` 1.0, channels `0x5742` (to the glasses) and `0x5743` (to the phone).

- **Text pages** arrive as paragraphs with link positions. The glasses keep 96 of them, lay them out with the system fonts and scroll without waiting for the phone.
- **Picture pages** arrive as 32-row strips of 16 levels, compressed without loss (`strip_decode.h`). Up to 14 strips stay in memory, so scrolling back costs nothing.
- **Unchanged pages** cause no traffic and no drawing.
- Menus, the letter wheel, Bluetooth keyboard input and the head cursor run on the glasses.
- An input always remains that closes the app, whatever the settings say.

Build from the repository root:

```sh
python3 GlassSDK/build.py build --example web_browser
```

The package is `GlassSDK/build-host/.build/web_browser/web_browser.gmp`. `GlassSDK/tests/test_web_browser.c` runs this code natively with memory checks; see `PhoneSDK/tools/test/web-browser.test.mjs`.
