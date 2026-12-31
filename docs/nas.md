# 在 NAS 上运行 LX-MusicGate

适合支持 Docker Compose v2 的 64 位 NAS（Linux amd64、arm64）。NAS 保持在线，手机可直接连接 NAS 上的音乐网关。使用洛雪在线音源时，无需挂载音乐目录、常开电脑或配置云服务。

> 已通过 `npm run setup:docker` 或 `docker-compose.yml` 部署的用户请沿用原命令更新。原版使用宿主机 `./data`，下方 NAS 版使用独立数据卷。切换前请先[备份和恢复](backup.md)。

## 首次部署

1. 在 NAS 建立独立目录。源码构建需要完整仓库，使用预构建镜像请下载 [docker-compose.nas.yml](../docker-compose.nas.yml) 和 [nas-compose.sh](../scripts/nas-compose.sh)，将后者放在项目的 `scripts/` 目录。
2. 在该目录新建权限为 `600` 的 `.env`。用密码管理器生成独立强密码，写入 `MUSIC_PASS`。不要直接使用示例中的空值。
3. 选择下方一种方式启动。两种方式都使用项目目录名生成 Compose 项目名，请保持目录名和项目名不变。使用 NAS 的容器管理界面时，请在项目中设置同名环境变量。

```dotenv
MUSIC_PASS=
LX_DOCKER_BIND=127.0.0.1
LX_DOCKER_PORT=18726
```

### 方式一，使用已发布镜像

此方式要求维护者已[发布镜像](#发布镜像)，并且 NAS 具有拉取权限。默认拉取 `ghcr.io/akapril/lx-musicgate:latest`，Docker 按 NAS 处理器架构选择镜像。在群晖 Container Manager、威联通 Container Station 或飞牛的 Compose 项目中，也可以导入同一份 NAS 配置并启动。

```bash
sh scripts/nas-compose.sh up -d --pull always
```

升级前先备份，再重复上面的命令。要指定自己的镜像或固定版本，在 `.env` 设置 `LX_NAS_IMAGE`，例如将标签改为 `sha-<完整提交哈希>`。如需回退，指定已发布的旧标签并重新部署。镜像回退不会还原之前的业务数据。

### 方式二，从源码构建

在仓库根目录运行以下命令。首次构建会下载 Node.js 基础镜像、依赖和 FFmpeg，宿主机无需安装 Node.js。

```bash
sh scripts/nas-compose.sh --source up -d --build
```

源码更新后重复运行即可。使用此方式时，执行备份文档中的 Compose 命令也要在 `-f docker-compose.nas.yml` 之后添加 `-f docker-compose.nas.build.yml`，以复用本地镜像。

群晖旧版 Docker 可按宿主机架构直接构建，无需安装 Buildx。NAS 源码构建优先从中科大镜像下载 FFmpeg 和依赖，下载失败后尝试 Debian 官方源。要只用官方源，设置 `DEBIAN_MIRROR=deb.debian.org`。npm 镜像可通过 `LX_NPM_REGISTRY` 单独指定，见 [.env.example](../.env.example)。首次安装的解包和写盘可能耗时较长，已有可用镜像时建议采用方式一。

## Docker 地址池耗尽

上面的脚本先使用 Docker 默认网络。仅当启动明确报告 IPv4 地址池耗尽时，脚本检查 NAS 路由和已有 Docker 子网，在 `10.0.0.0/8` 内选择一个无重叠的 `/29` 候选网段，保存到项目下的 `docker-compose.nas.local.yml` 并重试一次。不会删除网络、修改 Docker 全局设置或切换数据卷。无法读取路由或没有可用候选时停止。

保留该文件，后续启动、更新和重建继续使用相同命令。直接执行 Compose 命令（包括备份和恢复）时，在所有 `-f` 参数末尾追加 `-f docker-compose.nas.local.yml`。异机迁移或另建恢复项目时，请重新选择可用网段。

仅使用图形界面时可直接导入主配置。若遇到 `could not find an available, non-overlapping IPv4 address pool`，在项目配置顶层补充以下内容，将示例换成与局域网、VPN 和已有 Docker 网络均不冲突的网段。

```yaml
networks:
  default:
    ipam:
      config:
        - subnet: 10.244.186.224/29
```

## 连接播放器

在 NAS 上检查服务。启动后等待状态变为 `healthy`。端口或绑定地址有改动时，请同步替换下方地址。

```bash
sh scripts/nas-compose.sh ps
curl -fsSI http://127.0.0.1:18726/settings
```

- **仅通过 Tailscale 使用**　默认端口只绑定到 NAS 本机。在 NAS 宿主机上运行 `tailscale serve --bg --https=10443 http://127.0.0.1:18726`。手机登录同一 Tailscale 网络，使用命令输出的 HTTPS 根地址。公网分享和关闭方式见 [Tailscale 指南](tailscale.md)。
- **从局域网访问**　可将 `LX_DOCKER_BIND` 设为 NAS 的局域网 IPv4 地址并重新部署。此时改用该地址检查服务。如需同时保留宿主机回环访问，可设为 `0.0.0.0`，这会在所有 IPv4 接口上发布端口。请用防火墙限制来源，不要把明文 HTTP 端口映射到公网。
- **首次登录**　浏览器打开服务地址下的 `/settings`，用 `lx` 和 `MUSIC_PASS` 登录，导入自己有权使用的洛雪脚本。播放器中填写相同的服务器根地址，保留端口，不追加 `/settings` 或 `/rest`。

容器无法直接读取 NAS 宿主机的网络和 Tailscale 状态。以下变量可选，仅供管理员在后台查看。填写已经配置好的根地址，不含路径和登录信息。设置这些值不会创建转发或开放端口。

| 变量 | 地址格式 |
| --- | --- |
| `LX_LAN_URL` | `http://192.168.1.10:18726` |
| `LX_TAILSCALE_URL` | `https://nas.example.ts.net:10443` |
| `LX_FUNNEL_URL` | `https://nas.example.ts.net:10000` |

## 持久化与权限

NAS 镜像默认以 `node` 用户（UID 和 GID 均为 1000）运行。Compose 将项目的 `lxmg-data` 命名卷挂载到 `/app/data`，账号、歌单和音源等数据随卷保留。`.env` 需单独妥善保管。重建容器时继续使用同一个项目。不要执行 `down -v` 或在管理界面勾选删除数据卷。

若改为绑定宿主机目录，先创建专用目录并授予 UID 1000 读写权限。首次启动提示 `EACCES` 时检查目录和 NAS 的 ACL，避免对整个共享目录开放写权限。原有 `docker-compose.yml` 默认沿用 root 以兼容旧数据；确认 `./data` 及其中的文件可读写后，可以设置 `LX_DOCKER_USER=1000:1000`。

## 发布镜像

维护者在 GitHub Actions 手动选择 **NAS image**，从 `main` 运行。默认只构建两个架构并在断网容器内检查非 root 用户、数据卷写入和 QuickJS 加载，勾选 `Publish latest and the commit tag to GHCR` 才会发布 `latest` 和 `sha-<完整提交哈希>`。镜像名称取自当前仓库的小写名称。首次发布后检查 GHCR 包的可见性，私有包需要先在 NAS 登录。Fork 用户请设置自己的 `LX_NAS_IMAGE`。

日常推送、拉取请求和项目的一键部署命令都不会触发该工作流。
