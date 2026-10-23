# @fndsh/dsh-codex

在 FnDSH 原生侧栏管理多个 ChatGPT/Codex 账号，并将当前账号的模型接入原生模型选择器。支持的 Harness 版本由 `package.json` 的 `engines.dsh` 定义。

登录、授权取消、Token 刷新和模型发现由插件依赖的官方 `@openai/codex` 完成。推理通过公开的 FnDSH `PiAiAdapter` 接口接入，支持流式文本、思考内容、工具、图片、Token 用量与取消。

## 登录与使用

1. 在 FnDSH 插件页安装 `.tgz` 归档，启用后打开侧栏「Codex 账号」。
2. 输入账号名称并添加账号，点击「设备码登录」，在 OpenAI 官方页面完成授权。首次使用可能需要在 ChatGPT 安全设置中开启设备码登录。
3. 授权成功后首个账号自动成为当前账号；其他账号通过「设为当前账号」切换。
4. 在 FnDSH 会话的原生模型选择器中选择 `Codex · 账号名称` 及模型。插件不会修改现有会话的模型或默认提供方。

也可选择「浏览器登录」。官方回调位于运行 FnDSH 主机的 localhost；浏览器在另一台电脑时应使用设备码，或由用户自行建立官方文档说明的 SSH 回调转发。

账号可重命名、刷新状态、同步模型、退出及删除。退出和删除会中止该账号正在进行的请求；删除还会移除该账号的插件专属本地目录。手动切换只影响后续请求，已经准备的请求始终保持原账号。不会因请求失败自动切换到其他账号。

模型标识、名称、可见性和思考强度来自官方 `model/list`，会处理分页并在切换账号后重新使用该账号的目录。官方客户端可能使用缓存目录；出现在列表中不代表当前账号一定获准调用。原生选择器按官方目录提供思考强度，包括当前目录新增的档位；`none` 映射为“关闭思考”。账号的真实可用性仍以官方请求结果为准。

## 模型请求设置

在账号页选择账号，展开模型卡片的“请求设置”。设置按账号和模型单独保存，后端按该账号目录校验；不接受未提供的模型、强度或加速档位。

- **默认思考强度**：默认跟随官方 `defaultReasoningEffort`，也可选择模型提供的 `none/minimal/low/medium/high/xhigh/max/ultra` 等档位；不硬编码模型名称或完整档位枚举。`none` 在 FnDSH 原生参数中表示为 `off`，请求中仍传官方 `none`。会话手动选择的强度优先于这里保存的默认值。
- **速度档位**：默认显式使用标准档 `service_tier=default`，不会自动采用目录中的加速默认档。仅提供当前模型 `serviceTiers` 中的加速选项；Fast 对应请求值 `priority`。加速可能增加额度消耗，实际支持由模型与账号权限决定，目录不代替在线授权。
- **思考摘要**：自动、简洁、详细、不返回摘要。不返回摘要会按官方客户端行为省略请求中的 `reasoning.summary`，不会关闭模型思考；关闭思考时不发送摘要参数。摘要是模型公开返回的总结，不代表内部完整思维过程。

保存后作用于后续请求；已准备的请求保持原账号与设置快照。若目录更新后原有选择不再可用，请同步模型并重新保存，插件会明确报错，不会悄悄降档或切账号。请求通过公开 `PiAiAdapter` 和 SDK `onPayload` 接口传递参数，消息、工具、图片、流式结果、归因和 Token 转换仍由 SDK 负责。

图标取自[官方 Codex 文档页](https://developers.openai.com/codex)发布的 OpenAI/Codex 品牌图形，保留原始图形路径，外围透明；插件列表使用中灰色标识，网页侧栏和账号页跟随宿主深浅主题着色。侧栏显示为 20px，与资源面板图标协调；各处共用随包的 `icon.svg`，运行时无需联网获取图片。

## 登录数据

每个账号使用独立 `CODEX_HOME`，不会读取或覆盖用户已有 `~/.codex` 登录、配置或会话。子进程不继承 OpenAI/Codex 凭据环境变量。密码由用户直接输入官方网页，插件不收集密码。

默认数据目录为 `$DSH_HOME/plugins/codex`，没有 `DSH_HOME` 时为 `~/.dsh/plugins/codex`。`accounts.json` 保存名称、邮箱、套餐、选择状态和目录，`model-settings.json` 单独保存请求偏好；各账号 UUID 子目录由官方客户端持久化 `auth.json`。目录权限为 `0700`，插件元数据和读取的凭据文件为 `0600`。这些文件属于登录凭据，应保留在可信 FnDSH 主机，不纳入 Git。多个 profile 默认共享该主机目录；需要分开时为各 profile 配置不同 `dataDirectory`。

账号 API 通过宿主认证的 `connection.fetch` 提供，拒绝跨 Origin 的写操作。Token 只在后端交给传输适配器，不返回浏览器；登录链接和设备码只在当前登录尝试中显示，不保存至元数据或日志。关闭插件会结束其管理的官方进程和登录尝试，保留已完成登录的账号供下次启用使用。

## 开发

需要 `package.json` 指定的 Node.js 和 pnpm。首次克隆后运行：

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm build
corepack pnpm test
corepack pnpm pack --pack-destination output
```

`vendor/` 内的公共构建配置随插件源码保存，插件可脱离管理总仓独立构建。`prepare` 为 Git 安装提供构建入口。官方 Codex 二进制由其平台包提供，无需全局安装 Codex。

## 安装与配置

在 FnDSH 插件页安装 `output/` 中的 `.tgz`。使用可访问的 Git 仓库时，也可安装锁定提交的 Git spec。已构建压缩包不需要在 NAS 上运行 TypeScript 编译。

在当前 profile 的 `cordis.patch.yml` 中覆盖配置：

```yaml
- id: fndsh-codex
  name: '@fndsh/dsh-codex'
  config:
    provider: codex
    # 可选：绝对路径，默认位于当前 DSH_HOME 内
    # dataDirectory: /path/to/private/codex-accounts
    rpcTimeoutSeconds: 45
    loginTimeoutSeconds: 900
    maxAccounts: 20
    modelCacheSeconds: 300
    streamIdleTimeoutSeconds: 180
    fallbackContextWindow: 262144
    fallbackMaxOutputTokens: 32768
```

配置在重新启用插件或重启 profile 后生效。`provider` 是本插件占用的原生路由，应与其他插件保持唯一。RPC 超时范围 1–300 秒，登录超时 60–3600 秒，账号上限 1–100，目录缓存 0–86400 秒，流式空闲超时 5–3600 秒。未被 SDK 描述的模型使用可编辑的上下文与输出容量，容量值不构成账号权限保证。

图片预算同样可覆盖：`maxRequestImageBytes` 默认 20971520（整次请求）、`requestImagePixelBudget` 默认 4194304（单图总像素）、`requestImageMaxBytes` 默认 1048576（单图编码目标），单位除像素外均为字节。

## 官方参考

- [Codex 登录](https://learn.chatgpt.com/docs/auth)
- [App Server 认证与模型接口](https://learn.chatgpt.com/docs/app-server)
- [思考与速度配置](https://learn.chatgpt.com/docs/config-file/config-reference)
- [速度与额度消耗](https://learn.chatgpt.com/docs/agent-configuration/speed)
- [Codex 开源仓库](https://github.com/openai/codex)

## 隔离宿主验证

```bash
corepack pnpm verify:host --fndsh /path/to/FnDSH \
  --playwright /path/to/playwright/package.json --chromium /path/to/chrome \
  --pnpm /absolute/path/to/pnpm.mjs --archive /absolute/path/to/fndsh-dsh-codex-VERSION.tgz
```

验证创建临时 profile，检查真实安装、认证 API、账号操作、原生参数接口、设置保存与重新读取、主题、手机布局及插件列表图标，不修改运行中的 FnDSH。请求设置界面使用明确标记的合成账号和目录，保存经过真实 Host API；原生模型能力使用隔离适配器验证。请求载荷测试拦截网络并逐档断言，不使用现有登录或进行付费推理。截图保存在 `output/verification/`。
