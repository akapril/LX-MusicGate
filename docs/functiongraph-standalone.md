# FunctionGraph 独立部署版（实验性）

适合临时体验和个人测试。播放器连接独立 HTTPS 地址，登录、管理后台、搜索、歌单和音源解析在华为云函数内运行。独立的 Cloudflare Worker 负责请求签名、转发及音频代理。无需原来的音乐 Worker、D1、本机服务或华为云 API 网关。

**实例回收后会丢失数据。** 主账号 `lx` 的密码保存在函数加密配置中。SQLite 库位于单个实例的 `/tmp`，额外账号、收藏、歌单、音源和操作记录在实例回收、替换或更新时可能清空。请保留自己的音源文件，在个人中心定期导出备份。需要长期维护曲库时可使用 [Docker 或 Workers + D1](../README.md#一键部署)。

## 入口与使用限制

- **长期使用建议**　已有 NAS 时优先用 [NAS + Tailscale](nas.md)。只想分担搜索等查询时，使用[辅助节点](functiongraph.md)，原播放器地址保持不变。
- **公网地址**　当前安装脚本使用 Cloudflare Worker 提供 HTTPS 入口。绑定自定义域名仍经过 Worker。播放器填 Worker 根地址，不能直接填写函数 URN 或需要 IAM 签名的调用接口。
- **原生 URL**　项目尚未验证可长期免费使用的纯华为云入口。测试中遇到的 `FSS.0500` 不能单独证明某个区域永久不支持函数 URL。即使取得地址，仍需适配本项目的请求签名、响应格式和音频分段传输。
- **费用与数据**　两家服务都可能产生用量费用。个人备份不包含音源脚本和账号密钥，升级前请另外保存。详见[运行限制](#运行限制)。

## 首次安装

准备 Node.js 24 LTS、npm、zip 和 unzip，登录华为云 KooCLI 与 Cloudflare Wrangler。华为云账号需有上海一的函数管理权限、项目查询权限及创建专用 IAM 用户、策略和密钥的权限。Cloudflare 账号需要启用 workers.dev，并允许部署 Workers。

在仓库根目录运行

```bash
npm run setup:functiongraph
```

脚本打包函数、创建独立资源、设定实例上限、验证签名、发布入口，并实测主账号登录。使用已有的 `MUSIC_PASS`、`.env` 或 `secret.json`。没有已有密码时自动生成。服务器地址、后台地址和密码写到本机 `.release/setup/standalone/login.txt`。妥善保管整个 `.release/setup/standalone/` 和密码来源，目录内有明文凭据，不要公开或提交。

在播放器里选择 Subsonic 或 OpenSubsonic。服务器填入命令输出的 HTTPS 根地址，不追加 `/rest`。浏览器访问同一地址的 `/settings`。初次可搜索“酷我 茉莉花”，无音源配置时尝试酷我直连解析，实际可用性取决于曲目和上游。需要其他平台时，在音源管理中导入自己有权使用的洛雪脚本。榜单和订阅可在管理后台手动执行，默认不创建定时触发器。

## 获取更新

重复运行同一命令。脚本核对部署记录、函数摘要和 Worker 版本，保留原函数名称和入口。若本机状态丢失或云端被手动修改，先核对资源，避免重复创建。单独运行 `npm run build:functiongraph:standalone` 只生成 `dist/functiongraph-standalone.zip`。原有的 `npm run setup:huawei` 用于[辅助节点](functiongraph.md)。

入口默认使用 workers.dev。需要自己的域名时，在 Cloudflare 对应独立 Worker 的“域和路由”里绑定空闲域名。原域名继续保留。若当前网络打不开 workers.dev，可使用已验证的代理。独立版沿用本机 `release.local.json` 的可选 `proxy` 设置。

## 运行限制

- 使用 Node.js 22.18、512 MB 内存、45 秒超时，最大实例数为 1，无预留实例。并发请求可能排队或被限流。入口对明确的调用准入失败做短暂重试，网络中断时不会自动重放写请求。
- 应用请求体与单次普通响应上限为 4 MiB，留出编码空间以满足[华为云同步调用限制](https://support.huaweicloud.com/productdesc-functiongraph/functiongraph_01_0150.html)。音频通过直连跳转或入口流式转发，支持 Range，不执行 FFmpeg 转码。
- 入口仅保存独立函数签名密钥及限于调用该函数的 IAM 凭据。用户提交的密码等请求内容通过 HTTPS 转发到函数。实际费用取决于[华为云额度](https://support.huaweicloud.com/price-functiongraph/functiongraph_00_0012.html)、网络和 Cloudflare 用量。[临时存储说明](https://support.huaweicloud.com/productdesc-functiongraph/functiongraph_02_1002.html)列出默认磁盘容量及持久性。
- 停用前导出资料，核对本机独立部署记录。先移除独立 Worker 及其域名，再停用对应的专用 IAM 密钥和身份，最后移除独立函数。保留原有音乐服务和辅助节点。
