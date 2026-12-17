# pi-codex-persistent

[English](./README.md) · **简体中文** · [npm](https://www.npmjs.com/package/pi-codex-persistent) · [Apache-2.0](./LICENSE)

这个扩展为 [Pi 编程助手](https://pi.dev/) 加入了 Codex 风格的**持续模式**。开启后，扩展会给模型提供时钟，提示它围绕你的目标继续工作，并验证结果。

例如，第一次修复后测试仍然失败，Pi 可以继续排查原因、调整代码并重新跑测试，省去你反复输入“继续”的麻烦。你还可以为每轮本地任务设置时限。

## 从 npm 安装

需要 Node.js 22.19.0 或更高版本和 [Pi CLI](https://pi.dev/)。已在 Pi 1.9.0 上验证，Pi 自带运行依赖。

在终端运行这条命令，让 Pi 从 npm 安装扩展，供你的各个会话使用。

```sh
pi install npm:pi-codex-persistent
```

重启 Pi，在会话中输入 `/persistent status`。首次安装看到 `Persistent OFF` 就说明扩展已加载，持续模式默认关闭。

| 其他 npm 用法 | 在终端执行 | 结果 |
|---|---|---|
| 只下载压缩包 | `npm pack pi-codex-persistent` | 将 `.tgz` 文件保存到当前目录。 |
| 临时试用 | `pi -e npm:pi-codex-persistent` | 仅本次启动时加载，Pi 的包配置保持不变。 |
| 作为项目依赖 | `npm install pi-codex-persistent` | 安装到当前项目。之后在项目根目录用 `pi -e ./node_modules/pi-codex-persistent` 启动 Pi。 |

## 让 Pi 修复失败的测试

在 Pi 中选好模型，逐条输入命令。

```text
/persistent on
/persistent deadline 30m
/persistent status
```

开启后，Pi 默认底栏里模型名旁边的 `high` 等思考等级会显示为 `persistent`。关闭后，底栏恢复显示 Pi 当前选中的等级。如果其他扩展接管了底栏，本插件会保留该底栏，并通过状态栏提供 `∞ Persistent ON`。

![Pi 底栏在模型名旁显示 persistent，本会话每次任务限时 30 分钟](./docs/footer.zh-CN.png)

`persistent` 是模式标记，Pi 原来的思考等级设置会保留。使用本地计时时，`/persistent status` 会显示 `本会话固定 30m`，每次新任务从头计时。OpenAI 托管时钟沿用服务端的截止时间。

接着告诉 Pi 任务目标和验证方式。

> 跑一遍测试。如果有失败的用例，找出原因，修复后重新跑受影响的测试。告诉我哪些通过了，哪些还没通过。

任务执行期间请保持 Pi 运行。长任务可能增加模型费用。用 `/persistent off` 关闭本会话的持续模式，用 `/persistent deadline reset` 清除刚才设置的时限。

## 常用命令

扩展适用于支持系统指令和工具调用的 Pi 聊天模型。命令提示和状态消息跟随终端语言，中文环境显示中文，其他环境默认显示英文。可选的 Sleep 等待工具默认关闭。

新会话跟随**全局默认值**，初始为关闭。单独设置过的会话优先使用自己的选择，直到你恢复跟随。

| 操作 | 命令 | 结果 |
|---|---|---|
| 切换本会话 | `/persistent` | 切换当前状态，并记住本会话的选择。 |
| 设置全局默认值 | `/persistent global on` 或 `/persistent global off` | 影响所有跟随全局的会话。 |
| 固定本会话 | `/persistent on` 或 `/persistent off` | 全局默认值变化时，本会话保持原来的选择。 |
| 恢复跟随 | `/persistent reset` | 清除本会话的单独设置。 |
| 设置本会话时限 | `/persistent deadline 30m` | 本会话每轮任务最多运行 30 分钟。 |
| 查看或重置时限 | `/persistent deadline` 或 `/persistent deadline reset` | 查看本地时限或恢复配置默认值。 |
| 查看状态 | `/persistent status` | 查看当前开关、设置来源、时钟和已确定的截止时间。 |

例如，先用 `/persistent global on` 让新会话默认开启。某个会话只想问个简单问题，就用 `/persistent off` 单独关闭。之后用 `/persistent reset` 恢复跟随。

通过 `/new`、`/fork` 或 `/clone` 创建的会话跟随全局。`/resume`、`/reload`、`/tree` 和上下文压缩会保留本会话的选择，旧版保存的开关也会保留。切换模型时，插件自动选择相应协议。

<details>
<summary>可选的本地固定时限</summary>

用 `/persistent deadline 2h` 单独设置当前会话的时限。`/reload` 和 `/resume` 会保留设置。新建、分叉和克隆的会话使用配置文件中的默认值。时限命令不改变 Persistent 的开关。

时限从本轮任务开始时算起，包括工具执行和等待。中途将时限缩短到已用时间以内，会立即请求 Pi 取消本轮任务。下一轮重新计时。

要设置默认时限，在 `~/.pi/agent/pi-codex-persistent.json` 顶层添加 `deadline`。保留同一对象中已有的代理配置。

```json
{
  "deadline": "30m"
}
```

时长使用正整数加单位 `s`、`m` 或 `h`，例如 `90s`、`30m`、`2h`。修改后执行 `/reload`。开启 Persistent 后，用 `/persistent status` 查看固定时长，任务执行期间还会显示 UTC 截止时间。会话时限优先于文件中的默认值，用 `/persistent deadline reset` 清除会话时限。

删除 `deadline` 字段并重载即可恢复默认的滚动预算。文件里的时长无效时，插件会提醒你。命令中的时长无效时，保留原来的设置。

固定时限即使填 `24h`，也不会自动续期。到期时插件会请求 Pi 取消当前一轮，已经启动的外部任务可能继续运行。OpenAI 托管时钟沿用服务端期限。

</details>

<details>
<summary>可选的 Sleep 等待工具</summary>

Sleep 默认关闭。需要时，在 `~/.pi/agent/pi-codex-persistent.json` 的顶层添加 `"sleep": true`，保留其他配置，然后执行 `/reload`。共用该配置目录的会话加载时都会读取这个选项。删除 `sleep` 或改成 `false` 并重载即可关闭。

Sleep 仅在 Persistent 开启且使用本地时钟时生效。用 `/persistent status` 查看状态，生效时显示 `Sleep ON`，暂停时显示 `Sleep 暂停`。未单独开启时，插件不会向模型发送等待工具定义和调用指令。

Sleep 只读取配置文件。插件会忽略旧版保存在会话里的 Sleep 设置。

</details>

<details>
<summary>全局开关如何影响其他窗口</summary>

共用同一 Pi 配置目录的窗口共用全局默认值。其他窗口在下一轮任务开始时读取新值，空闲时用 `/persistent status` 也能刷新。执行中的任务沿用本轮设置。要停止正在执行的任务，请用 Pi 的取消操作。已单独开启的会话在 `/persistent global off` 后仍会保持开启。

全局开启时，插件创建空文件 `~/.pi/agent/pi-codex-persistent.enabled`，关闭时移除该文件。代理配置保持原样。指定不同的 `--agent-dir` 可使用独立的全局默认值。

</details>

<details>
<summary>从源码安装、预览改动或卸载</summary>

用 `pi list` 查看由 Pi 管理的包。安装方式任选一种，以免重复注册命令。如果之前使用单文件版 `~/.pi/agent/extensions/codex-persistent.ts`，请在安装前把它移到 `extensions/` 目录之外。

要通过 SSH 从 GitHub 安装，在终端执行这条命令。

```sh
pi install git:git@github.com:adlternative/pi-codex-persistent
```

如果已有本地源码，在插件仓库根目录执行这条命令。

```sh
pi install "$PWD"
```

如果项目和插件仓库是同级目录，在项目中执行这两条命令。

```sh
npm install ../pi-codex-persistent
pi -e ./node_modules/pi-codex-persistent
```

在插件仓库运行 `npm run preview`，即可启动只加载本插件的临时会话。预览会话跟随全局默认值，输入 `/persistent` 即可切换。开关和状态查询在本地执行。即使使用 `--offline`，普通提示词仍会发送到你配置的模型服务。

| 安装方式 | 卸载命令 | 执行位置 |
|---|---|---|
| Pi 管理的 npm 包 | `pi remove npm:pi-codex-persistent` | 终端 |
| 项目依赖 | `npm uninstall pi-codex-persistent` | 项目根目录 |
| Git 仓库 | `pi remove git:git@github.com:adlternative/pi-codex-persistent` | 终端 |
| 本地目录 | `pi remove "$PWD"` | 插件仓库根目录 |

</details>

<details>
<summary>可选的自定义代理配置</summary>

大多数人可以跳过这一节。只有代理明确要求 `reasoning.effort` 使用 `persistent` 时，才需要在 `~/.pi/agent/pi-codex-persistent.json` 添加一条配置。把示例中的键换成 `pi --list-models` 对应的 `provider/model-id`，保留模型 ID 中的斜杠。

```json
{
  "my-proxy/codex/gpt-6.3-astra": "persistent"
}
```

执行一次 `/reload` 即可。代理条目只决定模型的请求方式，不改变全局开关、会话开关或时限。凭据继续由 Pi 的认证设置管理。使用 `--agent-dir` 时，请把文件放到指定目录。

对 `openai-responses` 接口，只有代理支持相应推理档位时才填写 `persistent` 或 `disabled`。支持托管时钟时可填 `hosted`。填写 `local` 可以保留原生推理参数。删除对应条目即可恢复自动识别。文件格式错误时，插件会提示并采用自动识别。

</details>

<details>
<summary>计时和推理原理</summary>

默认保留模型原有的推理参数。会话和配置文件都未设置 `deadline` 时，每轮新任务使用 24 小时的本地滚动预算。经过 12 小时后，下一次请求从当时起重新计时。工具返回、中途补充要求和上下文压缩都不会重启任务。退出 Pi 后本地智能体停止运行。

| 工具 | 输入 | 返回结果 |
|---|---|---|
| `persistent_clock` | 无 | `now`、`deadline`、`remainingSeconds` |
| `persistent_sleep`（可选） | `duration_ms` 取 1 至 43,200,000 之间的整数 | `elapsed_ms` 和 `interrupted`。新输入会提前唤醒，取消任务会中止等待。 |

`gpt-6.3-astra` 使用 `openai-codex-responses` 时，插件发送 `disabled` 关闭固定推理档位，移除历史 `configuration_update` 中的固定档位，并在本地计时。[持续工作指令](./lib/persistent.md)根据 [OpenAI Codex 0.177.4](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/models-manager/models.json#L87-L129) 适配，详见[许可证](./third-party/codex/LICENSE)和[来源说明](./third-party/codex/NOTICE)。

同一模型使用 `openai-responses` 且端点为 `https://api.openai.com/v1` 时，插件使用 [OpenAI 托管时钟](https://developers.openai.com/api/docs/guides/persistent-reasoning)。插件将 `reasoning.experimental.persistent.deadline` 设为 `"24h"`，省略固定推理档位，保留 `store: false`，请求 `reasoning.encrypted_content` 并回放 `reasoning_deadline` 等时间项。

请求带有 `conversation`、`truncation` 或 `previous_response_id` 时，插件会提示并保留原请求。服务端返回 `reasoning_deadline_exceeded` 后，插件会提醒用户，不自动续期。

[Responses API](https://developers.openai.com/api/docs/guides/persistent-reasoning#manage-a-deadline-across-requests) 目前只接受 `"24h"`，等待工具返回所花的时间也计入预算。API 支持通过 `configuration_update` 显式续期，插件目前没有续期命令。

</details>

## 测试

运行 `npm test` 会离线安装压缩包，并通过本机模拟服务验证 Pi 的行为。测试无需提供商凭据。如果 Pi 安装在 `npm root -g` 之外，请将 `PI_SDK_DIR` 指向包含 `dist/index.js` 的 `@earendil-works/pi-coding-agent` 目录。

## 许可证

本项目使用 [Apache License 2.0](./LICENSE)。改编自 OpenAI Codex 的内容保留了[上游许可证](./third-party/codex/LICENSE)和[版权及修改说明](./third-party/codex/NOTICE)。
