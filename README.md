# LX-MusicGate

以 **LX（洛雪）自定义音源**为核心、支持**可插拔多音源**的轻量音乐网关，兼容所有 **Subsonic / OpenSubsonic API** 客户端（不内置任何版权音乐、账号凭据或第三方整合音源脚本）。

## 客户端兼容性

**不限于「音流（StreamMusic）」**——任何支持 **Subsonic / OpenSubsonic** 协议的客户端都可以直接连接（填写服务器地址时**不要**追加 `/rest`）：

- **已支持音源**：用户自备 LX 自定义源脚本（`.js`）、本地/WebDAV 音乐库、标准授权适配接口、网易云公开歌单导入
- **跨平台**：**音流（StreamMusic / Musiver）**、**Substreamer**
- **iOS / iPadOS**：**Amperfy**、**play:Sub**、**Soundwaves**、**NaviBeat**
- **Android**：**Symfonium**、**Subtracks**、**DSub / Ultrasonic**
- **桌面端**：**Feishin**、**Supersonic**、**Tauon Music Box**、**foobar2000**（装 OpenSubsonic 插件）

---

## 部署方案对比（该放 NAS / Docker / Cloudflare 还是 Vercel？）

| 方案 | 推荐度 | 特点与限制 |
| --- | --- | --- |
| **Docker / NAS / 国内 VPS**（推荐） | ★★★★★ | 完整功能（Node.js + SQLite + `ffmpeg` Ogg→MP3 转码 + 国内直连 `302` CDN）。国内出口无地区版权锁区，冷播约 `~120ms`、切歌 `2–20ms`。 |
| **Cloudflare Workers + D1 + QuickJS WASM** | ★★★☆☆ | 零服务器，动态脚本存 D1、Cron 定时刷榜。**限制**：无 `ffmpeg`（纯 Ogg 无法转码）；Workers 海外出口访问部分国内音源接口会被 `407` 锁区，且国内直连免费边缘节点偶有抖动。 |
| **Vercel** | ★☆☆☆☆ | **不推荐**：同样是海外出口且无内置持久化 SQLite/D1（需额外接入外部数据库），不支持后台常驻 Cron 定时任务与本地 `ffmpeg` 转码。 |

> **有必要上 NAS 吗？**
> 如果你本来就有 24 小时开机的国内 NAS（群晖 / 飞牛 / 威联通 / Unraid 等），**非常合适**——一条 `docker compose up -d` 就能跑完整版，数据全在本地 `./data` 目录，不用电脑常开，也不用折腾海外代理。音频流默认走 `302` 直连 CDN，几乎不占家庭上行带宽。

---

## 快速开始

### 1. Docker / NAS 部署（推荐）

```bash
cp .env.example .env
# 编辑 .env，设置强密码 MUSIC_PASS（可选配置 USERS_JSON 多用户）
docker compose up -d --build
```

启动后访问：
- 设置页：`http://<你的IP>:18726/settings`
- Subsonic 地址：`http://<你的IP>:18726`（不要追加 `/rest`）
- 持久化目录：`./data`（包含 `music.db`、多用户 `users/*.db`、音源设置 `source-settings.json` 与 `lx-stream.json`）

常用环境变量：

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `MUSIC_PASS` | 主账号 `lx` 密码（必填，建议 12 位以上） | 无 |
| `USERS_JSON` | 额外多用户 JSON，例如 `{"alice":"strong-pass"}` | 空 |
| `PORT` | 监听端口 | `18726` |
| `LX_HOST` | 监听地址（Docker 内默认 `0.0.0.0`） | `127.0.0.1` |
| `LX_TAILSCALE_SERVE` | 是否自动调用 `tailscale serve`（NAS/Docker 设为 `0`） | `0`（Docker） |
| `LX_OGG_TRANSCODE` | 是否启用本地 `ffmpeg` 将 Ogg 转码为 MP3 | `1` |
| `LX_CHART_REFRESH_MS` | 公开榜单刷新间隔（毫秒） | `1800000`（30 分钟） |

> **公网访问建议**：使用反向代理（Nginx / Caddy / Lucky / Cloudflare Tunnel / Tailscale Funnel）套上 HTTPS 后再对外开放，并务必使用强密码。

---

### 2. 本地 Node.js 运行（Node 22+）

```bash
npm install
node_modules/.bin/esbuild private.mjs \
  --bundle --platform=node --format=esm \
  --loader:.mp3=binary --external:quickjs-emscripten \
  --outfile=dist/private.mjs

MUSIC_PASS="你的强密码" LX_HOST=127.0.0.1 LX_TAILSCALE_SERVE=0 node dist/private.mjs
```

---

### 3. Cloudflare Workers + D1 部署（免服务器版）

```bash
cp wrangler.cloud.example.jsonc wrangler.cloud.jsonc
# 1. 创建 D1 数据库并把 database_id 填入 wrangler.cloud.jsonc
npx wrangler d1 create lx-subsonic-db
npx wrangler d1 execute lx-subsonic-db --remote --file=cloud-schema.sql

# 2. 设置密钥（不要写入代码仓库）
npx wrangler secret put MUSIC_PASS
# 可选：额外多用户
npx wrangler secret put USERS_JSON

# 3. 部署
npx wrangler deploy -c wrangler.cloud.jsonc
```

部署后访问 `https://<你的域名>/settings` 上传你自己的 LX 音源脚本（保存到 D1 `lx_scripts` 表）并刷新榜单。

---

## 隐私与开源安全说明

- `.gitignore` 已排除所有敏感与本地状态文件：`secret.json`、`data/`、`*.db`、`*.log`、`.env`、`wrangler.cloud.jsonc`、`wrangler.settings.jsonc`、`access.txt`、`probe*`、`.wrangler/`、`*.lxmc`、`*.lxbackup` 等。
- 本项目**不内置**任何账号密码、数据库 ID、域名、用户歌单或第三方音源脚本；音源脚本由部署者自行在 `/settings` 导入。
- **SSRF 防护**：服务端禁止向 `localhost`、内网网段、链路本地地址与 Tailnet 地址发起代理请求。
- **多用户隔离**：不同账号拥有独立的歌单、收藏、播放历史与队列（Docker/Node 版按 `data/users/<user>.db` 隔离，Cloudflare 版按 D1 `username` 字段隔离）。

## 测试

```bash
node --test lx-stream.test.mjs lx-charts.test.mjs multi-user.test.mjs
```
