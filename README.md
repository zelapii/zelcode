# zelcode

A terminal coding agent for the [ZelAI](https://zelapi.web.id) gateway, written in
TypeScript and running on [Bun](https://bun.sh) with [OpenTUI](https://opentui.com)
for the interface.

zelcode speaks the gateway's OpenAI-compatible protocol at
`https://zelapi.web.id/v1` (see <https://zelapi.web.id/docs>): it lists models with
`GET /models`, streams answers with `POST /chat/completions`, and drives a local
tool loop (`bash`, file read/write/edit, glob, grep, web fetch, sub-agents) in
your workspace.

```
 zelcode                                        agnes-3.0-flash · build · mxyf0cd8

                          \   |   /
                         '.  .---.  .'
                       --  .'     '.  --
                          ;         ;
                          ;         ;
                       --  '.     .'  --
                         '.  '---'  .'
                           /   |   \
                    ▒▒▒▒▒▒▒╗▒▒▒▒▒▒▒╗ ... zelcode wordmark ...
                    ╚══▒▒▒╔╝▒▒╔════╝ ...

 ready                                                      ctx 1.3k · in 1.2k · out 56
 ╭────────────────────────────────────────────────────────────────────────────╮
 │ Ask zelcode to build something…  (Enter sends · Shift+Enter adds a line)   │
 ╰────────────────────────────────────────────────────────────────────────────╯
```

## Contents

1. [Features](#features)
2. [Requirements](#requirements)
3. [Install](#install)
4. [Quickstart](#quickstart)
5. [First run](#first-run)
6. [Authentication](#authentication)
7. [Configuration](#configuration-zelcodejson)
8. [Models](#models)
9. [Agents and sub-agents](#agents-and-sub-agents)
10. [Permissions](#permissions)
11. [Tools](#tools)
12. [MCP servers](#mcp-servers)
13. [Plugins](#plugins)
14. [Sessions](#sessions)
15. [Stats, compaction and retries](#stats-compaction-and-retries)
16. [Interactive UI](#interactive-ui)
17. [Headless mode](#headless-mode)
18. [HTTP server](#http-server-zelcode-serve)
19. [Updating](#updating)
20. [How it works](#how-it-works)
21. [Architecture](#architecture)
22. [Development](#development)
23. [Troubleshooting](#troubleshooting)

## Features

- **Multi-line TUI composer** with `@file` completion, prompt history, and
  Enter to send / Shift+Enter for a new line.
- **Markdown-rendered assistant replies** (headings, bold, code spans, lists,
  quotes) instead of raw `**` and backticks.
- **Command palette and leader key** (`Ctrl+P`, `Ctrl+X …`) with searchable
  dialogs for models, agents, sessions and themes.
- **Agent system**: built-in `build` and `plan` agents, plus any agents you
  define in `zelcode.json`; `Shift+Tab` cycles them.
- **Sub-agents**: the model (or `/subagent`) can delegate a job to a nested
  agent with its own context, prompt, tools, model and permissions.
- **Permission control** per tool family (`ask` / `allow` / `deny`), with an
  interactive Allow once / Always allow / Deny panel.
- **Rich toolset**: shell, file read/write/edit, multi-edit, directory listing,
  glob, grep, web fetch, plus every tool an MCP server exposes.
- **MCP**: local (stdio) and remote (Streamable HTTP) servers.
- **Plugins**: TypeScript modules that can add watermark art, prompt
  customization, palette overrides, header/status segments, keybindings,
  commands, tools and event observers.
- **Sessions**: saved per turn, resumable, forkable, searchable, revertable,
  with undo/redo.
- **Stats and compaction**: token usage from the gateway, manual or automatic
  history compaction.
- **Resilient networking**: four retries 30 seconds apart for transient
  gateway failures, and request/header timeouts from config.
- **Headless mode** (`-p`, stdin piping) and an **HTTP server** (`zelcode serve`)
  with JSON and SSE turn endpoints.
- **Dark and light palettes** following the zelapi design tokens.

## Requirements

- **Bun 1.3.14+** (OpenTUI's engine requirement; 1.4+ recommended).
- A terminal with truecolor and a TTY for the interactive UI (headless and
  serve modes work without one).
- Linux or macOS (the tools spawn `bash`; the UI itself is cross-platform).
- Network access to the ZelAI gateway, or any OpenAI-compatible endpoint via
  `provider.zelai.options.baseURL`.

## Install

From this checkout:

```sh
bun install
bun run src/index.ts
```

Or link it as a command:

```sh
bun link
zelcode
```

`bun link` only works while `~/.bun/bin` is on `PATH`. For a launcher that works
in every shell (and after a reboot), put a wrapper on the system path:

```sh
cat > /usr/local/bin/zelcode <<EOF
#!/bin/sh
exec $(command -v bun) $(pwd)/src/index.ts "\$@"
EOF
chmod 755 /usr/local/bin/zelcode
```

## Quickstart

```sh
zelcode                          # interactive terminal UI
zelcode -p "list the files in src and explain the SSE parser"
echo "review the diff for bugs" | zelcode -p
zelcode --list-models             # the gateway catalogue with tiers
zelcode serve --port 4096         # HTTP API instead of the UI
zelcode update --check            # is this checkout behind its upstream?
```

## First run

The first launch opens a welcome screen:

1. **API key** - paste a key, or press Enter to skip. No key yet? Create one at
   [app.zelapi.web.id/dashboard](https://app.zelapi.web.id/dashboard) (docs at
   [zelapi.web.id/docs](https://zelapi.web.id/docs)). Some models are keyless,
   and a key can be added later with `/key`.
2. **Appearance** - choose the `dark` or `light` terminal palette (`↑`/`↓`,
   Enter to save, Esc to go back).

Choices are written to `$ZELCODE_HOME/zelcode.json` (default `~/.zelcode`) and
the flow is not shown again once that file exists. Re-run it with `--onboard`,
or skip it with `--no-onboarding`; `--theme dark|light` picks the palette
directly.

## Authentication

The gateway is keyless for some models and requires a key for others
(`requires_api_key` in the catalogue). Set a key when you have one:

```sh
export ZELAPI_API_KEY=...
```

Without a key zelcode sends a non-empty placeholder, which keyless models
ignore, per the gateway docs.

The key is stored in `$ZELCODE_HOME/auth.json` (default `~/.zelcode/auth.json`,
mode `0600`) under the `zelai` provider entry:

```json
{ "zelai": { "type": "api", "key": "zelai_..." } }
```

It can also come from `ZELAPI_API_KEY`, `--api-key`, or
`provider.zelai.options.apiKey` in `zelcode.json` (a `{env:VAR}` reference is
resolved). The key is never written into the repository.

## Configuration (`zelcode.json`)

Preferences follow the ZelAI client configuration schema
(<https://zelapi.web.id/config.json>) in `$ZELCODE_HOME/zelcode.json`. A
`zelcode.json` in the workspace is layered on top of the global one, and
legacy `config.json` files are migrated automatically (`config.json.migrated`).

Precedence: **CLI flag → environment → project `zelcode.json` → global
`zelcode.json` → default.**

```json
{
  "$schema": "https://zelapi.web.id/config.json",
  "theme": { "name": "zelapi", "mode": "dark" },
  "model": "zelai/mistral-5-nano",
  "small_model": "zelai/agnes-3.0-flash",
  "provider": {
    "zelai": {
      "options": {
        "baseURL": "https://zelapi.web.id/v1",
        "apiKey": "{env:ZELAI_API_KEY}",
        "timeout": 600000,
        "headerTimeout": 60000
      },
      "models": {
        "mistral-5-nano": { "name": "Mistral 5 Nano" }
      }
    },
    "openai": {
      "options": { "baseURL": "https://api.openai.com/v1", "apiKey": "{env:OPENAI_API_KEY}" }
    }
  },
  "permission": { "edit": "ask", "bash": "allow" },
  "compaction": { "auto": true, "threshold": 80000 },
  "keybinds": { "leader": "ctrl+x" },
  "agent": {
    "reviewer": {
      "description": "reviews diffs",
      "prompt": "You review code.",
      "tools": { "write_file": false }
    }
  },
  "mcp": {
    "filesystem": {
      "type": "local",
      "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "enabled": true
    }
  },
  "plugin": ["./plugins/my-plugin.ts"],
  "update": { "auto": false }
}
```

| Key | Meaning |
| --- | --- |
| `$schema` | Schema reference, kept verbatim. |
| `theme` | Palette name or `{ name, mode }`; `mode` is `dark`, `light` or `system`. |
| `model` | Default model, `provider/model` or a bare id (the prefix is stripped before calling the gateway). |
| `small_model` | Cheaper model for summaries and compaction. |
| `provider.<id>.options` | `baseURL`, `apiKey` (literal or `{env:VAR}`), `timeout` (whole request, ms), `headerTimeout` (ms to first headers). Any OpenAI-compatible provider can be listed; `zelai` is the default. |
| `provider.zelai.models` | Per-model metadata from `GET /v1/models`; `name` is used as the display name. |
| `permission` | Tool-family permissions, see [Permissions](#permissions). |
| `agent` | Agent definitions, see [Agents](#agents-and-sub-agents). |
| `compaction` | `{ auto, threshold }`: summarize when the token estimate passes `threshold`. `autocompact: true` is shorthand. |
| `keybinds` | `leader` changes the leader key (default `ctrl+x`). |
| `mcp` | MCP servers, see [MCP](#mcp-servers). |
| `plugin` | Plugin module paths (resolved against `$ZELCODE_HOME` unless absolute). |
| `update` | `{ auto: true }` enables startup auto-update. |
| `instructions` | Accepted for schema compatibility (not consumed yet). |

`zelcode.json` and `auth.json` are written with `0600` permissions.

## Models

The catalogue comes from `GET /v1/models`:

- On the ZelAI gateway, models whose id starts with `agnes` are **free**;
  everything else is **pay-as-you-go** (`payg`). `/models` and
  `--list-models` show the tier (other providers have no tier).
- A model id is `provider/model` (`zelai/mistral-5-nano`, `openai/gpt-4o`);
  the provider selects that provider's `baseURL`/`apiKey` and the prefix is
  stripped before the request. The picker groups models by provider and
  tolerates providers that are unreachable.
- `provider.zelai.models.<id>.name` gives a display name, used in the header,
  footer, stats and picker.
- `F2` / `Shift+F2` cycles models; `/model` or `Ctrl+X m` opens the picker;
  `/model <id>` switches directly. The choice is saved to `zelcode.json`.

## Agents and sub-agents

Agents are prompt + model + tool + permission bundles. Built-in:

| Agent | Mode | Purpose |
| --- | --- | --- |
| `build` | primary | Full toolset: edit, run, test. |
| `plan` | primary | Read-only: inspect and propose a plan; mutating calls are refused. |
| `general` | subagent | Full toolset, used by the `task` tool. |
| `explore` | subagent | Read-only investigation, used by the `task` tool. |

Add or override agents in `zelcode.json`:

```json
"agent": {
  "reviewer": {
    "description": "reviews diffs",
    "prompt": "You review code carefully.",
    "mode": "primary",
    "model": "zelai/agnes-3.0-flash",
    "tools": { "write_file": false },
    "permission": { "bash": "ask" }
  }
}
```

- `mode`: `primary` (picker + `Shift+Tab`), `subagent` (only the `task` tool),
  or `all` (default for new agents).
- `prompt` replaces the built-in system prompt.
- `tools` disables tools by name; a disabled tool is neither offered nor run.
- `permission` overrides the global permission for that agent.

**Running a sub-agent** happens three ways: the model calls the `task` tool,
you type `/subagent <name> <task>`, or you use `/subagent new <name> <desc>` to
create one on the spot (it is saved under `agent` in `zelcode.json`). A
sub-agent gets a fresh history, its own system prompt, and inherits the
approval UI; it cannot spawn further sub-agents.

## Permissions

Each tool belongs to a family: `bash`, `edit` (`write_file`, `edit_file`,
`multiedit`, `apply_patch`), `mcp`, `task`, `webfetch`, or `read`.

```json
"permission": { "edit": "ask", "bash": "allow", "webfetch": "deny" }
```

| Value | Behavior |
| --- | --- |
| `ask` | Default for mutating tools: the permission panel appears. |
| `allow` | Runs without asking. |
| `deny` | Refused; the model is told why. |

Read-only tools run without asking. In `plan` mode, mutating tools are always
refused. Headless runs (`-p`) deny anything that is not read-only unless
`--yolo` is passed; the server applies `yolo` per request or `--yolo` globally.

The permission panel offers **Allow once**, **Always allow** (for the rest of
the session), and **Deny** (`y` / `a` / `n`, or `↑`/`↓` + Enter).

## Tools

| Tool | Family | What it does |
| --- | --- | --- |
| `bash` | bash | Run a shell command in the workspace. |
| `read_file` | read | Read a file, optionally a line range, with line numbers. |
| `write_file` | edit | Create or overwrite a file. |
| `edit_file` | edit | One exact-string replacement (unique unless `replace_all`). |
| `multiedit` | edit | Several replacements in one file; all-or-nothing. |
| `list_files` | read | List a directory tree (skips `.git`, `node_modules`). |
| `glob` | read | Find files by glob pattern. |
| `grep` | read | Search file contents with a regex. |
| `webfetch` | webfetch | Fetch an HTTP(S) URL as text. |
| `task` | task | Run a sub-agent. |

Filesystem tools are confined to the workspace: paths that escape it are
refused. `bash` is only as confined as your permission settings.

MCP tools are registered alongside these as `<server>__<tool>`.

## MCP servers

Model Context Protocol servers live under `mcp` in `zelcode.json`. Local
servers are spawned over stdio; remote servers use Streamable HTTP.

```json
"mcp": {
  "filesystem": {
    "type": "local",
    "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
    "environment": {},
    "enabled": true
  },
  "remote": {
    "type": "remote",
    "url": "https://example.com/mcp",
    "headers": { "Authorization": "Bearer ..." }
  }
}
```

At startup zelcode connects each server, lists its tools, and registers them
with the model. Tool calls ask for approval like any mutating tool. `/mcp`
lists connected servers and their tools; a server that fails to start is
reported and skipped.

## Plugins

`zelcode` loads TypeScript plugins listed under `plugin` in `zelcode.json`
(paths resolve against `$ZELCODE_HOME` unless absolute):

```json
{ "plugin": ["./plugins/my-plugin.ts"] }
```

A plugin is a module whose default export implements `ZelcodePlugin`
(`src/plugin/types.ts`):

```ts
import type { ZelcodePlugin } from "../src/plugin/types.ts";

export default {
  name: "demo",
  description: "a tiny plugin",
  watermark: (width) => "        ,,\n       (o )\n   ><((((°>",
  prompt: { placeholder: "ask me anything…", height: 2 },
  theme: { dark: { accent: "#00ff88" } },
  header: () => "demo",
  status: () => "plugin-status",
  keys: [{ key: "ctrl+k", description: "say hi", run: (ctx) => ctx.print("hi!") }],
  commands: [
    { name: "hello", description: "print a greeting", run: (ctx) => ctx.print("hello") },
  ],
  tools: [], // extra model tools, registered like built-ins
  onEvent: (event) => {
    // observe agent events: deltas, tool calls, usage, errors…
  },
} satisfies ZelcodePlugin;
```

| Hook | Effect |
| --- | --- |
| `watermark` | Art behind the chat. Return `undefined` to defer to the next plugin. |
| `watermarkFrames` / `watermarkFps` | Animate the watermark. |
| `prompt` | Composer `placeholder` and `height` (1-10). |
| `theme` | Palette token overrides per mode (`dark` / `light`). |
| `header` | Extra segment on the header's right side. |
| `status` | Extra segment in the status bar while idle. |
| `keys` | Global keybindings (`ctrl+k`, `f5`, `shift+tab`, …). |
| `commands` | Slash commands; they join the `/` menu and the palette. |
| `tools` | Extra tools for the model. |
| `onEvent` | Observe agent events. |

A plugin that fails to load is reported and skipped; a plugin's errors never
break a turn.

`plugins/zelcode.ts` is mandatory: it always loads last and supplies the default
logo, so any user plugin's watermark overrides it. `plugins/night.ts`,
`morning.ts` and `afternoon.ts` keep the zelcode wordmark centered and decorate
around it (moon, stars, sun, clouds, birds) for their part of the day - enable
all three and the clock picks the scene. `ZELCODE_DAYPART=night|morning|afternoon`
previews one. Art supports `{role}` … `{/}` color tags (`{accent}`, `{warning}`,
`{muted}`, …).

## Sessions

Every conversation is saved after each turn to
`$ZELCODE_HOME/sessions/<id>.json` (default `~/.zelcode/sessions`), titled after
its first prompt and renameable with `/rename`. `/sessions` (or `Ctrl+O`, or
`Ctrl+X l`) lists them newest first with age, message count and model;
reopening one restores its whole transcript and tool history. In the picker,
type to search, `Ctrl+D` deletes, Enter resumes.

Also: `/fork` copies the whole session, `/fork-from` forks from before a chosen
message, `/revert` truncates the current session to before a chosen message
(and puts its text back in the composer), `/undo` / `/redo` step through the
last changes.

## Stats, compaction and retries

- **Stats**: the gateway's token usage is accumulated per session and shown at
  the right of the status bar (`ctx`, total `in`, total `out`); `/stats` prints
  the full breakdown. Usage is stored with the session.
- **Compaction**: `/compact` (or `Ctrl+X c`) asks the model to summarize the
  conversation and replaces the history with `system + summary`. With
  `compaction.auto` the same happens at the start of a turn once the token
  estimate passes `threshold`. `small_model` is used for the summary when set.
- **Retries**: transient gateway failures (network errors, timeouts, 408, 429,
  5xx) are retried **4 times, 30 seconds apart**. A stream that already showed
  text is never replayed. The status bar shows `retrying in 30s (1/4)`.

## Interactive UI

Typing `/` opens the command menu above the prompt box; `↑`/`↓` move, `Tab` or
`Enter` selects, `Esc` closes.

| Command | Action |
| --- | --- |
| `/help` | open the command palette |
| `/model [id]` | select a model, or switch directly |
| `/models` | select a model from the catalogue |
| `/agent` | select the build or plan agent (also `Shift+Tab`) |
| `/sessions` | search saved sessions and resume one |
| `/new` | start a new session |
| `/rename <name>` | name the current session |
| `/theme` | select the terminal palette |
| `/stats` | token usage and session details |
| `/debug` | diagnostics: versions, paths, tools, plugins, stats (Enter copies a row) |
| `/compact` | summarize the conversation to free context |
| `/undo` / `/redo` | undo / redo the last message |
| `/find` | find in the session transcript |
| `/mcp` | list connected MCP servers and tools |
| `/subagent` | pick, run, or create a sub-agent |
| `/fork` / `/fork-from` | fork the session (from a message) |
| `/revert` | revert to before an earlier message |
| `/diff` | show the workspace git diff |
| `/update` | check for and install updates (`/update check` to only report) |
| `/menu` | open the sidebar menu |
| `/clear` | clear the transcript and conversation |
| `/yolo` | toggle auto-approval of tool calls |
| `/key [key]` | show or set the API key |
| `/quit`, `/exit` | exit |

Every picker is searchable: type to filter, `↑`/`↓` to move, `Enter` to choose,
`Esc` to close.

### Keys

| Key | Action |
| --- | --- |
| `Enter` / `Shift+Enter` | Send / new line (`Ctrl+J` also adds a line) |
| `@` | Complete workspace file paths |
| `↑` / `↓` | Prompt history from an empty composer |
| `Ctrl+P`, `Ctrl+X p` | Command palette |
| `Ctrl+X` then `m`/`a`/`l`/`s`/`t`/`n`/`f`/`c`/`u`/`r`/`y`/`q` | model / agent / sessions / status / theme / new / find / compact / undo / redo / copy answer / quit |
| `Shift+Tab` | Switch agent |
| `F2` / `Shift+F2` | Cycle the model forward / backward |
| `Ctrl+O` | Session list |
| `Ctrl+R` | Rename the session |
| `Ctrl+Z` | Toggle the sidebar menu |
| `PageUp` / `PageDown` | Scroll the transcript |
| `Esc` | Interrupt a running turn, or close a dialog |
| `Ctrl+C` | Interrupt a running turn, or quit when idle |
| `Ctrl+D` | Exit when the composer is empty |
| `y` / `a` / `n` | Allow once / always allow / deny a tool call |

The sidebar (`Ctrl+Z`) has New chat, Sessions, Models, Agents, Theme, Stats and
Quit.

## Headless mode

`zelcode exec` is not a separate command; use `-p` / `--prompt`:

```sh
zelcode -p "run cargo test and fix any failing unit tests"
echo "review the current git diff for bugs" | zelcode -p
zelcode --prompt "..."   # --prompt implies headless
```

Progress and tool activity stream to `stderr`, the final assistant response to
`stdout`. Mutating tools are denied unless `--yolo`; read-only tools run.

## HTTP server (`zelcode serve`)

`zelcode serve [--host 127.0.0.1] [--port 4096]` runs the agent without a UI:

| Method & path | Purpose |
| --- | --- |
| `GET /health` | liveness and version |
| `GET /api/models` | the gateway catalogue |
| `GET /api/sessions` | saved sessions |
| `GET /api/sessions/:id` | one session, with its full history |
| `DELETE /api/sessions/:id` | delete a session |
| `POST /api/turn` | run one turn |

`POST /api/turn` takes
`{ "prompt": "...", "session_id"?: "...", "model"?: "...", "agent"?: "build"|"plan", "stream"?: true, "yolo"?: true }`.
Without `stream` it replies `{ session_id, text, tool_calls }`; with
`stream: true` it emits SSE events (`start`, `assistant_delta`, `tool_start`,
`tool_end`, `usage`, `done`, then `[DONE]`). Mutating tool calls are denied
unless `yolo` is true for that turn (or the server runs with `--yolo`). Set
`ZELCODE_SERVER_TOKEN` to require `Authorization: Bearer <token>`.
`ZELCODE_SERVER_PORT` sets the default port.

```sh
zelcode serve --port 4096
curl -s localhost:4096/health
curl -s -X POST localhost:4096/api/turn -H 'content-type: application/json' \
  -d '{"prompt":"list the files in src","yolo":true}'
```

## Updating

- `zelcode update [--check]` updates this checkout from its git upstream.
- `/update` does the same from inside the chat.
- `zelcode --update auto` remembers the choice: every start checks and applies
  updates (`--update off` disables it, `--update check` only reports once).

Updates only fast-forward (`git pull --ff-only`) and refresh dependencies:
they never reset, clean, or delete files. User configuration lives outside
the checkout in `$ZELCODE_HOME` (`zelcode.json`, `auth.json`, `sessions/`),
so it is never touched, and a checkout with local changes is left alone.

## How it works

### 1. Startup

`src/index.ts` loads `zelcode.json` + `auth.json`, resolves them into a
`Config` (CLI flags over environment over project/global config), and picks a
mode: TUI (default), headless (`-p`), `--list-models`, `serve`, or `update`.
The TUI then creates the OpenTUI renderer, runs onboarding if this is a first
run, connects MCP servers and plugins, and opens the composer.

```mermaid
flowchart TD
  A["zelcode"] --> B{"mode?"}
  B -->|"default"| C["TUI (OpenTUI)"]
  B -->|"-p / --print"| D["headless one turn"]
  B -->|"serve"| E["HTTP server /api"]
  B -->|"update"| F["git fetch + pull --ff-only"]
  C --> G["load zelcode.json + auth.json"]
  G --> H["connect MCP servers"]
  H --> I["load plugins (logo last)"]
  I --> J["composer ready"]
  D --> K["runTurn"]
  J --> K
  K --> L["save session"]
```

### 2. One turn

A submitted prompt starts `runTurn` (`src/agent/loop.ts`):

1. If auto-compaction is on and the estimated history size is over the
   threshold, the history is summarized first (the new prompt is appended
   after, so it is never folded away).
2. The history is sent to `POST /v1/chat/completions` with `stream: true` and
   the tool schemas the agent may use.
3. The SSE stream (`src/api/sse.ts`) is parsed chunk by chunk; text and
   reasoning deltas go to the UI, tool-call fragments are accumulated by index
   into complete calls.
4. The assistant message (text and/or tool calls) is appended to the history.
5. Each tool call is checked against the agent's tool list, plan mode, and the
   permission table. `ask` opens the Allow/Always/Deny panel; `allow` runs
   directly; `deny` records a refusal for the model.
6. Approved calls execute (in parallel tool batches they run concurrently),
   and their output is appended as `tool` messages.
7. Steps 2-6 repeat until the model answers without tool calls, the step limit
   is hit, or the turn is interrupted. Every turn ends with exactly one
   terminal state (complete, aborted, or error).

```mermaid
flowchart TD
  U["prompt submitted"] --> AC{"auto-compact<br/>over threshold?"}
  AC -->|"yes"| S["summarize history"]
  AC -->|"no"| R
  S --> R["POST /chat/completions<br/>(stream)"]
  R --> P["parse SSE deltas"]
  P --> M["append assistant message"]
  M --> T{"tool calls?"}
  T -->|"no"| DONE["turn complete"]
  T -->|"yes"| PERM{"permission"}
  PERM -->|"allow"| RUN["execute tools"]
  PERM -->|"ask"| PANEL["Allow once /<br/>Always allow / Deny"]
  PERM -->|"deny"| REJ["record refusal"]
  PANEL -->|"approved"| RUN
  PANEL -->|"denied"| REJ
  RUN --> RES["append tool results"]
  REJ --> RES
  RES --> LIM{"steps left?"}
  LIM -->|"yes"| R
  LIM -->|"no"| ERR["step-limit error"]
```

### 3. Streaming and retries

The client (`src/api/client.ts`) reads the response as an SSE stream. Before
anything is shown, a failed request is retried by `src/retry.ts` (4 retries,
30 s apart) for network errors, timeouts, 408, 429 and 5xx; after the first
visible token it is never retried, to avoid duplicated output. `timeout` and
`headerTimeout` from `provider.zelai.options` bound each attempt.

### 4. Persistence

The conversation is a plain `ChatMessage[]`. After each turn it is written to
`$ZELCODE_HOME/sessions/<id>.json` together with the model, title and token
stats. Resuming rebuilds the transcript from that history; compaction and undo
just replace the array and save again.

### 5. Customization

Tools live in one registry (`src/agent/tools.ts`) that plugins and MCP servers
add to at startup. The UI is driven by hooks: each rendered element registers a
painter that re-applies its colors when the theme changes, and plugin hooks
supply the watermark, prompt options, header/status segments, keybindings,
commands and event observers. The logo itself is a mandatory plugin.

## Architecture

```
src/
├─ index.ts          entry: TUI, headless (-p), --list-models, serve, update
├─ config.ts         CLI flags + environment
├─ settings.ts       zelcode.json + auth.json ($ZELCODE_HOME)
├─ models.ts         model tiers (agnes = free, the rest payg)
├─ retry.ts          retry policy (4 retries, 30s)
├─ update.ts         git fast-forward updates
├─ server.ts         `zelcode serve`: HTTP/SSE surface
├─ api/
│  ├─ types.ts       OpenAI-compatible wire types
│  ├─ sse.ts         incremental text/event-stream parser
│  └─ client.ts      ZelClient: GET /models, POST /chat/completions
├─ agent/
│  ├─ agents.ts      agent catalog (defaults + zelcode.json)
│  ├─ compact.ts     summarize the conversation
│  ├─ tools.ts       built-in tools + the runtime registry
│  └─ loop.ts        stream → tool calls → results → repeat
├─ mcp/
│  ├─ client.ts      MCP stdio and Streamable HTTP clients
│  └─ index.ts       connect servers, register their tools
├─ plugin/
│  ├─ types.ts       ZelcodePlugin hooks
│  └─ load.ts        plugin loader
├─ session/
│  └─ store.ts       JSON session store + metadata index
└─ ui/
   ├─ app.ts         OpenTUI layout, dialogs, key handling
   ├─ prompt.ts      the composer: multi-line input + prompt history
   ├─ onboarding.ts  first-run welcome: API key + appearance
   ├─ theme.ts       zelapi design tokens, dark and light palettes
   ├─ art.ts         {role} art parser for watermarks
   ├─ keys.ts        keybinding matcher
   └─ brand.ts       the block-letter wordmark
plugins/
├─ zelcode.ts        mandatory logo watermark
├─ night.ts          moon and stars by night
├─ morning.ts        sunrise scene
├─ afternoon.ts      high sun scene
└─ art.ts            centering, clouds, daypart helpers
test/                unit and integration tests (bun test)
```

## Development

```sh
bun test          # unit and integration tests
bun run typecheck # tsc --noEmit
bun run dev       # start the TUI from source
```

The tests cover the SSE parser, the API client against a mock gateway, every
tool, the agent loop (sub-agents, permissions, auto-compaction), MCP over stdio
and HTTP, plugins, settings/migration, the session store, the update logic and
the serve endpoints. UI behavior is exercised by driving the real TUI in a PTY.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `zelcode: command not found` | `~/.bun/bin` is not on `PATH`; use a wrapper in `/usr/local/bin` (see [Install](#install)). |
| `That is not a ZelAI API key.` | The stored key is wrong or expired: set a new one with `/key <key>`, `--api-key`, or `ZELAPI_API_KEY`. |
| `Model '…' is not available on this gateway.` | Check the id with `--list-models`; the catalogue may have changed. |
| `retrying in 30s` | The gateway is failing transiently; zelcode retries 4 times before giving up. |
| Sandboxed shell refuses a path | File tools stay inside the workspace; use `bash` with the right permissions for anything outside. |
| The UI is garbled | Use a truecolor terminal and a font with box-drawing glyphs. |
