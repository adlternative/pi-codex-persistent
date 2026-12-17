# pi-codex-persistent

**English** · [简体中文](./README.zh-CN.md) · [npm](https://www.npmjs.com/package/pi-codex-persistent) · [Apache-2.0](./LICENSE)

This extension adds Codex-style **persistent mode** to the [Pi coding agent](https://pi.dev/). It gives the model a clock and instructions to keep working toward your goal and verify the result.

For example, if a test still fails after the first fix, Pi can investigate, try another change and rerun the test without waiting for you to say “keep going.” You can set a time limit for each local task.

## Install from npm

Requires Node.js 22.19.0 or later and the [Pi CLI](https://pi.dev/). Tested with Pi 1.9.0, which supplies the runtime dependencies.

Run this in your terminal to install the extension for your Pi sessions.

```sh
pi install npm:pi-codex-persistent
```

Restart Pi and enter `/persistent status`. On a fresh install, `Persistent OFF` means the extension loaded successfully. The mode is off by default.

| Other npm options | Run in your terminal | Result |
|---|---|---|
| Download only | `npm pack pi-codex-persistent` | Saves a `.tgz` file in the current directory. |
| Try it once | `pi -e npm:pi-codex-persistent` | Loads the extension for this run without changing your Pi package settings. |
| Add a project dependency | `npm install pi-codex-persistent` | Installs it in your project. Start Pi there with `pi -e ./node_modules/pi-codex-persistent`. |

## Try it on a failing test

With a model selected in Pi, enter these commands one at a time.

```text
/persistent on
/persistent deadline 30m
/persistent status
```

Pi’s default footer shows `persistent` next to the model name in place of the thinking level (such as `high`). Turn the mode off to see the currently selected level again. If another extension controls the footer, it keeps control and receives `∞ Persistent ON` through Pi’s status API.

![Pi showing persistent beside the model name and a 30-minute session limit](./docs/footer.png)

The `persistent` label leaves Pi’s thinking level setting intact. With the local clock, `/persistent status` shows `Session limit 30m`. Each task in this session gets its own 30 minutes. OpenAI’s hosted clock uses its own deadline.

Now give Pi a goal and a way to check it.

> Run the tests. Find the cause of any failures, fix it and rerun the affected tests. Report what passed and anything that still fails.

Keep Pi open while it works. Longer runs can cost more. Use `/persistent off` to disable the mode in this session and `/persistent deadline reset` to clear the time limit you set.

## Commands

The extension works with Pi chat providers that support system instructions and tool calls. Command help and status messages follow your terminal language, with English as the fallback. The optional Sleep tool is off by default.

New sessions follow the **global default**, initially off. A choice made in the current session takes priority until you reset it.

| Action | Command | Result |
|---|---|---|
| Toggle this session | `/persistent` | Flips the current setting and saves it for this session. |
| Change the default | `/persistent global on` or `/persistent global off` | Updates all sessions that follow the default. |
| Pin this session | `/persistent on` or `/persistent off` | Keeps the chosen value even when the default changes. |
| Follow the default again | `/persistent reset` | Clears the current session’s choice. |
| Set a local time limit | `/persistent deadline 30m` | Gives each task in this session a 30-minute limit. |
| Check or reset the limit | `/persistent deadline` or `/persistent deadline reset` | Shows the local limit or restores the configured default. |
| Check | `/persistent status` | Shows the effective setting, its source, clock and deadline when available. |

For example, run `/persistent global on` once. Use `/persistent off` for a quick question in one session, then `/persistent reset` to follow the default again.

`/new`, `/fork` and `/clone` follow the global default. `/resume`, `/reload`, `/tree` and compaction preserve a session’s choice, including choices saved by older versions. Switching models automatically selects the appropriate protocol.

<details>
<summary>Optional fixed deadline for local tasks</summary>

Use `/persistent deadline 2h` to set a limit for just this session. The setting survives `/reload` and `/resume`. New sessions, forks and clones use the file default. The command leaves the Persistent switch unchanged.

The limit counts from the start of the current task, including tool calls and waiting. If the new limit has already elapsed, Pi receives a cancellation request immediately. The next task gets a fresh budget.

To set a default, add `deadline` to `~/.pi/agent/pi-codex-persistent.json` alongside any existing gateway entries.

```json
{
  "deadline": "30m"
}
```

Use a positive whole number with `s`, `m` or `h`, such as `90s`, `30m` or `2h`. Run `/reload` after editing. With Persistent on, `/persistent status` shows the configured duration and the UTC cutoff during a task. A session override takes priority. Use `/persistent deadline reset` to clear it.

Remove `deadline` and reload to restore the rolling default. An invalid value in the file triggers a warning. An invalid command leaves the previous setting intact.

A fixed limit never refreshes, even for `24h`. At the cutoff the plugin asks Pi to cancel the current run. External jobs already started can keep running. OpenAI’s hosted clock keeps its own deadline.

</details>

<details>
<summary>Optional Sleep tool for monitoring</summary>

Sleep is off by default. To enable it for sessions that use this Pi agent directory, add `"sleep": true` to `~/.pi/agent/pi-codex-persistent.json` and run `/reload`. Keep any existing keys. To disable it, remove `sleep` or set it to `false` and reload.

Sleep works only with Persistent on and a local clock. `/persistent status` shows `Sleep ON` when active or `Sleep paused` when the tool is paused. Without opt-in, Pi sends neither the tool definition nor the waiting instructions.

Only the file controls Sleep. The plugin ignores Sleep preferences saved by older sessions.

</details>

<details>
<summary>How the global switch works across windows</summary>

Pi windows sharing an agent directory use the same default. Other windows pick up changes at the start of the next task or when you check status while idle. A running task keeps its current setting. To stop a running task, use Pi’s cancel action. A session pinned on stays on even after `/persistent global off`.

The plugin creates an empty `~/.pi/agent/pi-codex-persistent.enabled` file for global on and removes it for global off. It leaves gateway settings untouched. Using a different `--agent-dir` gives you an independent default.

</details>

<details>
<summary>Install from source, preview changes or uninstall</summary>

Use `pi list` to check which packages Pi manages. Choose one installation method to avoid duplicate commands. If you used the standalone `~/.pi/agent/extensions/codex-persistent.ts`, move it outside `extensions/` before installing.

To install from GitHub over SSH, run this in your terminal.

```sh
pi install git:git@github.com:adlternative/pi-codex-persistent
```

To use a local checkout, run this from the plugin root.

```sh
pi install "$PWD"
```

To install from a sibling directory, run these commands in your project.

```sh
npm install ../pi-codex-persistent
pi -e ./node_modules/pi-codex-persistent
```

Run `npm run preview` in the plugin checkout for a temporary session with only this extension loaded. The preview follows your global default. Type `/persistent` to toggle it. Checking status and toggling are local. Normal prompts still contact your configured provider, even with `--offline`.

| Installation | Remove with | Where |
|---|---|---|
| Pi-managed npm package | `pi remove npm:pi-codex-persistent` | Terminal |
| Project dependency | `npm uninstall pi-codex-persistent` | Project root |
| Git repository | `pi remove git:git@github.com:adlternative/pi-codex-persistent` | Terminal |
| Local checkout | `pi remove "$PWD"` | Plugin root |

</details>

<details>
<summary>Optional setup for a custom gateway</summary>

Most users can skip this. If your gateway specifically expects `reasoning.effort` to be `persistent`, add one entry to `~/.pi/agent/pi-codex-persistent.json`. Replace the example key with the exact `provider/model-id` from `pi --list-models`, including any slashes in the model ID.

```json
{
  "my-proxy/codex/gpt-6.3-astra": "persistent"
}
```

Run `/reload` once. Gateway entries control the model’s request format independently of the switches and deadline. Keep credentials in Pi’s existing authentication settings. With `--agent-dir`, put the file in that directory.

For `openai-responses`, use `persistent` or `disabled` only when the gateway accepts that effort value, or `hosted` when it supports the hosted clock. `local` preserves the model’s normal reasoning settings. Remove the entry to restore automatic selection. Invalid files trigger a warning and automatic selection.

</details>

<details>
<summary>How time and reasoning work</summary>

By default Pi keeps the model’s reasoning settings. Without a session or file `deadline`, each new user task gets a rolling 24-hour local budget. After 12 hours, the next request refreshes the budget from the current time. Tool results, steering and compaction do not restart a task. Exiting Pi stops the local agent.

| Tool | Input | Result |
|---|---|---|
| `persistent_clock` | None | `now`, `deadline` and `remainingSeconds` |
| `persistent_sleep` (optional) | `duration_ms` between 1 and 43,200,000 | `elapsed_ms` and `interrupted`. New input wakes the tool. Cancellation stops the wait. |

For `gpt-6.3-astra` on `openai-codex-responses`, the extension sends `disabled` for fixed effort, clears fixed effort in replayed `configuration_update` items and uses the local clock.

The [instructions](./lib/persistent.md) adapt [OpenAI Codex 0.177.4](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/models-manager/models.json#L87-L129) for Pi. See the [license](./third-party/codex/LICENSE) and [notice](./third-party/codex/NOTICE).

For the same model on `openai-responses` at `https://api.openai.com/v1`, the extension uses [OpenAI’s hosted clock](https://developers.openai.com/api/docs/guides/persistent-reasoning).

It sets `reasoning.experimental.persistent.deadline` to `"24h"`, omits fixed effort and keeps `store: false`. It requests `reasoning.encrypted_content` and replays timing items including `reasoning_deadline`.

Requests with `conversation`, `truncation` or `previous_response_id` pass through unchanged with a warning. The extension reports `reasoning_deadline_exceeded` without automatically renewing the deadline.

The [Responses API](https://developers.openai.com/api/docs/guides/persistent-reasoning#manage-a-deadline-across-requests) currently accepts only `"24h"`. Tool waits count toward it. The API supports explicit renewal through `configuration_update`, but the plugin has no renewal command.

</details>

## Test

Run `npm test` to install the packed plugin offline and exercise Pi against local fixtures. The tests use no provider credentials. If Pi is installed outside `npm root -g`, set `PI_SDK_DIR` to the `@earendil-works/pi-coding-agent` directory containing `dist/index.js`.

## License

This project is licensed under the [Apache License 2.0](./LICENSE). Adapted OpenAI Codex material retains the [upstream license](./third-party/codex/LICENSE) and [attribution and modification notice](./third-party/codex/NOTICE).
