# 本地发布

## 一键安装

从干净的项目目录开始，建议使用 Node.js 24 LTS 和 npm。命令均在仓库根目录执行。直接运行目标命令即可安装，重复运行同一命令会沿用本地状态。安装不会推送 Git。

- `npm run setup:node` 在后台启动 Node 服务，默认地址为 `http://127.0.0.1:18726`，可以用环境变量 `PORT` 调整端口。安装 FFmpeg 后可使用转码功能。用 `npm run stop:node` 停止。服务器重启后需再次启动，长期运行可选 Docker。
- `npm run setup:docker` 使用 Docker Compose 构建并启动带 FFmpeg 的容器，宿主机端口为 18726，数据在 `data/`。在局域网客户端使用宿主机地址。用 `npm run stop:docker` 停止。Node 和 Docker 分开安装，避免同时使用同一数据目录。
- `npm run setup:cloud` 自动创建独立 D1、初始化表结构、加密设置登录密码并发布音乐 Worker，管理后台已内置。首次先在 Cloudflare 账号中启用 workers.dev，运行 `npx wrangler login` 完成授权。也可使用具备 Workers 和 D1 权限的 API Token。保留生成的 `wrangler.cloud.jsonc` 及本机状态。手工修改配置后请沿用手工更新方式。
- `npm run setup:huawei` 使用已登录的 `hcloud`、`zip` 和 `unzip` 在上海一创建并验证事件函数。单独运行不会创建音乐服务。已有同名函数需要匹配的配置和 ZIP，脚本不会覆盖不同的代码。
- `npm run setup:functiongraph` 单独部署[FunctionGraph 音乐服务](functiongraph-standalone.md)和 Cloudflare HTTPS 入口，登录信息保存在 `.release/setup/standalone/login.txt`。临时存储随实例回收而清空。该命令单独执行，不包含在 `setup:all` 或 `release` 中。
- `npm run setup:all` 同时部署 Node、Cloudflare 和华为云。只给一个服务接入华为云时，使用 `npm run setup:node -- --with-huawei`、`npm run setup:docker -- --with-huawei` 或 `npm run setup:cloud -- --with-huawei`。接入会创建 IAM 专用用户、限制到单个函数的身份策略和每端独立的访问密钥，需要操作这些资源的权限。同步调用会产生用量。重试时复用同一配置及身份。

首次构建 Docker 时默认使用 Debian 和 npm 官方源。网络较慢时可在 `.env` 配置 `DEBIAN_MIRROR` 和 `LX_NPM_REGISTRY`，端口由 `LX_DOCKER_PORT` 指定。只使用可信的公开镜像地址，不要在构建参数中放入令牌。

### 登录与备份

首次安装沿用 `MUSIC_PASS` 环境变量、`.env` 或 `secret.json` 中的密码，多个来源不一致时停止。均未设置时自动生成并写入 `secret.json`。如果通过环境提供密码，后续更新也要提供相同值。验证登录后，服务器地址、后台地址、账号和密码保存在本机 `.release/setup/login.txt`。该文件包含明文密码，只供本人查看。

妥善备份 `secret.json`、`.release/setup/`、`wrangler.cloud.jsonc` 和 `data/`，不要上传到仓库或对外共享。Cloudflare 的数据保存在 D1。只停止本机进程不会删除任何云资源。需要停用时，先撤销专用访问密钥，再核对要移除的 Worker、函数和数据库。若部署中断，先核实没有活动进程再移除残留的 `.release/setup.lock`。

## 已有发布环境

适用于已运行的 macOS launchd 服务、Cloudflare 音乐 Worker 和配对设置 Worker。首次搭建请参考 [README](../README.md#部署方式)。

| 命令 | 作用 |
| --- | --- |
| `npm run release:check` | 检查 Git、现有服务、核心测试、构建和两个 Worker 的试打包。不会推送、替换文件或切换流量。 |
| `npm run release` | 检查通过后将当前提交推送到 `origin/main`，备份原版本，更新 Node 和两个 Worker，验证登录和管理接口。 |
| `npm run deploy:all` | 按相同流程更新已有 Node 和两个 Worker，跳过 Git 推送。 |
| `npm run deploy:node` | 从当前提交更新本机服务，跳过推送和 Worker 部署。 |
| `npm run deploy:cloud` | 从当前提交更新两个 Worker，跳过推送和本机重启。配对验证需要本机服务在线。 |
| `npm run rollback` | 优先恢复未完成的发布，否则撤销最近一次成功部署。仅恢复该次涉及的服务。 |

已有 `release.local.json` 时，`setup:node`、`setup:cloud`、`setup:all` 自动复用以下发布流程，保留原域名、D1 和配对服务。托管环境会从 `.release/setup/node.fg.json` 读取 Node 的专用配置，并在部署音乐 Worker 时将 `.release/setup/cloud.fg.json` 写入 Secret。首次安装的独立 Cloudflare 服务无需配对 Worker。

## 一次性配置

1. 在仓库根目录执行 `npm ci`。准备好 Git 推送权限、FFmpeg、Wrangler 登录和本机已验证的 `wrangler.cloud.jsonc`、`wrangler.settings.jsonc`。Worker 必须各有一个承载 100% 流量的现有版本。
2. 确认 launchd 的用户服务直接启动本仓库的 `dist/private.mjs`，同目录下有 `lx-runtime.mjs`。主账号密码从环境变量 `MUSIC_PASS` 或本地 `secret.json` 的同名字段读取。音乐 Worker 使用独立密码时，额外设置环境变量 `CLOUD_MUSIC_PASS`。
3. 在本机创建 `release.local.json`，替换服务标签及地址。地址只允许 HTTPS 或本机回环 HTTP。配对入口应已信任本机服务，两端的签名配置应一致。

```json
{
  "nodeBin": "/opt/homebrew/bin/node",
  "launchAgent": "com.example.music",
  "nodeUrl": "http://127.0.0.1:18726",
  "cloudUrl": "https://music.example.com",
  "settingsUrl": "https://settings.example.com"
}
```

`nodeBin` 选择发布程序和 Wrangler 使用的 Node，建议使用 Node 24 或更高版本。可选的 `buildNodeBin` 指定构建、测试用的 Node 所在目录中的可执行文件，`playwrightModule` 指向外部 Playwright 的 `index.mjs`，`proxy` 指定本机 HTTP 代理。使用代理时建议选择 Node 24.5 或更高版本。配置、凭据、日志和备份均已排除在 Git 和 Docker 构建上下文之外。

## 每次更新

在 `main` 提交改动后运行 `npm run release`。脚本从该提交导出临时目录，复用本机 `node_modules`。锁文件变化时请先运行 `npm ci`。测试和构建期间不会覆盖在线的 `dist`。推送时只允许快进，GitHub CI 仍独立运行。

脚本逐个替换 Node 的两个产物，通过 `launchctl kickstart` 重启服务，再更新两个 Worker。最后验证版本、设置页、Subsonic 登录、管理接口和配对凭据。管理检查包含播放趋势、操作日志、推荐和维护设置的只读请求。命令行显示摘要，本次详细输出在 `.release/latest.log`。

## 故障处理

- 部署或验证失败时，脚本尝试按相反顺序恢复本次改动。若其他人已经发布了新版本，脚本会拒绝覆盖它。网络异常导致恢复中断时，先核对线上状态，排除问题后再运行 `npm run rollback`。
- 回滚保留远端 Git 历史、本地数据和 D1 数据，不修改路由、定时触发器或外部密钥。Node 原程序、SQLite 快照、账号文件、推荐和维护设置及操作日志保存在 `.release/<发布编号>/`。这些文件包含个人数据，请限制访问并按需清理旧备份，保留 `last.json` 和 `pending.json` 引用的目录。
- 中断后若残留 `.release/lock`，先用 `ps -p "$(cat .release/lock)"` 核实发布进程，确认没有发布或回滚仍在执行后再删除锁文件。若存在 `.release/pending.json`，先完成回滚。
