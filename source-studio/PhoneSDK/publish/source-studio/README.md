# Source Studio 1.0.0: release report

Made and tested on 2026-12-27 on one Mac. **Nothing has run on real glasses, an iPhone or a ring.** Bluetooth speed, readability, heat and battery are unknown until then.

## Tests

| Check | Result |
| --- | --- |
| Source Studio's own tests: format, security, glasses app, companion, providers, agent, library, sharing | 67 of 67 pass |
| Core Library | 13 of 13 pass |
| SDK suite, including Source Shorts Player and Source Web Browser | 456 of 456 pass |
| Complete run in Chrome with the real glasses code: set up, build, automatic repair, install, ring, change with words, go back, share, settings | passes at 10, 20, 30 and 60 KB/s, no errors |
| Ten examples | nine with live data, Home Assistant with example data only |
| Building, with a real local model | Park City weather: works, 208 s |
| Changing with words, with a real local model | third view added correctly, 107 s |
| Flagship request, with a real local model | works, 197 s: CI runs, Ollama status, agents. Checked afterwards with a public repository and a real agent report, which raised the notification. It watches one repository, not several |
| Plugin Studio | **not done**: choosing the app in its list needs someone at the Mac |

In the Chrome run the AI is a script with prepared answers. The local model results are in [LOCAL-MODELS.md](../../../docs/LOCAL-MODELS.md). Anthropic, OpenAI and Gemini were only tested with made-up answers in their documented formats, because no key was available and no spending was approved.

## Speed

Simulated link with 25 ms delay each way, desktop Chrome, and the glasses code running as a Mac program. These are not Bluetooth measurements.

| Link | One value changes | A list changes | A chart changes |
| --- | --- | --- | --- |
| 10 KB/s | 67 ms, 28 bytes | 119 ms, 502 bytes | 68 ms, 75 bytes |
| 20 KB/s | 68 ms, 28 bytes | 84 ms, 502 bytes | 68 ms, 75 bytes |
| 30 KB/s | 68 ms, 28 bytes | 83 ms, 502 bytes | 69 ms, 75 bytes |
| 60 KB/s | 66 ms, 28 bytes | 69 ms, 502 bytes | 68 ms, 75 bytes |

Median time from the change to the picture on the glasses. In one such run 56 of 114 updates needed nothing sent, and 18 of 21 data requests were answered from the cache.

Package sizes: phone app 201,354 bytes, glasses app 71,064 bytes. The glasses app uses 70,488 of 512,000 bytes of Flash and 11,904 of 102,400 bytes of static memory.

Pictures are in [screenshots](screenshots/). The glasses pictures show what the glasses code drew, with a similar font. Benchmark files are in [results](results/), the widgets that the local model made in [docs/results](../../../docs/results/).

## Compatibility

| Status | Features |
| --- | --- |
| Implemented and verified on the Mac | format, validator, migration, expressions, permissions, cache, retries, examples with open data, library, versions, sharing, companion with vault and pairing, agent with local models |
| Implemented, simulator only | glasses app, ring and button control, preview against the glasses layout, notifications while the app is open |
| Needs an AI key, not tested with the real service | Anthropic, OpenAI, Gemini, other OpenAI-compatible services, web search by the provider |
| Needs service credentials, not tested with the real service | Home Assistant, private GitHub repositories, private calendars, OAuth |
| Needs the companion | news, calendar, aircraft, system monitor, local AI, agent status, keys that outlive the app |
| Written, not run | vault on Windows and Linux |
| Needs real hardware | everything under "Check on hardware" |
| Blocked by the SDK | widgets and notifications while the phone app is closed, use of Memo Lab's agents, encrypted storage on the phone |
| Not implemented | visual drag-and-drop editor (there is a list editor), signatures and a catalogue for shared widgets, automatic discovery of agents (they report through a command) |

## Known limits

- A wrong note or misleading documentation can lead to a wrong label. The tests find missing data and broken layouts, not wrong meanings. Look at the preview before installing.
- Cost figures are estimates from prices the provider publishes or you enter.
- The phone may refuse plain `http` to the companion in the home network. Chrome allowed it; iOS is untested.
- Previews use a font close to the one on the glasses, so line breaks can differ slightly.

## Check on hardware

1. Install both packages, open **Weather**, and move through its views with the ring.
2. Press twice for the menu. Go back, and hold the button to exit.
3. Open **Settings > Diagnostics**, choose **Real glasses**, tap **Start**, and compare it with the table above.
4. Read a view in daylight and indoors.
5. Connect the companion over the home network.
6. Turn the glasses off and on while a widget runs. It should come back by itself.
7. Take a call, and leave a widget running for 30 minutes. Watch heat and battery.
8. Build one widget with your own AI provider.

Before publishing: own app ID instead of `com.memomind.example.source-studio`, and MemoMind's current review rules.
