# LX-MusicGate

把洛雪自定义音源（`.js`）接入 Subsonic / OpenSubsonic 播放器。支持多用户、搜索点播、同步歌词、每日推荐和网易云公开歌单订阅。也可选接本地曲库和 WebDAV。

**用 NAS 在线听歌**　按 [NAS 部署指南](docs/nas.md) 启动服务，通过 [Tailscale Serve](docs/tailscale.md#serve-私网访问) 在手机上打开 `/settings`。用主账号 `lx` 登录，在「音源管理」导入可信且有权使用的洛雪脚本，开启「自定义源在线点播」。将仪表盘的私网根地址复制到播放器即可，无需准备音乐文件。

[一键部署](#一键部署) · [连接播放器](#连接播放器) · [管理后台](#管理后台) · [歌单与备份](#歌单与备份) · [播放诊断](#播放诊断) · [开发与测试](#目录与入口)

## 部署方式

### 一键部署

在仓库根目录选择一条命令执行。建议使用 Node.js 24 LTS 和 npm，脚本会自动安装缺少的项目依赖。

| 适用场景 | 命令 | 运行位置与数据 | 准备工作 |
| --- | --- | --- | --- |
| 云端长期使用 | `npm run setup:cloud` | Cloudflare Workers + D1 | 登录 Wrangler，启用 workers.dev |
| NAS 独立数据卷 | [NAS 一键部署](docs/nas.md) | Docker Compose，默认仅本机可访问，可配合 Tailscale | amd64 或 arm64，无需挂载音乐目录 |
| Docker 宿主机目录 | `npm run setup:docker` | Docker 容器，数据保存在宿主机 `data/` | 安装 Docker Compose，默认端口 18726 |
| 本机试用与开发 | `npm run setup:node` | Node.js 进程，数据保存在 `data/` | 安装 FFmpeg，默认仅本机访问 |
| 华为云函数体验 | `npm run setup:functiongraph` | FunctionGraph + Cloudflare Worker，数据暂存于 `/tmp` | 登录 KooCLI 和 Wrangler，启用 workers.dev，安装 zip 和 unzip |

- **远程访问本机或 NAS**　参见 [Tailscale 私网访问与公网分享](docs/tailscale.md)。运行音乐服务的设备需要保持在线。
- **[FunctionGraph 独立版](docs/functiongraph-standalone.md)**　部署后可以关闭本地电脑。音乐服务运行在华为云，HTTPS 入口和音频转发仍依赖 Cloudflare。尚未验证可长期免费使用的纯华为云公网入口。主账号密码保存在函数加密配置中，实例回收或更新可能清空歌单、音源和额外账号，请定期导出备份。

云资源按各平台实际用量计费。首次安装、更新和停止服务详见[部署指南](docs/release.md#一键安装)。

### 连接播放器

1. 安装完成后查看终端显示的服务器地址。主账号为 `lx`，安装脚本沿用已有密码，未配置时自动生成。
2. 打开本机的 `.release/setup/login.txt` 查看登录信息。FunctionGraph 独立版使用 `.release/setup/standalone/login.txt`。文件含明文密码，请勿分享。
3. 在播放器中选择 Subsonic 或 OpenSubsonic，填写服务器根地址、用户名和密码。地址末尾不要添加 `/rest`。
4. 在浏览器中打开同一地址下的 `/settings`，登录后管理音源、账号和歌单。

### 华为云 FunctionGraph 辅助节点（可选）

`npm run setup:huawei` 只创建辅助函数，不提供播放器登录地址。需要先配置 KooCLI 并安装 zip 和 unzip。

给 Node、Docker 或 Cloudflare 接入辅助函数时，在对应安装命令后加 `-- --with-huawei`，例如 `npm run setup:cloud -- --with-huawei`。脚本会创建仅可调用目标函数的专用 IAM 身份和密钥。`npm run setup:all` 同时部署 Node、Cloudflare 和辅助函数，不包含 Docker 或 FunctionGraph 独立版。

Node 和 Cloudflare 可共用一个函数，辅助五平台搜索、四平台歌词与榜单、酷我播放地址解析。默认关闭，节点不可用时自动回到原链路。现有账号、数据库、音源脚本和音频流保留在原服务。

运行 `npm run build:functiongraph` 生成 `dist/functiongraph.zip`。推荐用华为云同步调用接口直接访问函数，无需另购 API 网关。配置完成后，在「播放诊断」中点击「测试节点」。详见[部署与验证指南](docs/functiongraph.md)。

<details>
<summary>手动部署与环境变量（Docker、Node.js、Cloudflare）</summary>

### Docker

```bash
cp .env.example .env
# 编辑 .env 设置 MUSIC_PASS（可选配置 USERS_JSON）
docker compose up -d --build
```

- 设置页：`http://<host>:18726/settings`
- 接口地址：`http://<host>:18726`
- 持久化目录：`./data`

构建默认使用 `deb.debian.org`。如需切换 Debian 下载源，可在 `docker compose build` 后加 `--build-arg DEBIAN_MIRROR=mirrors.ustc.edu.cn`。镜像站需同时提供 `debian` 和 `debian-security`。

Node.js 和 Docker 版的设置页使用与 Subsonic 客户端相同的用户名和密码。主账号 `lx` 使用 `MUSIC_PASS` 登录，可管理用户和显示设置。其他账号使用各自的密码登录，导入的歌单保存到当前账号。

设置接口 `POST /api/sources` 的 JSON 请求需要同时提供 `u`（用户名）和 `p`（密码）。如果使用 `cloud-entry.js` 配对入口，请与本地服务同步升级并刷新页面。额外账号的配对凭证会随密码重置失效，改密后还需同步更新配对 Worker 的 `AUTH_HASHES`。

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `MUSIC_PASS` | 主账号 `lx` 密码（必填） | 无 |
| `USERS_JSON` | 额外账号 JSON，如 `{"alice":"password"}` | 空 |
| `PORT` | 监听端口 | `18726` |
| `LX_HOST` | 监听地址 | Docker 内 `0.0.0.0` / 本地 `127.0.0.1` |
| `LX_TAILSCALE_SERVE` | 设为 `0` 可关闭随服务启动的 `tailscale serve` | 一键安装 Node 和 Docker 均为 `0` |
| `LX_OGG_TRANSCODE` | 是否使用 `ffmpeg` 将 Ogg 转码为 MP3 | `1` |
| `LX_CHART_REFRESH_MS` | 榜单刷新间隔（毫秒） | `1800000` |

### Node.js（Node 22+）

本地曲库扫描、封面提取、Ogg 转码及相关测试需要 FFmpeg。建议使用 7.1 或更高版本，并将 `ffmpeg` 和 `ffprobe` 加入 `PATH`。旧版 FFmpeg 5.1 缺少封面提取所需的 `fd:` 输入协议。Docker 镜像已包含这两个工具。

从旧版升级时，请将单文件 `esbuild` 命令替换为 `npm run build`。部署时将 `dist/private.mjs` 和 `dist/lx-runtime.mjs` 放在同一目录，后者用于独立执行 LX 脚本。

```bash
npm ci
npm run build

MUSIC_PASS="your-password" LX_HOST=127.0.0.1 LX_TAILSCALE_SERVE=0 node dist/private.mjs
```

### Cloudflare Workers + D1

仓库锁定的 Wrangler 需要 Node.js 22.19.0 或更高版本。首次部署前运行 `npm ci`，下方命令使用云端音乐服务的配置文件。

```bash
cp wrangler.cloud.example.jsonc wrangler.cloud.jsonc
npx wrangler d1 create lx-subsonic-db -c wrangler.cloud.jsonc
# 在 wrangler.cloud.jsonc 中填入返回的 database_id，并按需修改或移除示例域名
npx wrangler d1 execute lx-subsonic-db --remote --file=cloud-schema.sql -c wrangler.cloud.jsonc
npx wrangler secret put MUSIC_PASS -c wrangler.cloud.jsonc
npx wrangler secret put USERS_JSON -c wrangler.cloud.jsonc   # 可选
npx wrangler deploy -c wrangler.cloud.jsonc
```

</details>

### 一键更新

已部署 macOS launchd 服务和两个 Worker 时，可按[本地发布指南](docs/release.md)配置发布环境。先用 `npm run release:check` 预检，再用 `npm run release` 测试、推送并更新两端。也可以单独执行 `npm run deploy:node` 或 `npm run deploy:cloud`。用 `npm run rollback` 恢复上一次发布前的程序版本，保留业务数据。

## 协议与音源

服务提供 Subsonic / OpenSubsonic API。除洛雪脚本外，还支持本地和 WebDAV 曲库、授权适配接口及网易云公开歌单导入。服务按用户隔离数据，支持定时刷新排行榜、获取封面与同步歌词，并提供 SSRF 防护。

## 管理后台

Node 主账号可在仪表盘复制播放器地址。Docker 用户可在 `.env` 中指定局域网、Serve 和 Funnel 地址，详见 [Tailscale 设置](docs/tailscale.md)。

登录 `/settings`。主账号 `lx` 默认进入仪表盘，其他账号进入个人中心，按权限管理自己的歌单、订阅和备份。桌面端使用左侧导航，手机端点击当前页面名称展开管理菜单。右上角可切换深浅主题。

| 管理入口 | 用途 |
| --- | --- |
| 仪表盘 | 查看今日分时播放和近 7、30、90 天的播放趋势、启用账号、歌单、音源和曲库概况，从提醒直接进入异常任务或播放诊断。 |
| 用户管理 | 新增、禁用、恢复、重置密码和删除额外账号，配置账号权限，查看歌单数与最后活跃时间。 |
| 音源管理 | 拖动脚本名称或点击上下移动按钮调整优先级，按平台和音质检测，检查更新或回退。 |
| 歌单与榜单 | 设置榜单显示范围，管理发现底库、个人歌单订阅与备份。 |
| 任务管理 | 检查榜单、发现池及订阅任务的进度、上次耗时、下次检查和最近 10 次记录，手动执行、重试、暂停或恢复。 |
| 系统设置 | 设置每日推荐的数量和来源，调整榜单与发现池的刷新间隔、订阅同步和音源自动检查。 |
| 操作日志 | 查看最近 200 条管理操作，可按成功或失败筛选。 |
| 播放诊断 | 查看当前实例的起播响应、解析失败、缓存和熔断状态。 |

仪表盘按服务收到客户端正式 `scrobble` 上报的北京时间计数。同一首歌可重复计数，正在播放通知不计入。每个账号保留 24 个小时计数和 90 个每日计数。升级时保留当天已有的小时统计，更早的日期不回填。趋势图只汇总当前启用账号，活跃账号按所选时间范围内上报过播放的账号去重。入库曲目按各账号已保存的记录计数。最后活跃时间由已认证请求更新，记录间隔约 5 分钟。

操作日志仅主账号可见，记录管理操作的时间、操作人、动作、必要的目标和结果。日志不保留密码、脚本内容、来源链接或私人歌单标识。Node 写入 `data/admin-audit.json`，Cloud 写入 D1。自动任务的执行详情仍在「任务管理」中查看。

### 账号与数据

主账号密码由 `MUSIC_PASS` 管理。额外账号继续支持 `USERS_JSON`，后台修改优先于环境变量。禁用会阻止登录和订阅同步，恢复后可以继续。删除账号会保留曲库和订阅，重新创建同名账号可访问原有数据，权限恢复默认。

在「用户管理」中点击额外账号旁的「权限」，可单独开关歌单导入、歌单订阅、备份与恢复、下载。默认全部开启，修改密码或暂时禁用账号会保留权限。关闭导入也会限制恢复含曲目或歌单的备份。关闭订阅会停止该账号的后台同步，保留已有歌单。下载权限只控制 Subsonic 的 `download` 接口和 `downloadRole`，正常串流播放仍可使用。

- Node 和 Docker 会把后台新建或重置的账号凭据加密保存在 `data/users.json`。迁移时请同时保留 `data/users.key`，并保护好整个数据目录。
- Cloud 使用 D1 保存账号变更。建议在首次通过网页管理账号前用 `npx wrangler secret put USERS_KEY -c wrangler.cloud.jsonc` 设置独立密钥。未设置时使用 `MUSIC_PASS`。更换实际使用的密钥后，需为受影响的账号重新设置密码。

### 音源检测与更新

在「按平台和音质检测」中输入歌曲名，选择平台和音质后检测单个脚本或批量检测。检测只验证能否取得播放地址。每个脚本的解析统计取当前实例最近 100 次实际解析，不含预热和手动检测。

通过「从 URL 新增」保存的音源可手动检查更新。只有 HTTPS 来源可以选择开启自动更新，默认关闭。请只为可信来源开启。后台每天检查一次，只自动应用名称一致、数字版本更高且保留原有平台和音质的脚本。检查失败后等待 1 小时再试。系统只保留上一个脚本版本，回退会关闭自动更新，删除脚本会同时移除备份。

### 任务管理

管理员能看到订阅所属账号、任务编号和执行进度，任务列表隐藏歌单名称、源链接及曲目。普通用户可以在「我的订阅」暂停和恢复自己的同步。暂停订阅会保留已完成批次的进度。暂停榜单或发现池的定时刷新后，已开始的刷新仍会完成。

### 系统设置

Node 和 Cloud 各自保存设置，主账号修改后对当前服务的全部账号生效。Node 使用 `data/recommendations.json` 和 `data/maintenance.json`。Cloud 在 D1 保存设置，旧库按需升级。

- **每日推荐**可关闭，开启时每天推荐 1–50 首，默认最多 30 首。默认优先为有收藏、评分或播放记录的歌曲预留 10 个位置，预留数不能超过上限。可分别控制发现池和已启用的榜单是否参与选曲。保存后刷新歌单即可生效。
- **定时维护**可调整榜单和发现池的刷新间隔。榜单默认每 30 分钟刷新，Node 可沿用 `LX_CHART_REFRESH_MS`。Node 浏览榜单时仍可按需更新过期缓存。发现池默认每 24 小时刷新。修改间隔不改变单项任务的暂停状态。
- **自动同步与检查**可分别暂停所有歌单订阅的定时同步和音源自动检查。已开始的操作会继续，仍可手动执行。重新开启后只会检查原本已启用自动更新的脚本。

## 每日推荐

在 Subsonic 客户端刷新歌单列表，打开「每日推荐」。服务根据当前账号的收藏、评分和播放记录，默认从曲库、发现池和已启用的榜单中选取最多 30 首歌。新账号也能获得推荐。在线曲目按音源脚本声明的支持范围筛选，实际能否播放取决于上游。

每天北京时间零点后首次访问时生成只读歌单，推荐设置不变时，当天顺序保持稳定。没有可用曲目时隐藏，稍后刷新会重新检查。

## 歌单与备份

**迁移整台 Node 或 NAS 服务**请先停服，按[整站加密备份与恢复](docs/backup.md)操作。备份包含账号密钥、歌单、音源和设置，恢复需使用空目录。另行保存主密码、环境变量和备份口令。

登录 `/settings`，主账号打开「歌单与榜单」，其他账号打开「我的歌单」。

- **订阅网易云公开歌单**。粘贴歌单链接或 ID，点击「订阅歌单」。在「我的订阅」查看进度、立即同步或取消订阅。取消后保留已同步的歌单。每个歌单最多 10,000 首，已有来源标记的导入歌单可直接接着同步。
- **同步规则**。页面每批匹配 9 首，服务开启自动同步时可选「后台继续」。整轮完成后才更新客户端歌单，按源歌单的顺序保留已匹配的曲目和重复项。开启自动同步后每隔 24 小时检查一次增删和重排，并重试未匹配曲目。上游暂时不可用时保留上一版，首次失败后等待 1 小时，连续失败时逐步延长至 24 小时。本地手动改动曲目或删除歌单后，下次检查会暂停同步。
- **导入网易云公开歌单**。粘贴歌单链接或 ID。页面每批处理 9 首，自动继续并显示原歌单总数、已匹配、未匹配和未处理数量。一次最多读取 10,000 首。中断后再次导入同一 ID，可按原顺序补齐缺失曲目。已手动调整曲目的歌单或来源顺序发生变化时，系统保留原歌单并提示。旧版歌单没有来源标记，重新导入可能生成新歌单。
- **导出 JSON 备份**。只导出当前账号的曲目信息、歌单、收藏、播放次数与最近播放时间、评分、书签和播放队列。主账号还可备份全局显示设置、音质与播放方式。备份不包含音频、密码、密钥、音源脚本或 WebDAV 凭据，请妥善保管。
- **选择备份并预览**。Node 和 Cloud 支持同名账号之间恢复，文件上限为 3.75 MiB。核对数量后点击「确认恢复」，只补入缺少的记录，保留现有数据。主账号可另行勾选覆盖全局设置。依赖本地文件或外部音源的条目，需要目标服务也能访问对应资源。

从 Node 的自动选择模式迁移到 Cloud 时，请取消「恢复全局设置」，仍可导入歌曲和歌单。

个人备份包含已同步的歌单，不包含订阅关系、同步进度、每日推荐、账号权限、维护配置、趋势统计或操作日志。迁移后需要重新订阅。

Node 服务运行时每分钟检查到期任务。Cloud 通过 Cron 推进后台同步，示例使用 `*/2 * * * *`，每次处理一批。整点和半点留给榜单及发现池，每小时第 2 分钟优先检查一个到期的音源更新。旧配置 `*/30 * * * *` 仍能同步，每半小时处理一批。大歌单首次同步建议保持页面打开。两端升级后会自动创建所需数据表。

## 搜索与续播

两端会合并并发的相同平台查询，优先显示完全匹配的歌曲。普通搜索单个平台最多等待 1.8 秒，网易云和咪咕最多等待 1.2 秒。超时的平台不影响其他平台已返回的结果。使用「本地 关键词」或 `scope=local` 可以只查当前曲库。

客户端保存队列后，服务会按原顺序恢复可用歌曲。按索引保存时，重复出现的同一首歌可以分别定位。如果当前曲目已失效，会从首个可用条目的开头开始。封面及歌词缓存在服务实例内，找不到对应的录音时不会直接套用搜索第一条的封面。

## 在线播放方式

在 Node 或 NAS 的 `/settings` 打开「音源管理 → 自定义源在线点播」。播放方式保存在服务端，对该实例的所有账号生效，不需要挂载音乐目录。

| 方式 | 适用场景 | 行为 |
| --- | --- | --- |
| 服务端代理（默认） | 客户端无法访问音源或需要稳定拖动 | 由服务器连接音源并传输音频，会占用服务器上行带宽 |
| 自动选择 | 希望减少 NAS 上行流量 | 对可识别的部分平台 HTTPS 地址和普通 GET 起播返回 302。拖动进度、识别到的苹果原生播放器和其他不满足条件的请求走代理 |
| HTTPS 302 直连 | 已确认播放器和网络支持跳转 | 客户端直接连接符合条件的音频地址，无法直连时由服务端处理 |

配置多个可用脚本后，前面的脚本最多尝试 2.5 秒，单次解析总时限仍为 6.5 秒。代理遇到 403 等可重试错误时，本次刷新会优先尝试其他脚本，保存的排序不变。

代理原始音频时，服务会校验拖动请求的字节范围。若音源提供总长度和强 ETag，上游连接中断后可从已发送的位置尝试续传一次。文件标识或范围不一致时停止续传，避免拼错音频。转码和直连不支持这项续传。

收到 302 后，播放器自行请求音频。服务器无法感知客户端后续连接失败。遇到只在外网无法播放的情况，请切回代理并查看播放诊断。

## 播放诊断

主账号登录 `/settings` 后，打开「播放诊断」查看当前 Node 进程或 Cloudflare Worker 实例最近 200 次 LX 起播请求。统计不含预热、单曲探测、下载、HEAD、拖动进度和客户端取消。响应耗时截至服务返回音频响应或直连地址，302 成功只代表已发出跳转。统计保存在内存中，实例重启后清空。

同一脚本在同一平台 60 秒内连续解析失败 3 次后，系统会优先尝试其他可用脚本。降级最多持续 60 秒，成功或点击「重置熔断」会恢复原顺序。系统始终保留最后一个可用脚本，不改写手动排序。

单次播放地址解析限时 6.5 秒，音频代理从连接到收到首个非空数据块限时 8 秒，开始传输后解除启动计时。链接失效时每次起播最多刷新一次，重新解析出相同失效链接时不会重复打开。遇到限流、无效 Range 或连接超时，不重复刷新地址。

## 目录与入口

| 路径 | 用途 |
| --- | --- |
| `src/server/` | Node HTTP 服务、Subsonic 路由 |
| `src/cloud/` | Cloudflare Workers、D1 逻辑、云端配对入口与 WASM 运行时 |
| `src/functiongraph/` | 华为云辅助函数、独立音乐服务和 HTTPS 转发入口 |
| `src/settings/` | 设置界面、面板接口与鉴权 |
| `src/lx/` | LX 脚本运行、曲目解析、播放与转码 |
| `src/providers/` | 音乐平台搜索、榜单、公开歌单及公版录音 |
| `src/library/` | 收藏与歌单、本地曲库、WebDAV、授权曲库和导入 |
| `src/shared/` | 平台定义、目录协议、诊断、曲目匹配、歌词和播放地址处理 |
| `tests/`、`scripts/`、`assets/` | 自动化测试、维护脚本和测试音频 |

根目录保留兼容入口和 `cloud-schema.sql`，现有 Wrangler 配置可继续使用。修改业务逻辑请进入 `src/`。Node 和 Docker 的运行数据默认存放在项目根目录的 `data/`。

## 测试

```bash
npm run test:core  # CI 核心测试
npm test           # 完整测试集
npm run check:build  # 构建并在独立目录验证服务及 LX 执行线程
node scripts/bench-search.mjs    # 离线测量并发搜索、缓存、慢源等待与首条匹配
node scripts/bench-playback.mjs  # 离线测量首播、切歌、换源和并发读取
```

播放基准使用内存数据库和模拟上游，统计从请求进入服务到收到首个非空响应块的耗时。脚本会打印模拟延迟和缓存命中次数，适合在同一台机器上对比不同提交。结果不包含真实网络和播放器解码耗时。

从仓库根目录执行命令。函数打包与解包测试需要 `zip` 和 `unzip`。浏览器测试使用 Chrome 和 Playwright，可通过 `PLAYWRIGHT_MODULE` 指定模块入口。部分播放测试需将 `LX_AGGREGATE_FIXTURE` 指向本地聚合脚本。缺少这些可选依赖时，对应用例会跳过。

`scripts/` 下的手动检查与歌单导入独立于自动化测试。用 `npm run import:lists -- --file ./lists.json` 预览歌单，追加 `--commit` 才会写入根目录的 `data/music.db`。在 macOS 上直接运行 `npm run import:lists` 可打开导入对话框。

## 许可证

Copyright © 2026 akapril

项目代码采用 [GNU Affero General Public License v3.0](LICENSE)，仅适用第 3 版（`AGPL-3.0-only`）。第三方音源脚本和音频素材遵循各自的授权条款。

## [友情链接](docs/links.md)

<a href="https://linux.do"><img alt="LINUX DO" src="https://img.shields.io/badge/LINUX-DO-FFB003" /></a>
