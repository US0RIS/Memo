# Setup and help

## First steps
1. Install both packages with MemoMind Plugin Studio, as described in the [README](../README.md).
2. Start Source Studio on the phone and go through the introduction.
3. Try an example first: **Examples > Weather** needs no key and no AI.
4. To build your own, set up an [AI provider](PROVIDERS.md), then tap **Create**, name the service and describe the widget.
5. Look at the preview and the permissions, then install it.

## On the glasses
| Ring | Button | Does |
| --- | --- | --- |
| Scroll | | Moves through a view, then to the next one |
| Press | Press | Chooses |
| Press twice | Press twice | Menu: refresh, other widgets, list |
| Back | Hold | Back, then exit |

## Companion
Needs Node.js 20 or newer.

```sh
cd source-studio/companion
node source-companion.mjs start --lan
```

Enter the address and the pairing code under **Settings > Companion**. Without `--lan` only apps on the same computer can connect.

To show what an agent is doing: `node source-companion.mjs agent "Claude Code" done "Tests pass"`. This can be called from a hook of any agent.

Other agents can use the format, validator and preview through MCP: `node mcp.mjs --out <folder>`. It has no access to keys.

## When something does not work
| Shown | Meaning and remedy |
| --- | --- |
| Check the credentials | The service refused the key. Enter it again under **Credentials**. |
| Enter your key again | It was kept only until the app closed. Use the companion to keep it. |
| This service cannot be reached from the phone | It does not allow apps. Connect the companion. |
| Trying again later | The service limits requests. Choose a slower refresh. |
| This widget needs a repair | The service changed. Open the widget and tap **Repair with AI**. |
| Old data, marked as such | No connection. The last data stays visible. |
| The answer was cut off, or context is full | Use a model or server with a larger context. |
| Glasses not connected | Open the MemoMind app and check the connection. The widget continues when they are back. |

**Settings > Diagnostics** shows the connection, recent errors without private data, and a benchmark. Choose **Real glasses** there when testing hardware.
