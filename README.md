# 账号与余额

在 DSH 原生侧栏按 Codex、DeepSeek、OpenCode 分类管理账号与余额，并可选接入实验性的 Free Pi 赞助代理。Codex 保持官方登录并将当前账号的模型接入原生选择器；DeepSeek 使用 API Key 查询官方账号余额；OpenCode Go 使用官方设备码登录订阅账号，显示官方额度并把 Go 模型接入原生选择器。包标识为 `@fndsh/dsh-accounts`；数据目录默认在 `$DSH_HOME/plugins/accounts`，与原生模型路由一样可单独配置。

登录、授权取消、Token 刷新和模型发现由插件依赖的官方 `@openai/codex` 完成。推理通过公开的 DSH `PiAiAdapter` 接口接入，支持流式文本、思考内容、工具、图片、Token 用量与取消。

## 登录与使用

1. 在 DSH 插件页安装 `.tgz` 归档，启用后打开侧栏「账号与余额」，选择 Codex。
2. 输入账号名称并添加账号，点击「设备码登录」，在 OpenAI 官方页面完成授权。首次使用可能需要在 ChatGPT 安全设置中开启设备码登录。
3. 授权成功后首个账号自动成为当前账号；其他账号通过「设为当前账号」切换。
4. 在 DSH 会话的原生模型选择器中选择 `Codex · 账号名称` 及模型。插件不会修改现有会话的模型或默认提供方。

也可选择「浏览器登录」。官方回调位于运行 DSH 主机的 localhost；浏览器在另一台电脑时应使用设备码，或由用户自行建立官方文档说明的 SSH 回调转发。

账号可重命名、刷新状态、同步模型、退出及删除。退出和删除会中止该账号正在进行的请求；删除还会移除该账号的插件专属本地目录。手动切换只影响后续请求，已经准备的请求始终保持原账号。不会因请求失败自动切换到其他账号。

模型标识、名称、可见性和思考强度来自官方 `model/list`，会处理分页并在切换账号后重新使用该账号的目录。官方客户端可能使用缓存目录；出现在列表中不代表当前账号一定获准调用。原生选择器按官方目录提供思考强度，包括当前目录新增的档位；`none` 映射为“关闭思考”。账号的真实可用性仍以官方请求结果为准。

## Codex 用量与重置卡

账号卡显示官方额度窗口的剩余百分比、重置时间、积分余额和活动统计。窗口时长以官方返回为准；无数据时显示未提供，不根据本机 Token 推算订阅剩余额度。手动刷新会要求官方客户端刷新登录令牌，并分别查询套餐、额度和模型目录；单项查询失败不清空其他成功信息，上次额度结果会标记为查询失败。

“使用重置卡”显示确认框，由当前账号的官方客户端消费可用卡；同一次失败重试沿用幂等标识。官方没有返回卡或卡不可用时不执行重置。额度与活动通过 `account/rateLimits/read`、`account/usage/read` 读取，不触发模型推理。

账号基本信息和模型目录直接读取本机保存的数据。额度和活动快照保存在数据目录的 `official-status.json`，仅包含前端可见结果与查询时间，不保存令牌；重启后先显示上次成功数据，后台按查询周期更新。额度与活动分别更新，较慢的一项不会阻止另一项显示；查询失败保留上次结果，退出或删除账号会清理该账号的额度缓存。重置卡操作始终先在线核实，不以缓存作为可用凭据。

切换页面时复用插件生命周期内的内存快照，首次读取完成前显示“读取中”。轮询等待上一请求结束后再计时，页面隐藏时暂停，恢复可见时读取；后台额度查询不占用认证与模型请求队列。官方查询周期保持可配置，普通页面轮询只读取 DSH 快照。

## DeepSeek 余额与收支

选择 DeepSeek，自动读取 DSH 模型配置中已启用的官方 DeepSeek API，无需在插件里再次添加 Key。名称、凭据和端点跟随 DSH 配置，支持官方 DeepSeek 提供方和指向 `https://api.deepseek.com` 的自定义 API 提供方；第三方转发端点不会用于查询官方余额。新增、改名、更换 Key 或删除配置会在下次页面读取或后台轮询时更新。

每个 Key 显示其所属账号的充值余额、赠金与总余额；相同 Key 的多个提供方合并显示。同一账号的不同 Key 共享钱包，不能把这些卡的金额相加作为总资产。默认每小时自动查询，也可手动刷新；查询失败保留上次成功金额及其时间。更换 Key 单独建立余额基线，重新接入同一个 Key 沿用已有记录。

今日收支由成功余额快照推算：充值钱包净增加时，向上取 `deepseekTopUpUnit`（默认 10）的倍数作为充值金额，再用充值与余额净变化推算区间花费；赠金变化单列。例如充值钱包净增加 99.70，推算充值 100、期间花费 0.30。两次查询间的收支无法完全还原，充值后净余额仍下降、赠金到期等情况可能产生偏差；这些值标为推算，不等同官方账单。

区间按查询结束日期归集，跨日区间有明确标识。首次查询建立基线，不补造接入前的今日花费；当日没有可计算区间时显示开始记录。币种分别计算，不换汇。余额查询仅访问官方 `/user/balance`，不会调用收费模型。

## OpenCode Go

选择「OpenCode」，添加账号后使用「设备码登录」：插件向 OpenCode Console 请求官方设备码，你在 `opencode.ai/console/device` 授权，插件轮询完成登录并绑定当前 workspace。登录授权保存在 DSH 凭据服务，账号卡片只显示名称、邮箱、workspace 与登录状态。个人账号若不属于任何 workspace，`/api/orgs` 为空时仍保留登录（workspace 与 workspace 名称为空），只是不查询 Go 额度与 Console 预算。

可用模型来自登录账号的 OpenCode Console 配置（`GET {console}/api/v2/config`，带账号凭据，有 workspace 时再带 `x-org-id`），并与官方目录 `GET https://opencode.ai/inference/go/v1/models` 交叉得到协议、上下文、思考档位与价格；Console 返回 404 表示没有 Console 配置，此时继续使用完整官方目录而不是判为无模型。未登录或账号没有 Go 权限时不显示模型。Console 的 `provider.use` 策略与模型 `disabled` 标记会被遵循；Console 要求重新 SSO 时，面板显示官方入口 `{console}/auth/sso/<connectionId>/start?redirectTo=...`，不把账号登出。

推理按模型自身协议访问官方网关 `https://opencode.ai/inference/go`：请求携带官方要求的 `x-opencode-session` 与 `x-opencode-session-id`（取自 DSH 会话标识；没有会话标识时使用插件内稳定的会话级 ID，不复用账号 ID）、`x-opencode-client`，User-Agent 由 Harness 归属头提供。目录声明的协议兼容（如 DeepSeek 的 `reasoning_content`、`max_tokens` 字段）、思考开关与 token 预算会映射到 pi-ai 对应能力；预算模型按目录的 `budget` 上限折算为 pi 的 high 档预算。价格展示包含目录的上下文档位价与峰谷/促销倍率（例如“×2（周一至周五 01:00–04:00 UTC）”），不只看基础输入/输出价。

Console 配置里 `providers.*.models.*` 的 `settings`/`headers`/`body` 以及 `variants` 会作为请求默认值自动应用（不新增界面）：与当前思考档位同名的 variant 优先叠加，Console 值只填充 DSH 请求未显式给出的字段，用户/原生选择显式设置的强度、温度、请求头与请求体字段始终优先。登录后模型以 `OpenCode Go · <账号名称>` 出现在 DSH 原生模型选择器；`opencodeProvider` 默认 `opencode-go-account`，与本插件的 Codex 路由以及 profile 中已有的 `llm-pi-ai` provider 相互独立。

额度面板显示 OpenCode Go 的 5 小时/每周/每月三个官方窗口（已用百分比、剩余、限流状态与重置时间），以及 Console 的月度预算：已花/上限、重置时间、覆盖范围（全部服务或指定模型）、计量方式（模型合集或单模型）、成员/共享范围、是否手动挑选模型、起步输入价与按模型花费，并列出覆盖的厂商。登录 workspace 后，面板提供 Console 用量页链接（`{console}/{workspace}/activity/overview`）；没有 workspace 时不显示。一次额度刷新中的 Go 额度与 Console 预算共用 15 秒总时限（与官方客户端一致）。查询失败保留上次成功结果；官方把未订阅 Go 或没有预算的 workspace 视为无对应数据：Go 返回 403 时状态为可用但无额度（照常显示预算），不属于查询失败；没有 workspace 的账号跳过两类查询并显示不可用。手动刷新失败会直接提示错误，不再静默留在后台；退出登录或删除账号会清理该账号的额度缓存与在途查询，迟到的官方响应不会写回已退出的账号。

免费档模型仅允许 OpenCode 官方客户端调用，第三方 harness 会收到 403；即使账号配置列出也默认过滤，可用 `opencodeIncludeFreeModels` 打开（默认保持关闭）。协议、上下文、思考档位与价格均以官方目录为准；可用范围以账号 Console 配置为准，不硬编码模型或额度。

Console 文档里的 `mcp.servers`、`websearch` 和 `library`（instructions/skills）属于 OpenCode 应用自身功能：DSH 通过自己的 MCP、搜索与技能机制提供同类能力，本插件不接管这些配置，也不会把它们下发到 Harness 会话。

## Codex 模型请求设置

请求设置只适用于 Codex 分类；OpenCode Go 目前不能按账号或模型保存请求参数，面板不提供该入口。在账号页选择 Codex 账号，展开模型卡片的“请求设置”。设置按账号和模型单独保存，后端按该账号目录校验；不接受未提供的模型、强度或加速档位。

- **默认思考强度**：默认跟随官方 `defaultReasoningEffort`，也可选择模型提供的 `none/minimal/low/medium/high/xhigh/max/ultra` 等档位；不硬编码模型名称或完整档位枚举。`none` 在 DSH 原生参数中表示为 `off`，请求中仍传官方 `none`。会话手动选择的强度优先于这里保存的默认值。
- **速度档位**：默认显式使用标准档 `service_tier=default`，不会自动采用目录中的加速默认档。仅提供当前模型 `serviceTiers` 中的加速选项；Fast 对应请求值 `priority`。加速可能增加额度消耗，实际支持由模型与账号权限决定，目录不代替在线授权。
- **思考摘要**：自动、简洁、详细、不返回摘要。不返回摘要会按官方客户端行为省略请求中的 `reasoning.summary`，不会关闭模型思考；关闭思考时不发送摘要参数。摘要是模型公开返回的总结，不代表内部完整思维过程。

保存后作用于后续请求；已准备的请求保持原账号与设置快照。若目录更新后原有选择不再可用，请同步模型并重新保存，插件会明确报错，不会悄悄降档或切账号。请求通过公开 `PiAiAdapter` 和 SDK `onPayload` 接口传递参数，消息、工具、图片、流式结果、归因和 Token 转换仍由 SDK 负责。

“账号与余额”的侧栏和插件列表使用用户提供的蓝色钱包头像，原始透明 PNG 位于 `assets/accounts-original.png`；发布资源 `icon.png` 为 256×256 透明 PNG，以满足宿主图标不超过 256 KiB 的限制，保持图形与配色，不随主题反色。Codex 分类内的提供方标识使用随包的 OpenAI SVG（`icon.svg`），跟随 DSH 深浅主题。所有图形均随包交付，运行时无需联网获取图片。

## 登录数据

每个账号使用独立 `CODEX_HOME`，不会读取或覆盖用户已有 `~/.codex` 登录、配置或会话。子进程不继承 OpenAI/Codex 凭据环境变量。密码由用户直接输入官方网页，插件不收集密码。

默认数据目录为 `$DSH_HOME/plugins/accounts`，没有 `DSH_HOME` 时为 `~/.dsh/plugins/accounts`。`accounts.json` 保存名称、邮箱、套餐、选择状态和目录，`model-settings.json` 单独保存请求偏好；各账号 UUID 子目录由官方客户端持久化 `auth.json`。DeepSeek 元数据与余额快照位于 `deepseek/balances.json`，只保存 Key 指纹和掩码；真实 Key 由 DSH 凭据服务管理，插件不复制保存，也不返回前端或错误日志。目录权限为 `0700`，插件元数据和读取的凭据文件为 `0600`。这些文件应保留在可信 DSH 主机，不纳入 Git。多个 profile 默认共享该主机目录；需要分开时为各 profile 配置不同 `dataDirectory`。

账号 API 通过宿主认证的 `connection.fetch` 提供，拒绝跨 Origin 的写操作。Token 只在后端交给传输适配器，不返回浏览器；登录链接和设备码只在当前登录尝试中显示，不保存至元数据或日志。关闭插件会结束其管理的官方进程和登录尝试，保留已完成登录的账号供下次启用使用。

OpenCode 账号元数据在数据目录的 `opencode/accounts.json`，官方额度缓存为 `opencode/usage.json`；登录授权保存在 DSH 凭据服务的 `dsh-accounts/opencode-*` 记录中，两者都不含令牌。

启动时若元数据文件无法解析，插件会把该文件改名为 `<原名>.corrupt-<时间戳>` 并以空状态继续，只降级受影响的服务，不阻断其他分类的账号面板；损坏备份保留在数据目录中，便于人工检查。

## 开发

需要 `package.json` 指定的 Node.js 和 pnpm。首次克隆后运行：

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm build
corepack pnpm test
corepack pnpm pack --pack-destination output
```

`vendor/` 内的公共构建配置随插件源码保存，插件可脱离管理总仓独立构建。`prepare` 为 Git 安装提供构建入口；`test` 前有 `pretest`，每次测试都会先重新构建，避免测试跑旧的 `lib/` 产物。构建会先清空 `lib/`，并且只发布 `lib/client.js` 客户端入口。宿主共享的 DSH 包放在 `peerDependencies` 并以 `*` 表达存在性；`@earendil-works/pi-ai` 的 peer 范围为 `^1.3.0`，由 `pnpm-workspace.yaml` 的 `overrides` 固定为单一实例，避免与 `dsh-llm-pi-ai` 的类型实例冲突。官方 Codex 二进制由其平台包提供，无需全局安装 Codex。

## 安装与配置

在 DSH 插件页安装 `output/` 中的 `.tgz`。使用可访问的 Git 仓库时，也可安装锁定提交的 Git spec。已构建压缩包不需要在 NAS 上运行 TypeScript 编译。

在当前 profile 的 `cordis.patch.yml` 中覆盖配置：

```yaml
- id: fndsh-accounts
  name: '@fndsh/dsh-accounts'
  config:
    provider: codex
    # 可选：绝对路径，默认位于当前 DSH_HOME 内
    # dataDirectory: /path/to/private/dsh-accounts
    rpcTimeoutSeconds: 45
    loginTimeoutSeconds: 900
    maxAccounts: 20
    modelCacheSeconds: 300
    accountRefreshSeconds: 300
    deepseekRefreshSeconds: 3600
    deepseekTimeoutSeconds: 20
    balanceHistoryDays: 90
    deepseekTopUpUnit: 10
    streamIdleTimeoutSeconds: 180
    fallbackContextWindow: 262144
    fallbackMaxOutputTokens: 32768
    opencodeProvider: opencode-go-account
    opencodeServer: https://opencode.ai/console
    opencodeClientId: opencode-cli
    opencodeRefreshSeconds: 300
    opencodeModelCacheSeconds: 60
    opencodeIncludeFreeModels: false
    # 关闭实验性的 Free Pi 提供方与登录入口（默认 true）
    freePiEnabled: true
    # 在 Free Pi 面板展示广告并上报真实曝光（默认 true）
    freePiAds: true
```

配置在重新启用插件或重启 profile 后生效。`provider` 是本插件占用的原生路由，应与其他插件保持唯一。RPC 超时范围 1–300 秒，仅用于 Codex 官方 JSON-RPC；登录超时 60–3600 秒，仅用于 Codex 登录会话，OpenCode 以官方设备码自带的有效期为准；OpenCode 的 HTTP 请求使用固定 20 秒超时。账号上限 1–100，目录缓存 0–86400 秒，流式空闲超时 5–3600 秒。`opencodeProvider` 是本插件为 OpenCode Go 注册的第二个原生路由，`opencodeServer` 与 `opencodeClientId` 定义 Console 地址和设备码客户端标识；`opencodeRefreshSeconds`、`opencodeModelCacheSeconds`（默认 60 秒，与官方每分钟刷新一致）与 `opencodeIncludeFreeModels` 控制额度刷新、模型目录缓存和免费模型。未被 SDK 描述的模型使用可编辑的上下文与输出容量，容量值不构成账号权限保证。未知配置键会被拒绝，避免拼写错误静默回退默认值。

Codex 额度自动刷新周期 `accountRefreshSeconds` 默认 300 秒，DeepSeek 查询周期 `deepseekRefreshSeconds` 默认 3600 秒，超时 `deepseekTimeoutSeconds` 默认 20 秒。成功余额快照保留 `balanceHistoryDays`（默认 90 天）；今日收支日期和所有额度/重置/更新时间统一使用东八区（`Asia/Shanghai`），`balanceTimezone` 不再作为独立配置；`deepseekTopUpUnit` 为识别充值的整数单位。配置修改在重新启用插件后生效。

图片预算同样可覆盖：`maxRequestImageBytes` 默认 20971520（整次请求）、`requestImagePixelBudget` 默认 4194304（单图总像素）、`requestImageMaxBytes` 默认 1048576（单图编码目标），单位除像素外均为字节。
`maxRequestImages` 控制每次请求最多保留的图片数量（默认 50）；`imageOffloadCountQuantum` 控制数量溢出时的卸载步长（默认 10，不能大于上限）。

## 官方参考

- [Codex 登录](https://learn.chatgpt.com/docs/auth)
- [App Server 认证与模型接口](https://learn.chatgpt.com/docs/app-server)
- [思考与速度配置](https://learn.chatgpt.com/docs/config-file/config-reference)
- [速度与额度消耗](https://learn.chatgpt.com/docs/agent-configuration/speed)
- [Codex 开源仓库](https://github.com/openai/codex)

## 隔离宿主验证

```bash
corepack pnpm verify:host --fndsh /path/to/DSH \
  --playwright /path/to/playwright/package.json --chromium /path/to/chrome \
  --pnpm /absolute/path/to/pnpm.mjs --archive /absolute/path/to/fndsh-dsh-accounts-VERSION.tgz
```

验证创建临时 profile，检查真实安装、认证 API、账号操作、原生参数接口、设置保存与重新读取、主题、手机布局及插件列表图标，不修改运行中的 DSH；OpenCode 部分用合成账号与路由拦截检查登录卡片、额度窗口和预算渲染，不发起真实 OpenCode 登录或付费推理。请求设置界面使用明确标记的合成账号和目录，保存经过真实 Host API；原生模型能力使用隔离适配器验证。请求载荷测试拦截网络并逐档断言，不使用现有登录或进行付费推理。截图保存在 `output/verification/`。

局域网 HTTP 页面不属于安全上下文，`crypto.randomUUID` 不可用；重置卡请求标识改用 `crypto.getRandomValues` 生成 UUID v4 回退。

## Free Pi（实验性）

接入 free-pi 的赞助代理：GitHub 设备登录，模型走 `https://api.freepi.ai/v1`，当前目录包含 DeepSeek V4.1 Flash 等。免费额度由广告和会话训练数据支付，不是官方模型 API；登录 token 仅保存在插件私有目录（`freepi/credentials.json`，目录 0700、文件 0600）。入口是账号页的 Free Pi Tab；provider id 为 `free-pi`；`freePiEnabled` 默认 `true`，设为 `false` 时不注册提供方、不注册登录入口，面板显示已关闭。

登录沿用 free-pi 的 GitHub 设备码流程：先取设备码，再向 `/auth/consent` 提交同意版本 `4`，然后按服务端 `interval` 轮询 `/auth/token`；`retry_after`（slow_down）优先于面板轮询周期。授权 403 表示服务端未记录同意（`consent_required`），401 会清除本地 token。插件启动不等待 api.freepi.ai：模型目录与额度在后台加载，到达后再通知原生选择器刷新。

**广告与上下文。** `freePiAds`（默认 `true`）开启后，插件在 Free Pi 面板顶部展示一张来自 `GET /ads/next?slot=banner` 的广告卡（标题/正文/CTA，点击打开 `click_url`）。卡片只有在真正可见——IntersectionObserver 判定至少 50% 在视口内并持续 1 秒——之后才通过 `POST /ads/impression` 上报曝光；如果广告带 Gravity 的 `imp_url`，宿主会先向 `trygravity.ai/com` 的 https 地址触发曝光像素并带 `imp_fired` 上报，其他域名的 `imp_url` 一律不请求。同一 `click_token` 只上报一次，重新取广告的最短间隔为 10 分钟（与官方 CLI 的 banner 刷新一致）。面板隐藏时不会取广告；卡片不在视口内时不报曝光，等它真正可见后再报。没有投放时显示「赞助位：当前没有投放」，读取失败显示「赞助位：读取失败」，两者都不影响账号与推理。

广告内容只存在于面板的界面状态里：不写入消息、请求体或模型上下文，`x-session-id` 取自当前 DSH 会话。插件不做离屏/隐藏渲染，也不伪造曝光——广告收入按真实展示计费。free-pi 的终端广告属于官方 CLI 的界面；通过 OpenAI 兼容 API 接入时没有终端广告位，若上游未来在 API 响应正文中插入标注的赞助内容，它会作为模型输出出现，插件不会静默删除模型输出。会话内容仍会作为 trace 用于训练，这一点由登录同意覆盖。
