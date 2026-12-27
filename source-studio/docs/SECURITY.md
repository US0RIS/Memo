# Security

## Where keys are

| Mode | Key location | Limits |
| --- | --- | --- |
| Session | Memory of the phone app | Gone when the app closes. Requests go directly to the provider. |
| Companion | `~/.source-studio/vault.json` on your computer, AES-256-GCM | The key of the vault is in the macOS Keychain, Windows data protection or the Secret Service, or made from a passphrase (scrypt). |
| Local model | None | The model server has no password. Keep it reachable only from the computer itself. |

Keys are never written to phone storage. Widgets, prompts, logs, exports and backups refer to them by name only. The companion has no call that returns a key.

## What is protected against what

| Threat | Protection | What remains |
| --- | --- | --- |
| A malicious or faulty widget | Data only, strict validator, limits on size, depth, steps and answers, own storage per widget | A widget can show wrong or misleading content |
| A widget sending data elsewhere | Fixed hosts, shown and approved before installation; redirects are checked again | An approved host sees what is sent to it |
| A key sent to the wrong place | Each key is tied to hosts; a new host needs a new approval; not sent after a redirect to another origin | |
| Reaching the home network | Private addresses need their own permission; the companion checks the resolved address | |
| Instructions hidden in documentation or answers | Marked as untrusted for the model; permissions, keys and installation are decided outside the model | The model can still be misled into building a poor widget, so look at the preview |
| Changing something by accident | Needs a write permission, and a question before it runs. The question starts on Cancel and ignores a press that was already under way. High-impact actions can only be confirmed on the phone, not with the ring | |
| Someone in the same network | Pairing code valid for 5 minutes and 5 tries, then sealed messages with a key per phone; `--lan` is off by default | The companion's address is visible in the network |
| Costs | Limits on turns, tokens, minutes and money; rate limits and minimum refresh times per source | Prices are estimates; set a limit at the provider too |
| A repair asking for more | Repairs cannot add hosts, permissions, key destinations or changing actions without a new approval | |

The companion starts programs only from `processes.json`, which only you can edit, and never takes a command from the phone.

## Not covered

- A computer or phone that is already compromised.
- Shared widgets have a checksum that shows damage or changes. It does not prove who made them: there are no signatures yet.
- No independent security review has taken place.

Removing a key in the app also removes it from the vault. Revoke it at the service as well if it may have leaked.
