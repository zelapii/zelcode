import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  BoxRenderable,
  MarkdownRenderable,
  RenderableEvents,
  ScrollBoxRenderable,
  SyntaxStyle,
  TextAttributes,
  TextRenderable,
  createCliRenderer,
  type KeyEvent,
  type Renderable,
} from "@opentui/core";
import { ZelClient } from "../api/client.ts";
import type { ChatMessage, ModelInfo, Usage } from "../api/types.ts";
import { runSubAgent, runTurn, type AgentEvent, type ApprovalRequest } from "../agent/loop.ts";
import { agentCatalog, agentSpec, agentSystemPrompt, primaryAgents, type AgentSpec } from "../agent/agents.ts";
import { compactMessages } from "../agent/compact.ts";
import { allTools, describeCall } from "../agent/tools.ts";
import { APP_NAME, APP_VERSION, bareModelId, type Config } from "../config.ts";
import {
  configPath,
  saveApiKey,
  updateZelcodeConfig,
  zelcodeHome,
  type AgentConfig,
  type ProviderOptions,
  type ThemeMode,
} from "../settings.ts";
import { builtinPluginPath, loadPlugins, registerPluginTools } from "../plugin/load.ts";
import { update } from "../update.ts";
import type { PluginCommand, PluginContext, PluginKey } from "../plugin/types.ts";
import { parseArt } from "./art.ts";
import { matchesBinding } from "./keys.ts";
import { SessionStore, timeAgo, type SessionRecord, type SessionStats } from "../session/store.ts";
import { modelTierLabel } from "../models.ts";
import { connectMcpServers, type McpConnection } from "../mcp/index.ts";
import { LOGO } from "./brand.ts";
import { runOnboarding } from "./onboarding.ts";
import { Prompt } from "./prompt.ts";
import { setTheme, setThemeOverrides, theme, type Theme } from "./theme.ts";

type ColorRole = keyof Theme;

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (approved: boolean) => void;
}

interface SlashCommand {
  name: string;
  description: string;
  takesArg?: boolean;
}

interface DialogItem {
  label: string;
  description?: string;

  category?: string;
  value: string;
}

interface DialogState {

  kind: "slash" | "dialog";
  title: string;
  items: DialogItem[];
  index: number;
  query: string;

  queryPrefix?: string;

  grouped?: boolean;

  hints?: string;
  onSelect: (item: DialogItem) => void;
  onDelete?: (item: DialogItem) => void;

  onQueryChange?: (query: string, state: DialogState) => void;

  onHighlight?: (item: DialogItem | undefined) => void;
}

const SLASH_COMMANDS: SlashCommand[] = [
  { name: "help", description: "list slash commands" },
  { name: "model", description: "select or switch the model", takesArg: true },
  { name: "models", description: "select a model from the catalogue" },
  { name: "agent", description: "select build or plan agent" },
  { name: "sessions", description: "resume a saved session" },
  { name: "new", description: "start a new session" },
  { name: "rename", description: "name the current session", takesArg: true },
  { name: "theme", description: "select the terminal palette" },
  { name: "stats", description: "token usage and session details" },
  { name: "debug", description: "diagnostics: versions, paths, tools, stats" },
  { name: "compact", description: "summarize the conversation to free context" },
  { name: "undo", description: "undo the last message" },
  { name: "redo", description: "redo the last undone message" },
  { name: "find", description: "find in the session transcript" },
  { name: "mcp", description: "list connected MCP servers and tools" },
  { name: "update", description: "check for and install updates" },
  { name: "menu", description: "open the sidebar menu" },
  { name: "subagent", description: "run or create a sub-agent", takesArg: true },
  { name: "fork", description: "fork the session into a new one" },
  { name: "fork-from", description: "fork from an earlier message" },
  { name: "revert", description: "revert to before an earlier message" },
  { name: "diff", description: "show the workspace git diff" },
  { name: "clear", description: "clear the transcript" },
  { name: "yolo", description: "toggle auto-approval of tools" },
  { name: "key", description: "show or set the API key", takesArg: true },
  { name: "quit", description: "exit zelcode" },
];

const TOOL_PREVIEW_LINES = 10;
const MENU_ROWS = 8;

function preview(text: string, lines = TOOL_PREVIEW_LINES): string {
  const all = text.trimEnd().split("\n");
  if (all.length <= lines) return all.join("\n");
  return [...all.slice(0, lines), `… (+${all.length - lines} lines)`].join("\n");
}

function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${n}`;
}

const emptyStats = (): SessionStats => ({ input: 0, output: 0, cached: 0, context: 0 });

export async function runTui(config: Config): Promise<void> {
  setTheme(config.theme);
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    backgroundColor: theme.background,
  });

  if (config.onboard) {
    const result = await runOnboarding(renderer, {
      initialKey: config.apiKey,
      initialTheme: config.theme,
    });
    if (result) {
      if (result.apiKey) config.apiKey = result.apiKey;
      setTheme(result.theme);
    }
  }

  const client = new ZelClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    timeoutMs: config.requestTimeout,
    headerTimeoutMs: config.headerTimeout,
  });
  const store = new SessionStore();
  let agents = agentCatalog(config.agents);
  let agent = "build";
  let session: SessionRecord = store.create({ model: config.model, cwd: config.cwd });
  session.history = [{ role: "system", content: agentSystemPrompt(agentSpec(agents, agent), config.cwd) }];
  let history: ChatMessage[] = session.history;
  let stats: SessionStats = emptyStats();
  let model = config.model;
  let provider = config.provider;
  let yolo = config.yolo;
  let busy = false;
  let aborter: AbortController | null = null;
  let pendingApproval: PendingApproval | null = null;
  let dialog: DialogState | null = null;
  let leaderPending = false;
  let retryPending = false;
  let sidebarOpen = false;
  let sidebarIndex = 0;
  interface CatalogueEntry {
    provider: string;
    model: ModelInfo;
  }
  let modelCache: CatalogueEntry[] = [];

  const undoStack: ChatMessage[][] = [];
  const redoStack: ChatMessage[][] = [];

  const findable: { el: Renderable; text: string }[] = [];
  const mcpConnections: McpConnection[] = [];
  let closeMcp: (() => void) | null = null;
  const pluginNames: string[] = [];
  const pluginWatermarks: ((width: number) => string | undefined)[] = [];
  const pluginFrameSets: { frames: (width: number) => string[]; fps: number }[] = [];
  let watermarkFrames: string[] = [];
  let watermarkFps = 4;
  let pluginHeader: ((ctx: PluginContext) => string) | undefined;
  let pluginStatus: ((ctx: PluginContext) => string) | undefined;
  const pluginKeys: PluginKey[] = [];
  const pluginEventHandlers: ((event: AgentEvent) => void)[] = [];
  let watermarkLogo: TextRenderable | null = null;
  let watermarkArt = "";
  let watermarkScene = "";
  let watermarkBase: ColorRole = "border";
  let watermarkFrame = 0;
  let watermarkTimer: ReturnType<typeof setInterval> | null = null;
  let watermarkClock: ReturnType<typeof setInterval> | null = null;
  const pluginCommands: SlashCommand[] = [];
  const pluginRunners = new Map<string, PluginCommand>();

  const allCommands = (): SlashCommand[] => [...SLASH_COMMANDS, ...pluginCommands];
  let streamEntry: MarkdownRenderable | null = null;
  let reasoningEntry: TextRenderable | null = null;
  let streamText = "";
  let reasoningText = "";
  let turnStartedAt = 0;
  let statusRole: ColorRole = "mutedStrong";
  const painters: { apply: () => void }[] = [];
  const transcriptChildren: Renderable[] = [];
  let watermark: BoxRenderable | null = null;
  let watermarkPainter: { apply: () => void } | null = null;


  const screen = new BoxRenderable(renderer, {
    flexDirection: "column",
    flexGrow: 1,
    backgroundColor: theme.background,
  });
  renderer.root.add(screen);

  const header = new BoxRenderable(renderer, {
    height: 2,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: 1,
    paddingRight: 1,
    border: ["bottom"],
    borderColor: theme.borderMuted,
    backgroundColor: theme.background,
    flexShrink: 0,
  });
  const brand = new TextRenderable(renderer, {
    content: "zelcode",
    fg: theme.accent,
    attributes: TextAttributes.BOLD,
  });
  const headerModel = new TextRenderable(renderer, {
    content: "",
    fg: theme.muted,
  });
  header.add(brand);
  header.add(headerModel);

  const transcript = new ScrollBoxRenderable(renderer, {
    flexGrow: 1,
    paddingLeft: 1,
    paddingRight: 1,
    scrollY: true,
    scrollX: false,
    stickyScroll: true,
    stickyStart: "bottom",
    zIndex: 1,
    backgroundColor: "transparent",
    verticalScrollbarOptions: { visible: false },
  });

  const statusBar = new BoxRenderable(renderer, {
    height: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: 1,
    paddingRight: 1,
  });
  const statusText = new TextRenderable(renderer, {
    content: "ready",
    fg: theme.mutedStrong,
  });
  const modelText = new TextRenderable(renderer, {
    content: "",
    fg: theme.mutedStrong,
  });
  const statsText = new TextRenderable(renderer, {
    content: "",
    fg: theme.mutedStrong,
  });
  statusBar.add(statusText);
  statusBar.add(modelText);
  statusBar.add(statsText);

  const menuBox = new BoxRenderable(renderer, {
    flexDirection: "column",
    zIndex: 2,
    marginLeft: 1,
    marginRight: 1,
    paddingLeft: 1,
    paddingRight: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border,
    backgroundColor: theme.surface,
    flexShrink: 0,
    visible: false,
  });

  const prompt = new Prompt(renderer, theme, {
    placeholder: "Ask zelcode to build something…  (Enter sends · Shift+Enter adds a line)",
    onSubmit: (text) => {
      void submit(text);
    },
    onChange: (text) => {
      onComposerChange(text);
    },
  });
  const composer = prompt.container;

  const composerText = (): string => prompt.text();

  const setComposer = (text: string): void => {
    prompt.setText(text);
  };

  const onComposerChange = (text: string): void => {
    updateSlashMenu(text);
    void updateFileMenu(text);
  };

  const sidebar = new BoxRenderable(renderer, {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: 34,
    zIndex: 10,
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border,
    backgroundColor: theme.surface,
    visible: false,
  });

  screen.add(header);
  screen.add(transcript);
  screen.add(statusBar);
  screen.add(menuBox);
  screen.add(composer);
  screen.add(sidebar);


  const setStatus = (text: string, role: ColorRole = "mutedStrong"): void => {
    statusRole = role;
    const extra = text === "ready" ? pluginStatus?.(pluginCtx()) : undefined;
    statusText.content = extra ? `${text} · ${extra}` : text;
    statusText.fg = theme[role];
  };

  interface LineStyle {
    role: ColorRole;
    attrs?: number;
    paddingLeft?: number;
    marginTop?: number;
    marginBottom?: number;
  }



  interface PickedArt {
    art: string;
    base: ColorRole;
    frames: string[];
    fps: number;
  }

  /** Re-evaluated whenever the clock may have moved the daypart. */
  const pickWatermarkArt = (): PickedArt => {
    let frames: string[] = [];
    let fps = 4;
    let custom: string | undefined;
    for (const set of pluginFrameSets) {
      const candidate = set.frames(renderer.width);
      if (candidate.length > 0) {
        frames = candidate;
        fps = set.fps;
        custom = candidate[0];
        break;
      }
    }
    if (!custom) {
      for (const provider of pluginWatermarks) {
        const art = provider(renderer.width);
        if (art) {
          custom = art;
          break;
        }
      }
    }
    return {
      art:
        custom ??
        (renderer.width >= 60
          ? LOGO.split("\n")
              .map((line) => line.replace(/█/g, "▒"))
              .join("\n")
          : "░ zelcode ░"),
      base: custom ? "muted" : "border",
      frames,
      fps,
    };
  };

  const paintWatermarkArt = (): void => {
    if (!watermarkLogo) return;
    watermarkLogo.clear();
    watermarkLogo.add(parseArt(watermarkArt, watermarkBase, theme));
  };

  const startWatermarkAnimation = (): void => {
    if (watermarkTimer) {
      clearInterval(watermarkTimer);
      watermarkTimer = null;
    }
    if (watermarkFrames.length <= 1) return;
    watermarkFrame = 0;
    watermarkTimer = setInterval(() => {
      watermarkFrame = (watermarkFrame + 1) % watermarkFrames.length;
      watermarkArt = watermarkFrames[watermarkFrame]!;
      paintWatermarkArt();
    }, Math.max(50, Math.round(1000 / watermarkFps)));
    watermarkTimer.unref?.();
  };

  const applyWatermarkArt = (picked: PickedArt): void => {
    watermarkScene = picked.art;
    watermarkArt = picked.art;
    watermarkBase = picked.base;
    watermarkFrames = picked.frames;
    watermarkFps = picked.fps;
    if (watermarkLogo) {
      watermarkLogo.fg = theme[watermarkBase];
      watermarkLogo.attributes =
        picked.base === "border" ? TextAttributes.DIM : TextAttributes.NONE;
    }
    paintWatermarkArt();
    startWatermarkAnimation();
  };

  /** Follow the clock: swap the scene when the daypart changes. */
  const refreshWatermark = (): void => {
    if (!watermark) return;
    const picked = pickWatermarkArt();
    if (picked.art !== watermarkScene) applyWatermarkArt(picked);
  };

  const showWatermark = (): void => {
    if (watermark) return;
    const box = new BoxRenderable(renderer, {
      position: "absolute",
      top: 2,
      bottom: 6,
      left: 0,
      right: 0,
      zIndex: 0,
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
    });
    const logo = new TextRenderable(renderer, {
      content: "",
      fg: theme.border,
      attributes: TextAttributes.DIM,
      wrapMode: "none",
      flexShrink: 0,
    });
    box.add(logo);
    screen.add(box);
    watermark = box;
    watermarkLogo = logo;
    applyWatermarkArt(pickWatermarkArt());
    const painter = {
      apply: () => {
        if (!watermarkLogo) return;
        watermarkLogo.fg = theme[watermarkBase];
        paintWatermarkArt();
      },
    };
    painters.push(painter);
    watermarkPainter = painter;
    watermarkClock = setInterval(refreshWatermark, 60_000);
    watermarkClock.unref?.();
  };


  const syncWatermark = (): void => {
    if (!watermark) return;
    watermark.visible = !sidebarOpen && !busy && history.length <= 1;
  };


  const addLine = (content: string, style: LineStyle): TextRenderable => {
    const el = new TextRenderable(renderer, {
      content,
      fg: theme[style.role],
      attributes: style.attrs ?? TextAttributes.NONE,
      wrapMode: "word",
      paddingLeft: style.paddingLeft ?? 0,
      marginTop: style.marginTop ?? 0,
      marginBottom: style.marginBottom ?? 0,
    });
    painters.push({
      apply: () => {
        el.fg = theme[style.role];
      },
    });
    transcript.add(el);
    transcriptChildren.push(el);
    findable.push({ el, text: content });
    return el;
  };


  /** Assistant prose is markdown: conceal the markers, style what survives. */
  const buildMarkdownSyntax = (): SyntaxStyle =>
    SyntaxStyle.fromStyles(
      {
        "markdown.text": { fg: theme.assistant },
        "markdown.heading": { fg: theme.accent, bold: true },
        "markdown.strong": { bold: true },
        "markdown.emphasis": { italic: true },
        "markdown.link": { fg: theme.accent, underline: true },
        "markdown.link_text": { fg: theme.accent },
        "markdown.code": { fg: theme.warning },
        "markdown.block_quote": { fg: theme.muted },
        "markdown.list_item": { fg: theme.accent },
        "markdown.horizontal_rule": { fg: theme.mutedStrong },
      },
      renderer.nativeScene,
    );

  const addMarkdown = (content: string, streaming: boolean): MarkdownRenderable => {
    const el = new MarkdownRenderable(renderer, {
      content,
      syntaxStyle: buildMarkdownSyntax(),
      fg: theme.assistant,
      paddingLeft: 3,
      streaming,
      flexShrink: 0,
    });
    transcript.add(el);
    transcriptChildren.push(el);
    painters.push({
      apply: () => {
        el.fg = theme.assistant;
        el.syntaxStyle = buildMarkdownSyntax();
      },
    });
    return el;
  };

  const addUserMessage = (text: string): void => {
    const borderRole: ColorRole = agent === "plan" ? "warning" : "accent";
    const box = new BoxRenderable(renderer, {
      flexDirection: "column",
      width: "100%",
      marginBottom: 1,
      paddingLeft: 1,
      paddingRight: 1,
      border: ["left"],
      borderColor: theme[borderRole],
      backgroundColor: theme.surfaceRaised,
    });
    const el = new TextRenderable(renderer, {
      content: text,
      fg: theme.text,
      wrapMode: "word",
    });
    box.add(el);
    transcript.add(box);
    transcriptChildren.push(box);
    findable.push({ el: box, text });
    painters.push({
      apply: () => {
        box.backgroundColor = theme.surfaceRaised;
        box.borderColor = theme[borderRole];
      },
    });
  };


  const addRow = (label: string, value: string, role: ColorRole = "textSecondary"): void => {
    const row = new BoxRenderable(renderer, {
      flexDirection: "row",
      paddingLeft: 3,
      flexShrink: 0,
    });
    const labelEl = new TextRenderable(renderer, {
      content: label.padEnd(11),
      fg: theme.mutedStrong,
      flexShrink: 0,
    });
    const valueEl = new TextRenderable(renderer, {
      content: value,
      fg: theme[role],
      wrapMode: "word",
      flexGrow: 1,
    });
    row.add(labelEl);
    row.add(valueEl);
    transcript.add(row);
    transcriptChildren.push(row);
    findable.push({ el: row, text: `${label} ${value}` });
    painters.push({
      apply: () => {
        labelEl.fg = theme.mutedStrong;
        valueEl.fg = theme[role];
      },
    });
  };

  const toolIcon = (name: string): string =>
    ({
      bash: "$",
      read_file: "→",
      write_file: "←",
      edit_file: "±",
      multiedit: "≠",
      list_files: "≡",
      glob: "◌",
      grep: "⌕",
      webfetch: "↯",
      task: "◈",
    })[name] ?? "⏺";

  const addInfo = (text: string): void => {
    addLine(text, {
      role: "mutedStrong",
      attrs: TextAttributes.ITALIC,
      paddingLeft: 3,
      marginBottom: 1,
    });
  };

  const addError = (text: string): void => {
    addLine(`Error: ${text}`, { role: "danger", paddingLeft: 3, marginBottom: 1 });
  };

  const clearTranscript = (): void => {
    for (const child of transcriptChildren) transcript.remove(child);
    transcriptChildren.length = 0;
    findable.length = 0;
    painters.length = 0;
    streamEntry = null;
    reasoningEntry = null;
    streamText = "";
    reasoningText = "";
    showWatermark();
    syncWatermark();
  };


  const addTurnFooter = (): void => {
    if (!turnStartedAt) return;
    const label = `${titlecase(agent)} · ${modelDisplay()} · ${formatDuration(
      Date.now() - turnStartedAt,
    )}`;
    turnStartedAt = 0;
    addLine(label, { role: "mutedStrong", paddingLeft: 3, marginBottom: 1 });
  };

  const sessionLabel = (): string => session.title || session.id.slice(0, 8);

  const modelLabel = (id: string): string => config.modelLabels[id] ?? id;

  const modelDisplay = (): string =>
    provider === "zelai" ? modelLabel(model) : `${provider}/${modelLabel(model)}`;

  const titlecase = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

  const pluginCtx = (): PluginContext => ({
    print: addInfo,
    model: () => model,
    agent: () => agent,
    cwd: config.cwd,
  });

  const updateHeader = (): void => {
    const extra = pluginHeader?.(pluginCtx());
    headerModel.content = [sessionLabel(), extra].filter(Boolean).join(" · ");
    modelText.content = `${modelDisplay()} · ${agent}`;
  };

  const updateStatsText = (): void => {
    statsText.content = stats.context
      ? `ctx ${formatTokens(stats.context)} · in ${formatTokens(stats.input)} · out ${formatTokens(stats.output)}`
      : "";
  };

  const renderHistory = (): void => {
    for (const message of history) {
      if (message.role === "system") continue;
      if (message.role === "user") {
        addUserMessage(message.content ?? "");
      } else if (message.role === "assistant") {
        if (message.content) {
          const el = addMarkdown(message.content, false);
          findable.push({ el, text: message.content });
        }
        for (const call of message.tool_calls ?? []) {
          addLine(`${toolIcon(call.function.name)} ${describeCall(call.function.name, call.function.arguments)}`, {
            role: "tool",
            paddingLeft: 3,
            marginBottom: 1,
          });
        }
      } else if (message.role === "tool") {
        addLine(preview(message.content ?? ""), { role: "muted", paddingLeft: 5, marginBottom: 1 });
      }
    }
  };


  const repaint = (): void => {
    screen.backgroundColor = theme.background;
    header.backgroundColor = theme.background;
    header.borderColor = theme.borderMuted;
    modelText.fg = theme.mutedStrong;
    brand.fg = theme.accent;
    headerModel.fg = theme.muted;
    transcript.backgroundColor = "transparent";
    statusText.fg = theme[statusRole];
    statsText.fg = theme.mutedStrong;
    prompt.repaint(theme);
    menuBox.borderColor = theme.border;
    menuBox.backgroundColor = theme.surface;
    for (const painter of painters) painter.apply();
    renderDialog();
    renderSidebar();
  };

  const applyTheme = (mode: ThemeMode): void => {
    config.theme = mode;
    setTheme(mode);
    repaint();
    addInfo(`theme → ${mode}`);
    void updateZelcodeConfig({ theme: mode });
  };


  const persist = async (force = false): Promise<void> => {
    if (!force && history.length <= 1) return;
    session.history = history;
    session.model = model;
    session.stats = stats;
    try {
      await store.save(session);
    } catch (error) {
      addError(`could not save the session: ${(error as Error).message}`);
    }
  };

  const startNewSession = (): void => {
    session = store.create({ model, cwd: config.cwd });
    session.history = [{ role: "system", content: agentSystemPrompt(agentSpec(agents, agent), config.cwd) }];
    history = session.history;
    stats = emptyStats();
    updateStatsText();
    clearTranscript();
    updateHeader();
  };

  const resumeSession = (id: string): void => {
    if (busy) {
      addInfo("wait for the current turn to finish before switching sessions");
      return;
    }
    void (async () => {
      const record = await store.load(id);
      if (!record) {
        addError(`session ${id} could not be loaded`);
        return;
      }
      session = record;
      history = record.history;
      if (record.model) model = record.model;
      if (record.history[0]?.role === "system") {
        record.history[0].content = agentSystemPrompt(agentSpec(agents, agent), config.cwd);
      }
      stats = record.stats ? { ...record.stats } : emptyStats();
      updateStatsText();
      clearTranscript();
      updateHeader();
      renderHistory();
      syncWatermark();
      addInfo(`resumed ${sessionLabel()} · ${history.length} messages`);
    })();
  };


  const filteredItems = (state: DialogState): DialogItem[] => {
    const query = state.query.trim().toLowerCase();
    if (!query) return state.items;
    return state.items.filter(
      (item) =>
        item.label.toLowerCase().includes(query) ||
        item.description?.toLowerCase().includes(query) ||
        item.category?.toLowerCase().includes(query),
    );
  };

  const renderDialog = (): void => {
    for (const child of menuBox.getChildren()) menuBox.remove(child);
    if (!dialog) {
      menuBox.visible = false;
      return;
    }
    const items = filteredItems(dialog);
    const budget = dialog.grouped ? Math.max(6, renderer.height - 10) : MENU_ROWS;
    const start = Math.max(0, Math.min(dialog.index - budget + 1, items.length - budget));
    const visible = items.slice(start, start + budget);
    const query = `${dialog.queryPrefix ?? ""}${dialog.query}`;
    menuBox.add(
      new TextRenderable(renderer, {
        flexShrink: 0,
        content: `${dialog.title}${query ? `  ${query}` : ""}`,
        fg: theme.mutedStrong,
        attributes: TextAttributes.BOLD,
      }),
    );
    if (visible.length === 0) {
      menuBox.add(
        new TextRenderable(renderer, { flexShrink: 0, content: "  no matches", fg: theme.muted }),
      );
    }
    let lastCategory: string | undefined;
    visible.forEach((item, i) => {
      if (dialog!.grouped && item.category && item.category !== lastCategory) {
        lastCategory = item.category;
        menuBox.add(
          new TextRenderable(renderer, {
            flexShrink: 0,
            content: item.category,
            fg: theme.mutedStrong,
            attributes: TextAttributes.BOLD,
          }),
        );
      }
      const selected = start + i === dialog!.index;
      const description = item.description ? `  ${item.description}` : "";
      menuBox.add(
        new TextRenderable(renderer, {
          flexShrink: 0,
          content: `${selected ? "› " : "  "}${item.label}${description}`,
          fg: selected ? theme.accent : theme.textSecondary,
          attributes: selected ? TextAttributes.BOLD : TextAttributes.NONE,
        }),
      );
    });
    const hints =
      dialog.hints ??
      (dialog.kind === "slash"
        ? "↑/↓ move · Enter run · Esc close"
        : `↑/↓ move · Enter select · type to search${dialog.onDelete ? " · Ctrl+D delete" : ""} · Esc close`);
    menuBox.add(
      new TextRenderable(renderer, { flexShrink: 0, content: hints, fg: theme.mutedStrong }),
    );
    menuBox.height = "auto";
    menuBox.visible = true;
  };

  const openDialog = (state: DialogState): void => {
    dialog = state;
    if (state.kind === "dialog") prompt.blur();
    renderDialog();
    state.onHighlight?.(filteredItems(state)[state.index]);
  };

  const closeDialog = (): void => {
    const wasDialog = dialog?.kind === "dialog";
    dialog = null;
    renderDialog();
    if (wasDialog) prompt.focus();
  };

  const moveDialog = (delta: number): void => {
    if (!dialog) return;
    const count = filteredItems(dialog).length;
    if (count === 0) return;
    dialog.index = (dialog.index + delta + count) % count;
    renderDialog();
    dialog.onHighlight?.(filteredItems(dialog)[dialog.index]);
  };

  const setDialogQuery = (query: string): void => {
    if (!dialog) return;
    dialog.query = query;
    dialog.onQueryChange?.(query, dialog);
    dialog.index = 0;
    renderDialog();
    dialog.onHighlight?.(filteredItems(dialog)[0]);
  };

  const chooseDialog = (): void => {
    if (!dialog) return;
    const item = filteredItems(dialog)[dialog.index];
    const onSelect = dialog.onSelect;
    closeDialog();
    if (item) onSelect(item);
  };

  const updateSlashMenu = (value: string): void => {
    if (dialog?.kind === "dialog") return;
    if (!value.startsWith("/") || value.slice(1).includes(" ")) {
      if (dialog?.title === "commands") closeDialog();
      return;
    }
    const token = value.slice(1).toLowerCase();
    const matches = allCommands().filter((command) => command.name.startsWith(token));
    if (matches.length === 0) {
      if (dialog?.title === "commands") closeDialog();
      return;
    }
    const exact = matches.findIndex((command) => command.name === token);
    dialog = {
      kind: "slash",
      title: "commands",
      items: matches.map((command) => ({
        label: `/${command.name}`,
        description: command.description,
        value: command.name,
      })),
      index: exact >= 0 ? exact : 0,
      query: `/${token}`,
      onSelect: (item) => {
        const command = allCommands().find((c) => c.name === item.value);
        if (!command) return;
        if (command.takesArg && command.name !== token) {
          setComposer(`/${command.name} `);
          prompt.focus();
        } else {
          setComposer("");
          void runCommand(command.name, "");
        }
      },
    };
    renderDialog();
  };


  let workspaceFileCache: string[] | null = null;
  let fileMenuGeneration = 0;


  const workspaceFiles = async (): Promise<string[]> => {
    if (workspaceFileCache) return workspaceFileCache;
    const files: string[] = [];
    const walk = async (dir: string, depth: number, prefix: string): Promise<void> => {
      if (files.length >= 1000 || depth > 8) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= 1000) return;
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(join(dir, entry.name), depth + 1, relative);
        else files.push(relative);
      }
    };
    await walk(config.cwd, 1, "");
    workspaceFileCache = files;
    return files;
  };


  const updateFileMenu = async (text: string): Promise<void> => {
    const generation = ++fileMenuGeneration;
    if (dialog?.kind === "dialog") return;
    const cursor = Math.min(prompt.cursor(), text.length);
    const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, cursor));
    if (!match) {
      if (dialog?.title === "files") closeDialog();
      return;
    }
    const partial = match[2] ?? "";
    const at = cursor - partial.length - 1;
    const files = await workspaceFiles();
    if (generation !== fileMenuGeneration) return;
    const matches = files
      .filter((file) => file.toLowerCase().includes(partial.toLowerCase()))
      .slice(0, 50);
    if (matches.length === 0) {
      if (dialog?.title === "files") closeDialog();
      return;
    }
    openDialog({
      kind: "slash",
      title: "files",
      hints: "↑/↓ move · Enter insert · Esc close",
      items: matches.map((file) => ({ label: file, value: file })),
      index: 0,
      query: partial,
      queryPrefix: "@",
      onSelect: (item) => {
        const current = prompt.text();
        setComposer(`${current.slice(0, at)}@${item.value} ${current.slice(cursor)}`);
        prompt.focus();
      },
    });
  };


  const providerOptions = (id: string): ProviderOptions =>
    config.providers[id] ?? { baseURL: config.baseUrl, apiKey: config.apiKey };

  const providerIds = (): string[] => {
    const ids = Object.keys(config.providers);
    return ids.length > 0 ? ids : [config.provider];
  };

  /** Point the client at one provider's endpoint and key. */
  const applyProvider = (id: string): void => {
    provider = id;
    const options = providerOptions(id);
    if (options.baseURL) client.baseUrl = options.baseURL.replace(/\/+$/, "");
    client.apiKey = options.apiKey;
  };

  const selectModel = (providerId: string, id: string): void => {
    model = id;
    session.model = id;
    applyProvider(providerId);
    updateHeader();
    addInfo(`model → ${providerId === "zelai" ? id : `${providerId}/${id}`}`);
    void updateZelcodeConfig({ model: `${providerId}/${id}` });
  };

  /** `/model <id>` or `/model <provider>/<id>`. */
  const selectModelArg = (argument: string): void => {
    const slash = argument.indexOf("/");
    const prefix = slash > 0 ? argument.slice(0, slash) : undefined;
    if (prefix && config.providers[prefix]) selectModel(prefix, argument.slice(slash + 1));
    else selectModel(provider, bareModelId(argument));
  };

  /** The catalogue of every configured provider, failures tolerated. */
  const fetchCatalogue = async (): Promise<CatalogueEntry[]> => {
    const results = await Promise.allSettled(
      providerIds().map(async (id) => {
        const options = providerOptions(id);
        const catalogue = new ZelClient({
          baseUrl: options.baseURL ?? config.baseUrl,
          apiKey: options.apiKey,
          timeoutMs: options.timeout,
          headerTimeoutMs: options.headerTimeout,
          // One dead provider must not stall the whole picker.
          retries: 0,
        });
        const models = await catalogue.listModels();
        return models.map((entry) => ({ provider: id, model: entry }));
      }),
    );
    const entries = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
    if (entries.length === 0) {
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw (failure as PromiseRejectedResult).reason as Error;
    }
    return entries;
  };

  const openModelPicker = async (): Promise<void> => {
    setStatus("loading models…", "accent");
    try {
      const entries = await fetchCatalogue();
      modelCache = entries;
      setStatus("ready");
      if (entries.length === 0) {
        addInfo("the gateway returned no models");
        return;
      }
      const multiProvider = providerIds().length > 1;
      const sorted = [...entries].sort(
        (a, b) =>
          Number(b.provider === provider && b.model.id === model) -
            Number(a.provider === provider && a.model.id === model) ||
          a.provider.localeCompare(b.provider) ||
          a.model.id.localeCompare(b.model.id),
      );
      openDialog({
        kind: "dialog",
        title: "Select model",
        grouped: multiProvider,
        items: sorted.map((entry) => {
          const id = entry.model.id;
          const label =
            config.modelLabels[id] ??
            (typeof entry.model.name === "string" ? entry.model.name : id);
          const current = entry.provider === provider && id === model;
          return {
            label,
            description: [
              config.modelLabels[id] ? id : "",
              multiProvider ? entry.provider : "",
              entry.provider === "zelai" ? modelTierLabel(id) : "",
              current ? "current" : "",
              entry.model.requires_api_key ? "key required" : "",
            ]
              .filter(Boolean)
              .join(" · "),
            category: entry.provider,
            value: `${entry.provider}/${id}`,
          };
        }),
        index: 0,
        query: "",
        onSelect: (item) => {
          const slash = item.value.indexOf("/");
          selectModel(item.value.slice(0, slash), item.value.slice(slash + 1));
        },
      });
    } catch (error) {
      setStatus("ready");
      addError(`could not list models: ${(error as Error).message}`);
    }
  };

  const setAgent = (name: string): void => {
    const spec = agentSpec(agents, name);
    if (!spec) {
      addInfo(`unknown agent: ${name}`);
      return;
    }
    agent = spec.name;
    if (spec.model) model = spec.model;
    if (history[0]?.role === "system") {
      history[0].content = agentSystemPrompt(spec, config.cwd);
    }
    updateHeader();
    addInfo(`agent → ${spec.name}`);
  };

  const subagentNames = (): string[] =>
    agents.filter((spec) => spec.mode !== "primary").map((spec) => spec.name);

  const resolveSubagent = (
    name: string,
  ): { systemPrompt: string; model?: string; tools?: Record<string, boolean>; permission?: Record<string, "ask" | "allow" | "deny"> } | undefined => {
    const spec = agentSpec(agents, name);
    if (!spec) return undefined;
    return {
      systemPrompt: agentSystemPrompt(spec, config.cwd),
      model: spec.model,
      tools: spec.tools,
      permission: spec.permission,
    };
  };

  const openAgentPicker = (): void => {
    const list = primaryAgents(agents);
    openDialog({
      kind: "dialog",
      title: "Select agent",
      items: list.map((spec) => ({
        label: spec.name,
        description: `${spec.description}${spec.name === agent ? " · current" : ""}`,
        value: spec.name,
      })),
      index: Math.max(0, list.findIndex((spec) => spec.name === agent)),
      query: "",
      onSelect: (item) => setAgent(item.value),
    });
  };

  const openThemePicker = (): void => {
    openDialog({
      kind: "dialog",
      title: "Select theme",
      items: [
        {
          label: "dark",
          description: `warm charcoal · orange accent${config.theme === "dark" ? " · current" : ""}`,
          value: "dark",
        },
        {
          label: "light",
          description: `warm paper · deep-orange accent${config.theme === "light" ? " · current" : ""}`,
          value: "light",
        },
      ],
      index: config.theme === "light" ? 1 : 0,
      query: "",
      onSelect: (item) => applyTheme(item.value as ThemeMode),
    });
  };

  const openSessionPicker = (): void => {
    void (async () => {
      if (busy) {
        addInfo("wait for the current turn to finish before switching sessions");
        return;
      }
      const sessions = await store.list();
      if (sessions.length === 0) {
        addInfo("no saved sessions yet");
        return;
      }
      openDialog({
        kind: "dialog",
        title: "Sessions",
        items: sessions.map((meta) => ({
          label: meta.title || "(untitled)",
          description: `${timeAgo(meta.updatedAt)} · ${meta.messages} msgs · ${meta.model}${
            meta.id === session.id ? " · current" : ""
          }`,
          value: meta.id,
        })),
        index: 0,
        query: "",
        onSelect: (item) => resumeSession(item.value),
        onDelete: (item) => {
          void (async () => {
            await store.remove(item.value);
            addInfo(`deleted session ${item.label}`);
            openSessionPicker();
          })();
        },
      });
    })();
  };

  const PALETTE_CATEGORY: Record<string, string> = {
    model: "Model",
    models: "Model",
    agent: "Agent",
    sessions: "Session",
    new: "Session",
    rename: "Session",
    theme: "Appearance",
    stats: "Usage",
    debug: "General",
    compact: "Usage",
    undo: "Session",
    redo: "Session",
    find: "Session",
    mcp: "Agent",
    update: "General",
    menu: "General",
    subagent: "Agent",
    fork: "Session",
    "fork-from": "Session",
    revert: "Session",
    diff: "Session",
    clear: "Input",
    yolo: "Input",
    key: "Input",
    help: "General",
    quit: "General",
  };


  const openPalette = (): void => {
    openDialog({
      kind: "dialog",
      title: "Commands",
      grouped: true,
      items: allCommands().map((command) => ({
        label: `/${command.name}`,
        description: command.description,
        category: PALETTE_CATEGORY[command.name] ?? "General",
        value: command.name,
      })),
      index: 0,
      query: "",
      onSelect: (item) => {
        void runCommand(item.value, "");
      },
    });
  };

  const openDebug = (): void => {
    const rows: DialogItem[] = [
      {
        label: "version",
        description: `${APP_NAME} ${APP_VERSION}`,
        value: `${APP_NAME} ${APP_VERSION}`,
        category: "app",
      },
      {
        label: "runtime",
        description: `bun ${Bun.version} · ${process.platform} ${process.arch}`,
        value: `bun ${Bun.version}`,
        category: "app",
      },
      {
        label: "model",
        description: `${modelLabel(model)}${modelLabel(model) === model ? "" : ` (${model})`}`,
        value: model,
        category: "session",
      },
      { label: "provider", description: provider, value: provider, category: "session" },
      { label: "agent", description: agent, value: agent, category: "session" },
      {
        label: "session",
        description: `${sessionLabel()} · ${session.id}`,
        value: session.id,
        category: "session",
      },
      {
        label: "messages",
        description: `${history.length}`,
        value: String(history.length),
        category: "session",
      },
      {
        label: "workspace",
        description: config.cwd,
        value: config.cwd,
        category: "session",
      },
      {
        label: "gateway",
        description: config.baseUrl,
        value: config.baseUrl,
        category: "connection",
      },
      { label: "config", description: configPath(), value: configPath(), category: "connection" },
      {
        label: "auth",
        description: client.apiKey ? "api key set" : "no api key",
        value: client.apiKey ? "set" : "none",
        category: "connection",
      },
      {
        label: "terminal",
        description: `${renderer.width}×${renderer.height}`,
        value: `${renderer.width}x${renderer.height}`,
        category: "runtime",
      },
      {
        label: "tools",
        description: `${allTools().length} registered`,
        value: allTools()
          .map((tool) => tool.name)
          .join(", "),
        category: "runtime",
      },
      {
        label: "mcp",
        description: mcpConnections.length
          ? mcpConnections.map((server) => `${server.name} (${server.tools.length})`).join(", ")
          : "none",
        value: mcpConnections.map((server) => server.name).join(",") || "none",
        category: "runtime",
      },
      {
        label: "plugins",
        description: pluginNames.join(", ") || "none",
        value: pluginNames.join(",") || "none",
        category: "runtime",
      },
      {
        label: "stats",
        description: `ctx ${formatTokens(stats.context)} · in ${formatTokens(stats.input)} · out ${formatTokens(stats.output)} · cached ${formatTokens(stats.cached)}`,
        value: JSON.stringify(stats),
        category: "usage",
      },
    ];
    openDialog({
      kind: "dialog",
      title: "Debug",
      grouped: true,
      items: rows,
      index: 0,
      query: "",
      onSelect: (item) => {
        renderer.copyToClipboardOSC52(item.value);
        addInfo(`copied ${item.label}: ${item.value}`);
      },
    });
  };

  const showStats = (): void => {
    addLine("stats", {
      role: "mutedStrong",
      attrs: TextAttributes.BOLD,
      paddingLeft: 3,
      marginTop: 1,
    });
    addRow("session", `${sessionLabel()} · ${session.id}`);
    addRow("model", modelLabel(model) === model ? model : `${modelLabel(model)} (${model})`);
    addRow("agent", agent);
    addRow("messages", `${history.length}`);
    addRow(
      "context",
      stats.context ? `${formatTokens(stats.context)} tokens` : "unknown (gateway sent no usage)",
    );
    addRow(
      "usage",
      `in ${formatTokens(stats.input)} · out ${formatTokens(stats.output)} · cached ${formatTokens(stats.cached)}`,
    );
    addRow("workspace", config.cwd);
    addLine("", { role: "muted" });
  };


  const APPROVAL_OPTIONS = ["Allow once", "Always allow", "Deny"];
  let approvalIndex = 0;
  const alwaysAllowed = new Set<string>();

  const renderApproval = (): void => {
    for (const child of menuBox.getChildren()) menuBox.remove(child);
    if (!pendingApproval) {
      menuBox.visible = false;
      return;
    }
    const { request } = pendingApproval;
    menuBox.add(
      new TextRenderable(renderer, {
        content: "Permission",
        fg: theme.mutedStrong,
        attributes: TextAttributes.BOLD,
      }),
    );
    menuBox.add(
      new TextRenderable(renderer, {
        content: `  ${request.call.function.name}  ${request.description}`,
        fg: theme.textSecondary,
        wrapMode: "word",
      }),
    );
    APPROVAL_OPTIONS.forEach((label, index) =>
      menuBox.add(
        new TextRenderable(renderer, {
          content: `${index === approvalIndex ? "› " : "  "}${label}`,
          fg: index === approvalIndex ? theme.accent : theme.textSecondary,
          attributes: index === approvalIndex ? TextAttributes.BOLD : TextAttributes.NONE,
        }),
      ),
    );
    menuBox.add(
      new TextRenderable(renderer, {
        content: "y allow · a always allow · n deny · ↑/↓ + Enter",
        fg: theme.mutedStrong,
      }),
    );
    menuBox.height = "auto";
    menuBox.visible = true;
  };

  const settleApproval = (approved: boolean, always = false): void => {
    if (!pendingApproval) return;
    const { request, resolve } = pendingApproval;
    if (always) alwaysAllowed.add(request.call.function.name);
    pendingApproval = null;
    renderApproval();
    addInfo(
      `${approved ? (always ? "always allowed" : "approved") : "denied"}: ${request.description}`,
    );
    resolve(approved);
    prompt.focus();
    setStatus(busy ? "working…" : "ready", busy ? "accent" : "mutedStrong");
  };

  const askApproval = (request: ApprovalRequest): Promise<boolean> =>
    new Promise((resolve) => {
      if (dialog) closeDialog();
      pendingApproval = { request, resolve };
      approvalIndex = 0;
      prompt.blur();
      renderApproval();
      setStatus(`permission required · ${request.call.function.name}`, "warning");
    });


  const approver = async (request: ApprovalRequest): Promise<boolean> =>
    alwaysAllowed.has(request.call.function.name) ? true : askApproval(request);


  const noteUsage = (usage: Usage): void => {
    const prompt = usage.prompt_tokens ?? 0;
    const completion = usage.completion_tokens ?? 0;
    stats.input += prompt;
    stats.output += completion;
    stats.cached += usage.prompt_tokens_details?.cached_tokens ?? 0;
    stats.context = prompt + completion;
    updateStatsText();
  };

  const onAgentEvent = (event: AgentEvent): void => {
    switch (event.type) {
      case "reasoning_delta": {
        if (!reasoningEntry) {
          reasoningEntry = addLine("", {
            role: "mutedStrong",
            attrs: TextAttributes.ITALIC,
            paddingLeft: 3,
          });
          reasoningText = "";
        }
        reasoningText += event.text;
        reasoningEntry.content = reasoningText;
        break;
      }
      case "retry":
        retryPending = true;
        setStatus(
          `retrying in ${Math.round(event.delayMs / 1000)}s (${event.attempt}/${event.maxAttempts}) · ${event.message}`,
          "warning",
        );
        break;
      case "assistant_delta": {
        if (retryPending) {
          retryPending = false;
          setStatus("working…", "accent");
        }
        if (!streamEntry) {
          streamEntry = addMarkdown("", true);
          streamText = "";
        }
        streamText += event.text;
        streamEntry.content = streamText;
        break;
      }
      case "assistant_done":
        if (streamEntry) {
          const entry = streamEntry;
          entry.streaming = false;
          entry.content = streamText;
          if (streamText.trim()) findable.push({ el: entry, text: streamText });
        }
        streamEntry = null;
        reasoningEntry = null;
        streamText = "";
        reasoningText = "";
        break;
      case "tool_start":
        addLine(`${toolIcon(event.call.function.name)} ${event.description}`, {
          role: "tool",
          paddingLeft: 3,
        });
        break;
      case "tool_end": {
        const role: ColorRole = event.ok ? "muted" : "danger";
        const body = preview(event.ok ? event.output : `failed: ${event.output}`);
        addLine(body, { role, paddingLeft: 5, marginBottom: 1 });
        break;
      }
      case "usage":
        noteUsage(event.usage);
        break;
      case "compacted":
        addInfo(`auto-compacted · ~${formatTokens(event.before)} → ~${formatTokens(event.after)} tokens`);
        break;
      case "turn_done":
        addTurnFooter();
        break;
      case "aborted":
        addInfo("interrupted");
        turnStartedAt = 0;
        break;
      case "error":
        addError(event.message);
        turnStartedAt = 0;
        break;
      case "tool_approval":
        break;
    }
    for (const handler of pluginEventHandlers) {
      try {
        handler(event);
      } catch {
      }
    }
  };


  const submit = async (text: string): Promise<void> => {
    if (busy) {
      setStatus("still working… wait or press Ctrl+C", "warning");
      return;
    }
    if (text.startsWith("/")) {
      const [command, ...rest] = text.slice(1).split(/\s+/);
      await runCommand(command ?? "", rest.join(" "));
      return;
    }
    undoStack.push(structuredClone(history));
    redoStack.length = 0;
    if (!session.title) session.title = text.slice(0, 60);
    updateHeader();
    busy = true;
    addUserMessage(text);
    syncWatermark();
    turnStartedAt = Date.now();
    aborter = new AbortController();
    setStatus("working…", "accent");
    try {
      const spec = agentSpec(agents, agent);
      await runTurn(history, text, {
        client,
        model,
        cwd: config.cwd,
        agent,
        tools: spec?.tools,
        permission: { ...config.permission, ...spec?.permission },
        autoCompact: config.autoCompact,
        smallModel: config.smallModel,
        subagentNames: subagentNames(),
        resolveSubagent,
        approver: yolo ? async () => true : approver,
        onEvent: onAgentEvent,
        signal: aborter.signal,
        maxSteps: config.maxSteps,
      });
    } catch (error) {
      addError((error as Error).message);
    } finally {
      busy = false;
      aborter = null;
      await persist();
      syncWatermark();
      if (!pendingApproval) setStatus("ready");
    }
  };

  const runCommand = async (command: string, argument: string): Promise<void> => {
    switch (command) {
      case "help":
        openPalette();
        break;
      case "model":
        if (argument) selectModelArg(argument);
        else await openModelPicker();
        break;
      case "models":
        await openModelPicker();
        break;
      case "agent":
        openAgentPicker();
        break;
      case "theme":
        openThemePicker();
        break;
      case "stats":
        showStats();
        break;
      case "debug":
        openDebug();
        break;
      case "compact":
        await compactHistory();
        break;
      case "undo":
        undoMessage();
        break;
      case "redo":
        redoMessage();
        break;
      case "find":
        openFind(argument);
        break;
      case "fork":
        forkSession();
        break;
      case "fork-from":
        openMessagePicker("fork");
        break;
      case "revert":
        openMessagePicker("revert");
        break;
      case "diff":
        await showDiff();
        break;
      case "subagent": {
        const [first, ...rest] = argument.split(/\s+/).filter(Boolean);
        if (!first) {
          openDialog({
            kind: "dialog",
            title: "Sub-agents",
            items: agents
              .filter((spec) => spec.mode !== "primary")
              .map((spec) => ({
                label: spec.name,
                description: spec.description,
                value: spec.name,
              })),
            index: 0,
            query: "",
            onSelect: (item) => {
              setComposer(`/subagent ${item.value} `);
              prompt.focus();
            },
          });
          break;
        }
        if (first === "new") {
          const [name, ...description] = rest;
          if (!name) {
            addInfo("usage: /subagent new <name> <description>");
            break;
          }
          await createSubAgent(name, description.join(" "));
          break;
        }
        const spec = agentSpec(agents, first);
        if (!spec) {
          addError(`unknown agent ${first}`);
          break;
        }
        const task = rest.join(" ");
        if (!task) {
          setComposer(`/subagent ${first} `);
          prompt.focus();
          break;
        }
        await runSubAgentForeground(spec, task);
        break;
      }
      case "menu":
        openSidebar();
        break;
      case "update": {
        setStatus("checking for updates…", "accent");
        const result = await update(argument === "check");
        setStatus("ready");
        if (result.message.startsWith("already up to date")) {
          addLine(result.message, { role: "muted", paddingLeft: 3, marginBottom: 1 });
        } else if (result.updated) {
          addLine(result.message, { role: "success", paddingLeft: 3, marginBottom: 1 });
        } else {
          addInfo(result.message);
        }
        break;
      }
      case "mcp":
        if (mcpConnections.length === 0) {
          addInfo("no MCP servers connected · add mcpServers to $ZELCODE_HOME/config.json");
        } else {
          addInfo(
            mcpConnections
              .map((server) => `${server.name}: ${server.tools.join(", ") || "(no tools)"}`)
              .join("\n"),
          );
        }
        break;
      case "sessions":
        openSessionPicker();
        break;
      case "new":
        if (busy) {
          addInfo("wait for the current turn to finish");
        } else {
          await persist();
          startNewSession();
        }
        break;
      case "rename":
        if (argument) {
          session.title = argument;
          updateHeader();
          addInfo(`session renamed to ${argument}`);
        } else {
          addInfo(`session name: ${sessionLabel()}`);
        }
        break;
      case "clear":
        history.length = 1;
        clearTranscript();
            break;
      case "yolo":
        yolo = !yolo;
        addInfo(`auto-approval ${yolo ? "on" : "off"}`);
        break;
      case "key":
        if (argument) {
          client.apiKey = argument;
          void saveApiKey(argument, process.env, provider);
          addInfo(`API key saved for ${provider}`);
        } else {
          addInfo(
            client.apiKey
              ? `an API key is set for ${provider}`
              : "no API key (keyless models use a placeholder)",
          );
        }
        break;
      case "quit":
      case "exit":
        shutdown();
        break;
      default: {
        const runner = pluginRunners.get(command);
        if (runner) {
          await runner.run(pluginCtx());
          break;
        }
        addInfo(`unknown command: /${command || "?"} · try /help`);
      }
    }
  };


  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    aborter?.abort();
    if (watermarkTimer) clearInterval(watermarkTimer);
    if (watermarkClock) clearInterval(watermarkClock);
    closeMcp?.();
    void persist().finally(() => {
      renderer.destroy();
      setTimeout(() => process.exit(0), 20);
    });
  };

  const isPrintable = (key: KeyEvent): boolean =>
    !key.ctrl &&
    !key.meta &&
    key.sequence.length === 1 &&
    key.sequence >= " " &&
    key.eventType === "press";


  const cycleModel = async (delta: number): Promise<void> => {
    if (modelCache.length === 0) {
      try {
        modelCache = await fetchCatalogue();
      } catch (error) {
        addError(`could not list models: ${(error as Error).message}`);
        return;
      }
    }
    const entries = [...modelCache].sort(
      (a, b) => a.provider.localeCompare(b.provider) || a.model.id.localeCompare(b.model.id),
    );
    if (entries.length === 0) return;
    const current = entries.findIndex((e) => e.provider === provider && e.model.id === model);
    const next = entries[(current + delta + entries.length) % entries.length]!;
    selectModel(next.provider, next.model.id);
  };

  const copyLastAnswer = (): void => {
    const text = [...history].reverse().find((m) => m.role === "assistant" && m.content)?.content;
    if (!text) {
      addInfo("nothing to copy yet");
      return;
    }
    renderer.copyToClipboardOSC52(text);
    addInfo("copied the last answer");
  };


  const restoreHistory = (next: ChatMessage[]): void => {
    history = next;
    session.history = history;
    clearTranscript();
    renderHistory();
    void persist(true);
  };

  const undoMessage = (): void => {
    if (busy) {
      addInfo("wait for the current turn to finish");
      return;
    }
    const previous = undoStack.pop();
    if (!previous) {
      addInfo("nothing to undo");
      return;
    }
    redoStack.push(structuredClone(history));
    const lastUser = [...history].reverse().find((m) => m.role === "user" && m.content);
    restoreHistory(previous);
    if (lastUser?.content) {
      setComposer(lastUser.content);
      prompt.focus();
    }
    addInfo("undid the last message");
  };

  const redoMessage = (): void => {
    if (busy) {
      addInfo("wait for the current turn to finish");
      return;
    }
    const next = redoStack.pop();
    if (!next) {
      addInfo("nothing to redo");
      return;
    }
    undoStack.push(structuredClone(history));
    restoreHistory(next);
    addInfo("redid the last message");
  };

  const jumpTo = (index: number): void => {
    const entry = findable[index];
    if (entry) transcript.scrollTo(entry.el.y);
  };


  const openFind = (initial = ""): void => {
    const build = (query: string): DialogItem[] => {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const items: DialogItem[] = [];
      findable.forEach((entry, index) => {
        const text = entry.text.replace(/\s+/g, " ").trim();
        const at = text.toLowerCase().indexOf(q);
        if (at < 0) return;
        const start = Math.max(0, at - 24);
        items.push({
          label: `${start > 0 ? "…" : ""}${text.slice(start, start + 100)}`,
          description: `match ${items.length + 1}`,
          value: String(index),
        });
      });
      return items.slice(0, 100);
    };
    openDialog({
      kind: "dialog",
      title: "Find",
      items: build(initial),
      index: 0,
      query: initial,
      onQueryChange: (query, state) => {
        state.items = build(query);
      },
      onHighlight: (item) => {
        if (item) jumpTo(Number(item.value));
      },
      onSelect: (item) => jumpTo(Number(item.value)),
    });
  };


  const compactHistory = async (): Promise<void> => {
    if (busy) {
      addInfo("wait for the current turn to finish");
      return;
    }
    if (history.length < 3) {
      addInfo("nothing to compact yet");
      return;
    }
    busy = true;
    aborter = new AbortController();
    const signal = aborter.signal;
    setStatus("compacting…", "accent");
    const snapshot = structuredClone(history);
    try {
      const result = await compactMessages(client, config.smallModel ?? model, history, signal);
      if (!result) throw new Error("the model returned an empty summary");
      undoStack.push(snapshot);
      redoStack.length = 0;
      session.history = history;
      clearTranscript();
      renderHistory();
      addInfo(
        `compacted · ~${formatTokens(result.before)} → ~${formatTokens(result.after)} tokens`,
      );
      await persist(true);
    } catch (error) {
      if (signal.aborted) addInfo("compaction cancelled");
      else addError(`compaction failed: ${(error as Error).message}`);
    } finally {
      busy = false;
      aborter = null;
      setStatus("ready");
    }
  };

  const openMessagePicker = (action: "revert" | "fork"): void => {
    if (busy) {
      addInfo("wait for the current turn to finish");
      return;
    }
    const items = history.flatMap((message, index) =>
      message.role === "user" && message.content
        ? [
            {
              label: message.content.replace(/\s+/g, " ").slice(0, 80),
              description: `#${index}`,
              value: String(index),
            },
          ]
        : [],
    );
    if (items.length === 0) {
      addInfo("no user messages yet");
      return;
    }
    openDialog({
      kind: "dialog",
      title: action === "revert" ? "Revert to before message" : "Fork from before message",
      items,
      index: items.length - 1,
      query: "",
      onSelect: (item) => {
        const index = Number(item.value);
        if (action === "revert") revertTo(index);
        else forkFrom(index);
      },
    });
  };

  const revertTo = (index: number): void => {
    undoStack.push(structuredClone(history));
    redoStack.length = 0;
    const text = history[index]?.content ?? "";
    history = history.slice(0, index);
    session.history = history;
    clearTranscript();
    renderHistory();
    if (text) {
      setComposer(text);
      prompt.focus();
    }
    addInfo(`reverted to before message #${index}`);
    void persist(true);
  };

  const forkFrom = (index: number): void => {
    const text = history[index]?.content ?? "";
    const forked = store.create({ model, cwd: config.cwd });
    forked.title = `${session.title || "session"} (fork)`;
    forked.history = structuredClone(history.slice(0, index));
    forked.stats = { ...stats };
    void (async () => {
      await store.save(forked);
      session = forked;
      history = forked.history;
      clearTranscript();
      updateHeader();
      renderHistory();
      syncWatermark();
      addInfo(`forked into ${session.id.slice(0, 8)}`);
      if (text) {
        setComposer(text);
        prompt.focus();
      }
    })();
  };


  const showDiff = async (): Promise<void> => {
    const proc = Bun.spawn(["git", "-C", config.cwd, "diff", "--no-color"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, error, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0) {
      addError(`git diff failed: ${error.trim() || `exit code ${code}`}`);
      return;
    }
    if (!output.trim()) {
      addInfo("no changes in the workspace");
      return;
    }
    const max = 300;
    const lines = output.trimEnd().split("\n");
    for (const line of lines.slice(0, max)) {
      let role: ColorRole = "textSecondary";
      if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) {
        role = "mutedStrong";
      } else if (line.startsWith("@@")) {
        role = "accent";
      } else if (line.startsWith("+")) {
        role = "success";
      } else if (line.startsWith("-")) {
        role = "danger";
      }
      addLine(line, { role, paddingLeft: 3 });
    }
    if (lines.length > max) addInfo(`… diff truncated (${lines.length - max} more lines)`);
  };

  const forkSession = (): void => {
    if (busy) {
      addInfo("wait for the current turn to finish");
      return;
    }
    const forked = store.create({ model, cwd: config.cwd });
    forked.title = session.title ? `${session.title} (fork)` : "";
    forked.history = structuredClone(history);
    forked.stats = { ...stats };
    void (async () => {
      await store.save(forked);
      session = forked;
      history = forked.history;
      clearTranscript();
      updateHeader();
      renderHistory();
      syncWatermark();
      addInfo(`forked into ${session.id.slice(0, 8)}`);
    })();
  };


  const runSubAgentForeground = async (spec: AgentSpec, task: string): Promise<void> => {
    if (busy) {
      addInfo("wait for the current turn to finish");
      return;
    }
    busy = true;
    aborter = new AbortController();
    setStatus(`sub-agent ${spec.name}…`, "accent");
    addLine(`◈ ${spec.name} · ${task}`, { role: "tool", paddingLeft: 3, marginBottom: 1 });
    const subHistory: ChatMessage[] = [
      { role: "system", content: agentSystemPrompt(spec, config.cwd) },
    ];
    let final = "";
    try {
      await runTurn(subHistory, task, {
        client,
        model: spec.model ?? model,
        cwd: config.cwd,
        agent: spec.name,
        tools: spec.tools,
        permission: { ...config.permission, ...spec.permission },
        approver: yolo ? async () => true : approver,
        signal: aborter.signal,
        autoCompact: config.autoCompact,
        smallModel: config.smallModel,
        maxSteps: config.maxSteps,
        subagentNames: subagentNames(),
        resolveSubagent,
        onEvent: (event) => {
          switch (event.type) {
            case "assistant_done":
              if (event.text.trim()) final = event.text;
              break;
            case "tool_start":
              addLine(`  ${event.description}`, { role: "muted", paddingLeft: 5 });
              break;
            case "tool_end":
              addLine(preview(event.ok ? event.output : `failed: ${event.output}`), {
                role: event.ok ? "muted" : "danger",
                paddingLeft: 7,
                marginBottom: 1,
              });
              break;
            case "usage":
              noteUsage(event.usage);
              break;
            case "error":
              addError(event.message);
              break;
            default:
              break;
          }
        },
      });
    } catch (error) {
      addError((error as Error).message);
    } finally {
      busy = false;
      aborter = null;
      setStatus("ready");
    }
    if (final) addLine(final, { role: "assistant", paddingLeft: 3, marginBottom: 1 });
  };

  const createSubAgent = async (name: string, description: string): Promise<void> => {
    if (agentSpec(agents, name)) {
      addInfo(`an agent named ${name} already exists`);
      return;
    }
    const spec: AgentConfig = {
      description: description || `the ${name} sub-agent`,
      mode: "subagent",
      prompt: `You are the "${name}" sub-agent of zelcode. ${
        description || "Handle the job you are given."
      }\nWork only inside the job you are given, then report back concisely.`,
    };
    config.agents = { ...config.agents, [name]: spec };
    agents = agentCatalog(config.agents);
    await updateZelcodeConfig({ agent: config.agents });
    addLine(`◈ created sub-agent ${name}`, { role: "success", paddingLeft: 3, marginBottom: 1 });
    addInfo(`run it with /subagent ${name} <task>, or let the task tool pick it`);
  };

  interface SidebarItem {
    label: string;
    run: () => void;
  }

  const sidebarItems: SidebarItem[] = [
    { label: "New chat", run: () => startNewSession() },
    { label: "Sessions", run: () => openSessionPicker() },
    {
      label: "Models",
      run: () => {
        void openModelPicker();
      },
    },
    { label: "Agents", run: openAgentPicker },
    { label: "Theme", run: openThemePicker },
    { label: "Stats", run: showStats },
    { label: "Quit", run: shutdown },
  ];

  const renderSidebar = (): void => {
    for (const child of sidebar.getChildren()) sidebar.remove(child);
    sidebar.backgroundColor = theme.surface;
    sidebar.borderColor = theme.border;
    sidebar.visible = sidebarOpen;
    if (!sidebarOpen) return;
    sidebar.add(
      new TextRenderable(renderer, {
        content: "menu",
        fg: theme.mutedStrong,
        attributes: TextAttributes.BOLD,
        marginBottom: 1,
      }),
    );
    sidebarItems.forEach((item, index) => {
      const selected = index === sidebarIndex;
      sidebar.add(
        new TextRenderable(renderer, {
          content: `${selected ? "› " : "  "}${item.label}`,
          fg: selected ? theme.accent : theme.textSecondary,
          attributes: selected ? TextAttributes.BOLD : TextAttributes.NONE,
        }),
      );
    });
    sidebar.add(
      new TextRenderable(renderer, {
        content: "ctrl+z / esc close",
        fg: theme.mutedStrong,
        marginTop: 1,
      }),
    );
  };

  const openSidebar = (): void => {
    if (sidebarOpen) return;
    sidebarOpen = true;
    sidebarIndex = 0;
    prompt.blur();
    syncWatermark();
    renderSidebar();
  };

  const closeSidebar = (): void => {
    if (!sidebarOpen) return;
    sidebarOpen = false;
    renderSidebar();
    syncWatermark();
    prompt.focus();
  };

  const chooseSidebar = (): void => {
    const item = sidebarItems[sidebarIndex];
    closeSidebar();
    item?.run();
  };

  const leaderActions: Record<string, () => void> = {
    p: openPalette,
    h: openPalette,
    m: () => {
      void openModelPicker();
    },
    a: openAgentPicker,
    l: openSessionPicker,
    s: showStats,
    t: openThemePicker,
    n: () => {
      void runCommand("new", "");
    },
    y: copyLastAnswer,
    c: () => {
      void compactHistory();
    },
    u: undoMessage,
    r: redoMessage,
    f: () => openFind(),
    q: shutdown,
  };


  const matchesLeader = (key: KeyEvent): boolean => {
    const parts = config.leader.toLowerCase().split("+");
    const name = parts.at(-1);
    if (key.name !== name) return false;
    if (key.ctrl !== parts.includes("ctrl")) return false;
    if (key.shift !== parts.includes("shift")) return false;
    const wantsAlt = parts.includes("alt") || parts.includes("meta");
    return wantsAlt ? key.meta || key.option : !key.meta && !key.option;
  };

  const onKey = (key: KeyEvent): void => {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      if (busy) {
        aborter?.abort();
        setStatus("interrupting…", "warning");
      } else {
        shutdown();
      }
      return;
    }
    if (key.ctrl && key.name === "z" && !pendingApproval) {
      key.preventDefault();
      if (dialog) closeDialog();
      if (sidebarOpen) closeSidebar();
      else openSidebar();
      return;
    }
    if (sidebarOpen) {
      if (key.name === "up" || key.name === "down") {
        key.preventDefault();
        sidebarIndex =
          (sidebarIndex + (key.name === "up" ? -1 : 1) + sidebarItems.length) % sidebarItems.length;
        renderSidebar();
      } else if (key.name === "return" || key.name === "linefeed") {
        key.preventDefault();
        chooseSidebar();
      } else if (key.name === "escape") {
        key.preventDefault();
        closeSidebar();
      }
      return;
    }
    if (pendingApproval) {
      if (key.name === "up" || key.name === "down") {
        key.preventDefault();
        approvalIndex = (approvalIndex + (key.name === "up" ? -1 : 1) + 3) % 3;
        renderApproval();
      } else if (key.name === "return" || key.name === "linefeed") {
        key.preventDefault();
        settleApproval(approvalIndex !== 2, approvalIndex === 1);
      } else if (key.name === "y") {
        key.preventDefault();
        settleApproval(true);
      } else if (key.name === "a") {
        key.preventDefault();
        settleApproval(true, true);
      } else if (key.name === "n" || key.name === "escape") {
        key.preventDefault();
        settleApproval(false);
      }
      return;
    }
    if (leaderPending) {
      leaderPending = false;
      key.preventDefault();
      setStatus("ready");
      if (key.name !== "escape") leaderActions[key.name]?.();
      return;
    }
    if (matchesLeader(key)) {
      key.preventDefault();
      leaderPending = true;
      setStatus(
        `${config.leader}: p palette · m model · a agent · l sessions · s status · t theme · f find · c compact · u undo · r redo · q quit`,
        "accent",
      );
      return;
    }
    if (dialog) {
      const items = filteredItems(dialog);
      if (key.name === "up") {
        key.preventDefault();
        moveDialog(-1);
      } else if (key.name === "down") {
        key.preventDefault();
        moveDialog(1);
      } else if (key.name === "return" || key.name === "linefeed" || key.name === "tab") {
        key.preventDefault();
        chooseDialog();
      } else if (key.name === "escape") {
        key.preventDefault();
        closeDialog();
      } else if (dialog.kind === "dialog") {
        if (key.name === "backspace") {
          key.preventDefault();
          setDialogQuery(dialog.query.slice(0, -1));
        } else if (key.ctrl && key.name === "d" && dialog.onDelete) {
          key.preventDefault();
          const item = items[dialog.index];
          if (item) dialog.onDelete(item);
        } else if (isPrintable(key)) {
          key.preventDefault();
          setDialogQuery(dialog.query + key.sequence);
        }
      }
      return;
    }
    for (const binding of pluginKeys) {
      if (matchesBinding(key, binding.key)) {
        key.preventDefault();
        void binding.run(pluginCtx());
        return;
      }
    }
    if (key.name === "up" && prompt.historyUp()) {
      key.preventDefault();
      return;
    }
    if (key.name === "down" && prompt.historyDown()) {
      key.preventDefault();
      return;
    }
    if (key.ctrl && key.name === "p") {
      key.preventDefault();
      openPalette();
      return;
    }
    if (key.ctrl && key.name === "o") {
      key.preventDefault();
      openSessionPicker();
      return;
    }
    if (key.ctrl && key.name === "r") {
      key.preventDefault();
      setComposer("/rename ");
      prompt.focus();
      return;
    }
    if (key.name === "f2") {
      key.preventDefault();
      void cycleModel(key.shift ? -1 : 1);
      return;
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      key.preventDefault();
      const page = Math.max(5, Math.floor(renderer.height / 2));
      transcript.scrollBy(key.name === "pageup" ? -page : page);
      return;
    }
    if (key.name === "escape" && busy) {
      key.preventDefault();
      aborter?.abort();
      setStatus("interrupting…", "warning");
      return;
    }
    if (key.ctrl && key.name === "d" && composerText() === "") {
      key.preventDefault();
      shutdown();
      return;
    }
    if (key.name === "tab" && key.shift) {
      key.preventDefault();
      const list = primaryAgents(agents);
      const index = list.findIndex((spec) => spec.name === agent);
      const next = list[(index + 1) % list.length];
      if (next) setAgent(next.name);
    }
  };
  renderer.keyInput.on("keypress", onKey);

  if (Object.keys(config.mcpServers).length > 0) {
    setStatus("connecting MCP servers…", "accent");
    const mcp = await connectMcpServers(config.mcpServers, (level, message) => {
      if (level === "info") addInfo(message);
      else addError(message);
    });
    mcpConnections.push(...mcp.connections);
    closeMcp = mcp.close;
    setStatus("ready");
  }

  {
    const plugins = await loadPlugins(
      [...config.plugins, builtinPluginPath("zelcode")],
      zelcodeHome(),
      (level, message) => {
        if (level === "error") addError(message);
      },
    );
    registerPluginTools(plugins);
    const promptCustom: { placeholder?: string; height?: number } = {};
    const themeOverrides: { dark?: Partial<Theme>; light?: Partial<Theme> } = {};
    for (const { plugin } of plugins) {
      pluginNames.push(plugin.name);
      if (plugin.theme) {
        themeOverrides.dark = { ...themeOverrides.dark, ...plugin.theme.dark };
        themeOverrides.light = { ...themeOverrides.light, ...plugin.theme.light };
      }
      pluginHeader ??= plugin.header;
      pluginStatus ??= plugin.status;
      for (const binding of plugin.keys ?? []) pluginKeys.push(binding);
      if (plugin.onEvent) pluginEventHandlers.push(plugin.onEvent);
      if (plugin.prompt) {
        promptCustom.placeholder ??= plugin.prompt.placeholder;
        promptCustom.height ??= plugin.prompt.height;
      }
      if (plugin.watermark) pluginWatermarks.push(plugin.watermark);
      if (plugin.watermarkFrames) {
        pluginFrameSets.push({ frames: plugin.watermarkFrames, fps: plugin.watermarkFps ?? 4 });
      }
      for (const command of plugin.commands ?? []) {
        pluginCommands.push({ name: command.name, description: command.description });
        pluginRunners.set(command.name, command);
      }
    }
    if (promptCustom.placeholder) prompt.setPlaceholder(promptCustom.placeholder);
    if (promptCustom.height) prompt.setHeight(promptCustom.height);
    setThemeOverrides(themeOverrides);
    setTheme(config.theme);
    repaint();
  }

  if (config.autoUpdate) {
    void (async () => {
      const result = await update(false);
      if (result.updated) {
        addLine(result.message, { role: "success", paddingLeft: 3, marginBottom: 1 });
      } else if (!result.message.startsWith("already up to date")) {
        addInfo(result.message);
      }
    })();
  }

  setStatus("ready");
  updateHeader();
  updateStatsText();
  showWatermark();
  syncWatermark();
  prompt.focus();
  await new Promise<void>(() => {
  });
}
