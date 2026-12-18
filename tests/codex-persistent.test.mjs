// Real Pi sessions with a loopback Responses fixture. No login or paid calls.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";

const cwd = mkdtempSync(join(tmpdir(), "pi-persistent-"));
const agentDir = join(cwd, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
mkdirSync(agentDir);
const configPath = join(agentDir, "pi-codex-persistent.json");
const globalPath = join(agentDir, "pi-codex-persistent.enabled");
const configure = (settings) => writeFileSync(configPath, JSON.stringify(settings));
beforeEach(() => {
  // Keep the existing Chinese status assertions independent of the test runner's locale.
  process.env.LC_ALL = "zh_CN.UTF-8";
  rmSync(configPath, { force: true });
  rmSync(globalPath, { force: true });
});
after(() => rmSync(cwd, { recursive: true, force: true }));
const sdkDir =
  process.env.PI_SDK_DIR ??
  join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent");
const {
  createAgentSession,
  DefaultResourceLoader,
  FooterComponent,
  initTheme,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} = await import(pathToFileURL(join(sdkDir, "dist/index.js")));
const sdkRequire = createRequire(join(sdkDir, "package.json"));
const { Container, stripTerminalSequences, visibleWidth } =
  await import(pathToFileURL(sdkRequire.resolve("@earendil-works/pi-tui")));
const extension = fileURLToPath(new URL("../", import.meta.url));
// Pi's Codex adapter reads the account claim even for a loopback endpoint.
const claims = JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "local" } });
const fixtureToken = `fixture.${Buffer.from(claims).toString("base64")}.local`;
const id = "codex/gpt-6.3-astra";
const clock = "persistent_clock";
const sleep = "persistent_sleep";
const hour = 3_600_000;
const sessions = join(cwd, "sessions");
const create = () => SessionManager.create(cwd, sessions);
const state = (sm) => sm.getEntries().filter((e) => e.customType === "codex-persistent");

async function open(
  t,
  sm = create(),
  {
    port = 1,
    provider = "my-proxy",
    api = "openai-responses",
    compat,
    modelId = id,
    baseUrl = `http://127.0.0.1:${port}/v1`,
    reason = "startup",
    source = extension,
  } = {},
) {
  const settingsManager = SettingsManager.inMemory({
    retry: { enabled: false },
    defaultTools: [],
    transport: "sse",
  });
  const options = { cwd, agentDir, settingsManager };
  const loader = new DefaultResourceLoader({
    ...options,
    noExtensions: true,
    additionalExtensionPaths: [source],
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models-store.json"),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  runtime.registerProvider(provider, {
    api,
    baseUrl,
    apiKey: api === "openai-codex-responses" ? fixtureToken : "local-fixture",
    models: [modelId, "codex/gpt-6.1-sol"].map((id) => ({
      id,
      name: id,
      reasoning: true,
      compat,
      input: ["text"],
      contextWindow: 420000,
      thinkingLevelMap: {
        off: null,
        minimal: null,
        low: "low",
        medium: "medium",
        high: "high",
        xhigh: "xhigh",
        max: "max",
      },
      maxTokens: 128000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
  });
  const model = runtime.getModel(provider, modelId);
  const { session } = await createAgentSession({
    ...options,
    sessionManager: sm,
    resourceLoader: loader,
    modelRuntime: runtime,
    model,
    thinkingLevel: "high",
    sessionStartEvent: { type: "session_start", reason },
  });
  const notices = [],
    errors = [];
  let status;
  t.after(() => {
    session.dispose();
    assert.deepEqual(errors, []);
  });
  await session.bindExtensions({
    mode: "rpc",
    onError: (e) => errors.push(e),
    uiContext: {
      notify: (text) => notices.push(text),
      setStatus: (key, v) => {
        if (key === "codex-persistent") status = v;
      },
    },
  });
  return {
    session,
    sm,
    model,
    runtime,
    notices,
    get status() {
      return status;
    },
    toggle: () => session.prompt("/persistent"),
    inspect: () => session.prompt("/persistent status"),
    enabled: () => session.getActiveToolNames().includes(clock),
    hook: (payload) => session.extensionRunner.emitBeforeProviderRequest(payload),
  };
}

async function openEnabled(t, options) {
  const a = await open(t, create(), options);
  await a.session.prompt("/persistent on");
  return a;
}

test("npm ships only the plugin and docs, and Pi loads the installed package offline", async (t) => {
  const packed = execFileSync("npm", ["pack", "--offline", "--json", "--pack-destination", cwd], {
    cwd: extension,
    encoding: "utf8",
  });
  const [pkg] = JSON.parse(packed);
  assert.equal(pkg.name, "pi-codex-persistent");
  assert.deepEqual(pkg.files.map((file) => file.path).sort(), [
    "LICENSE",
    "README.md",
    "README.zh-CN.md",
    "docs/footer.png",
    "docs/footer.zh-CN.png",
    "extensions/codex-persistent.ts",
    "lib/openai.ts",
    "lib/persistent.md",
    "lib/sleep.ts",
    "package.json",
    "third-party/codex/LICENSE",
    "third-party/codex/NOTICE",
  ]);
  execFileSync("npm", ["install", "--offline", "--no-audit", "--no-fund", "--prefix", cwd, pkg.filename], {
    cwd,
  });
  const source = join(cwd, "node_modules", pkg.name);
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  assert.equal(manifest.license, "Apache-2.0");
  assert.match(readFileSync(join(source, "LICENSE"), "utf8"), /Apache License\s+Version 2\.0/);
  const repo = "https://github.com/adlternative/pi-codex-persistent";
  assert.deepEqual(manifest.repository, { type: "git", url: `git+${repo}.git` });
  assert.equal(manifest.homepage, `${repo}#readme`);
  assert.equal(manifest.bugs.url, `${repo}/issues`);
  const en = readFileSync(join(source, "README.md"), "utf8");
  const zh = readFileSync(join(source, "README.zh-CN.md"), "utf8");
  for (const guide of [en, zh]) {
    assert.ok(guide.includes("(./LICENSE)"));
    assert.ok(guide.includes("(./third-party/codex/NOTICE)"));
  }
  assert.ok(en.includes("(./docs/footer.png)"));
  assert.ok(zh.includes("(./docs/footer.zh-CN.png)"));
  assert.doesNotMatch(en.replace("[简体中文](./README.zh-CN.md)", ""), /\p{Script=Han}/u);
  assert.notDeepEqual(
    readFileSync(join(source, "docs/footer.png")),
    readFileSync(join(source, "docs/footer.zh-CN.png")),
  );
  const installed = await open(t, create(), { source });
  assert.equal(installed.enabled(), false);
  assert.equal(installed.session.extensionRunner.getFlags().has("persistent"), false);
  await installed.toggle();
  assert.equal(installed.enabled(), true);
  assert.equal(installed.session.extensionRunner.getToolDefinition(sleep), undefined);
  configure({ sleep: true });
  await installed.session.reload();
  assert.ok(installed.session.getActiveToolNames().includes(sleep));
  const footer = await mountFooter(installed.session);
  assert.ok(footer.render()[1].endsWith(`${id} • persistent`));
});

// Mount Pi's actual footer, including another extension's status, like the TUI does.
async function mountFooter(session) {
  initTheme("dark");
  const statuses = new Map([["other", "other • high"]]);
  const data = {
    getGitBranch: () => "feature/high",
    getAvailableProviderCount: () => 2,
    getExtensionStatuses: () => statuses,
  };
  const tui = new Container();
  const slot = new Container();
  const original = new FooterComponent(session, data);
  slot.addChild(original);
  tui.addChild(slot);
  const ui = {
    theme: { fg: (_color, text) => text },
    notify() {},
    setStatus(key, text) {
      if (text === undefined) statuses.delete(key);
      else statuses.set(key, text);
    },
    setWidget(_key, factory) {
      factory?.(tui, ui.theme);
    },
    setFooter(factory) {
      slot.children[0]?.dispose?.();
      slot.clear();
      slot.addChild(factory?.(tui, ui.theme, data) ?? original);
    },
  };
  await session.bindExtensions({ mode: "tui", uiContext: ui });
  return { ui, original, slot, statuses, render: (width = 100) => slot.render(width).map(stripTerminalSequences) };
}

test("Persistent replaces only the TUI level, survives reload, and restores the current native level", async (t) => {
  const a = await open(t);
  const f = await mountFooter(a.session);
  const before = f.render();
  assert.ok(before[1].endsWith(`(my-proxy) ${id} • high`));
  await a.toggle();
  const on = f.render();
  assert.equal(on[0], before[0]);
  assert.deepEqual(on[1].split(/ {2,}/), [before[1].split(/ {2,}/)[0], `(my-proxy) ${id} • persistent`]);
  assert.equal(visibleWidth(on[1]), visibleWidth(before[1]));
  assert.deepEqual(on.slice(2), ["other • high"]);
  assert.equal(a.session.thinkingLevel, "high");
  const payload = { model: id, input: [], reasoning: { effort: "high" } };
  assert.strictEqual(await a.hook(payload), payload);
  await a.session.reload();
  assert.deepEqual(f.render(), on);
  await a.session.setModel(a.runtime.getModel(a.model.provider, "codex/gpt-6.1-sol"));
  a.session.setThinkingLevel("max");
  assert.ok(f.render()[1].endsWith("codex/gpt-6.1-sol • persistent"));
  for (let width = 1; width <= 100; width++) {
    const row = f.render(width)[1];
    assert.ok(visibleWidth(row) <= width, `overflow at ${width}`);
    if (width >= 10) assert.ok(row.endsWith("persistent"), `missing level at ${width}`);
  }
  await a.toggle();
  assert.strictEqual(f.slot.children[0], f.original);
  assert.ok(f.render()[1].endsWith("codex/gpt-6.1-sol • max"));
  assert.equal(a.session.thinkingLevel, "max");
});

test("the TUI pauses without a model and follows the global setting after a reset", async (t) => {
  const a = await open(t, create(), { modelId: "本地/模型" });
  const f = await mountFooter(a.session);
  await a.session.prompt("/persistent global on");
  assert.ok(f.render()[1].endsWith("本地/模型 • persistent"));
  assert.ok(visibleWidth(f.render(37)[1]) <= 37);
  // Pi 1.10 needs the agent's model to rebuild tools even when the UI has no selection.
  const selection = t.mock.getter(a.session, "model", () => undefined);
  await a.session.extensionRunner.emit({ type: "model_select", previousModel: a.model });
  assert.ok(f.slot.children[0] === f.original);
  assert.equal(f.statuses.get("codex-persistent"), "∞ Persistent 暂停");
  selection.mock.restore();
  await a.session.extensionRunner.emit({ type: "model_select", model: a.model });
  assert.ok(f.render()[1].endsWith("本地/模型 • persistent"));
  await a.session.prompt("/persistent off");
  assert.strictEqual(f.slot.children[0], f.original);
  await a.session.prompt("/persistent reset");
  assert.ok(f.render()[1].endsWith("本地/模型 • persistent"));
  await a.session.prompt("/persistent global off");
  assert.strictEqual(f.slot.children[0], f.original);
});

test("Persistent leaves a custom footer in place regardless of load order", async (t) => {
  const a = await open(t);
  const f = await mountFooter(a.session);
  class CustomFooter extends FooterComponent {
    render() { return ["custom"]; }
  }
  const custom = new CustomFooter(a.session, {});
  await a.toggle();
  f.ui.setFooter(() => custom);
  assert.equal(f.statuses.get("codex-persistent"), "∞ Persistent ON");
  for (const enabled of [false, true, false]) {
    await a.toggle();
    assert.strictEqual(f.slot.children[0], custom);
    assert.equal(f.statuses.has("codex-persistent"), enabled);
  }
});

test("command help, deadlines and notices follow the terminal message locale", async (t) => {
  const original = { ...process.env };
  t.after(() => {
    for (const key of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  delete process.env.LC_ALL;
  delete process.env.LC_MESSAGES;
  delete process.env.LANG;
  configure({ sleep: true });
  const a = await open(t);
  const help = () => a.session.extensionRunner.getCommand("persistent").description;
  assert.match(help(), /Toggle this session/);
  await a.inspect();
  assert.equal(a.notices.at(-1), "Persistent OFF · Global default · Sleep paused");
  await a.toggle();
  await a.session.prompt("/persistent deadline 30m");
  assert.equal(a.notices.at(-1), "Local clock · Session limit 30m");
  await a.inspect();
  assert.match(a.notices.at(-1), /Sleep ON · Local clock · Session limit 30m/);
  await a.session.prompt("/persistent invalid");
  assert.doesNotMatch(a.notices.join(" "), /\p{Script=Han}/u);
  process.env.LANG = "en_US.UTF-8";
  process.env.LC_MESSAGES = "zh-CN";
  await a.session.reload();
  assert.match(help(), /切换本会话/);
  await a.inspect();
  assert.match(a.notices.at(-1), /本会话固定 30m/);
  process.env.LC_ALL = "C";
  await a.session.reload();
  assert.match(help(), /Toggle this session/);
});

test("two concurrent sessions, read-only status, reload, tree, compaction, resume, clone and off", async (t) => {
  configure({ ["my-proxy/" + id]: "persistent" });
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const a = await open(t),
    b = await open(t);
  const branchPoint = a.sm.appendMessage({ role: "user", content: "fixture", timestamp: Date.now() });
  await a.toggle();
  await a.inspect();
  assert.equal(state(a.sm).length, 1);
  assert.equal(a.notices.at(-1), "Persistent ON · 本会话设置（全局 OFF） · 本地计时");
  assert.equal(a.status, "∞ Persistent ON");
  assert.equal(a.enabled(), true);
  assert.equal(b.enabled(), false);
  assert.equal(b.status, undefined);
  const body = { model: id, input: [{ role: "user", content: "a" }], reasoning: { effort: "high" } };
  assert.strictEqual(await b.hook(body), body);
  const first = await a.hook(body);
  assert.equal(first.reasoning.effort, "persistent");
  assert.equal(first.input[0].role, "developer");
  assert.equal(body.input.length, 1);
  await a.session.reload();
  assert.deepEqual(await a.hook(body), first);
  a.sm.branch(branchPoint);
  a.sm.appendCompaction("summary", null, 32000);
  await a.session.reload();
  assert.deepEqual(await a.hook(body), first);
  const resumed = await open(t, SessionManager.open(a.sm.getSessionFile(), sessions), { reason: "resume" });
  assert.deepEqual(await resumed.hook(body), first);
  const clone = await open(t, SessionManager.forkFrom(a.sm.getSessionFile(), cwd, sessions), {
    reason: "fork",
  });
  assert.ok(state(clone.sm).length > 0);
  assert.equal(clone.enabled(), false);
  assert.strictEqual(await clone.hook(body), body);
  await clone.toggle();
  assert.equal(clone.enabled(), true);
  await resumed.toggle();
  await resumed.session.reload();
  assert.strictEqual(await resumed.hook(body), body);
  assert.equal(resumed.enabled(), false);
  assert.equal(clone.enabled(), true);
  assert.equal(state(b.sm).length, 0);
});

test("one command toggles, status only reads, and old protocol arguments cannot change state", async (t) => {
  const a = await open(t);
  await a.inspect();
  assert.equal(a.notices.at(-1), "Persistent OFF · 跟随全局");
  assert.equal(state(a.sm).length, 0);
  await a.toggle();
  assert.equal(a.status, "∞ Persistent ON");
  await a.session.prompt("/persistent on hosted");
  assert.match(a.notices.at(-1), /^用法 /);
  assert.equal(a.enabled(), true);
  await a.inspect();
  assert.equal(state(a.sm).length, 1);
  await a.toggle();
  assert.equal(a.status, undefined);
  assert.deepEqual(
    state(a.sm).map((entry) => entry.data.enabled),
    [true, false],
  );
});

test("global defaults reach other sessions without writing session entries or rewriting routes", async (t) => {
  configure({ ["my-proxy/" + id]: "persistent" });
  const routes = readFileSync(configPath);
  const { requests, port } = await responsesServer(t, (n) => [message(n)]);
  const a = await open(t);
  const b = await open(t, create(), { port });
  await b.session.prompt("before");
  await a.session.prompt("/persistent global on");
  await a.session.prompt("/persistent global on");
  assert.equal(a.status, "∞ Persistent ON");
  assert.equal(a.notices.at(-1), "全局默认 ON · 当前会话跟随");
  assert.ok(existsSync(globalPath));
  await b.session.prompt("follow on");
  assert.equal(b.enabled(), true);
  assert.equal(b.status, "∞ Persistent ON");
  const fresh = await open(t, create(), { reason: "new" });
  assert.equal(fresh.enabled(), true);
  await a.session.prompt("/persistent global off");
  await a.session.prompt("/persistent global off");
  await b.session.prompt("follow off");
  assert.equal(b.status, undefined);
  assert.deepEqual(
    requests.map((r) => r.reasoning.effort),
    ["high", "persistent", "high"],
  );
  assert.deepEqual(
    requests.map((r) => r.tools?.some((x) => x.name === clock) ?? false),
    [false, true, false],
  );
  await fresh.inspect();
  assert.equal(fresh.notices.at(-1), "Persistent OFF · 跟随全局");
  for (const session of [a, b, fresh]) assert.deepEqual(state(session.sm), []);
  assert.equal(existsSync(globalPath), false);
  assert.deepEqual(readFileSync(configPath), routes);
});

test("a global change between tool calls applies at the next task boundary", async (t) => {
  configure({ ["my-proxy/" + id]: "persistent" });
  writeFileSync(globalPath, "");
  const { requests, port } = await responsesServer(t, async (n) => {
    if (n === 1) {
      rmSync(globalPath);
      await a.inspect();
      return [call(clock)];
    }
    return [message(n)];
  });
  const a = await open(t, create(), { port });
  await a.session.prompt("check the clock");
  assert.equal(a.notices.at(-1), "本轮 Persistent ON · 下轮跟随全局 OFF");
  assert.equal(requests.length, 2);
  assert.ok(
    requests[1].input.some((x) => x.type === "function_call_output" && x.output.includes("remainingSeconds")),
  );
  await a.session.prompt("next task");
  assert.deepEqual(
    requests.map((r) => r.reasoning.effort),
    ["persistent", "persistent", "high"],
  );
  assert.deepEqual(state(a.sm), []);
});

test("session choices win even when equal to the default, and reset survives resume", async (t) => {
  const a = await open(t);
  a.sm.appendMessage({ role: "user", content: "fixture", timestamp: Date.now() });
  await a.session.prompt("/persistent off");
  await a.session.prompt("/persistent off");
  await a.session.prompt("/persistent global on");
  assert.equal(a.notices.at(-1), "全局默认 ON · 当前会话单独设为 OFF");
  await a.session.reload();
  assert.equal(a.enabled(), false);
  const fork = await open(t, SessionManager.forkFrom(a.sm.getSessionFile(), cwd, sessions), {
    reason: "fork",
  });
  assert.equal(fork.enabled(), true);
  await fork.session.prompt("/persistent on");
  await fork.session.prompt("/persistent on");
  const following = await open(t);
  assert.equal(following.enabled(), true);
  assert.deepEqual(state(following.sm), []);
  await a.session.prompt("/persistent reset");
  assert.equal(a.enabled(), true);
  assert.equal(a.notices.at(-1), "Persistent ON · 跟随全局 · 本地计时");
  await a.session.prompt("/persistent reset");
  assert.deepEqual(
    state(a.sm).map((x) => x.data.enabled),
    [false, null],
  );
  const resumed = await open(t, SessionManager.open(a.sm.getSessionFile(), sessions), { reason: "resume" });
  assert.equal(resumed.enabled(), true);
  await resumed.session.prompt("/persistent global off");
  assert.equal(resumed.enabled(), false);
  await following.session.reload();
  assert.equal(following.enabled(), false);
  await fork.session.reload();
  assert.equal(fork.enabled(), true);
  assert.equal(state(fork.sm).filter((x) => x.data.sessionId === fork.sm.getSessionId()).length, 1);
  await fork.session.prompt("/persistent reset");
  assert.equal(fork.enabled(), false);
});

test("invalid global commands and unexpected marker contents cannot change settings", async (t) => {
  const a = await open(t);
  for (const input of [
    "global",
    "global yes",
    "global on extra",
    "reset off",
    "sleep",
    "sleep yes",
    "sleep on",
    "sleep off",
    "global sleep on",
    "deadline 0m",
    "deadline -2h",
    "deadline 30m extra",
  ]) {
    await a.session.prompt(`/persistent ${input}`);
    assert.match(a.notices.at(-1), /^用法 /);
  }
  assert.equal(existsSync(globalPath), false);
  writeFileSync(globalPath, "private-value");
  for (const action of ["global on", "global off"]) {
    await a.session.prompt(`/persistent ${action}`);
    assert.match(a.notices.at(-1), /无法更改全局开关/);
    assert.doesNotMatch(a.notices.at(-1), /private-value/);
    assert.equal(readFileSync(globalPath, "utf8"), "private-value");
  }
  assert.equal(a.enabled(), false);
  assert.deepEqual(state(a.sm), []);
});

test("missing or malformed personal settings leave the request intact and do not log content", async (t) => {
  const request = { model: id, input: [], reasoning: { effort: "high" } };
  writeFileSync(globalPath, "");
  const a = await open(t);
  assert.equal(a.enabled(), true);
  assert.strictEqual(await a.hook(request), request);
  assert.deepEqual(a.notices, []);
  for (const bad of ["malformed-private-value", JSON.stringify({ ["my-proxy/" + id]: "private-value" })]) {
    writeFileSync(configPath, bad);
    await a.session.reload();
    assert.match(a.notices.at(-1), /自动识别/);
    assert.doesNotMatch(a.notices.at(-1), /private-value/);
    assert.strictEqual(await a.hook(request), request);
  }
});

test("personal routes are model-specific but enabling stays session-local", async (t) => {
  configure({ ["my-proxy/" + id]: "persistent" });
  const a = await openEnabled(t);
  const b = await open(t, create(), { reason: "new" });
  const request = { model: id, input: [], reasoning: { effort: "max" } };
  assert.equal(a.enabled(), true);
  assert.equal(b.enabled(), false);
  await b.toggle();
  assert.equal((await b.hook(request)).reasoning.effort, "persistent");
  a.session.setThinkingLevel("max");
  assert.equal(a.status, "∞ Persistent ON");
  await a.session.setModel(a.runtime.getModel(a.model.provider, "codex/gpt-6.1-sol"));
  const normal = { ...request, model: "codex/gpt-6.1-sol" };
  assert.strictEqual(await a.hook(normal), normal);
  await a.session.setModel(a.model);
  assert.equal((await a.hook(request)).reasoning.effort, "persistent");
  await a.toggle();
  assert.equal(a.status, undefined);
  assert.equal(a.session.thinkingLevel, "max");
  const other = await openEnabled(t, { provider: "unrelated" });
  assert.strictEqual(await other.hook(request), request);
  assert.deepEqual(state(other.sm)[0].data, { sessionId: other.sm.getSessionId(), enabled: true });
});

test("old on entry, direct Codex wire effort, replay updates and unmatched payloads", async (t) => {
  const sm = create();
  sm.appendCustomEntry("codex-persistent", { enabled: true, startedAt: Date.now() - 13 * 3600000 });
  const a = await open(t, sm, {
    provider: "renamed-codex",
    api: "openai-codex-responses",
    modelId: "gpt-6.3-astra",
  });
  const payload = {
    model: "gpt-6.3-astra",
    reasoning: { effort: "high", summary: "auto" },
    input: [
      { role: "developer", content: "system" },
      { role: "user", content: "task" },
      { type: "configuration_update", reasoning: { effort: "max" } },
      { type: "configuration_update", reasoning: { effort: "low", summary: "auto" }, other: "preserved" },
    ],
  };
  const sent = await a.hook(payload);
  assert.deepEqual(sent.reasoning, { effort: "disabled", summary: "auto" });
  assert.deepEqual(sent.input.at(-3), {
    type: "configuration_update",
    reasoning: { summary: "auto" },
    other: "preserved",
  });
  assert.equal(sent.input.length, 6);
  assert.equal(sent.input.at(-2).role, "developer");
  assert.match(sent.input.at(-2).content, /The task deadline is/);
  assert.match(sent.input.at(-1).content, /<current_time_reminder>It is .* UTC\./);
  assert.equal(payload.input[2].reasoning.effort, "max");
  assert.match(sent.input[1].content, /Persistent mode/);
  assert.doesNotMatch(sent.input[1].content, /sleep/i);
  assert.doesNotMatch(sent.input[1].content, /update_up_next|clock\.curr_time/);
  for (const body of [
    { model: id, input: [] },
    { model: payload.model, input: "keep me" },
  ])
    assert.strictEqual(await a.hook(body), body);
  await a.toggle();
  assert.strictEqual(await a.hook(payload), payload);
});

test("only a new user task resets the clock, and a delayed wake refreshes from now", async (t) => {
  configure({ ["my-proxy/" + id]: "persistent" });
  const a = await openEnabled(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const emit = (event) => a.session.extensionRunner.emit(event);
  const user = () => emit({ type: "message_start", message: { role: "user", content: "test" } });
  const input = [];
  const check = async (hours) => {
    input.push({ role: "user", content: "task" });
    const sent = await a.hook({ model: id, input });
    const cutoff = sent.input.findLast((m) => m.content?.includes("The task deadline is"));
    assert.ok(cutoff.content.includes(new Date(now + hours * hour).toISOString()));
    const time = sent.input.findLast((m) => m.content?.startsWith("<current_time_reminder>"));
    assert.ok(time.content.includes(new Date(now).toISOString().slice(0, 19).replace("T", " ")));
    assert.equal(time.role, "developer");
  };
  await user();
  await check(24);
  now += 5 * hour;
  await emit({ type: "turn_start", turnIndex: 1, timestamp: now });
  await user(); // Mid-task steering, before a final answer.
  await check(19);
  await a.session.prompt("/persistent deadline 24h");
  await check(19);
  await a.session.prompt("/persistent deadline reset");
  await check(19);
  await emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
  await user();
  await check(24);
  now += 13 * hour;
  await check(24);
  await a.session.prompt("/persistent deadline 24h");
  await check(11); // A rolling refresh did not restart the task.
  await a.session.prompt("/persistent deadline reset");
  await check(24);
  now += 11 * hour;
  await check(13);
  now += hour;
  await check(24);
});

test("a fixed deadline stays in sync across the prompt, clock and status and never rolls", async (t) => {
  configure({ deadline: "48h", ["my-proxy/" + id]: "persistent" });
  const a = await openEnabled(t);
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  const runner = a.session.extensionRunner;
  const user = () => runner.emit({ type: "message_start", message: { role: "user", content: "task" } });
  const check = async (remaining) => {
    const cutoff = new Date(now + remaining * hour).toISOString();
    const request = await a.hook({ model: id, input: [] });
    assert.equal(request.reasoning.effort, "persistent");
    const instructions = request.input[0].content;
    assert.ok(request.input[1].content.includes(`The task deadline is ${cutoff}`));
    assert.match(instructions, /fixed/);
    assert.doesNotMatch(instructions, /24-hour|12 hours|\{\{/);
    const result = await runner
      .getToolDefinition(clock)
      .execute("test", {}, undefined, undefined, runner.createContext());
    assert.equal(result.details.deadline, cutoff);
    assert.equal(result.details.remainingSeconds, remaining * 3600);
    await a.inspect();
    assert.match(a.notices.at(-1), /固定 48h/);
    assert.ok(a.notices.at(-1).includes(cutoff));
  };
  await user();
  await check(48);
  now += 13 * hour;
  await user(); // Mid-task steering.
  await runner.emit({ type: "session_compact", reason: "threshold" });
  await a.session.prompt("/persistent deadline 36h");
  await a.inspect();
  assert.match(a.notices.at(-1), /本会话固定 36h/);
  assert.ok(a.notices.at(-1).includes(new Date(start + 36 * hour).toISOString()));
  await a.session.prompt("/persistent deadline reset");
  await check(35);
  await runner.emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
  await user();
  await check(48);
});

test("configured deadlines are reloadable and independent of gateway settings", async (t) => {
  const routes = { ["my-proxy/" + id]: "persistent" };
  configure({ ...routes, deadline: "30m" });
  const a = await openEnabled(t);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const check = async (duration) => {
    const body = await a.hook({ model: id, input: [] });
    assert.equal(body.reasoning.effort, "persistent");
    const text = body.input[0].content;
    assert.ok(body.input[1].content.includes(new Date(now + duration).toISOString()));
    assert.doesNotMatch(text, /\{\{|private-value/);
    return text;
  };
  assert.match(await check(hour / 2), /30m/);
  for (const deadline of [0, null, "0m", "-2s", "2.5h", "1d", "private-value", "99999999999999999999h"]) {
    configure({ ...routes, deadline });
    await a.session.reload();
    assert.match(a.notices.at(-1), /deadline 无效/);
    assert.doesNotMatch(a.notices.at(-1), /private-value/);
    assert.match(await check(24 * hour), /refreshes every 12 hours/);
  }
  configure({ ...routes, deadline: "2h" });
  await a.session.reload();
  assert.match(await check(2 * hour), /fixed/);
  configure(routes);
  await a.session.reload();
  assert.match(await check(24 * hour), /24-hour/);
  assert.equal(state(a.sm).length, 1);
});

test(
  "a local deadline cancels an in-flight tool and does not cancel the next task",
  { timeout: 10000 },
  async (t) => {
    configure({ sleep: true, deadline: "2h" });
    const { requests, port } = await responsesServer(t, (n) =>
      n === 1 ? [call(sleep, { duration_ms: 4000 })] : [message(n)],
    );
    const a = await openEnabled(t, { port });
    const settled = [];
    const tools = [];
    a.session.subscribe((event) => {
      if (event.type === "agent_settled") settled.push(event.aborted);
      if (event.type === "tool_execution_start") tools.push(event.toolName);
    });
    await a.session.prompt("/persistent deadline 1s");
    await a.session.prompt("monitor");
    assert.deepEqual(tools, [sleep]);
    assert.deepEqual(settled, [true]);
    assert.equal(requests.length, 1);
    assert.match(JSON.stringify(requests[0]), /fixed/);
    assert.match(a.notices.at(-1), /已到本地截止时间/);
    await a.inspect();
    assert.match(a.notices.at(-1), /固定 1s$/);
    await a.session.prompt("next task");
    assert.deepEqual(settled, [true, false]);
    assert.equal(a.session.getLastAssistantText(), "ok");
    assert.equal(a.notices.filter((n) => n.includes("已到本地截止时间")).length, 1);
  },
);

test("changing a live deadline counts elapsed time and reset removes the override", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { requests, port } = await responsesServer(t, async (n) => {
    if (n === 1) {
      now += 40 * 60_000;
      await a.session.prompt("/persistent deadline 30m");
    }
    return [message(n)];
  });
  const a = await openEnabled(t, { port });
  const settled = [];
  a.session.subscribe((event) => {
    if (event.type === "agent_settled") settled.push(event.aborted);
  });
  await a.session.prompt("start with rolling budget");
  assert.deepEqual(settled, [true]);
  assert.match(a.notices.at(-1), /已到本地截止时间/);
  await a.session.prompt("/persistent deadline reset");
  await a.session.prompt("new task");
  assert.deepEqual(settled, [true, false]);
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1]), /refreshes every 12 hours/);
});

test("a late wake stops the next step unless Persistent was switched off", async (t) => {
  configure({ deadline: "30m", ["my-proxy/" + id]: "persistent" });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const disable of [false, true]) {
    const { requests, port } = await responsesServer(t, async (n) => {
      if (n > 1) return [message(n)];
      if (disable) await a.session.prompt("/persistent off");
      now += hour;
      return [call("write", { path: "after-wake.txt", content: "fixture" })];
    });
    const a = await openEnabled(t, { port });
    a.session.setActiveToolsByName([...a.session.getActiveToolNames(), "write"]);
    await a.session.prompt("write a file");
    assert.equal(existsSync(join(cwd, "after-wake.txt")), disable);
    assert.equal(requests.length, disable ? 2 : 1);
    if (disable) assert.equal(a.session.getLastAssistantText(), "ok");
    else assert.match(a.notices.at(-1), /已到本地截止时间/);
  }
});

test("only the config opts into Sleep, even for sessions with saved preferences", async (t) => {
  const sm = create();
  sm.appendCustomEntry("codex-persistent", { sessionId: sm.getSessionId(), enabled: true, sleep: true });
  const a = await open(t, sm);
  const hasSleep = (s) => s.session.getActiveToolNames().includes(sleep);
  assert.ok(a.enabled());
  assert.equal(a.session.extensionRunner.getToolDefinition(sleep), undefined);
  const routes = { ["my-proxy/" + id]: "persistent" };
  for (const value of ["private-value", 1, null, false]) {
    configure({ ...routes, sleep: value, deadline: "30m" });
    await a.session.reload();
    if (value !== false) assert.match(a.notices.at(-1), /sleep 只接受/);
    assert.ok(!hasSleep(a));
    const request = await a.hook({ model: id, input: [] });
    assert.equal(request.reasoning.effort, "persistent");
    assert.match(request.input[0].content, /30m/);
    assert.doesNotMatch(request.input[0].content, /sleep|private-value/i);
  }
  configure({ sleep: true });
  await a.session.reload();
  assert.ok(hasSleep(a));
  await a.session.prompt("/persistent sleep off");
  assert.match(a.notices.at(-1), /^用法 /);
  assert.ok(hasSleep(a));
  await a.session.prompt("/persistent global on");
  const fresh = await open(t, create(), { reason: "new" });
  assert.ok(hasSleep(fresh));
  await fresh.toggle();
  assert.ok(!hasSleep(fresh));
  assert.ok(!Object.hasOwn(state(fresh.sm).at(-1).data, "sleep"));
  configure({});
  await a.session.reload();
  assert.equal(a.session.extensionRunner.getToolDefinition(sleep), undefined);
  assert.ok(a.enabled());
});

test("session deadlines override the file and survive resume without affecting new sessions or forks", async (t) => {
  configure({ deadline: "30m", sleep: true });
  const original = readFileSync(configPath);
  const a = await open(t);
  a.sm.appendMessage({ role: "user", content: "fixture", timestamp: Date.now() });
  await a.session.prompt("/persistent deadline 2h");
  assert.equal(a.enabled(), false);
  assert.match(a.notices.at(-1), /2h.*Persistent OFF/);
  assert.equal(existsSync(globalPath), false);
  await a.session.prompt("/persistent deadline");
  await a.session.prompt("/persistent deadline 2h");
  assert.equal(state(a.sm).length, 1);
  assert.deepEqual(state(a.sm)[0].data, { sessionId: a.sm.getSessionId(), enabled: null, deadline: "2h" });
  await a.toggle();
  await a.session.reload();
  await a.inspect();
  assert.match(a.notices.at(-1), /Sleep ON.*本会话固定 2h/);
  await a.session.prompt("/persistent deadline 2h extra");
  assert.match(a.notices.at(-1), /^用法 /);
  assert.deepEqual(readFileSync(configPath), original);
  const fork = await open(t, SessionManager.forkFrom(a.sm.getSessionFile(), cwd, sessions), {
    reason: "fork",
  });
  const fresh = await openEnabled(t);
  for (const other of [fork, fresh]) {
    await other.session.prompt("/persistent deadline");
    assert.match(other.notices.at(-1), /固定 30m/);
  }
  configure({ deadline: "90s" });
  const resumed = await open(t, SessionManager.open(a.sm.getSessionFile(), sessions), { reason: "resume" });
  await resumed.inspect();
  assert.match(resumed.notices.at(-1), /本会话固定 2h/);
  await resumed.session.prompt("/persistent deadline reset");
  await resumed.session.reload();
  assert.ok(resumed.enabled());
  await resumed.inspect();
  assert.match(resumed.notices.at(-1), /固定 90s/);
  assert.equal(state(resumed.sm).at(-1).data.deadline, undefined);
  configure({});
  await resumed.session.reload();
  await resumed.session.prompt("/persistent deadline");
  assert.match(resumed.notices.at(-1), /滚动 24h/);
});

test("only opted-in requests advertise sleep and receive its instructions and tool result", async (t) => {
  configure({ ["my-proxy/" + id]: "persistent" });
  const { requests, port } = await responsesServer(t, (n) =>
    n === 2 ? [call(sleep, { duration_ms: 1 })] : [message(n)],
  );
  const a = await openEnabled(t, { port });
  await a.session.prompt("initial");
  configure({ sleep: true, ["my-proxy/" + id]: "persistent" });
  await a.session.reload();
  await a.session.prompt("monitor");
  configure({ sleep: false, ["my-proxy/" + id]: "persistent" });
  await a.session.reload();
  await a.session.prompt("continue");
  assert.equal(requests.length, 4);
  for (const [i, r] of requests.entries()) {
    const waiting = i === 1 || i === 2;
    assert.equal(r.reasoning.effort, "persistent");
    assert.ok(r.tools.some((x) => x.name === clock));
    assert.equal(r.tools.filter((x) => x.name === sleep).length, Number(waiting));
    const block = r.input.find((x) => x.content?.startsWith?.("## Persistent mode"));
    assert.equal(block.content.includes(sleep), waiting);
  }
  const result = requests[2].input.find((x) => x.type === "function_call_output");
  assert.equal(JSON.parse(result.output).interrupted, false);
});

test("sleep returns promptly on input, supports cancellation and is absent on hosted and off", async (t) => {
  configure({ sleep: true });
  const a = await openEnabled(t);
  const runner = a.session.extensionRunner;
  const tool = runner.getToolDefinition(sleep);
  const ctx = runner.createContext();
  const execute = (duration_ms, signal, context) => {
    const current = a.session.extensionRunner;
    return current
      .getToolDefinition(sleep)
      .execute("test", { duration_ms }, signal, undefined, context ?? current.createContext());
  };
  assert.ok(a.session.getActiveToolNames().includes(sleep));
  assert.equal(tool.parameters.properties.duration_ms.maximum, 12 * hour);
  for (const ms of [0, -1, 12 * hour + 1, 1.5]) await assert.rejects(execute(ms), /duration_ms/);
  assert.equal((await execute(1)).details.interrupted, false);
  const queued = await execute(hour, undefined, { ...ctx, hasPendingMessages: () => true });
  assert.equal(queued.details.interrupted, true);
  const controller = new AbortController();
  const pending = execute(hour, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const waiting = execute(2000);
  await a.toggle();
  assert.equal((await waiting).details.interrupted, true);
  await assert.rejects(execute(1), /inactive/);
  await a.toggle();
  configure({ sleep: true, ["my-proxy/" + id]: "hosted" });
  await a.session.reload();
  assert.equal(a.session.extensionRunner.getToolDefinition(sleep), undefined);
  await a.inspect();
  assert.match(a.notices.at(-1), /Sleep 暂停/);
  configure({ sleep: true });
  await a.session.reload();
  assert.ok(a.session.getActiveToolNames().includes(sleep));
  await a.toggle();
  assert.ok(!a.session.getActiveToolNames().includes(sleep));
  await assert.rejects(execute(1), /inactive/);
});

function message(n, phase = "final_answer") {
  return {
    type: "message",
    id: `msg_${n}`,
    role: "assistant",
    status: "completed",
    phase,
    content: [{ type: "output_text", text: "ok", annotations: [] }],
  };
}

function call(name, args = {}) {
  return {
    type: "function_call",
    id: "fc_test",
    call_id: "call_time",
    name,
    arguments: JSON.stringify(args),
    status: "completed",
  };
}

async function fixtureServer(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const json = req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(body) : body;
    const request = JSON.parse(json.toString("utf8"));
    const n = requests.push(request);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of await respond(n, request)) {
      if (event.type) res.write(`event: ${event.type}\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
    res.end();
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { requests, port: server.address().port };
}

function responsesServer(t, reply) {
  return fixtureServer(t, async (n, request) => {
    const output = await reply(n);
    const response = { id: `resp_${n}`, model: request.model, status: "completed", output };
    return [
      { type: "response.created", response: { id: response.id } },
      ...output.flatMap((item, output_index) => [
        { type: "response.output_item.added", output_index, item },
        { type: "response.output_item.done", output_index, item },
      ]),
      { type: "response.completed", response },
    ];
  });
}

const transports = [
  [
    "openai-completions",
    "chat-example",
    [
      {
        id: "test",
        choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      },
    ],
  ],
  [
    "anthropic-messages",
    "claude-example",
    [
      {
        type: "message_start",
        message: {
          id: "msg_test",
          role: "assistant",
          content: [],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ],
  ],
  [
    "google-generative-ai",
    "gemini-2.5-pro",
    [
      {
        candidates: [{ index: 0, content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
      },
    ],
  ],
];

for (const [role, compat] of [
  ["user", undefined],
  ["system", { supportsMidConvoSystemMessages: true, supportsDeveloperRole: false }],
  ["developer", { supportsMidConvoSystemMessages: true, supportsDeveloperRole: true }],
]) {
  test(`local ${role} reminders preserve prefixes across tool calls and user tasks`, async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const { requests, port } = await fixtureServer(t, (n) => {
      now += 2000;
      if (n > 2) return transports[0][2];
      const tool = { index: 0, id: `call_${n}`, type: "function", function: { name: clock, arguments: "{}" } };
      const delta = { role: "assistant", tool_calls: [tool] };
      return [{ id: `test_${n}`, choices: [{ index: 0, delta, finish_reason: "tool_calls" }] }];
    });
    const a = await openEnabled(t, { api: "openai-completions", port, compat });
    await a.session.prompt("check the time twice");
    await a.session.prompt("next task");
    assert.equal(requests.length, 4);
    const chats = requests.map((r) => r.messages);
    const times = new Set();
    for (const [i, chat] of chats.entries()) {
      if (i) {
        const previous = chats[i - 1];
        assert.deepEqual(chat.slice(0, previous.length), previous, `prefix changed at request ${i + 1}`);
      }
      assert.ok(!/current_time_reminder|The task deadline is/.test(JSON.stringify(chat[0])));
      const tail = chat.at(-1);
      assert.equal(tail.role, role);
      times.add(tail.content.match(/<current_time_reminder>It is (.*?) UTC\.<\/current_time_reminder>/)[1]);
      assert.equal(JSON.stringify(chat).match(/The task deadline is/g)?.length, i === 3 ? 2 : 1);
    }
    assert.equal(times.size, 4);
    const deadlines = [...JSON.stringify(chats[3]).matchAll(/The task deadline is (\S+Z)\./g)];
    assert.notEqual(deadlines[0][1], deadlines[1][1]);
    const results = chats[3].filter((m) => m.role === "tool");
    assert.equal(results.length, 2);
    for (const result of results) assert.equal(JSON.parse(result.content).deadline, deadlines[0][1]);
    assert.ok(!JSON.stringify(a.sm.getEntries()).includes("<current_time_reminder>"));
  });
}

test("local reminders distinguish simultaneous tool results and leave history unchanged", async (t) => {
  const a = await openEnabled(t, { api: "openai-completions" });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const context = (messages) => a.session.extensionRunner.emitContext(messages);
  const user = { role: "user", timestamp: now, content: "hello" };
  const first = await context([user]);
  assert.deepEqual(first[1], user);
  assert.match(first.at(-1).content, /The task deadline is/);
  assert.match(first.at(-1).content, /<current_time_reminder>/);
  now += 2000;
  const tool = (toolCallId) => ({
    role: "toolResult", timestamp: now, toolCallId, content: [{ type: "text", text: "ok" }],
  });
  const history = [user, tool("a"), tool("b")];
  const original = structuredClone(history);
  const next = await context(history);
  assert.deepEqual(next.slice(0, first.length), first);
  assert.deepEqual(next.slice(first.length, -1), history.slice(1));
  assert.match(next.at(-1).content, /current_time_reminder/);
  assert.doesNotMatch(next.at(-1).content, /deadline/);
  now += 500;
  const fast = tool("c");
  assert.deepEqual(await context([...history, fast]), [...next, fast]);
  now += 2000;
  assert.deepEqual(await context(history), next);
  now += 13 * hour;
  const renewed = await context(history);
  assert.deepEqual(renewed.slice(0, next.length), next);
  assert.match(renewed.at(-1).content, /replaces the previous task deadline/);
  await a.session.extensionRunner.emit({ type: "session_compact", reason: "threshold" });
  const compacted = await context(history);
  assert.equal(compacted.length, history.length + 2);
  assert.ok(compacted.at(-1).content.includes(new Date(now + 24 * hour).toISOString()));
  assert.deepEqual(history, original);
  await a.toggle();
  assert.deepEqual(await context(history), original);
});

for (const [api, modelId, stream] of transports) {
  test(`${api} gets local instructions and tools only while enabled`, async (t) => {
    const { requests, port } = await fixtureServer(t, () => stream);
    const a = await open(t, create(), { provider: "custom", api, modelId, port });
    await a.session.prompt("ordinary");
    await a.toggle();
    await a.session.prompt("continue");
    configure({ sleep: true });
    await a.session.reload();
    await a.session.prompt("monitor");
    await a.toggle();
    await a.session.prompt("ordinary again");
    assert.equal(a.session.getLastAssistantText(), "ok");
    assert.equal(requests.length, 4);
    const raw = requests.map((body) => JSON.stringify(body));
    for (const term of ["## Persistent mode", "<current_time_reminder>", "The task deadline is"]) {
      assert.deepEqual(
        raw.map((s) => s.includes(term)),
        [false, true, true, false],
        term,
      );
    }
    const chat = requests[1].messages ?? requests[1].contents;
    assert.ok(JSON.stringify(chat.at(-1)).includes("<current_time_reminder>"));
    assert.ok(!JSON.stringify(chat.at(-1)).includes("continue"));
    assert.ok(JSON.stringify(chat.at(-2)).includes("continue"));
    assert.ok(!JSON.stringify(chat.at(-2)).includes("<current_time_reminder>"));
    assert.ok(JSON.stringify(requests[1].tools).includes(clock));
    assert.doesNotMatch(raw[1], /persistent_sleep|use sleep between checks|avoid sleeping/i);
    assert.ok(JSON.stringify(requests[2].tools).includes(sleep));
    assert.ok(raw[2].includes("Waiting for external events"));
    assert.ok(!raw[3].includes(sleep));
    for (const field of ["thinking", "reasoning_effort", "reasoning", "generationConfig"]) {
      assert.deepEqual(requests[1][field], requests[0][field], field);
    }
    assert.ok(!a.sm.getEntries().some((entry) => JSON.stringify(entry).includes("## Persistent mode")));
  });
}

test("a Responses proxy preserves native effort unless configured and reload picks up changes", async (t) => {
  const { requests, port } = await responsesServer(t, (n) => [message(n)]);
  const a = await open(t, create(), { port, provider: "openai", modelId: "gpt-6.3-astra" });
  await a.toggle();
  await a.session.prompt("automatic");
  for (const route of ["persistent", "disabled", undefined]) {
    configure({ "openai/gpt-6.3-astra": route });
    await a.session.reload();
    await a.session.prompt("next task");
  }
  assert.deepEqual(
    requests.map((body) => body.reasoning.effort),
    ["high", "persistent", "disabled", "high"],
  );
  for (const body of requests) {
    assert.ok(!body.reasoning.experimental);
    assert.ok(body.tools.some((tool) => tool.name === clock));
    assert.ok(!body.tools.some((tool) => tool.type === "clock"));
    assert.equal(body.input.filter((item) => item.content?.includes?.("## Persistent mode")).length, 1);
  }
});

test("native automatic mode requires the official endpoint and a supported model", async (t) => {
  const modelId = "gpt-6.3-astra";
  const a = await openEnabled(t, {
    modelId,
    baseUrl: "https://api.openai.com.example.invalid/v1",
  });
  const plain = { model: modelId, input: [], reasoning: { effort: "high" } };
  assert.strictEqual(await a.hook(plain), plain);
  assert.doesNotMatch(JSON.stringify(state(a.sm)), /example\.invalid/);
  const c = await openEnabled(t, { modelId, baseUrl: "https://api.openai.com/v1" });
  assert.equal((await c.hook(plain)).reasoning.experimental.persistent.deadline, "24h");
  configure({ ["my-proxy/" + modelId]: "local" });
  await c.session.reload();
  assert.strictEqual(await c.hook(plain), plain);
  assert.equal(c.enabled(), true);
  configure({});
  await c.session.reload();
  assert.equal(c.enabled(), false);
});

async function checkResponses(t, options, effort) {
  const { requests, port } = await responsesServer(t, (n) => [n === 2 ? call(clock) : message(n)]);
  if (effort === "persistent") configure({ [options.provider + "/" + options.modelId]: effort });
  const a = await open(t, create(), { port, ...options });
  await a.session.prompt("first");
  await a.toggle();
  await a.session.prompt("check local time");
  await a.toggle();
  await a.session.prompt("done");
  assert.deepEqual(
    requests.map((p) => p.reasoning.effort),
    ["high", effort, effort, "high"],
  );
  assert.deepEqual(
    requests.map((p) => p.tools?.some((tool) => tool.name === clock) ?? false),
    [false, true, true, false],
  );
  const blocks = requests.map((p) =>
    p.input.filter((i) => i.role === "developer" && i.content?.startsWith?.("## Persistent mode")),
  );
  assert.deepEqual(
    blocks.map((b) => b.length),
    [0, 1, 1, 0],
  );
  assert.deepEqual(blocks[1], blocks[2]);
  assert.deepEqual(requests[2].input.slice(0, requests[1].input.length), requests[1].input);
  for (const request of requests)
    assert.doesNotMatch(JSON.stringify(request), /persistent_sleep|use sleep between checks|avoid sleeping/i);
  const result = requests[2].input.find(
    (i) => i.type === "function_call_output" && i.call_id === "call_time",
  );
  const time = JSON.parse(result.output);
  assert.ok(!blocks[1][0].content.includes(time.deadline));
  assert.ok(requests[1].input.at(-2).content.includes(time.deadline));
  assert.equal(time.remainingSeconds, Math.ceil((Date.parse(time.deadline) - Date.parse(time.now)) / 1000));
  assert.ok(time.remainingSeconds > 86300 && time.remainingSeconds <= 86400);
  assert.equal(a.session.getLastAssistantText(), "ok");
}

test("Codex appends renewed and new task deadlines without rewriting earlier input", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { requests, port } = await responsesServer(t, (n) => {
    now += n === 1 ? 13 * hour : 2000;
    return [n === 1 ? call(clock) : message(n)];
  });
  const a = await openEnabled(t, { port, api: "openai-codex-responses", modelId: "gpt-6.3-astra" });
  await a.session.prompt("check after a long wait");
  await a.session.prompt("new task");
  assert.equal(requests.length, 3);
  for (const [i, { input }] of requests.entries()) {
    const prev = requests[i - 1]?.input ?? [];
    assert.deepEqual(input.slice(0, prev.length), prev);
    const update = input.at(-2);
    assert.equal(update.role, "developer");
    assert.match(update.content, /^The task deadline is/);
    assert.equal(update.content.includes("replaces the previous"), i === 1);
    assert.match(input.at(-1).content, /^<current_time_reminder>/);
  }
});

test("explicit gateway mode sends persistent, runs the clock and restores high", (t) =>
  checkResponses(t, { provider: "edge", modelId: "upstream-alias" }, "persistent"));
test("Codex transport sends disabled for Astra under any provider name", (t) =>
  checkResponses(
    t,
    { provider: "alternate-login", api: "openai-codex-responses", modelId: "gpt-6.3-astra" },
    "disabled",
  ));

const cutoff = {
  type: "reasoning_deadline",
  id: "rd_1",
  deadline: "2030-01-02T12:00:00Z",
  reason: "activated",
};
const reminder = { type: "current_time_reminder", id: "ctr_1", current_time: "2030-01-01T12:00:00Z" };
const hostedCall = { type: "clock_call", id: "cc_1", call_id: "clock_a" };
const hostedResult = {
  type: "clock_call_output",
  id: "cco_1",
  call_id: "clock_a",
  output: "2030-01-01T12:01:00Z",
};

test("OpenAI sends a hosted clock and preserves timing, phase and encrypted reasoning across real SSE steps", async (t) => {
  writeFileSync(join(cwd, "sample.txt"), "tool result fixture");
  const reasoning = {
    type: "reasoning",
    id: "rs_test",
    summary: [],
    encrypted_content: "synthetic-reasoning",
  };
  const first = [
    cutoff,
    reminder,
    reasoning,
    hostedCall,
    hostedResult,
    message(1, "commentary"),
    call("read", { path: "sample.txt" }),
  ];
  const next = { ...cutoff, id: "rd_2", reason: "turn_start", deadline: "2030-01-03T12:00:00Z" };
  const { requests, port } = await responsesServer(t, (n) =>
    n === 1 ? first : n === 3 ? [next, message(n)] : [message(n)],
  );
  configure({ sleep: true, deadline: "30m", "hosted-relay/astra-alias": "hosted" });
  const a = await open(t, create(), { provider: "hosted-relay", modelId: "astra-alias", port });
  a.session.setActiveToolsByName(["read"]);
  await a.toggle();
  assert.match(a.notices.at(-1), /Sleep 暂停/);
  await a.session.prompt("/persistent deadline 2h");
  assert.match(a.notices.at(-1), /托管时钟不受影响/);
  assert.deepEqual(a.session.getActiveToolNames(), ["read"]);
  await a.session.prompt("read sample");
  assert.equal(a.session.getLastAssistantText(), "ok");
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.store, false);
    assert.ok(request.include.includes("reasoning.encrypted_content"));
    assert.equal(request.reasoning.experimental.persistent.deadline, "24h");
    assert.ok(!("effort" in request.reasoning));
    assert.deepEqual(
      request.tools.filter((x) => x.type === "clock"),
      [{ type: "clock" }],
    );
    assert.ok(request.tools.some((x) => x.name === "read"));
    assert.ok(!request.tools.some((x) => [clock, sleep].includes(x.name)));
    assert.ok(!request.input.some((x) => x.content?.startsWith?.("## Persistent mode")));
  }
  const continuation = requests[1].input;
  assert.deepEqual(continuation.slice(-first.length - 1, -1), first);
  assert.equal(continuation.at(-1).type, "function_call_output");
  assert.match(continuation.at(-1).output, /tool result fixture/);
  await a.inspect();
  assert.ok(a.notices.at(-1).includes(cutoff.deadline));
  assert.match(a.notices.at(-1), /本地期限不适用/);
  assert.doesNotMatch(JSON.stringify(requests), /30m/);
  const entries = a.sm.getEntries().filter((x) => x.customType === "codex-persistent-timing");
  assert.equal(entries.length, 1);
  assert.doesNotMatch(JSON.stringify(entries), /sample\.txt|tool result fixture|synthetic-reasoning/);
  await a.session.reload();
  await a.session.prompt("next user turn");
  assert.equal(requests[2].input.filter((x) => x.id === cutoff.id).length, 1);
  await a.inspect();
  assert.ok(a.notices.at(-1).includes(next.deadline));
  await a.toggle();
  await a.session.prompt("ordinary request");
  assert.equal(requests[3].reasoning.effort, "high");
  assert.ok(!requests[3].tools.some((x) => x.type === "clock"));
  assert.ok(!requests[3].input.some((x) => x.type === "reasoning_deadline"));
});

test("native requests keep unrelated fields, avoid duplicate clocks and refuse incompatible context modes", async (t) => {
  const a = await openEnabled(t, {
    provider: "renamed",
    baseUrl: "https://api.openai.com/v1/",
    modelId: "gpt-6.3-astra",
  });
  const original = {
    model: a.model.id,
    tools: [{ type: "clock" }, { type: "web_search" }],
    include: ["reasoning.encrypted_content", "web_search_call.action.sources"],
    reasoning: { effort: "high", summary: "auto", experimental: { other: true } },
    input: [
      { type: "configuration_update", reasoning: { effort: "max" } },
      { type: "configuration_update", reasoning: { effort: "low", summary: "auto" } },
      { role: "user", content: "example" },
    ],
  };
  const saved = structuredClone(original);
  const payload = await a.hook(original);
  assert.deepEqual(payload.tools, saved.tools);
  assert.deepEqual(payload.include, saved.include);
  assert.deepEqual(payload.reasoning, {
    summary: "auto",
    experimental: { other: true, persistent: { deadline: "24h" } },
  });
  assert.deepEqual(payload.input, [
    { type: "configuration_update", reasoning: { summary: "auto" } },
    saved.input.at(-1),
  ]);
  assert.deepEqual(original, saved);
  for (const extra of [
    { truncation: "auto" },
    { conversation: "example" },
    { previous_response_id: "resp_1" },
  ]) {
    const custom = { ...original, ...extra };
    assert.strictEqual(await a.hook(custom), custom);
    assert.match(a.notices.at(-1), /保持原样/);
  }
  await a.session.setModel(a.runtime.getModel(a.model.provider, "codex/gpt-6.1-sol"));
  assert.strictEqual(await a.hook(original), original);
});

test("OpenAI keeps the cutoff across compaction and surfaces expiration without extending it", async (t) => {
  configure({ ["renamed/" + id]: "hosted" });
  const a = await openEnabled(t, { provider: "renamed" });
  const request = { model: a.model.id, input: [{ role: "user", content: "work" }] };
  const stream = (data) =>
    a.session.extensionRunner.emit({
      type: "provider_stream_event",
      data,
      provider: a.model.provider,
      api: a.model.api,
      model: a.model.id,
    });
  await a.hook(request);
  const marker = message(9);
  for (const item of [cutoff, marker, hostedCall, hostedResult])
    await stream({ type: "response.output_item.done", item });
  await stream({ type: "response.completed", response: {} });
  const replay = await a.hook({ ...request, input: [marker] });
  assert.deepEqual(replay.input, [cutoff, marker, hostedCall, hostedResult]);
  assert.deepEqual((await a.hook(replay)).input, replay.input);
  await a.session.prompt("/persistent global on");
  for (const action of ["reset", "on", "deadline 2h", "deadline reset"]) {
    await a.session.prompt(`/persistent ${action}`);
    await a.session.reload();
    await a.inspect();
    assert.ok(a.notices.at(-1).includes(cutoff.deadline));
    assert.deepEqual((await a.hook({ ...request, input: [marker] })).input, replay.input);
  }
  await a.session.extensionRunner.emit({ type: "session_compact", reason: "threshold" });
  const compacted = await a.hook(request);
  assert.deepEqual(compacted.input, [cutoff, ...request.input]);
  await stream({
    type: "response.incomplete",
    response: { incomplete_details: { reason: "reasoning_deadline_exceeded" } },
  });
  assert.match(a.notices.at(-1), /reasoning_deadline_exceeded/);
  await a.toggle();
  await a.toggle();
  const restarted = await a.hook({ ...request, input: [marker] });
  assert.deepEqual(restarted.input, [marker]);
});
