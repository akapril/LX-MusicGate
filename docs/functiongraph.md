# 华为云 FunctionGraph 辅助节点

辅助节点默认关闭。它可以分担搜索、歌词、榜单和部分播放地址解析。播放器仍连接现有服务器，账号、歌单、音源和音频传输都留在原服务。节点不可用时走原有查询链路。只用 NAS 和 Tailscale 听歌可以跳过本页。

需要单独的播放器地址时，参见[实验性独立版](functiongraph-standalone.md)。该方案还需要 Cloudflare。

## 选择安装命令

| 目标 | 在仓库根目录执行 |
| --- | --- |
| 仅创建辅助函数，没有播放器登录地址 | `npm run setup:huawei` |
| 接入 Node | `npm run setup:node -- --with-huawei` |
| 接入使用宿主机目录的 Docker 服务 | `npm run setup:docker -- --with-huawei` |
| 接入 Cloudflare 音乐服务 | `npm run setup:cloud -- --with-huawei` |
| 同时部署 Node、Cloudflare 和辅助函数 | `npm run setup:all` |

`setup:all` 不包含 Docker 或实验性独立版。使用 NAS 独立卷时保留原 Compose 项目，按下文配置专用调用凭据，避免切到另一个数据目录。

**一键接入**　先完成华为云 KooCLI 登录并准备好 `zip`、`unzip`。按[一键安装](release.md#一键安装)选择目标。脚本默认在上海一部署 `lx-node22`，使用 Node.js 22.18、128 MB、10 秒超时，不建触发器或预留实例。两端各自使用专用 IAM 身份。仅希望创建函数时用 `npm run setup:huawei`。下文介绍手工方式。

Node 和 Cloudflare 音乐服务可以共用一个事件函数，也可以只启用其中一端。默认关闭。推荐直接调用华为云 [InvokeFunction](https://support.huaweicloud.com/api-functiongraph/functiongraph_06_0125.html)，无需给函数开通公开 HTTP 入口或另购 API 网关。

| 功能 | 辅助节点收到的数据 |
| --- | --- |
| 酷我、QQ 音乐、酷狗、网易云、咪咕搜索 | 平台和过滤后的关键词，包括在线匹配时使用的歌名和歌手 |
| 前四个平台的歌词 | 平台、曲目编号或酷狗文件哈希、时长 |
| 前四个平台的榜单 | 项目内置的公开榜单编号 |
| 酷我地址解析 | 曲目编号、时长和音质。仅在有对应启用脚本时尝试 |
| 管理员测试 | 一条签名的 `ping` 请求 |

函数只能调用代码中指定的平台接口。它不接收音乐服务的用户名、密码、Cookie、私人歌单 ID 或脚本，也不转发音频。其他平台的地址解析继续使用原服务上的 LX 脚本。已配置的 302、代理、转码和下载权限仍由原服务处理。

**用量**　华为云中国站列出的[函数免费额度](https://support.huaweicloud.com/price-functiongraph/functiongraph_00_0012.html)为每月 100 万次调用和 40 万 GB·秒，主子账号共享。一次搜索可能调用多个平台，定时榜单、订阅匹配、预热和手动测试也会产生调用。项目没有设置月度硬上限。请核对账号用量、网络和关联服务的费用，按需设置预算提醒。使用已有 APIG 时还需查看[网关计费](https://support.huaweicloud.com/price-apig/apig_08_0003.html)。

## 1. 创建事件函数

在装有 Node.js 22、`zip` 和 `unzip` 的开发机上，从仓库根目录运行以下命令。

```bash
npm ci
npm run build:functiongraph
```

1. 在华为云 FunctionGraph 控制台新建空白**事件函数**，建议选择 [Node.js 20.15 或 22.18](https://support.huaweicloud.com/usermanual-functiongraph/functiongraph_01_0151.html)，内存先用 256 MB，超时 10 秒。允许访问公网，按需执行，无需预留实例。
2. 上传 `dist/functiongraph.zip` 并部署代码。包根目录只有 `index.js`，执行入口填 `index.handler`。不需要上传项目目录或依赖包。参见[事件函数说明](https://support.huaweicloud.com/devg-functiongraph/functiongraph_02_0410.html)。
3. 在可信本机运行 `openssl rand -hex 32` 生成独立的 64 位十六进制随机值。将相同的值设为函数和每个调用端的 `LX_FG_KEY`，保留原大小写。不要复用音乐服务密码，也不要将密钥写入仓库或分享测试截图。
4. 复制函数详情页的完整 URN，例如 `urn:fss:cn-north-4:<项目ID>:function:default:lx-music:latest`。直调模式无需创建触发器。控制台直接提交空白事件会被拒绝，请使用下方管理页测试。

## 2. 给音乐服务配置直调

为调用方创建专用 IAM 用户，只授权指定函数的 `functiongraph:function:invokeSync`，并创建访问密钥。建议两端各使用一对，方便独立撤销。可按[华为云 IAM 授权项](https://support.huaweicloud.com/service-authorization-iam5/iam_11_0009.html)限制到该函数。IAM 资源标识中的账号 ID 与函数 URN 中的项目 ID 用途不同。

| 变量 | 设置位置 | 值 |
| --- | --- | --- |
| `LX_FG_KEY` | 函数、音乐服务 | 上一步生成的共享密钥 |
| `LX_FG_URN` | 音乐服务 | 完整函数 URN |
| `LX_FG_AK` | 音乐服务 | 专用 IAM 用户的 Access Key ID |
| `LX_FG_SK` | 音乐服务 | 对应的 Secret Access Key |

客户端从 URN 读取项目和区域，仅向 `functiongraph.<区域>.myhuaweicloud.com` 发送[签名请求](https://support.huaweicloud.com/devg-apisign/api-sign-algorithm-001.html)。函数本身不需要 AK 或 SK。

- **Node**　通过服务进程环境传入这四项并重启。使用 Docker Compose 时在未纳入版本控制的 `.env` 中填写，再重建容器。直接运行 Node 时可用 `node --env-file=.env dist/private.mjs`。launchd 服务需在其运行环境中配置。
- **Cloudflare**　在音乐 Worker 的「变量和机密」中以 Secret 添加这四项并部署。也可以使用以下交互式命令。配对设置 Worker 不需要华为云凭据。

```bash
npx wrangler secret put LX_FG_KEY -c wrangler.cloud.jsonc
npx wrangler secret put LX_FG_URN -c wrangler.cloud.jsonc
npx wrangler secret put LX_FG_AK -c wrangler.cloud.jsonc
npx wrangler secret put LX_FG_SK -c wrangler.cloud.jsonc
```

**已有 API 网关时**，可以改用 [APIG 触发器](https://support.huaweicloud.com/usermanual-functiongraph/functiongraph_01_0204.html)。发布同步 HTTPS POST，透传请求体和 `X-LX-Time`、`X-LX-Signature` 请求头，使用函数内签名校验。调用端只设 `LX_FG_KEY` 与 `LX_FG_URL`。地址填完整的 HTTPS 调用路径，不含查询参数、账号或片段。不要混用直调变量。建议限制调用频率，未通过函数验签的请求也可能产生调用费用。

## 3. 验证和停用

用主账号登录各端 `/settings`，打开「播放诊断」，点击「测试节点」。按钮验证请求签名、函数入口和回包，显示往返时间。再搜索一首未缓存的曲目、读取歌词或手动刷新一张榜单，刷新诊断查看请求、命中、回退和冷却时间。数据只统计当前服务实例，命中播放地址不代表客户端已成功播放。

- 看不到测试按钮时，检查变量是否齐全、密钥格式是否正确、服务是否已重启，以及两种配置是否混用。
- 节点不可用时，核对函数版本、执行入口、IAM 权限、两端共享密钥和系统时间。请求时间偏差超过 60 秒会被拒绝。探测成功但查询回退时，检查函数公网访问和具体平台的响应。
- 搜索最多用剩余预算的一半等待节点。歌词、榜单和地址解析分别最多等待 1.5、2.2、1.2 秒。超时或结果无效时走原服务。连续失败 3 次后暂停请求 30 秒，管理员可以提前测试恢复。搜索无结果或未找到歌词时会回退，不触发冷却。
- 停用时移除调用端的 `LX_FG_*` 变量并重启或重新部署。无需迁移数据库。`npm run release` 仍只发布 Node 和两个 Worker。函数代码变更时单独打包并更新华为云函数。
