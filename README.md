# LX-MusicGate

以 LX 自定义音源脚本为核心、支持多音源扩展的 OpenSubsonic 音乐网关。

## 协议与音源

- **协议**：Subsonic / OpenSubsonic API（客户端连接地址勿追加 `/rest`）
- **音源**：洛雪自定义源脚本（`.js`）、本地/WebDAV 音乐库、授权适配接口、网易云公开歌单导入
- **特性**：多用户数据隔离、搜索与点播、排行榜定时刷新、封面与同步歌词、SSRF 防护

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

```bash
npm install
node_modules/.bin/esbuild private.mjs \
  --bundle --platform=node --format=esm \
  --loader:.mp3=binary --external:quickjs-emscripten \
  --outfile=dist/private.mjs

MUSIC_PASS="your-password" LX_HOST=127.0.0.1 LX_TAILSCALE_SERVE=0 node dist/private.mjs
```

### Cloudflare Workers + D1

```bash
cp wrangler.cloud.example.jsonc wrangler.cloud.jsonc
npx wrangler d1 create lx-subsonic-db
npx wrangler d1 execute lx-subsonic-db --remote --file=cloud-schema.sql
npx wrangler secret put MUSIC_PASS
npx wrangler secret put USERS_JSON   # 可选
npx wrangler deploy -c wrangler.cloud.jsonc
```

## 测试

```bash
node --test panel.test.mjs lx-stream.test.mjs lx-charts.test.mjs multi-user.test.mjs netease-import.test.mjs
```
