# 用 Tailscale 远程访问 LX-MusicGate

适用于已经[部署 Node.js 或 Docker](../README.md#一键部署) 的电脑、NAS 或服务器。运行音乐服务的设备需要保持在线。Tailscale 只提供访问入口，账号、歌单和音源仍由原服务管理。

| 使用场景 | 选择 | 谁能访问 |
| --- | --- | --- |
| 自己在手机上听歌 | [Serve 私网访问](#serve-私网访问) | 同一 Tailscale 网络中有访问权限的设备 |
| 播放器无法安装 Tailscale | [Funnel 公网分享](#funnel-公网分享) | 互联网上的任何人都能连接，音乐服务仍要求登录 |

## 准备

在运行音乐服务的宿主机上安装并登录 Tailscale。Docker 用户在宿主机执行以下命令。先确认设置页可以打开，再检查现有转发规则。

```bash
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18726/settings
tailscale status
tailscale serve status
tailscale funnel status
```

- 设置页应返回 `200`。如果改过 Node 的 `PORT` 或 Docker 的 `LX_DOCKER_PORT`，将下文的 `18726` 替换为实际宿主机端口。
- 一键安装默认关闭自动 Serve。手动启动 Node 时可设置 `LX_TAILSCALE_SERVE=0`，避免与手动配置重复。已有可用入口时可直接[连接播放器](#连接播放器)。
- 以下示例选用两个不同的 HTTPS 端口。选择一种方式即可。先确认端口空闲，同一端口不能同时用于 Serve 和 Funnel。按命令提示启用 MagicDNS 和 HTTPS 证书。

### 在后台查看地址

使用主账号进入 `/settings` 的「仪表盘 → 播放器连接」。刷新后可复制当前入口、局域网地址和已识别的 Tailscale 入口。只有管理员可以查看。

- Node 仅在监听局域网接口时列出该接口的私有 IPv4 地址。默认监听回环地址即可使用 Serve 或 Funnel。
- Node 通过宿主机 Tailscale CLI 只读查询本机状态，只列出根路径转发至该服务端口的 HTTPS 规则。显示在线表示本机已连接 Tailscale，手机是否能访问还取决于访问策略和网络。
- Docker 无需挂载 Tailscale 管理套接字。可在宿主机的 Compose 环境中填写 `LX_LAN_URL`、`LX_TAILSCALE_URL`、`LX_FUNNEL_URL`，留空的项目不展示。填写完整根地址，后两项要求 HTTPS。重新创建容器后生效。这些地址标为「手动」，不会自动开启转发，也不会探测对应主机。

## Serve 私网访问

推荐个人使用。让手机或电脑登录同一 Tailscale 网络，保持连接，并确认访问策略允许连接宿主机的 TCP 10443 端口。

```bash
tailscale serve --bg --https=10443 http://127.0.0.1:18726
tailscale serve status
```

复制输出中标记为 `tailnet only` 的 HTTPS 地址，保留端口。若该服务已有其他公网入口，启用 Serve 后那些入口仍然有效。

## Funnel 公网分享

**开启后，播放器接口和 `/settings` 登录页都会暴露在公网。** 先设置强密码，日常听歌使用普通账号。访问端无需安装 Tailscale。首次启用时按提示确认该设备具有 Funnel 权限。

```bash
tailscale funnel --bg --https=10000 http://127.0.0.1:18726
tailscale funnel status
```

复制输出中标记为 `Funnel on` 的 HTTPS 地址。Funnel 支持 `443`、`8443` 和 `10000`，公网流量有带宽限制。高码率播放卡顿时可改用 Serve。

## 连接播放器

1. Serve 用户在已连接 Tailscale 的手机上测试。验证 Funnel 公网访问时，手机关闭 Tailscale 和 Wi-Fi，改用移动网络。
2. 在浏览器打开复制的 HTTPS 地址并追加 `/settings`。确认能看到登录页。
3. 在 Subsonic 或 OpenSubsonic 客户端填写原始 HTTPS 根地址，保留端口，去掉 `/settings` 或 `/rest`。使用音乐服务账号登录，播放一首歌并拖动进度条。

## 关闭入口

`--bg` 让转发在后台运行。只执行与自己创建的入口对应的一组命令。如果改过端口，请同步修改。关闭转发会保留本地音乐服务及数据。

关闭私网入口

```bash
tailscale serve --https=10443 off
tailscale serve status
```

关闭公网入口

```bash
tailscale funnel --https=10000 off
tailscale funnel status
```

确认对应入口已从输出中消失。若只想保留私网访问，还应从未连接 Tailscale 的外部设备确认原公网地址已无法访问。Docker 的宿主机端口映射和其他公网入口需分别检查。

官方参考：[Serve 命令](https://tailscale.com/docs/reference/tailscale-cli/serve) · [Funnel 命令](https://tailscale.com/docs/reference/tailscale-cli/funnel) · [Funnel 使用限制](https://tailscale.com/docs/features/tailscale-funnel)
