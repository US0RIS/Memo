# AI providers

Open **Settings > AI provider**, choose a provider, enter the key, load the list of models, choose one and tap **Test**. Model names are never built in; they come from the provider, or you type one.

| Provider | Address | Key |
| --- | --- | --- |
| Anthropic | built in | [platform.claude.com](https://platform.claude.com/settings/keys) |
| OpenAI | built in | [platform.openai.com](https://platform.openai.com/api-keys) |
| Google Gemini | built in | [aistudio.google.com](https://aistudio.google.com/apikey) |
| OpenAI-compatible | yours, usually ending in `/v1` | depends on the service |
| Ollama | `http://127.0.0.1:11434` | none |
| llama.cpp | `http://127.0.0.1:8080` | none, or the one given to `--api-key` |

**Limits** for turns, tokens, minutes and money apply to each task. **Usage** shows recent tokens and the estimated cost, where the price is known.

## Local models

The phone reaches a local model through the companion, so the model server itself can stay closed to the network. "127.0.0.1" then means the computer with the companion.

Ollama: choose a model that supports tools. The app sets the context size with each request.

llama.cpp: the context size is fixed when the server starts, so choose it there. 32768 is a good value; the instructions, documentation and answers of one task do not fit into 4096.

```sh
llama-server -hf <repository>:<quantization> -ngl 99 -c 32768 -np 1 --jinja --cache-ram 0 --host 127.0.0.1 --port 8080
```

`--cache-ram 0` matters on computers with 24 GB or less: otherwise the server keeps up to 8 GB of old prompts. Add `--offline` to use only files that are already downloaded.

`--jinja` lets the server use the model's own template for tools. The app asks the server for its context size and whether the template knows tools and thinking. How much the model thinks can be set in the provider's settings.

Local models differ a lot at this task. See the [comparison](LOCAL-MODELS.md).
