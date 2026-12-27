# Local models compared

Both models ran the real agent through a real companion on one Mac (M5, 24 GB, macOS 26.7), one after the other, with a context of 16384 tokens and a limit of 20 minutes. Each result is from **one run**, so it shows what happened, not an average. The Mac is a MacBook Air without a fan, so long runs can also be slowed down by heat.

Request: "Build me a weather widget for Park City showing current temperature, snowfall, wind speed and a graph of the next 24 hours. Let me switch between current conditions and the forecast with the ring."

| | Qwen3 8B | Inkling 2 Mini GSQ-RCO |
| --- | --- | --- |
| Server | Ollama 0.40.22 | llama.cpp b12774 |
| Quantization, file size | Q4_K_M, 5.2 GB | IQ3_S, 11.4 GB |
| **Result** | **No widget.** Gave up after 10 turns | **Working widget**, live data |
| Total time | 1103 s | 208 s |
| Until the first widget | 764 s, sent in an unusable form | 160 s, repaired in 4 changes |
| Tokens written | 12,542 | 2,704 |
| Writing speed | about 11.7 tokens/s | 18 to 20 tokens/s |
| Memory | 6.9 GB, reported by Ollama | 11.4 GB model file, plus 2.2 to 2.7 GB for the server with `--cache-ram 0`, and up to 8.8 GB without it |

## What Inkling did well

- **Followed the request:** temperature, snowfall, wind, a 24-hour line chart, and two views for the ring.
- **Used the tools in a sensible order:** search, one test request for the place, one for the forecast, then the widget.
- **Repaired its own mistakes** from the validator's messages.
- **Changed the widget from a sentence** ("Make the temperature the only thing on the first view apart from the wind, and add a third view with a bar chart of snowfall for the next 24 hours"): correct at the first attempt, 107 s, 1,594 tokens.

- **Built the flagship request** (GitHub, CI runs, local AI, agent notification) in 197 s with a context of 32768 and `--cache-ram 0`. It asked which repository to watch, got no answer, and used settings with a default instead. It said openly that the CI view had only been tested with example data. A later check with a public repository and a real agent report worked. Gaps: it watches one repository although several were asked for, and it only looks at the first agent in the list.

The widgets are in [results](results/).

One label was wrong: snowfall "in last hour", although the service gives the last 15 minutes. The cause was a wrong note in Source Studio's own service list, which is corrected.

## What went wrong with Qwen

It sent the widget without the wrapper that the tool asks for, and then gave empty answers. Source Studio now accepts such a widget and checks it like any other. Qwen was not run again after that change, so whether it would now finish is not known.

## Problems found and fixed in Source Studio

- llama.cpp had no provider of its own. The new one reads the real context size, image support and the abilities of the chat template from the server, and lets you choose how much the model thinks.
- The model's reasoning is sent back with its tool calls, as the template expects.
- The speed that llama.cpp reports in its last message was ignored.
- Streaming, parallel tool calls, tool results and prompt reuse worked without changes.
- The server's own prompt cache used so much memory that the Mac began to swap. The guide now recommends `--cache-ram 0`. The runs above were made before that, so Inkling's times may include some slowdown.
