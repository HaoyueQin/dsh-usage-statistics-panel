# DSH Usage Statistics Panel

[English](README_EN.md) | 中文

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/banner-zh-dark.svg">
    <img src="docs/banner-zh.svg" alt="DSH Usage Statistics Panel" width="720">
  </picture>
</p>

![npm version](https://img.shields.io/npm/v/dsh-usage-statistics-panel)
![npm downloads](https://img.shields.io/npm/dm/dsh-usage-statistics-panel)
![License](https://img.shields.io/github/license/HaoyueQin/dsh-usage-statistics-panel)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue)
![dsh-plugin](https://img.shields.io/badge/dsh-plugin-4D6BFE)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)
[![Commit activity](https://img.shields.io/github/commit-activity/t/HaoyueQin/dsh-usage-statistics-panel)](https://github.com/HaoyueQin/dsh-usage-statistics-panel/graphs/commit-activity)
[![Last commit](https://img.shields.io/github/last-commit/HaoyueQin/dsh-usage-statistics-panel)](https://github.com/HaoyueQin/dsh-usage-statistics-panel/commits)

DSH web 插件的用量统计面板：按天 / 按小时的 Token 趋势、GitHub 风格活跃热力图、缓存命中率曲线、按模型与按供应商两种用量拆分（环形占比图 + 明细列表），作为**插件**页中本插件的独立页面，并在左侧栏提供独立入口。

所有图表均为手绘 SVG，不依赖图表库；配色是固定的 rank 色板（`--dsw-chart-1..10` 给模型前 10 名、`--dsw-provider-1..5` 给供应商前 5 名，其余归入灰色 "Other" 桶），暗色主题下整体提亮，随 DSH 主题自适应。

<p align="center">
  <img src="docs/demo-zh.svg" alt="demo：左侧栏「使用统计」行点亮后，面板依次展开工具栏、卡片、热力图、趋势图与模型环形占比图" width="720">
</p>

## 预览

<p align="center">
  <img src="docs/images/panel-overview.png" alt="面板概览：工具栏、汇总卡片、活跃热力图与按天 Token 趋势" width="720">
</p>

<p align="center">
  <img src="docs/images/model-usage.png" alt="模型用量与各供应商用量：环形占比图与明细列表" width="720">
</p>

<p align="center">
  <img src="docs/images/provider-usage.png" alt="各供应商用量：环形占比图与明细列表，前 5 名分色、其余归入可展开的 Other 桶" width="720">
</p>

## 功能

- **时间范围**：今日、当月、最近 3 / 7 / 14 / 30 / 90 天，或自定义起止日期；今日与最近 3 天按小时汇总，其余按天（**当月**是本月的 1 号到今天的日历月，不是滚动的 30 天）
- **汇总卡片**：Token 用量（K/M/B 紧凑主值，下方带 `tokens` 单位的精确值）、会话数量（完成的 turn）、请求数量、活跃天数、平均缓存命中率（附缓存命中绝对量）、最常用模型
- **52 周活跃热力图**：每日 token 用量的 GitHub 风格色阶，悬停查看当天明细；数据窗口固定为一年，列数随可用宽度自适应（窄窗口显示较少周数），图表始终左右撑满
- **Token 趋势**：堆叠柱状图叠加平滑的缓存命中率曲线（Catmull-Rom 样条），今日 / 最近 3 天按小时分桶、其余按天，悬停查看各模型拆分；宽度随容器自适应，始终左右撑满
- **模型用量**：环形占比图 + 明细列表，前 10 名模型分色，其余折叠为可展开的 "Other" 明细；圆环直径随可用宽度在 200–280px 间自适应，并与右侧清单垂直居中
- **模型分组**：工具栏提供「按来源 / 按模型」切换；「按模型」把完整模型名相同的行合并（去掉 provider 前缀与路由命名空间，只忽略尾部 `-free`；保留 `v4.1` 与 `-1214`/`-1017` 等日期版本号），合并行显示来源数量；按模型时原始来源可在圆环悬停 / 聚焦或下方「各模型用量」（环形图 + 列表）逐模型展开查看供应商与各自 token，按来源时下方仍为「各供应商用量」，选择记在 localStorage
- **供应商用量**：同一结构上移一层——前 5 名供应商分色（独立色板），其余归入灰色 "Other"；悬停任一侧联动另一侧，圆环悬停显示该供应商的全部模型用量；每行可展开该供应商的模型明细，"Other" 展开被折叠的供应商、其下再展开各自的模型（展开不影响圆环尺寸）
- **底部信息栏增强**：面板底部可开启"精确缓存命中率"（会话底部信息栏的缓存命中率以两位小数显示，如 85.25%）、"会话 Token 明细"（底部信息栏显示总 Token、输入、输入（命中缓存）、输入（未命中缓存）与输出 Token，替代默认的"输入/输出"两项）与"流式吞吐速度"（输出过程中速度读数随每个增量实时刷新为估算值，某一步结束后回到会话累计的精确值；估算以 DeepSeek 公布的字符密度为先验，再用本会话已结算步骤的实测字符/Token 比率校准，读数取最近 2 秒内实际观测到的 Token 增量并做平滑（单帧抖动不会传导到显示），UI 迟发的积压不会被计入，一步中途静默时保持最后一次读数而不是回落到会话平均值）；开关位于"使用统计"面板底部，三个开关同款样式，切换即时生效
- **历史回扫**：首次启用时枚举并回放既有会话日志；对挂载后才首次观测到的活跃会话，其挂载前的历史会在下一次启动时按事件序号边界回放补全，从安装日起尽量还原历史用量
- **本地持久化**：数据写入 `$DSH_HOME/storages/usage_history.json`（storage-domain），纯本地、无外部依赖

## 安装

```sh
dsh plugin --profile <name> add dsh-usage-statistics-panel@latest
```

装完**硬刷新浏览器**（Cmd/Ctrl+Shift+R）：client 半的改动 DSH 会热加载，无需重启；仅 host 半（采集/存储/路由）更新时需要重启 DSH。

插件挂载后有两个入口：左侧栏 **新会话** 下方的 **使用统计** 行（一眼可达），或在 **插件** 页里进入 **已安装** → `usage-statistics-panel` 的详情页（卡片与详情页的标题、描述、图标取自本包的 `locale/*.json` 与 `icon.svg`，随界面语言在简体 / 繁体 / 英文之间切换；完整包名仍在该详情页以代码行列出）。两处渲染的是同一个面板；**独立面板左上角有返回按钮**，点击即回到进入它之前的界面（会话、插件页或其它面板）。

**兼容性**：本插件支持 DeepSeek Harness `>= 0.1.7-rc.1`；开发依赖对齐宿主 `0.1.7-rc.2`（CI 的下界任务），另有一条**上界任务**把同一批 `@deepseek-ai/*` 依赖改指最新发布线、把 React / React DOM 与类型提到该宿主使用的 React 19，再跑一遍类型检查与全量测试（当前 `0.4.0-rc.2`）。已实测的宿主：**正式版 `0.2.0-rc.2`**、**预发布 `0.2.1-alpha.2`**、**`0.2.1-rc.2`**、**`0.2.2-rc.5`**（桌面端实测：面板出数、宿主半身的实时采集持续写库）、**`0.3.0-rc.5`**，以及 **`0.4.0-rc.2`**（真实宿主实测：`dsh plugin add` 安装、`dsh web` 启动加载、`/usage/api` 路由与面板渲染；`0.4.1-alpha.1` 用该线发布包通过类型检查与全量测试）。V3 / V4 会话日志兼容由单测覆盖（V4 自 `0.2.0-rc.2` 起就是发布格式，`assistant/message.data.usage` 等采集点字段两版一致），历史回扫双路径（`0.1.2-rc.1` 的 `list`+`inspect` 与 `0.1.3-alpha.*` 起的 `list`+`open`+分页 `read`+`close`）保留。

`/usage/api` 的信任围栏也按宿主代际取源：`0.2.1-alpha.2` 起官方把显式授权移到 `webStartup`、删除 `webRuntime`，并新增「接受监听端自身 bind 地址」；此前 `webRuntime.trustedHosts`（含绑定时采样的局域网地址）才是官方围栏接入的那一份。插件按 `webRuntime` → `webStartup` 的顺序读，并始终把 `webServer.host` 当作可接受的 bind 字面量（未指定地址拼写除外），两代都与官方同语义放行/拒绝。

**`0.2.2` 线起的定位兼容**：官方在 `0.2.2-rc.2` 把 `useAnchoredPosition` 从 `@deepseek-ai/dsh-client-ui-primitives` 的导出面移除了（函数还留在应用内部，但不再对外），且没有替代 hook（`useAnchoredMaxHeight` 只钳高度、不定位）；`0.4.0-rc.2` 仍未恢复（官方 ui-chat 已改用 CSS 锚点定位）。插件改为**按属性读取**该函数（不是按名导入——按名导入在最新线上连类型检查都过不去），并在模块加载时解析一次实现：导出还在就继续用官方的（`0.2.2-rc.1` 及以前），不在就退回本地移植版（取 0.1.7 线官方实现：按锚点视口矩形定位、面板有真实尺寸后做视口钳制、滚动 / 缩放 / 面板尺寸变化时重排）。因此一份构建同时服务新旧两代，`conversation.composer.dock` 槽位不再因缺少该导出而崩。`0.3.0` 把 ui-slots / ui-primitives 的浏览器导出改到 `./client`，但浏览器模块表仍把包根说明符与 `./client` 归一为同一份导出，所以插件继续用包根导入；单测在 0.3 的安装布局下（包根是空的宿主入口）把包根映射到包内源码，与 DSH 官方测试的做法一致。

同一批依赖还有两处需要跨代处理的细节：**① zod 双副本**——插件声明 `^4.4.3`，而 `0.2.2` 起的 `@deepseek-ai/dsh-storage-domain` 把 zod 钉在自己的精确补丁号（`4.6.6`）上，安装后树里是两份 zod；两份 zod 的泛型互不assignable，但 schema 的运行时校验完全一致，所以 `src/store.ts` 只在把 schema 交给 storage-domain 的三个边界处做一次转型（`DomainRecordSchema` / `DomainGlobalSchema` 别名），不钉死自己的 zod 版本、也不改锁文件。**② 清理路径**——启动扫描（fire-and-forget）现在走 `runBootScan` 接住 rejection；宿主持久化在扫描中止后于 `signal.throwIfAborted()` 处以 `DOMException [AbortError]` 拒绝，该 AbortError 被识别为预期取消，其余失败折叠到面板已读的 `status.error`（下次启动重试）。`abort()` 本身不抛异常，所以不能只靠 try/catch 包裹 cleanup。

> **已知差异**：官方那两个统计条目会跟随「性能与用量显示」偏好（紧凑档只留速度 / 只留缓存命中），本插件的遮蔽条目不跟随，始终渲染详细读数。该偏好的数据源在 ui-chat 私有的 config form 里，跨插件直读属于易碎耦合，故这里选择不实现——两代宿主上行为一致，并非 `0.2.1-alpha.2` 引入的差异。

底部信息栏那一行按宿主容器自适应：`0.1.6-alpha.2` 起宿主把它放进与上下文占用环并排的 flex 行里（居中、间距、顶距与侧边距都由该容器负责），`0.1.6-alpha.1` 及以前它仍自持内容宽度、左右侧边距与 4px 顶距——同一份构建在两种宿主上都对齐。

> peer 依赖中的 `@deepseek-ai/*` 只表达能力下界（`>=0.1.7-rc.1` 是插件用到的最早接口面），并全部标记为 optional。npm / pnpm 按 semver 默认规则（不含预发布）校验 peer 时，该范围不匹配预发布线（如 `0.4.0-rc.2`），安装时可能报 optional peer 警告；DSH 宿主的兼容性预检（`evaluatePluginCompatibility`）以 `includePrerelease: true` 求值，`0.4.0-rc.2` / `0.4.1-alpha.1` 均判为满足（0.4 读的是 `package.json` 的 peer 声明，`dsh.plugin.json` 的 `engines.dsh` 不参与该校验）。实际支持的宿主版本以本段说明为准，不依赖 npm 的 peer 校验。

> **旧宿主用户**：`0.1.6-alpha.2` 及更早的 DeepSeek Harness 请安装本插件 `0.3.0` 及之前的版本。宿主在 `0.1.7` 线把 `@deepseek-ai/dsh-client-ui-primitives` 的图标导出整体改为字重命名（`*Outline16` → `*OutlineRegular` / `*Medium`），两代导出名**无交集**：旧名在 `0.1.7+` 上解析为 `undefined`，会让底部信息栏渲染失败——一份构建无法同时服务两代。

## 数据来源

面板的数据采集是**观测式**的，共三处来源：会话事件流（`session/event`）中的 `assistant/message` 与 `assistant/chunk`（agent loop 的每次调用）、同一事件流中的 `compaction/summary`（会话压缩的摘要调用——它的用量只记在该事件里，因为摘要并不产生 `assistant/message`），以及 `llm/stream` 瀑布事件（AI 生成的会话标题——标题调用在会话日志里只留下请求、不留用量）。三处都提取 provider 上报的 token 用量（输入 / 输出 / 缓存读 / 缓存写）。去重与归因各不相同：agent loop 的调用在**单个会话内**按 `(turn, step)` 去重（同一调用只计一次、保留先到的样本——两个官方适配器对流式采样与最终上报的数值完全一致；并发会话各自独立计数、互不吞样本），模型归因优先取消息自带的 `source`（每次调用各自标注），缺失时回退到会话的路由折叠（`request/context` 事件或会话的 `requestContext()`），宿主重启后也不会落入 "(unknown)" 桶；压缩按 `compactionId` 去重，并以事件自带的 `provider`/`model` 归因；标题每次调用计一次（token 加一次请求），取该次流中**最后一个** usage 样本——适配器上报的是累积值，累加会重复计数。首次启用时还会回扫既有会话日志补齐历史。

> 提示：Token 用量从插件启用（含回扫）之日起累计；更早的会话日志若无 provider 上报的用量数据，则无法回溯。**会话标题是唯一例外**：它的用量不在会话日志里，只能由插件运行时从 `llm/stream` 截获，因此既无法回扫补齐，插件未运行期间发生的标题调用也会漏计。

**子代理会话**：子代理是独立会话，其 token、请求与完成的轮次与顶层会话一并统计（实时采集覆盖全部会话事件流，重启后回扫同样覆盖子代理会话日志）；父会话仅收到子代理结果摘要，不会重复计入。子代理会话早期的请求标记（step/start）先于其路由事件写入日志，首个请求可能统计在 "(unknown)" 桶——请求总数不受影响。

**Token 口径**：汇总卡片与趋势图的 Token 总量为**服务商总口径**——未缓存输入 + 输出 + 缓存读 + 缓存写（DeepSeek 会把 prompt 拆成输入/缓存读两个不相交的桶，简单相加会漏掉占大头的缓存部分）。它的**统计范围**是 agent loop 的会话调用、会话压缩与 AI 生成的会话标题，**不含联网搜索**：DSH 的搜索后端用 provider 私有的 HTTP 客户端直连搜索端点，既不在会话日志留下用量、也不经过 `llm/stream`，插件侧无从获取，因此本总量与服务商账单面板之间最多相差这一项。平均缓存命中率以输入侧（命中 + 未命中）为分母，其中**未命中 = 未缓存输入 + 缓存写入**——与会话底部信息栏（官方 StatsLine 口径）完全一致，两处读数不会出现分歧；命中率卡片下方同时展示缓存命中的绝对 token 量。

**压缩口径**：一次压缩计一次请求——后端内部的重试不可见（压缩调用不经 `llm-retry`）；压缩失败时不会写入 `compaction/summary`，这次调用也就不计，尽管它可能已被计费。**会话标题**同样每次调用计一次请求与一次 token（取流中最后一个 usage 样本），流被超时或取消打断时仍记账。

**重建统计**：面板工具栏（**刷新** 右侧）的 **重建统计** 按钮就是这个动作，需二次确认——首次点击变红显示「确认重建？」，再次点击才执行（移开焦点、按 Esc 或 5 秒内不再点击都会自动取消）。它等价于 `POST /usage/api/reset`（与面板同源信任围栏保护）：清空本地统计并按当前归因规则全量重放会话日志——用于历史数据损坏或归因规则升级后的重建。仍在进行中的会话以其重置时刻的日志长度为界：界内由重放重建、界外继续由实时采集，恰好各计一次。

## 开发

```sh
pnpm install
pnpm typecheck   # tsc --noEmit
pnpm test        # vitest
pnpm build       # tsc declarations + tsdown (host ESM + 双通道 client bundle)
```

## 设计与实现

- **Host 半**（`src/`）：`collector`（事件订阅 + 回扫折叠）、`store`（`usage_history` storage-domain）、`query`（范围聚合，翻译自 reasonix 的 query.go）、`routes`（`/usage/api` fenced JSON 路由，信任围栏与 `/api` 网关一致）
- **Client 半**（`src/client/`）：`UsageStatsPanel.tsx`（手绘 SVG 图表，移植自 reasonix 面板 + rank 色板）、`locales`（en / zh / zh-TW）、`api`（`/usage/api` fetch 封装）
- **双通道打包**：`lib/client.js`（官方 profile 通道，bundle id = 包名）与 `lib/client-registry.js`（插件注册表通道，bundle id = manifest id）。harness 0.1.x 官方加载链只消费前者；后者为外部 registry 通道预留，当前无消费者
- 详细设计见 [docs/design.md](docs/design.md)

## 致谢

本面板是对 reasonix 用量统计功能的复刻移植：作者曾为 [DeepSeek-Reasonix](https://github.com/esengine/DeepSeek-Reasonix) 实现并贡献了该功能（PR [#7238](https://github.com/esengine/DeepSeek-Reasonix/pull/7238)、[#7503](https://github.com/esengine/DeepSeek-Reasonix/pull/7503)），本插件按 DSH 的插件规范将其移植到 DeepSeek Harness，前端图表大比例复用原实现，数据层则基于 DSH 的会话日志与 storage-domain 重新实现。

## Activity

[![HaoyueQin/dsh-usage-statistics-panel GitStock K-Line Chart](https://gitstock.org/HaoyueQin/dsh-usage-statistics-panel/stock.svg)](https://gitstock.org/HaoyueQin/dsh-usage-statistics-panel)

## License

MIT
