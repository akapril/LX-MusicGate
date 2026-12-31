# Node 与 NAS 整站备份

用于更换设备、迁移 Docker 卷或升级前留存整个音乐网关。单个用户迁移歌单可直接使用[个人中心的 JSON 备份](../README.md#歌单与备份)。

**先停服，再备份。** 同一个数据目录只应由一个服务使用。备份前停止所有使用该目录的进程和容器，避免跨账号文件来自不同时间。工具在私有临时目录合并 SQLite 的 WAL 并检查数据库，发现源文件在复制期间变动会中止。请为临时目录预留至少两倍数据量的可用空间。

## 包含哪些数据

- 主账号和额外账号的数据库，包括歌单、订阅、收藏、播放队列和记录。已删除账号遗留在 `users/` 下的数据库也会备份。
- 后台账号、权限、活动记录、`users.key`、洛雪脚本与配置、WebDAV 及授权曲库配置、配对信息、播放与显示设置、发现池、任务、推荐和管理日志。
- 单独保管主账号密码 `MUSIC_PASS`、环境账号 `USERS_JSON`、`.env`、`secret.json`、`.release/`、云端调用凭据和部署配置。它们不会从服务环境或项目根目录写入备份。本地音乐文件、任意额外文件、远端曲库和云数据库也不包含在内。

备份包含敏感凭据和可执行音源。仅恢复可信的备份。命令会提示输入至少 12 个字符的独立口令，创建时输入两遍，终端不回显。自动化可从标准输入传入一行口令。请将口令与归档分开保管，遗忘后无法解密。备份采用 scrypt 派生密钥和 AES-256-GCM 加密校验，文件名建议用 `.lxbackup`，存放到数据目录以外。每次使用新文件名。

## 本地 Node 与源码版 Docker

在仓库根目录执行，需 Node.js 22.13+，建议 Node.js 24。下面以 `npm run setup:node` 启动的实例为例。源码版 Docker 请用 `npm run stop:docker` 和 `npm run setup:docker`，手动部署的实例使用原启动方式。Docker 宿主机没有 Node.js 时可用下节的容器命令，并换成对应的 Compose 文件与项目名。

```bash
npm run stop:node
npm run backup:data -- ./music-01.lxbackup
npm run setup:node
```

默认读取当前目录下的 `data/`。如需指定其他数据卷，使用 `npm run backup:data -- ./music-02.lxbackup /path/to/data`。

恢复到新目录，可在原服务运行时先验证归档。现有目录只允许为空，工具拒绝覆盖原库。

```bash
npm run restore:data -- ./music-01.lxbackup ./restored-data
```

检查还原后的文件及属主，确保服务进程能读写。切换前停止程序，将现有 `data/` 另行改名保留，将 `restored-data/` 改为 `data/`，恢复环境变量，再用原方式启动。若要回滚，停服后换回原目录。

## NAS 预构建镜像与命名卷

使用 [NAS Compose](nas.md) 时，在原项目目录下执行。保留相同的 Compose 项目名和 `.env`。以下示例的宿主机目录 `backups/` 应仅允许备份人员和容器用户（默认 UID 1000）读写。若提示权限不足，请在 NAS 共享目录权限中单独授权。不要将其开放到公网。

```bash
mkdir -m 700 backups
docker compose -f docker-compose.nas.yml stop lx-music-gate
docker compose -f docker-compose.nas.yml run --rm --no-deps \
  -v "$PWD/backups:/backups" lx-music-gate \
  node scripts/data-backup.mjs create /backups/music-01.lxbackup
docker compose -f docker-compose.nas.yml start lx-music-gate
```

恢复时使用一个**未使用过的 Compose 项目名**，让 Compose 创建独立空卷。下面以 `lx-restored` 为例。先执行恢复命令，再启动目标项目，避免服务提前初始化空卷。

```bash
docker compose -p lx-restored -f docker-compose.nas.yml run --rm --no-deps \
  -v "$PWD/backups:/backups:ro" lx-music-gate \
  node scripts/data-backup.mjs restore /backups/music-01.lxbackup /app/data
```

确认恢复成功后再切换。如果在同一台 NAS 使用原端口，先停止原项目。下次更新和重启新项目时，沿用 `-p lx-restored`。

```bash
docker compose -f docker-compose.nas.yml stop lx-music-gate
docker compose -p lx-restored -f docker-compose.nas.yml up -d
```

在 `/settings` 核对账号、音源与任务，分别用主账号和额外账号确认歌单和播放。若需回滚，停止新项目并启动原项目。验证完成前请保留原卷，勿执行 `down -v`。
