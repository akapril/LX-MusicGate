# LX-MusicGate

以 LX 自定义音源脚本为核心、支持多音源扩展的 OpenSubsonic 音乐网关。

## 协议与音源

- **协议**：Subsonic / OpenSubsonic API（客户端连接地址勿追加 `/rest`）
- **音源**：洛雪自定义源脚本（`.js`）、本地/WebDAV 音乐库、授权适配接口、网易云公开歌单导入与订阅
- **特性**：多用户数据隔离、每日推荐、搜索与点播、排行榜定时刷新、封面与同步歌词、SSRF 防护

## 目录与入口

| 路径 | 用途 |
| --- | --- |
| `src/server/` | Node HTTP 服务、Subsonic 路由 |
| `src/cloud/` | Cloudflare Workers、D1 逻辑、云端配对入口与 WASM 运行时 |
| `src/settings/` | 设置界面、面板接口与鉴权 |
| `src/lx/` | LX 脚本运行、曲目解析、播放与转码 |
| `src/providers/` | 音乐平台搜索、榜单、公开歌单及公版录音 |
| `src/library/` | 收藏与歌单、本地曲库、WebDAV、授权曲库和导入 |
| `src/shared/` | 平台定义、目录协议、诊断、曲目匹配、歌词和播放地址处理 |
| `tests/`、`scripts/`、`assets/` | 自动化测试、维护脚本和测试音频 |

根目录保留兼容入口和 `cloud-schema.sql`，现有 Wrangler 配置可继续使用。修改业务逻辑请进入 `src/`。运行数据仍存放在项目根目录的 `data/`。

## 部署方式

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

设置接口 `POST /api/sources` 的 JSON 请求需要同时提供 `u`（用户名）和 `p`（密码）。如果使用 `cloud-entry.js` 配对入口，请与本地服务同步升级并刷新页面。新版配对凭证绑定用户名，额外账号也需在本地服务中启用。

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `MUSIC_PASS` | 主账号 `lx` 密码（必填） | 无 |
| `USERS_JSON` | 额外账号 JSON，如 `{"alice":"password"}` | 空 |
| `PORT` | 监听端口 | `18726` |
| `LX_HOST` | 监听地址 | Docker 内 `0.0.0.0` / 本地 `127.0.0.1` |
| `LX_TAILSCALE_SERVE` | 是否自动启动 `tailscale serve` | Docker 内 `0` |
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

## 每日推荐

在 Subsonic 客户端刷新歌单列表，打开「每日推荐」。服务根据当前账号的收藏、评分和播放记录，从曲库、发现池和已启用的榜单中选取最多 30 首歌。新账号也能获得推荐。在线曲目按音源脚本声明的支持范围筛选，实际能否播放取决于上游。

每天北京时间零点后首次访问时生成只读歌单，当天顺序保持稳定。没有可用曲目时隐藏，稍后刷新会重新检查。

## 歌单与备份

登录 `/settings`，主账号打开「歌单与榜单」，其他账号打开「我的歌单」。

- **订阅网易云公开歌单**。粘贴歌单链接或 ID，点击「订阅歌单」。在「我的订阅」查看进度、立即同步或取消订阅。取消后保留已同步的歌单。每个歌单最多 10,000 首，已有来源标记的导入歌单可直接接着同步。
- **同步规则**。页面每批匹配 9 首，可选「后台继续」。整轮完成后才更新客户端歌单，按源歌单的顺序保留已匹配的曲目和重复项。成功后每隔 24 小时检查一次增删和重排，并重试未匹配曲目。上游暂时不可用时保留上一版，首次失败后等待 1 小时，连续失败时逐步延长至 24 小时。本地手动改动曲目或删除歌单后，下次检查会暂停同步。
- **导入网易云公开歌单**。粘贴歌单链接或 ID。页面每批处理 9 首，自动继续并显示原歌单总数、已匹配、未匹配和未处理数量。一次最多读取 10,000 首。中断后再次导入同一 ID，可按原顺序补齐缺失曲目。已手动调整曲目的歌单或来源顺序发生变化时，系统保留原歌单并提示。旧版歌单没有来源标记，重新导入可能生成新歌单。
- **导出 JSON 备份**。只导出当前账号的曲目信息、歌单、收藏、播放次数与最近播放时间、评分、书签和播放队列。主账号还可备份全局显示设置、音质与播放方式。备份不包含音频、密码、密钥、音源脚本或 WebDAV 凭据，请妥善保管。
- **选择备份并预览**。Node 和 Cloud 支持同名账号之间恢复，文件上限为 3.75 MiB。核对数量后点击「确认恢复」，只补入缺少的记录，保留现有数据。主账号可另行勾选覆盖全局设置。依赖本地文件或外部音源的条目，需要目标服务也能访问对应资源。

备份包含已同步的歌单，不包含订阅关系、同步进度或每日推荐。迁移后需要重新订阅。

Node 服务运行时每分钟检查到期任务。Cloud 通过 Cron 推进后台同步，新示例使用 `*/2 * * * *`，每次处理一批，整点和半点留给榜单及发现池。旧配置 `*/30 * * * *` 仍能同步，每半小时处理一批。大歌单首次同步建议保持页面打开。两端升级后会自动创建所需数据表。

## 搜索与续播

两端会合并并发的相同平台查询，优先显示完全匹配的歌曲。普通搜索单个平台最多等待 1.8 秒，网易云和咪咕最多等待 1.2 秒。超时的平台不影响其他平台已返回的结果。使用「本地 关键词」或 `scope=local` 可以只查当前曲库。

客户端保存队列后，服务会按原顺序恢复可用歌曲。按索引保存时，重复出现的同一首歌可以分别定位。如果当前曲目已失效，会从首个可用条目的开头开始。封面及歌词缓存在服务实例内，找不到对应的录音时不会直接套用搜索第一条的封面。

## 播放诊断

主账号登录 `/settings` 后，打开「诊断」查看当前 Node 进程或 Cloudflare Worker 实例最近 200 次 LX 起播请求。统计不含预热、单曲探测、下载、HEAD、拖动进度和客户端取消。响应耗时截至服务返回音频响应或直连地址，302 成功只代表已发出跳转。统计保存在内存中，实例重启后清空。

同一脚本在同一平台 60 秒内连续解析失败 3 次后，系统会优先尝试其他可用脚本。降级最多持续 60 秒，成功或点击「重置熔断」会恢复原顺序。系统始终保留最后一个可用脚本，不改写手动排序。

单次播放地址解析限时 6.5 秒，音频代理从连接到收到首个非空数据块限时 8 秒，开始传输后解除启动计时。链接失效时每次起播最多刷新一次，重新解析出相同失效链接时不会重复打开。遇到限流、无效 Range 或连接超时，不重复刷新地址。

## 测试

```bash
npm run test:core  # CI 核心测试
npm test           # 完整测试集
npm run check:build  # 构建并在独立目录验证服务及 LX 执行线程
node scripts/bench-search.mjs    # 离线测量并发搜索、缓存、慢源等待与首条匹配
node scripts/bench-playback.mjs  # 离线测量首播、切歌、换源和并发读取
```

播放基准使用内存数据库和模拟上游，统计从请求进入服务到收到首个非空响应块的耗时。脚本会打印模拟延迟和缓存命中次数，适合在同一台机器上对比不同提交。结果不包含真实网络和播放器解码耗时。

从仓库根目录执行命令。浏览器测试使用 Chrome 和 Playwright，可通过 `PLAYWRIGHT_MODULE` 指定模块入口。部分播放测试需将 `LX_AGGREGATE_FIXTURE` 指向本地聚合脚本。缺少这些可选依赖时，对应用例会跳过。

`scripts/` 下的手动检查与歌单导入独立于自动化测试。用 `npm run import:lists -- --file ./lists.json` 预览歌单，追加 `--commit` 才会写入根目录的 `data/music.db`。在 macOS 上直接运行 `npm run import:lists` 可打开导入对话框。

## 许可证

Copyright © 2026 akapril

项目代码采用 [GNU Affero General Public License v3.0](LICENSE)，仅适用第 3 版（`AGPL-3.0-only`）。第三方音源脚本和音频素材遵循各自的授权条款。

[友情链接](docs/links.md)
