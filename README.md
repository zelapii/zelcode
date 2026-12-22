# zelcode

A terminal coding agent for the [ZelAI](https://zelapi.web.id) gateway, written in
TypeScript and running on [Bun](https://bun.sh) with [OpenTUI](https://opentui.com)
for the interface.

zelcode speaks the gateway's OpenAI-compatible protocol at
`https://zelapi.web.id/v1` (see <https://zelapi.web.id/docs>): it lists models with
`GET /models`, streams answers with `POST /chat/completions`, and can drive a local
tool loop (`bash`, `read_file`, `write_file`, `edit_file`, `list_files`) in your
workspace.

## Run

```sh
bun install
bun run src/index.ts            # interactive TUI
bun run src/index.ts -p "list the files in src and explain the SSE parser"
echo "review the diff for bugs" | bun run src/index.ts -p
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

## First run

The first launch opens a welcome screen:

1. **API key** - paste a key, or press Enter to skip. No key yet? Create one at
   [zelapi.web.id](https://zelapi.web.id) (the API docs are at
   [zelapi.web.id/docs](https://zelapi.web.id/docs)). Some models are keyless,
   and a key can be added later with `/key`.
2. **Appearance** - choose the `dark` or `light` terminal palette (`↑`/`↓`,
   Enter to save, Esc to go back).

Choices are stored in `$ZELCODE_HOME/zelcode.json` (default `~/.zelcode`) and
the flow is not shown again once that file exists. Re-run it with `--onboard`,
or skip it with `--no-onboarding`; `--theme dark|light` picks the palette
directly.

## Authentication

The gateway is keyless for some models and requires a key for others
(`requires_api_key` in the catalogue). Set a key when you have one:

```sh
export ZELAPI_API_KEY=...
```

Without a key zelcode sends a non-empty placeholder, which keyless models ignore,
per the gateway docs.

The key is stored in `$ZELCODE_HOME/auth.json` (default `~/.zelcode/auth.json`,
written with `0600` permissions) under the `zelai` provider entry, or supplied
per run through `ZELAPI_API_KEY` / `--api-key`.

## Configuration (`zelcode.json`)

Preferences follow the ZelAI client configuration schema
(<https://zelapi.web.id/config.json>) in `$ZELCODE_HOME/zelcode.json` (a
`zelcode.json` in the workspace is layered on top; legacy `config.json` files
are migrated automatically):

```json
{
  "$schema": "https://zelapi.web.id/config.json",
  "theme": { "name": "zelapi", "mode": "dark" },
  "model": "deepseek-v4.1-flash-free",
  "provider": {
    "zelai": {
      "options": {
        "baseURL": "https://zelapi.web.id/v1",
        "apiKey": "{env:ZELAI_API_KEY}",
        "timeout": 600000,
        "headerTimeout": 60000
      },
      "models": { "mistral-5-nano": { "name": "Mistral 5 Nano" } }
    }
  },
  "keybinds": { "leader": "ctrl+x" },
  "permission": { "edit": "ask", "bash": "allow" },
  "compaction": { "auto": true, "threshold": 80000 },
  "agent": {
    "reviewer": { "description": "reviews diffs", "prompt": "You review code.", "tools": { "write_file": false } }
  },
  "mcp": {
    "filesystem": {
      "type": "local",
      "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "environment": {},
      "enabled": true
    }
  }
}
```

`theme` accepts a string or `{ name, mode }`; `keybinds.leader` changes the
leader key. From the schema: `model` and `small_model` use the
`provider/model` form (the prefix is stripped before calling the gateway),
`provider.zelai.options` carries `baseURL`, `apiKey` (literal or `{env:VAR}`),
`timeout` and `headerTimeout`, and `provider.zelai.models.<id>.name` is the
display name used in the header, footer, and model picker.

`permission` maps tool families (`bash`, `edit`, `mcp`, `task`, ...) to
`ask` (default for mutating tools), `allow`, or `deny`; an agent's own
`permission` overrides the global one. `agent` entries add or override agents
(selectable with `/agent` or `Shift+Tab` when `mode` is `primary`/`all`, and
each may set its own `prompt`, `model`, `tools`, and `permission`).
`compaction.auto` summarizes the conversation automatically once the token
estimate passes `threshold`.

## MCP servers

Add Model Context Protocol servers under `mcp` in `zelcode.json` (see above).
zelcode spawns each local server over stdio at startup and registers its tools
with the model as `<server>__<tool>`; calls ask for approval like any other
mutating tool. `type: "remote"` entries speak MCP over Streamable HTTP
(`url` plus optional `headers`).

`/mcp` lists the connected servers and their tools. A server that fails to
start is reported and skipped; the rest still load. Headless runs (`-p`)
connect the same servers.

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
  watermark: (width) => "        ,,\n       (o )\n   ><((((°>",
  commands: [
    {
      name: "hello",
      description: "print a greeting",
      run: (ctx) => ctx.print("hello from the demo plugin"),
    },
  ],
  tools: [], // extra model tools, registered like built-ins
} satisfies ZelcodePlugin;
```

- `watermark` draws art behind the chat: the first plugin that returns a
  string wins, and returning `undefined` defers to the next one;
  `watermarkFrames` + `watermarkFps` animate it.
- Bundled sky plugins `plugins/night.ts`, `morning.ts` and `afternoon.ts` keep
  the zelcode wordmark centered and decorate around it (moon, stars, sun,
  clouds, birds) for their part of the day. Enable all three and the clock
  picks the scene.
- `commands` join the `/` menu and the command palette.
- `prompt` customizes the composer, e.g. `{ "placeholder": "…", "height": 2 }`.
- `theme` overrides palette tokens per mode: `{ "dark": { "accent": "#00ff00" } }`.
- `header` and `status` return extra segments for the header and status bar.
- `keys` adds global bindings (`{ "key": "ctrl+k", "description": "…", "run": (ctx) => … }`).
- `onEvent` observes agent events (deltas, tool calls, usage, errors).
- `tools` are registered with the agent (same shape as the built-in tools).
- `plugins/zelcode.ts` is mandatory: it always loads last and supplies the
  default logo, so any user plugin's watermark overrides it.

## Commands and keys

Typing `/` opens the command menu above the prompt box; `↑`/`↓` move, `Tab` or
`Enter` selects, `Esc` closes.

| Input | Action |
| --- | --- |
| `/help` | open the command palette |
| `/model [id]` | select a model from the catalogue, or switch directly |
| `/models` | select a model from the catalogue |
| `/agent` | select the `build` or `plan` agent (also `Shift+Tab`) |
| `/sessions` | search saved sessions and resume one |
| `/new` | start a new session |
| `/rename <name>` | name the current session |
| `/theme` | select the terminal palette |
| `/stats` | token usage and session details |
| `/compact` | summarize the conversation to free context |
| `/undo` | undo the last message |
| `/redo` | redo the last undone message |
| `/find` | find in the session transcript |
| `/fork` | fork the session into a new one |
| `/fork-from` | fork from before an earlier message |
| `/subagent` | pick, run, or create a sub-agent (`/subagent new <name> <desc>`) |
| `/revert` | revert to before an earlier message |
| `/diff` | show the workspace git diff |
| `/update` | update this checkout from its git upstream (`/update check` to only report) |
| `/clear` | clear the transcript and conversation |
| `/yolo` | toggle auto-approval of tool calls |
| `/key [key]` | show or set the API key for this run |
| `/quit`, `/exit` | exit (also `Ctrl+C` twice) |
| `Ctrl+C` | interrupt the running turn, or quit when idle |
| `y` / `n` | approve or deny a tool call |

Every picker is searchable: type to filter, `↑`/`↓` to move, `Enter` to choose,
`Esc` to close. In the session picker `Ctrl+D` deletes the selected session.

The composer is multi-line: `Enter` sends, `Shift+Enter` (or `Ctrl+J`) adds a
line, and `@` completes workspace file paths. Tool permissions appear as a panel
with **Allow once**, **Always allow** (for the rest of the session), and
**Deny**.

## Keys

| Key | Action |
| --- | --- |
| `Ctrl+P` | command palette |
| `Ctrl+X` then `p` | command palette (leader shortcuts) |
| `Ctrl+X` then `m` / `a` / `l` / `s` / `t` / `n` / `f` / `c` / `u` / `r` / `y` / `q` | model / agent / sessions / status / theme / new / find / compact / undo / redo / copy last answer / quit |
| `Shift+Tab` | switch agent (build ⇄ plan) |
| `F2` / `Shift+F2` | cycle the model forward / backward |
| `Ctrl+O` | session list |
| `Ctrl+R` | rename the session |
| `PageUp` / `PageDown` | scroll the transcript |
| `↑` / `↓` | prompt history (from an empty composer) |
| `Esc` | interrupt a running turn, or close a dialog |
| `Ctrl+D` | exit when the composer is empty |
| `Ctrl+C` | interrupt a running turn, or quit when idle |

## Agents and sub-agents

- **build** (default) has the full toolset: read and write files, run commands.
- **plan** is read-only: it can inspect the workspace and propose a plan, but
  mutating tool calls are refused. Switch with `Shift+Tab` or `/agent`.
- Any agent from the `agent` section of `zelcode.json` joins the same list,
  with its own prompt, model, tool toggles, and permissions.
- The model can delegate to a **sub-agent** through the `task` tool: a nested
  turn with its own context and system prompt (`general` for full work,
  `explore` for read-only investigation). Sub-agents cannot spawn further
  sub-agents, and share the same approval prompts.

## Stats

The gateway's token usage is accumulated per session and shown on the right
of the status bar (`ctx`, total `in`, total `out`); `/stats` prints the full
breakdown. Usage is stored with the session, so it survives a resume.

Tool calls that are not read-only ask for approval first; `--yolo` approves
everything. Headless runs (`-p`) deny anything that is not read-only unless
`--yolo` is passed.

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

`POST /api/turn` takes `{ "prompt": "...", "session_id"?: "...", "model"?: "...", "agent"?: "build"|"plan", "stream"?: true, "yolo"?: true }`.
Without `stream` it replies `{ session_id, text, tool_calls }`; with
`stream: true` it emits SSE events (`start`, `assistant_delta`, `tool_start`,
`tool_end`, `usage`, `done`, then `[DONE]`). Mutating tool calls are denied
unless `yolo` is true for that turn (or the server runs with `--yolo`). Set
`ZELCODE_SERVER_TOKEN` to require `Authorization: Bearer <token>`.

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

## Sessions

Every conversation is saved after each turn to
`$ZELCODE_HOME/sessions/<id>.json` (default `~/.zelcode/sessions`), titled after
its first prompt and renameable with `/rename`. `/sessions` lists them newest
first with age, message count, and model, and reopening one restores its whole
transcript and tool history.

## Options

```
-p, --print                 headless mode
    --prompt <text>         prompt to run (implies --print)
-m, --model <id>            model id (default: deepseek-v4.1-flash-free)
    --base-url <url>        API base URL (default: https://zelapi.web.id/v1)
    --api-key <key>         API key for models that require one
-C, --cwd <dir>             working directory for the agent
    --yolo                  auto-approve every tool call
    --max-steps <n>         tool-loop step limit (default: 24)
    --theme <dark|light>    terminal palette
    --no-onboarding         skip the welcome/setup screen
    --onboard               force the welcome/setup screen
    --update <mode>         auto-update: auto | off | check
    --list-models           print the gateway catalogue and exit
```

Settings resolve as: CLI flag → environment → saved settings →
default. Environment: `ZELAPI_BASE_URL`, `ZELAPI_API_KEY`, `ZELCODE_MODEL`,
`ZELCODE_CWD`, `ZELCODE_THEME`, `ZELCODE_HOME` (config and session storage,
default `~/.zelcode`).

## Architecture

```
src/
├─ index.ts          entry: TUI, headless (-p), --list-models
├─ config.ts         CLI flags + environment
├─ api/
│  ├─ types.ts       OpenAI-compatible wire types
│  ├─ sse.ts         incremental text/event-stream parser
│  └─ client.ts      ZelClient: GET /models, POST /chat/completions (streaming)
├─ agent/
│  ├─ tools.ts       bash / read_file / write_file / edit_file / list_files
│  └─ loop.ts        stream → tool calls → results → repeat
├─ settings.ts       zelcode.json + auth.json ($ZELCODE_HOME)
├─ plugin/           plugin types + loader (plugins/ holds examples)
├─ server.ts         `zelcode serve`: HTTP/SSE surface
├─ mcp/              MCP stdio client + tool registration
├─ session/
│  └─ store.ts       JSON session store + metadata index
└─ ui/
   ├─ theme.ts       zelapi design tokens, dark and light palettes
   ├─ onboarding.ts  first-run welcome: API key + appearance
   ├─ prompt.ts      the composer: multi-line input + prompt history
   └─ app.ts          OpenTUI layout: header, transcript, menus, composer
```

The agent loop keeps one `ChatMessage[]` history: the model's streamed reply is
appended, each tool call is executed (after approval) and its result is fed back
as a `tool` message, until the model answers without tool calls or the step
limit is reached.

## Development

```sh
bun test          # SSE parser, API client (mock gateway), tools
bun run typecheck # tsc --noEmit
```

The UI palette follows the zelapi design system: dark warm background
(`#0e0f0e`), raised surface (`#252525`), muted text (`#a2a2a2`), a single orange
accent (`#fd5a0e`), and success/warning/danger states.
