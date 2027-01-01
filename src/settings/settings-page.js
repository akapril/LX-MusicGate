import {fillCard} from './fallback-ui.js'
import {systemPanel} from './system-ui.js'
import {auditPanel} from './audit-ui.js'
import {subscribeButton,subscriptionPanel} from './subscription-ui.js'
import {likedSyncCard} from './liked-sync-ui.js'
import {platforms as platformNames} from '../shared/lx-platforms.js'
import {settingsStyles,settingsHeader,settingsTabs,userCard,displayCard,poolCard,diagnosticsHtml} from './settings-components.js'
import {scriptControls} from './script-controls.js'
import {backupCard} from './backup-ui.js'
import {dashboardCard} from './dashboard-ui.js'
import {taskCard} from './task-ui.js'
import {playlistSearchControls} from './source-actions.js'
import {settingsClientJs} from './settings-client.js'

export * from './settings-components.js'

// The panel never evaluates user scripts. Configuration and imports go to the server.
export function settingsPage(nonce) {
  if (typeof nonce !== 'string' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(nonce)) throw Error('Invalid nonce')
  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>LX-MusicGate · 设置</title>
<style nonce="${nonce}">
${settingsStyles}</style>
</head>
<body>
<main class="wrap">
${settingsHeader}
<section id="login" class="card" hidden aria-labelledby="signinTitle">
  <h2 id="signinTitle">登录 LX-MusicGate</h2>
  <form id="signin" method="post">
    <fieldset id="credentials">
      <p class="note">使用与音乐客户端相同的账号登录。主账号为 lx。</p>
      <label for="loginUsername">用户名</label>
      <input type="text" id="loginUsername" name="username" required maxlength="32" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" aria-describedby="loginmsg">
      <label for="password">密码</label>
      <div class="inputwrap pw">
        <input type="password" id="password" name="password" required maxlength="1024" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-describedby="loginmsg">
        <button class="quiet" type="button" id="reveal" aria-label="显示密码" aria-pressed="false">显示</button>
      </div>
    </fieldset>
    <button type="submit" class="primary" id="connect">登录</button>
  </form>
  <p id="loginmsg" role="status" aria-live="polite" hidden></p>
</section>
<section id="panel" hidden aria-label="管理音源">
  ${settingsTabs}
  <section role="tabpanel" id="overview" aria-labelledby="tab-overview" hidden>
    ${dashboardCard}
    <div class="card" id="sourceOverview">
      <h2>当前音源</h2>
      <p id="sourceSummary"></p>
      <small id="searchSummary"></small>
    </div>
  </section>
  <section role="tabpanel" id="users" aria-labelledby="tab-users" hidden>
    ${userCard(false)}
  </section>
  <section role="tabpanel" id="playlists" aria-labelledby="tab-playlists" hidden>
    ${displayCard}
    <fieldset id="playlistEditing">
    <details class="card" id="neteasePanel" open>
      <summary>公开歌单<span id="neteaseStatus">搜索网易云、QQ 音乐和酷狗，或按链接 / ID / UID / 昵称导入</span></summary>
      <fieldset id="subscriptionControls" disabled>
      ${playlistSearchControls}
      <div class="linkbox">
        <input type="text" id="neteaseInput" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="粘贴网易云歌单链接、ID、UID 或输入昵称" aria-label="网易云歌单链接、歌单 ID、用户 UID 或昵称">
      </div>
      <div class="tools">
        <button type="button" class="primary" id="importNetease">导入歌单</button>
        ${subscribeButton}
        <button type="button" id="listNetease">读取公开歌单</button>
      </div>
      <details class="importTips"><summary>使用提示</summary>
        <p class="note" id="importHint">网易云歌单分批匹配导入，支持订阅；读取 UID/昵称后可勾选多选或一键「订阅所选」后台入队。QQ 音乐和酷狗可导入前 100 首。也可直接在播放器搜索 <code>歌单 关键词</code>、<code>QQ歌单 关键词</code>、<code>酷狗歌单 关键词</code> 或 <code>用户歌单 UID/昵称</code>，收藏虚拟专辑即可导入。</p>
      </details>
      <div id="neteaseList" hidden></div>
      <div id="neteaseMessage" role="status" aria-live="polite" hidden></div>
      </fieldset>
    </details>
    </fieldset>
    ${subscriptionPanel}
    ${fillCard}
    ${likedSyncCard}
    ${poolCard}
    ${backupCard}
  </section>
  <section role="tabpanel" id="tasks" aria-labelledby="tab-tasks" hidden>
    ${taskCard}
  </section>
  ${systemPanel}
  ${auditPanel}
 <section role="tabpanel" id="diagnostics" aria-labelledby="tab-diagnostics" hidden>
    <details class="card" id="adminDiagnostics" hidden>
      <summary>Subsonic 协议自检与歌单维护</summary>
      <p class="note">使用当前曲库检查接口，不访问外部音源。</p>
      <div class="tools"><button type="button" id="selfCheck">一键协议自检</button></div>
      <div class="diagTable" id="protocolResults" role="status"></div>
      <h2>近期失败统计</h2>
      <p class="note">按最近 50 条解析日志统计，含重试和实测。列出失败率最高的 10 首歌。</p>
      <div class="tools"><button type="button" id="failureStats">刷新失败统计</button></div>
      <div class="diagTable" id="failedPlatforms" role="status"></div>
      <div class="diagTable" id="failedTracks"></div>
      <h2>失效歌单条目</h2>
      <p class="note">检查所有启用账号的歌单。请先确认本地曲库已挂载，清理只移除歌单中的失效引用。</p>
      <div class="tools">
        <button type="button" id="previewMissing">检查失效歌单条目</button>
        <button type="button" id="cleanupMissing" hidden>清理失效条目</button>
      </div>
      <p class="note" id="cleanupStatus" role="status"></p>
      <div class="diagTable" id="missingItems"></div>
    </details>
    ${diagnosticsHtml}
  </section>
  <section role="tabpanel" id="sources" aria-labelledby="tab-sources">
  <fieldset id="editing">
    <div class="card">
      <section id="lxStreamPanel" aria-label="自定义源在线点播" hidden>
        <label id="lxStreamChoice" class="choice">
          <span><strong>自定义源在线点播</strong><small>搜索与歌单直接调用已保存脚本取链，切换立即保存。</small></span>
          <input type="checkbox" role="switch" id="lxStream" aria-describedby="lxStreamHint"><span class="switch"></span>
        </label>
        <label class="line quality"><strong>播放方式</strong>
          <select id="lxStreamMode" aria-describedby="lxStreamHint">
            <option value="auto">自动选择（按客户端和音源）</option>
            <option value="proxy">服务端代理（推荐，兼容 iOS 客户端）</option>
            <option value="redirect">HTTPS 302 直连</option>
          </select>
        </label>
        <p class="note" id="lxStreamHint">服务端代理支持拖动进度和失败重试。自动模式优先直连部分平台的 HTTPS 音频，拖动进度及识别到的苹果原生播放器使用代理。直连失败时请切回代理。</p>
        <button type="button" id="testLXStream" aria-describedby="lxStreamHint">测试在线解析</button>
        <div id="lxStreamMessage" role="status" aria-live="polite" hidden></div>
      </section>
      <section id="lxSetup" hidden>
        <h2>洛雪音源脚本</h2>
        <p class="note">当前使用其他播放来源。打开编辑器会选中「自定义 LX」，保存前不影响客户端播放。</p>
        <div class="tools"><button type="button" id="configureLX" class="primary">配置洛雪音源</button></div>
      </section>
      <section id="custom" hidden>
        <h2 id="scriptTitle">洛雪音源脚本</h2>
        ${scriptControls(true)}
        <div class="linkbox">
          <input type="url" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" id="url" placeholder="粘贴 HTTP(S) 脚本地址" aria-label="粘贴 HTTP(S) 脚本地址" aria-describedby="urlTip" enterkeyhint="go">
          <button type="button" class="primary" id="import">预览</button>
        </div>
        <small id="urlTip">支持公开 HTTP(S) 直链（256 KiB 以内，不跟随重定向）。</small>
        <div id="profile" aria-live="polite" hidden></div>
        <div class="tools">
          <label class="pick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v4q0 2 2 2h12q2 0 2-2v-4"/></svg>选择 .js 文件<input id="file" type="file" accept=".js,application/javascript,text/javascript"></label>
        </div>
        <textarea id="code" rows="6" aria-labelledby="scriptTitle" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="在此粘贴洛雪音源源码，或从上方导入"></textarea>
        <div class="aux">
          <span id="size">0 / 256 KiB</span>
          <button type="button" class="quiet" id="erase">清空</button>
          <button type="button" class="quiet" id="inspect">识别脚本</button>
        </div>
        <label class="line quality"><strong>播放音质</strong>
          <select id="quality">
            <option value="auto">自动</option>
            <option value="128k">128 kbps</option>
            <option value="320k">320 kbps</option>
            <option value="flac">FLAC</option>
            <option value="flac24bit">FLAC 24-bit</option>
          </select>
        </label>
      </section>
    </div>
    <div class="card">
      <h2 id="scopetitle">搜索范围</h2>
      <p class="note search-note" id="scopenote">开启的平台会收到搜索词。导入脚本不会更改这里的选择。</p>
      <div class="choices" role="group" aria-labelledby="scopetitle" aria-describedby="scopenote">
        ${Object.entries(platformNames).map(([id,name])=>`<label class="choice"><span class="source"><span class="symbol ${id==='tx'?'qq':id}" aria-hidden="true">${id==='tx'?'Q':id==='kg'?'K':name[0]}</span>${name}</span><input type="checkbox" value="${id}" id="${id}" role="switch"><span class="switch"></span></label>`).join('')}
        <div id="extraProviders"></div>
      </div>
    </div>
    <details class="card" id="legacyPanel">
      <summary>旧版与高级选项（模式切换、直连探测、适配器、WebDAV）</summary>
      <div class="card">
        <fieldset>
          <legend>播放来源</legend>
          <div class="modes">
            <label class="option"><input type="radio" name="mode" value="library" id="library"><span class="dot"></span><span><strong>本机曲库优先</strong><small>优先播放服务端的匹配文件</small></span></label>
            <label class="option"><input type="radio" name="mode" value="public" id="public"><span class="dot"></span><span><strong>公版在线优先</strong><small>匹配到公版录音时在线播放，其他曲目使用本机文件</small></span></label>
            <label class="option"><input type="radio" name="mode" value="lx" id="lx"><span class="dot"></span><span><strong>自定义 LX</strong><small>导入洛雪脚本，选择播放音质</small></span></label>
          </div>
        </fieldset>
        <label id="redirectChoice" class="choice">
          <span><strong>公版录音 302 直连</strong><small>切换后立即保存。客户端直接从 Wikimedia 播放已核验的公版录音。</small></span>
          <input type="checkbox" role="switch" id="publicRedirect" aria-describedby="redirectHint"><span class="switch"></span>
        </label>
        <p class="note" id="redirectHint">测试无需开启。在客户端搜索「302」，点《友谊地久天长》〔302 直连〕。下载、POST 请求、本机文件和需登录的曲库保持原方式。</p>
        <div id="redirectMessage" role="status" aria-live="polite" hidden></div>
        <section id="lxRedirectPanel" aria-label="洛雪直连设置" hidden>
          <label id="lxRedirectChoice" class="choice">
            <span><strong>洛雪 302 直连</strong><small>使用已保存的自定义 LX 脚本，仅对已核验的公版录音生效。切换后立即保存。</small></span>
            <input type="checkbox" role="switch" id="lxRedirect" aria-describedby="lxRedirectHint"><span class="switch"></span>
          </label>
          <p class="note" id="lxRedirectHint">只检测原脚本能否取得酷我《友谊地久天长》的 128k 地址。检测会核对文件头，不下载音频，也不使用自动匹配。</p>
          <button type="button" id="testLXRedirect" aria-describedby="lxRedirectHint">检测洛雪直连</button>
          <div id="lxRedirectMessage" role="status" aria-live="polite" hidden></div>
          <label id="lxMatchChoice" class="choice">
            <span><strong>自动匹配可播版本</strong><small>独立于洛雪直连，切换后立即保存。</small></span>
            <input type="checkbox" role="switch" id="lxMatch" aria-describedby="lxMatchHint"><span class="switch"></span>
          </label>
          <p class="note" id="lxMatchHint">洛雪曲目没有可核验的直连地址时，使用相符的已核验公版录音或唯一匹配的本机文件。「仅记录」表示没有可播音频。在客户端直连模式下搜「可播放 友谊地久天长」试播。</p>
          <div id="lxMatchMessage" role="status" aria-live="polite" hidden></div>
        </section>
        <div class="tools">
          <button type="button" id="localExample">本机曲库示例</button>
          <button type="button" id="example">维基取链示例</button>
        </div>
        <details id="webdav">
          <summary>连接自己的 WebDAV 文件库（可选）</summary>
          <p class="note">脚本可读取连接目录里的 JSON 索引。文件库返回的临时 HTTPS 播放地址由服务自动跟随。</p>
          <p id="libraryStatus" class="note" role="status"></p>
          <form id="libraryForm" autocomplete="off">
            <label>HTTPS 根地址<input id="root" type="url" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="https://…/music/"></label>
            <label>账号<input id="username" type="text" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
            <label>密码<input id="libraryPassword" type="password" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
            <div class="tools">
              <button type="submit" id="connectLibrary">连接文件库</button>
              <button type="button" id="disconnectLibrary" hidden>断开连接</button>
            </div>
          </form>
        </details>
      </div>
      <details class="card" id="adapterPanel">
        <summary>洛雪音源适配器<span id="adapterStatus">未启用 · 将已保存的洛雪曲目接入客户端</span></summary>
        <p>用下方「自定义 LX」的脚本和音质，为已保存的洛雪曲目匹配 本机文件、已连接的 WebDAV 文件或受支持的公版录音。</p>
        <p class="note">适配器通过 v1 接口提供可播放的曲目和音频。启用后在客户端搜索「授权曲库」，无需填写服务地址和令牌。</p>
        <label class="choice">
          <span><strong>脚本解析失败时使用 本机文件</strong><small>仅限能唯一匹配的曲目</small></span>
          <input type="checkbox" role="switch" id="adapterFallback"><span class="switch"></span>
        </label>
        <div class="tools">
          <button type="button" id="testAdapter">测试适配</button>
          <button type="button" class="primary" id="connectAdapter">启用适配器</button>
          <button type="button" id="disconnectAdapter" hidden>断开适配器</button>
        </div>
        <p class="note">测试不会保存。没有匹配到曲目时保留现有适配器。适配器操作不改变原音源设置。</p>
        <div id="adapterMessage" role="status" aria-live="polite" hidden></div>
      </details>
      <details class="card" id="servicePanel">
        <summary>自定义授权音乐服务<span id="serviceStatus">未连接 · 展开添加自己的曲库</span></summary>
        <div id="serviceActive" hidden>
          <p id="serviceInfo"></p>
          <small>在客户端搜索「授权曲库」或「授权 歌名」。</small>
          <div class="tools">
            <button type="button" id="refreshService">刷新曲库</button>
            <button type="button" id="disconnectService">断开连接</button>
          </div>
        </div>
        <p class="note">仅连接自有或已授权的曲库。连接后立即保存并启用，独立于下方播放设置。</p>
        <form id="serviceForm" autocomplete="off" novalidate>
          <label>服务根地址<input id="serviceRoot" type="url" required inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="serviceRootTip" placeholder="https://music.example.com"></label>
          <small id="serviceRootTip">公开 HTTPS 地址，限 443 端口。无需添加 /v1/tracks，请勿带账号、查询参数或片段。</small>
          <label>Bearer 令牌<input id="serviceToken" type="password" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="仅粘贴令牌，不含 Bearer 前缀"></label>
          <div class="tools">
            <button type="button" id="testService">测试连接</button>
            <button type="submit" class="primary" id="connectService">连接并启用</button>
          </div>
        </form>
        <div id="serviceMessage" role="status" aria-live="polite" hidden></div>
        <details id="serviceHelp">
          <summary>查看接口约定与示例</summary>
          <pre id="serviceExample">两个接口均需请求头
Authorization: Bearer &lt;token&gt;

GET /v1/tracks
{"tracks":[{"id":"demo","title":"示例","artist":"歌手","duration":120,"format":"mp3","size":1920000}]}

GET /v1/tracks/demo/stream
HEAD /v1/tracks/demo/stream
GET 返回授权文件音频流，HEAD 仅返回响应头。
支持 Range 请求，分段响应为 206 Partial Content。</pre>
          <div class="line"><small id="serviceCopyStatus" role="status"></small><button type="button" class="quiet" id="copyServiceExample">复制示例</button></div>
        </details>
      </details>
    </details>
  </fieldset>
  <div class="console" id="saveConsole">
    <div id="status" role="status" aria-live="polite" hidden></div>
    <div class="line testlabel"><span id="testHint">测试不会保存设置</span><span id="dirty"></span></div>
    <div class="actions">
      <button id="test" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M6 4v16l14-8Z"/></svg>测试音源</button>
      <button class="primary" id="save" type="button">保存设置</button>
    </div>
  </div>
  </section>
</section>
</main>
<script nonce="${nonce}">
${settingsClientJs}
</script>
</body>
</html>`
}
