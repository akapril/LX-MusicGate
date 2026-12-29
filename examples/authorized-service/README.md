# 自定义授权音乐服务示例

这个示例把指定目录中的自有或已获授权的音频提供给音流服务。清单决定哪些文件可以访问。服务只监听本机回环地址，支持整首播放和拖动进度，使用 Node.js 内置模块，无需 npm 安装依赖。

## 在自己的服务器运行

适用于 macOS 或 Linux，建议使用 Node.js 22 或更新版本。进入示例目录后，先运行隔离测试。测试使用临时静音 WAV 文件，结束后自动清理。

~~~sh
node --test server.test.mjs
~~~

首次配置时，在一个新目录中准备曲库并生成随机令牌。以下命令不会打印令牌。请把音频路径替换为你自己的文件，并按实际信息编辑 tracks.json。

~~~sh
umask 077
mkdir -p "$HOME/my-audio-service/audio"
cp tracks.example.json "$HOME/my-audio-service/tracks.json"
cp "/你的路径/授权录音.mp3" "$HOME/my-audio-service/audio/demo.mp3"
node -e 'require("node:fs").writeFileSync(process.argv[1],require("node:crypto").randomBytes(32).toString("hex"),{mode:0o600,flag:"wx"})' "$HOME/my-audio-service/token"
~~~

启动服务，默认监听 http://127.0.0.1:18736 。末尾可以加端口号。

~~~sh
node server.mjs "$HOME/my-audio-service/audio" "$HOME/my-audio-service/tracks.json" "$HOME/my-audio-service/token"
~~~

将自己的公网 HTTPS 443 域名反向代理到本机端口，保留 Authorization、Range、Content-Range、Content-Length 及响应状态码。关闭缓存、压缩、跳转及凭据日志。请勿公开音频目录、令牌或清单文件。若使用路径前缀（如 /library/），反向代理应去掉此前缀后转发。

在音流服务的设置页展开「自定义授权音乐服务」，根地址填 https://music.example.com 或带前缀的 https://music.example.com/library/ 。用本机编辑器查看 token 文件，将内容粘贴到令牌框，省略 Bearer 前缀。点击「测试连接」和「连接并启用」，随后在音流搜索「授权曲库」。更改文件或清单后重启示例服务，再在设置页刷新曲库。更换令牌后需重新输入并连接。

## 接口约定

两个接口都需要以下请求头。缺失或错误时返回 401。

~~~http
Authorization: Bearer <你的令牌>
~~~

### GET /v1/tracks

返回 200 和 application/json。示例服务根据文件实际字节数填写 size，示例中的数字仅用于展示。

~~~json
{
  "tracks": [
    {
      "id": "demo",
      "title": "示例",
      "artist": "歌手",
      "duration": 120,
      "format": "mp3",
      "size": 1920000,
      "album": "示例专辑",
      "year": 2026,
      "bitRate": 128,
      "links": [{"source": "kw", "sourceId": "12345"}]
    }
  ]
}
~~~

- 清单和接口响应均不超过 4 MiB，最多 5000 首。每首曲目的文件名固定为 id.format，例如 demo.mp3，直接放在音频目录下。使用普通文件，避免符号链接或硬链接。
- id 唯一且稳定，使用 1 至 100 位英文字母、数字、下划线或短横线。title、artist 必填，album 可选，均为 1 至 256 个字符。duration 是 1 至 86400 的整数秒。size 是正整数字节数，在接口响应中必填。
- format 使用小写。mp3、m4a、flac、ogg、opus、wav、aac 对应的 Content-Type 依次为 audio/mpeg、audio/mp4、audio/flac、audio/ogg、audio/ogg、audio/wav、audio/aac。
- year 和 bitRate 可选，范围分别为 1000 至 9999 和 1 至 100000，码率单位为 kbps。
- links 可省略，每首最多 10 项。填写已有歌单中的平台和曲目 ID，可把该条目对应到本服务的文件。source 可为 kw（酷我）、kg（酷狗）或 tx（QQ 音乐），sourceId 是 1 至 160 位英文字母、数字、下划线或短横线组成的字符串。每个组合在整份清单中只能出现一次。关联仅用于匹配，示例不会向平台请求音频。

### GET 或 HEAD /v1/tracks/demo/stream

完整请求返回 200，包含 Content-Type、Content-Length 和 Accept-Ranges: bytes。GET 直接返回原文件字节，HEAD 只返回响应头。请求头 Range: bytes=0-4095 对应的分段响应示例如下。

~~~http
HTTP/1.1 206 Partial Content
Content-Type: audio/mpeg
Accept-Ranges: bytes
Content-Length: 4096
Content-Range: bytes 0-4095/1920000
~~~

仅支持单段范围。无效或越界范围返回 416 和 Content-Range: bytes */1920000（总长度按实际字节数填写）。未知曲目返回 404。文件被替换或修改后须重启示例服务重新加载。
