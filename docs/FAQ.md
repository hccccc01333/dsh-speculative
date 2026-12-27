# FAQ and troubleshooting

### How do I install it?

In an independent DSH profile (recommended for first test):

```powershell
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config
```

The plugin row should show `enabled: true`. For the Desktop profile, add it from the plugin manager or with `dsh plugin --profile desktop add github:hccccc01333/dsh-speculative`.

### How do I disable or remove it?

Disable it through the DSH plugin manager or a profile overlay:

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

Remove it:

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

Removing the dependency and bundle does not delete optional `.state` data files; delete those manually if desired.

### Why do I see no prefetch hits?

- Prefetching only applies to supported read-only tools (`read`, git.log, simple preview/grep); shell/write tools are never speculated.
- A prefetch must finish before the real tool call and match path/arguments; changed files or HEAD are invalidated and fall back to native.
- `regionReuse=off` disables range serving; `shadow` records matches but does not serve them.
- Cold starts may be slower than native because preparation work happens too late.
- Headless/one-shot SDK runs have no desktop draft typing; the principal draft-prefetch benefit is in the interactive DSH client.

### Where are the next-step suggestions?

Enable **Context and next-step suggestions** (`proactiveHints`) in plugin settings. Focus the composer after a completed answer. On supported DSH Web builds, a single suggestion appears at the caret. Tab accepts it into the editable draft. Esc dismisses it. Local prefix completion works without proactive suggestions. Private mode switches both off.

### Why does model-assisted prediction not appear?

Enable **Predict with the current chat model** and save before starting a new turn. For background previews, separately enable **Predict early with recent turns**. The composer must be empty. Private mode, explicit network restrictions, an explicit zero extra-call budget, ineligible content and an unavailable model can all suppress the request. The model may return no suggestion. Older A4 integrations still require an injected provider. See [privacy and costs](PRIVACY.md#optional-next-message-prediction).

### What happens when the plugin makes a wrong prediction?

Nothing is written to your files. Mismatched, stale, expired or unauthorized speculation is dropped and the formal tool call executes natively. Errors in optional preparation are swallowed.

### Where do I clear learned data?

Dashboard → plugin Settings → **Clear learned preferences**, or `POST /api/speculative/privacy/clear`. Session memory clears on disposal. See [PRIVACY.md](PRIVACY.md).

### Which DSH version is required?

`package.json` targets `dsh ^0.3.0-rc.2`; verified against installed DSH 0.3.0-rc.5 with Node 22/24 on Windows/Ubuntu CI.

### I installed from GitHub but code changes don't show up

Re-run `dsh plugin --profile <name> install` or the add command to fetch the latest commit; local development links can use `link:<absolute repo path>` in `package.json`, but ordinary users should use the GitHub install command above.
