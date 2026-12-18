import { createHash } from "node:crypto";
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FooterComponent,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { Container, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { HostedClock, type Payload } from "../lib/openai.ts";
import { registerSleep, SLEEP, sleepInstructions } from "../lib/sleep.ts";

type Model = NonNullable<ExtensionContext["model"]>;
type Route = "local" | "hosted" | "persistent" | "disabled";
const CONFIG = "pi-codex-persistent.json";
const GLOBAL = "pi-codex-persistent.enabled";

// Respect the terminal message locale without changing the model instructions.
function uiText(en: string, zh: string) {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "en";
  return /^zh(?:$|[-_.@])/i.test(locale) ? zh : en;
}

// An empty marker makes each change atomic without rewriting the user's gateway settings.
function globalDefault(ctx: ExtensionContext, next?: boolean) {
  const path = join(getAgentDir(), GLOBAL);
  try {
    const marker = lstatSync(path, { throwIfNoEntry: false });
    if (marker && (!marker.isFile() || marker.size !== 0)) throw new Error();
    if (next === true && !marker) writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    if (next === false && marker) unlinkSync(path);
    return next ?? !!marker;
  } catch {
    ctx.ui.notify(
      uiText(
        `Could not ${next === undefined ? "read" : "change"} the global setting. Check ${GLOBAL} in your Pi directory.`,
        `无法${next === undefined ? "读取" : "更改"}全局开关，请检查 Pi 配置目录中的 ${GLOBAL}`,
      ),
      "warning",
    );
    return undefined;
  }
}

type Deadline = { label: string; ms: number };
type Config = { routes: Map<string, Route>; deadline?: Deadline; sleep?: boolean };

function parseDeadline(value: unknown) {
  if (typeof value !== "string") return;
  const match = /^([1-9]\d*)(s|m|h)$/.exec(value);
  if (!match) return;
  const unit = match[2] === "h" ? 3_600_000 : match[2] === "m" ? 60_000 : 1_000;
  const ms = Number(match[1]) * unit;
  if (Number.isFinite(new Date(Date.now() + ms).getTime())) return { label: value, ms };
}

// Read only the user's Pi config, never a project file or a prompt.
function loadConfig(ctx: ExtensionContext) {
  const config: Config = { routes: new Map() };
  try {
    const data = JSON.parse(readFileSync(join(getAgentDir(), CONFIG), "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    const { deadline, sleep, ...routes } = data;
    if (sleep !== undefined && typeof sleep !== "boolean")
      ctx.ui.notify(
        uiText(
          `${CONFIG} expects true or false for sleep. Sleep is off.`,
          `${CONFIG} 中的 sleep 只接受 true 或 false，等待工具已关闭`,
        ),
        "warning",
      );
    config.sleep = sleep === true;
    if (deadline !== undefined) {
      config.deadline = parseDeadline(deadline);
      if (!config.deadline)
        ctx.ui.notify(
          uiText(
            `Invalid deadline in ${CONFIG}. Use a duration like 30m or 2h. Using the rolling budget.`,
            `${CONFIG} 中的 deadline 无效，请使用 30m 或 2h 等正整数时长。已采用默认滚动预算`,
          ),
          "warning",
        );
    }
    for (const [key, route] of Object.entries(routes)) {
      if (
        !key.includes("/") ||
        (route !== "local" && route !== "hosted" && route !== "persistent" && route !== "disabled")
      )
        throw new Error();
      config.routes.set(key, route);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      ctx.ui.notify(
        uiText(
          `Could not read or parse ${CONFIG}. Using automatic detection.`,
          CONFIG + " 无法读取或格式有误，已使用自动识别",
        ),
        "warning",
      );
    config.routes.clear();
  }
  return config;
}

// Keep hosted timing history isolated without storing the endpoint URL.
function scopeFor({ api, provider, id, baseUrl }: Model) {
  return createHash("sha256")
    .update(JSON.stringify([api, provider, id, baseUrl]))
    .digest("hex");
}

function resolveRoute(model: Model, configured?: Route): Route {
  if (configured === "local") return "local";
  if (model.api === "openai-responses" && configured) return configured;
  if (model.api === "openai-codex-responses" && (model.id === "gpt-6.3-astra" || configured === "disabled"))
    return "disabled";
  if (
    model.id === "gpt-6.3-astra" &&
    model.api === "openai-responses" &&
    model.baseUrl?.replace(/\/+$/, "") === "https://api.openai.com/v1"
  )
    return "hosted";
  return "local";
}

const CLOCK = "persistent_clock";
const STATE = "codex-persistent";
const ACTIVE_STATUS = "∞ Persistent ON";
const TIMING = "codex-persistent-timing";
const BUDGET_MS = 24 * 60 * 60 * 1000;
const REFRESH_MS = 12 * 60 * 60 * 1000;
// Adapted from OpenAI Codex rust-v0.177.4. See third-party/codex/NOTICE.
const template = readFileSync(new URL("../lib/persistent.md", import.meta.url), "utf8").trim();

function budgetInstructions(deadline: Config["deadline"]) {
  const budget = deadline
    ? "This deadline is fixed. Finish and report your results before Pi cancels the run at the deadline."
    : "The system-provided deadline refreshes every 12 hours, allowing you to continue working beyond the current deadline for as long as the task requires. Do not rush, compromise on quality, or stop prematurely simply because the deadline is approaching.";
  return template.replace("{{budget}}", budget).replace("{{duration}}", deadline?.label ?? "24-hour");
}

// Pi can replay a fixed level after the top-level override. Preserve unrelated
// fields of those updates and never mutate the stored transcript.
function withoutFixedEffort(item: unknown): unknown[] {
  const update = item as { type?: string; reasoning?: Record<string, unknown> } | null;
  if (update?.type !== "configuration_update" || update.reasoning?.effort === undefined) return [item];
  const { reasoning, ...rest } = update;
  const { effort: _effort, ...other } = reasoning;
  if (Object.keys(other).length) return [{ ...rest, reasoning: other }];
  return Object.keys(rest).some((key) => key !== "type" && key !== "id") ? [rest] : [];
}

// Pi clears the previous footer before calling a setFooter factory. Inspect the
// mounted TUI first so we can reuse Pi's footer and leave custom footers alone.
function builtInFooter(ui: ExtensionContext["ui"]) {
  if (!ui.setWidget || !ui.setFooter || !FooterComponent) return;
  let footer: FooterComponent | undefined;
  ui.setWidget(STATE, (tui) => {
    for (const container of tui.children) {
      if (!(container instanceof Container) || container.children.length !== 1) continue;
      const [child] = container.children;
      if (child instanceof FooterComponent && child.constructor === FooterComponent) {
        footer = child;
        break;
      }
    }
    return new Container();
  });
  ui.setWidget(STATE, undefined);
  return footer;
}

// Preserve Pi's usage counters and routed model. On narrow terminals, drop the
// provider and shorten the model name before truncating the active mode.
function persistentStats(line: string, width: number, model: Model, theme: Theme, showProvider: boolean) {
  const label = theme.fg("success", "persistent");
  const labelWidth = visibleWidth(label);
  if (width <= labelWidth + 2) return truncateToWidth(label, width, "");

  // Pi separates the stats and model columns with at least two spaces.
  const [stats] = line.split(/ {2,}/, 1);
  const room = Math.max(labelWidth, width - visibleWidth(stats) - 2);
  const route = stripTerminalSequences(line).match(/ → .*/)?.[0] ?? "";
  const provider = showProvider ? `(${model.provider}) ` : "";
  const modelWidth = room - labelWidth - 3; // " • "
  const name =
    visibleWidth(provider + model.id + route) <= modelWidth
      ? provider + model.id
      : truncateToWidth(model.id, Math.max(0, modelWidth), "…");
  const right = (name ? theme.fg("dim", name + " • ") : "") + label;
  const suffix = truncateToWidth(right + theme.fg("dim", route), room, "");
  return truncateToWidth(stats, width - visibleWidth(suffix) - 2, "…", true) + "  " + suffix;
}

export default function (pi: ExtensionAPI) {
  let ownsFooter = false;
  let sessionSetting: boolean | null = null; // null follows the global default.
  let globalEnabled = false;
  let enabled = false;
  let sessionDeadline: Deadline | null = null;
  let sleepRegistered = false;
  let config: Config = { routes: new Map() };
  let budget: { started: number; refreshed: number } | undefined;
  let deadlineTimer: NodeJS.Timeout | undefined;
  const reminders = new Map<number, string>();
  // Keep chat reminders across user tasks, but only for the current history.
  const chatReminders = new Map<number, { key: string; text: string }>();
  let reminderAt: number | undefined;
  let awaitingUser = true;
  let hosted = new HostedClock();
  let expectingHostedResponse = false;

  function resetTurnReminders() {
    reminders.clear();
    reminderAt = undefined;
  }

  function clearReminders() {
    chatReminders.clear();
    resetTurnReminders();
  }

  function timeLimit() {
    return sessionDeadline ?? config.deadline;
  }

  function newBudget(now = Date.now()) {
    return { started: now, refreshed: now };
  }

  function localDeadline() {
    const limit = timeLimit();
    if (limit) return (budget?.started ?? Date.now()) + limit.ms;
    return (budget?.refreshed ?? Date.now()) + BUDGET_MS;
  }

  function clearDeadline() {
    clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
  }

  function expired(ctx: ExtensionContext) {
    if (!timeLimit() || !budget || Date.now() < localDeadline() || !localActive(ctx)) return false;
    clearDeadline();
    if (!ctx.isIdle() && !ctx.signal?.aborted) {
      ctx.ui.notify(
        uiText(
          "Local Persistent deadline reached. Cancelling the current task.",
          "Persistent 已到本地截止时间，正在取消本轮任务",
        ),
        "warning",
      );
      ctx.abort();
    }
    return true;
  }

  function syncDeadline(ctx: ExtensionContext) {
    clearDeadline();
    if (!timeLimit() || !localActive(ctx) || ctx.isIdle()) return;
    budget ??= newBudget();
    if (expired(ctx)) return;
    // Recheck long durations in chunks below Node's signed 32-bit timeout limit.
    const delay = Math.min(localDeadline() - Date.now(), BUDGET_MS);
    deadlineTimer = setTimeout(() => syncDeadline(ctx), delay).unref();
  }

  // A suspended machine can resume past the wall-clock deadline before the timer fires.
  pi.on("turn_start", (_event, ctx) => {
    expired(ctx);
  });
  pi.on("tool_call", (_event, ctx) => {
    if (expired(ctx)) return { block: true, reason: "Persistent deadline reached" };
  });

  // An agent_end can be followed by a retry or compaction in the same run.
  pi.on("agent_settled", () => {
    clearDeadline();
    budget = undefined;
  });
  pi.on("session_shutdown", (_event, ctx) => {
    clearDeadline();
    if (ownsFooter) syncFooter(ctx, false);
  });

  function startTurn(ctx: ExtensionContext) {
    // Adopt changes from another Pi process between tasks, never halfway through a tool loop.
    if (sessionSetting === null) {
      globalEnabled = globalDefault(ctx) ?? false;
      applySetting(ctx);
    }
    awaitingUser = false;
    hosted.deadline = undefined;
    budget = newBudget();
    syncDeadline(ctx);
    resetTurnReminders();
  }

  // One Pi turn can be just one tool call. A follow-up after a final answer gets
  // a new budget, but steering, retries and tool results keep the existing one.
  pi.on("before_agent_start", (_event, ctx) => startTurn(ctx));
  pi.on("message_start", ({ message }, ctx) => {
    if (message.role === "user" && awaitingUser) startTurn(ctx);
  });
  pi.on("message_end", ({ message }) => {
    if (message.role === "assistant" && message.stopReason === "stop") awaitingUser = true;
  });

  function routeFor(ctx: ExtensionContext) {
    const model = ctx.model;
    if (!model) return;
    return resolveRoute(model, config.routes.get(model.provider + "/" + model.id));
  }

  function localActive(ctx: ExtensionContext) {
    const route = routeFor(ctx);
    return enabled && !!route && route !== "hosted";
  }

  function sync(ctx: ExtensionContext) {
    const mode = routeFor(ctx);
    const active = enabled && !!mode;
    const useLocal = active && mode !== "hosted";
    const useSleep = useLocal && config.sleep === true;
    if (useSleep && !sleepRegistered) {
      registerSleep(pi, localActive);
      sleepRegistered = true;
    }
    const tools = pi.getActiveTools();
    if (tools.includes(CLOCK) !== useLocal || (sleepRegistered && tools.includes(SLEEP) !== useSleep)) {
      const next = tools.filter((name) => name !== CLOCK && (!sleepRegistered || name !== SLEEP));
      if (useLocal) next.push(CLOCK);
      if (useSleep) next.push(SLEEP);
      pi.setActiveTools(next);
    }
    if (ctx.mode === "tui") syncFooter(ctx, active);
    if (!enabled || ownsFooter) return ctx.ui.setStatus(STATE, undefined);
    const label = active ? ACTIVE_STATUS : uiText("∞ Persistent paused", "∞ Persistent 暂停");
    const title = ctx.mode === "tui" ? ctx.ui.theme.fg(active ? "success" : "warning", label) : label;
    ctx.ui.setStatus(STATE, title);
  }

  function syncFooter(ctx: ExtensionContext, active: boolean) {
    if (active === ownsFooter) return;
    const { ui } = ctx;
    if (!active) {
      ownsFooter = false;
      return ui.setFooter(undefined);
    }
    const footer = builtInFooter(ui);
    if (!footer) return;
    ui.setFooter((_tui, theme, data) => {
      ownsFooter = true;
      return {
        invalidate: () => footer.invalidate(),
        dispose() {
          // A different extension can take over while Persistent is active.
          if (ownsFooter) ui.setStatus(STATE, theme.fg("success", ACTIVE_STATUS));
          ownsFooter = false;
        },
        render(width) {
          const lines = [...footer.render(width)];
          const model = ctx.model;
          if (model && lines[1]) {
            lines[1] = persistentStats(lines[1], width, model, theme, data.getAvailableProviderCount() > 1);
          }
          return lines;
        },
      };
    });
  }

  function describe(ctx: ExtensionContext) {
    const setting =
      sessionSetting === null
        ? uiText("Global default", "跟随全局")
        : uiText(
            `Session override (global ${globalEnabled ? "ON" : "OFF"})`,
            `本会话设置（全局 ${globalEnabled ? "ON" : "OFF"}）`,
          );
    const source = config.sleep
      ? setting + (localActive(ctx) ? " · Sleep ON" : uiText(" · Sleep paused", " · Sleep 暂停"))
      : setting;
    if (!enabled) return `Persistent OFF · ${source}`;
    const route = routeFor(ctx);
    if (!route)
      return uiText(
        `Persistent paused · ${source} · Select a model`,
        `Persistent 暂停 · ${source} · 等待选择模型`,
      );
    const hostedClock = route === "hosted";
    const clock = hostedClock ? uiText("Hosted clock", "服务端计时") : uiText("Local clock", "本地计时");
    const fixed = timeLimit();
    const limit =
      fixed &&
      (hostedClock
        ? uiText("Local limit does not apply", "本地期限不适用")
        : (sessionDeadline ? uiText("Session limit ", "本会话固定 ") : uiText("Fixed limit ", "固定 ")) +
          fixed.label);
    const deadline = hostedClock
      ? hosted.deadline?.deadline
      : budget
        ? new Date(localDeadline()).toISOString()
        : undefined;
    return ["Persistent ON", source, clock, limit, deadline && uiText("Deadline ", "截止时间 ") + deadline]
      .filter(Boolean)
      .join(" · ");
  }

  function applySetting(ctx: ExtensionContext) {
    const next = sessionSetting ?? globalEnabled;
    if (next === enabled) return;
    enabled = next;
    hosted = new HostedClock();
    expectingHostedResponse = false;
    budget = undefined;
    syncDeadline(ctx);
    clearReminders();
    sync(ctx);
  }

  function saveSession(ctx: ExtensionContext, next: boolean | null, deadline = sessionDeadline) {
    if (next === sessionSetting && deadline?.label === sessionDeadline?.label) return;
    // Changing only the setting source or local deadline preserves hosted timing.
    pi.appendEntry(STATE, {
      sessionId: ctx.sessionManager.getSessionId(),
      enabled: next,
      ...(deadline ? { deadline: deadline.label } : {}),
      ...(enabled && (next ?? globalEnabled) ? { keepTiming: true } : {}),
    });
    sessionSetting = next;
    sessionDeadline = deadline;
  }

  pi.registerCommand("persistent", {
    description: uiText(
      "Toggle this session · global on/off · reset · deadline · status",
      "切换本会话 · global on/off 全局 · reset 跟随全局 · deadline 时限 · status 查看",
    ),
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase().replace(/\s+/g, " ");
      const global = action === "global on" || action === "global off";
      const deadline = action === "deadline" || action.startsWith("deadline ");
      if (!global && !deadline && !["", "on", "off", "reset", "status"].includes(action))
        return ctx.ui.notify(
          uiText(
            "Usage /persistent [on|off|reset|status], /persistent global on|off or /persistent deadline [duration|reset]",
            "用法 /persistent [on|off|reset|status]、/persistent global on|off 或 /persistent deadline [时长|reset]",
          ),
          "warning",
        );
      const value = globalDefault(ctx, global ? action === "global on" : undefined);
      if (value === undefined && global) return;
      globalEnabled = value ?? false;
      // Pi can run slash commands while a tool is in flight. Checking status must not tear it down.
      const current = ctx.isIdle() ? (sessionSetting ?? globalEnabled) : enabled;
      if (sessionSetting === null && current !== globalEnabled && (global || action === "status")) {
        return ctx.ui.notify(
          uiText(
            `Persistent ${enabled ? "ON" : "OFF"} this task · Global default ${globalEnabled ? "ON" : "OFF"} next task`,
            `本轮 Persistent ${enabled ? "ON" : "OFF"} · 下轮跟随全局 ${globalEnabled ? "ON" : "OFF"}`,
          ),
          "info",
        );
      }
      if (deadline) {
        const arg = action.slice("deadline".length).trim();
        if (arg) {
          const next = arg === "reset" ? null : parseDeadline(arg);
          if (next === undefined)
            return ctx.ui.notify(
              uiText(
                "Use /persistent deadline 30m or /persistent deadline reset",
                "用法 /persistent deadline 30m 或 /persistent deadline reset",
              ),
              "warning",
            );
          saveSession(ctx, sessionSetting, next);
        }
        if (ctx.isIdle()) applySetting(ctx);
        const fixed = timeLimit();
        const mode = fixed ? uiText(fixed.label, "固定 " + fixed.label) : uiText("Rolling 24h", "滚动 24h");
        const source = sessionDeadline ? uiText("Session limit ", "本会话") : uiText("Default ", "默认");
        const note =
          routeFor(ctx) === "hosted"
            ? uiText(" · Hosted clock unchanged", " · 托管时钟不受影响")
            : !enabled
              ? " · Persistent OFF"
              : "";
        ctx.ui.notify(uiText("Local clock", "本地时限") + ` · ${source}${mode}${note}`, "info");
        if (arg) syncDeadline(ctx);
        return;
      }
      if (!action) saveSession(ctx, !current);
      if (action === "on" || action === "off") saveSession(ctx, action === "on");
      if (action === "reset") saveSession(ctx, null);
      applySetting(ctx);
      if (global) {
        const scope =
          sessionSetting === null
            ? uiText("This session follows the default", "当前会话跟随")
            : uiText(
                `This session stays ${enabled ? "ON" : "OFF"}`,
                `当前会话单独设为 ${enabled ? "ON" : "OFF"}`,
              );
        return ctx.ui.notify(
          uiText("Global default", "全局默认") + ` ${globalEnabled ? "ON" : "OFF"} · ${scope}`,
          "info",
        );
      }
      ctx.ui.notify(describe(ctx), "info");
    },
  });

  pi.registerTool({
    name: CLOCK,
    label: "Persistent clock",
    description: "Read the current UTC time, local deadline and remaining seconds for this Persistent task.",
    parameters: Type.Object({}),
    defaultActive: false,
    exposure: "model-only",
    annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
    async execute(_id, _params, _signal, _update, ctx) {
      if (!localActive(ctx)) throw new Error("Persistent is inactive in this session");
      const now = Date.now();
      const deadline = localDeadline();
      const time = {
        now: new Date(now).toISOString(),
        deadline: new Date(deadline).toISOString(),
        remainingSeconds: Math.max(0, Math.ceil((deadline - now) / 1000)),
      };
      return { content: [{ type: "text", text: JSON.stringify(time) }], details: time };
    },
  });

  function restoreTiming(ctx: ExtensionContext) {
    hosted = new HostedClock();
    expectingHostedResponse = false;
    if (!enabled || !ctx.model || routeFor(ctx) !== "hosted") return;
    const scope = scopeFor(ctx.model);
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || (entry.customType !== STATE && entry.customType !== TIMING)) continue;
      const data = entry.data as
        { sessionId?: string; scope?: string; parts?: unknown[]; keepTiming?: boolean } | undefined;
      if (data?.sessionId !== ctx.sessionManager.getSessionId()) continue;
      if (entry.customType === STATE) {
        if (!data.keepTiming) hosted = new HostedClock();
      } else if (data.scope === scope && Array.isArray(data.parts)) hosted.remember(data.parts);
    }
  }

  pi.on("session_start", (event, ctx) => {
    const sm = ctx.sessionManager;
    // /tree stays in one session. Forks and clones copy entries but get new IDs.
    // Older versions stored no ID, so only trust those entries in the original session.
    const id = sm.getSessionId();
    const header = sm.getHeader();
    sessionSetting = null;
    sessionDeadline = null;
    globalEnabled = globalDefault(ctx) ?? false;
    clearDeadline();
    config = loadConfig(ctx);
    budget = undefined;
    clearReminders();
    expectingHostedResponse = false;
    awaitingUser = true;
    for (const entry of sm.getEntries().reverse()) {
      if (entry.type !== "custom" || entry.customType !== STATE) continue;
      const data = entry.data as
        { sessionId?: string; enabled?: boolean | null; deadline?: string } | undefined;
      if (data?.enabled !== null && typeof data?.enabled !== "boolean") continue;
      if (data.sessionId === undefined) {
        if (header?.parentSession || event.reason === "fork") continue;
      } else if (data.sessionId !== id) continue;
      sessionSetting = data.enabled;
      sessionDeadline = parseDeadline(data.deadline) ?? null;
      break;
    }
    enabled = sessionSetting ?? globalEnabled;
    restoreTiming(ctx);
    sync(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    clearDeadline();
    clearReminders();
    budget = undefined;
    restoreTiming(ctx);
    sync(ctx);
  });
  pi.on("session_compact", clearReminders);
  pi.on("model_select", (_event, ctx) => {
    syncDeadline(ctx);
    clearReminders();
    restoreTiming(ctx);
    sync(ctx);
  });
  pi.on("thinking_level_select", (_event, ctx) => sync(ctx));

  pi.on("provider_stream_event", (event, ctx) => {
    if (
      !expectingHostedResponse ||
      !enabled ||
      routeFor(ctx) !== "hosted" ||
      !ctx.model ||
      event.provider !== ctx.model.provider ||
      event.api !== ctx.model.api ||
      event.model !== ctx.model.id
    )
      return;
    const result = hosted.observe(event.data);
    if (!result) return;
    expectingHostedResponse = false;
    if (result.parts) {
      hosted.remember(result.parts);
      pi.appendEntry(TIMING, {
        sessionId: ctx.sessionManager.getSessionId(),
        scope: scopeFor(ctx.model),
        parts: result.parts,
      });
    }
    if (result.expired)
      ctx.ui.notify(
        uiText(
          "OpenAI returned reasoning_deadline_exceeded. This task ran out of time.",
          "OpenAI 返回 reasoning_deadline_exceeded，本轮时间已用完",
        ),
        "warning",
      );
  });

  function localInstructions() {
    const now = Date.now();
    // A session limit always counts from task start, even after a rolling refresh.
    budget ??= newBudget(now);
    const fixed = timeLimit();
    if (!fixed && now - budget.refreshed >= REFRESH_MS) budget.refreshed = now;
    const instructions = budgetInstructions(fixed);
    const deadline = new Date(localDeadline()).toISOString();
    const waiting = config.sleep && pi.getActiveTools().includes(SLEEP) ? `\n\n${sleepInstructions}` : "";
    const section = `## Persistent mode\n\n${instructions}${waiting}`;
    const deadlineText = `The task deadline is ${deadline}. User time limits take precedence.`;
    const due = reminderAt === undefined || now - reminderAt >= 1000;
    if (due) reminderAt = now;
    const utc = new Date(reminderAt ?? now).toISOString().slice(0, 19).replace("T", " ");
    return { section, deadlineText, due, utc };
  }

  // Pi serializes the same request-local section for every chat transport. Leave
  // native thinking levels, history, tools and provider-specific fields intact.
  pi.on("context_with_system", ({ messages }, ctx) => {
    if (!enabled || routeFor(ctx) !== "local") return;
    const { section: instructions, deadlineText, utc, due } = localInstructions();
    let last = messages.length - 1;
    while (last >= 0 && messages[last].role !== "user" && messages[last].role !== "toolResult") last--;
    const reminder = `<current_time_reminder>It is ${utc} UTC. ${deadlineText}</current_time_reminder>`;
    const section = last < 0 ? `${instructions}\n\n${reminder}` : instructions;
    // Only stamp new messages. Rewriting an earlier timestamp invalidates the KV cache.
    const timed = messages.map((message, index): typeof message => {
      if (message.role !== "user" && message.role !== "toolResult") return message;
      const key = `${message.role}:${message.timestamp}:${message.role === "toolResult" ? message.toolCallId : ""}`;
      let entry = chatReminders.get(index);
      if (entry?.key !== key) entry = undefined;
      if (index === last && !entry && due) {
        entry = { key, text: reminder };
        chatReminders.set(index, entry);
      }
      if (!entry) return message;
      const content = message.content;
      if (typeof content === "string") {
        return message.role === "user" ? { ...message, content: `${content}\n\n${entry.text}` } : message;
      }
      return { ...message, content: [...content, { type: "text", text: entry.text }] };
    });
    const head = timed[0];
    if (head?.role === "system") {
      const sections = { ...head.sections, [STATE]: section };
      return { messages: [{ ...head, sections }, ...timed.slice(1)] };
    }
    return { messages: [{ role: "system", content: section, timestamp: head?.timestamp ?? Date.now() }, ...timed] };
  });

  pi.on("before_provider_request", (event, ctx) => {
    expectingHostedResponse = false;
    if (!enabled) return;
    const mode = routeFor(ctx);
    const payload = event.payload as Payload | undefined;
    if (
      !mode ||
      mode === "local" ||
      !payload ||
      payload.model !== ctx.model?.id ||
      !Array.isArray(payload.input)
    )
      return;

    const input = payload.input.flatMap(withoutFixedEffort);
    if (mode === "hosted") {
      if (
        payload.conversation != null ||
        payload.truncation != null ||
        payload.previous_response_id != null
      ) {
        ctx.ui.notify(
          uiText(
            "The hosted clock requires stateless Responses requests. Sending this request unchanged.",
            "此插件仅为无状态 Responses 请求启用托管时钟，本次请求保持原样",
          ),
          "warning",
        );
        return;
      }
      expectingHostedResponse = true;
      return hosted.request(payload, input);
    }
    const first = input.findIndex((item) => {
      const role = (item as { role?: string } | null)?.role;
      return role !== "developer" && role !== "system";
    });
    const { section, deadlineText, due, utc } = localInstructions();
    const block = `${section}\n\n${deadlineText}`;
    const reminder = `<current_time_reminder>It is ${utc} UTC.</current_time_reminder>`;
    input.splice(first < 0 ? input.length : first, 0, { role: "developer", content: block });
    // Codex WebSocket continuations require the previous request as an exact prefix.
    // Keep earlier reminders at their original positions throughout this tool loop.
    if (due) reminders.set(input.length, reminder);
    const timed: unknown[] = [];
    for (const [index, item] of input.entries()) {
      timed.push(item);
      const content = reminders.get(index + 1);
      if (content) timed.push({ role: "developer", content });
    }
    return { ...payload, reasoning: { ...payload.reasoning, effort: mode }, input: timed };
  });
}
