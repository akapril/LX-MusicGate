import {scriptControlsStyles} from './script-controls.js'

export const settingsStyles=`
${scriptControlsStyles}
#neteaseList{max-height:min(55vh,32rem);overflow:auto}
#neteaseList>.line:first-child{position:sticky;top:0;z-index:1;background:var(--card);padding:6px 0;margin-top:0;border-bottom:1px solid var(--rule)}
#neteaseList .line{margin:8px 0;gap:6px}
#neteaseList span{flex:1;min-width:0}
#neteaseList button{flex:none;padding:8px 12px;font-size:14px}
.importTips{margin:8px 0;font-size:13px;color:var(--muted)}
.importTips summary{cursor:pointer;user-select:none}
.displayGroup{padding-bottom:8px;margin-bottom:8px;border-bottom:1px solid var(--rule)}
#subscriptionMessage,#likedSyncMessage{margin-top:10px}
#retryLikedSync{margin-top:8px}
#subscriptionBackground{margin-top:8px}
#subscriptionMessage[data-kind=err],#likedSyncMessage[data-kind=err]{background:var(--alert);color:var(--danger)}
#mySubscriptions{position:relative}
#mySubscriptions summary{padding-right:24px}
#reloadSubscriptions{margin-bottom:10px;font-size:14px}
.subToolbar{flex-wrap:wrap;gap:8px;margin-bottom:10px}
.subToolbar input[type=search]{flex:1;min-width:140px}
.subToolbar select{flex:none;min-height:44px;padding:8px 12px;border:1px solid var(--rule);border-radius:12px;background:var(--panel);font-size:14px}
.subPager{margin-top:12px;justify-content:space-between;align-items:center}
.subPager small{margin:0;text-align:center}
#subscriptionList article{padding:14px;border-radius:12px;background:var(--entry)}
#subscriptionList article+article{margin-top:10px}
#subscriptionList .line span{white-space:nowrap;font-size:13px;color:var(--brand)}
#subscriptionList small{margin-top:5px;font-size:13px}
#subscriptionList .syncDates{display:grid;gap:2px 16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr))}
#subscriptionList time{white-space:nowrap;font-variant-numeric:tabular-nums}
#subscriptionList p,#subscriptionList [data-status=error] .line span,#subscriptionList [data-status=conflict] .line span{color:var(--danger)}
#subscriptionList .tools{margin:10px 0 0}
@media(min-width:600px){#subscriptionList .tools>*{flex:none}}
#backupPreview{margin-top:16px;padding-top:14px;border-top:1px solid var(--rule)}
#backupCounts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;font-size:14px;color:var(--muted)}
#backupCounts dd{margin:0;color:var(--ink);font-size:19px;font-weight:600;font-variant-numeric:tabular-nums}
#backupMessage[data-kind=err]{background:var(--alert);color:var(--danger)}
#diagnostics,#diagnostics .card{min-width:0}
#playbackStats{margin-top:14px;font-size:14px;color:var(--muted)}
#playbackStats dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px 8px;margin:0}
#playbackStats dd{margin:2px 0 0;font-size:19px;font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums}
@media(max-width:600px){#playbackStats dl{grid-template-columns:repeat(2,minmax(0,1fr))}}
.diagTable{overflow:auto;max-height:55vh;margin-top:16px;font-size:14px;color:var(--muted)}
.diagTable table{width:100%;border-collapse:collapse;text-align:left}
.diagTable th,.diagTable td{padding:10px 8px;border-bottom:1px solid var(--rule);overflow-wrap:anywhere;min-width:6em}
.diagTable th{position:sticky;top:0;background:var(--entry);color:var(--ink)}
.diagTable td:last-child{min-width:10em}
#healthStatus{color:var(--brand);font-size:14px}

:root{color-scheme:light;--paper:#f2f5f4;--panel:#fff;--ink:#182c2d;--muted:#54686c;--rule:#dce6e3;--brand:#006a58;--tint:#e9f6f0;--danger:#a03231;--alert:#fff0ed;--entry:#f7f9f9;--lift:0 3px 16px #18353305;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);background:var(--paper);font-size:16px;-webkit-text-size-adjust:100%}
*{box-sizing:border-box}
[hidden]{display:none!important}
body,h1,h2,p,fieldset{margin:0}
body{line-height:1.55}
button,input,textarea,select{font:inherit;color:inherit}
button,.pick{appearance:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:9px 16px;font-weight:600;background:var(--panel);border:1px solid var(--rule);border-radius:12px;font-size:15px;transition:background .15s,border-color .15s;-webkit-tap-highlight-color:transparent}
button:hover,.pick:hover{background:var(--entry);border-color:var(--brand)}
button:disabled,:disabled .pick{opacity:.55;cursor:wait}
button:active,.pick:active{transform:translateY(1px)}
:focus-visible,.pick:focus-within{outline:3px solid #22ac9a80;outline-offset:3px}
svg{width:19px;height:19px;flex:none}
.wrap{width:min(100% - 32px,820px);margin:auto;padding-top:max(env(safe-area-inset-top),24px);padding-bottom:max(24px,env(safe-area-inset-bottom))}
header,.line,.choice,.option,.actions,.aux,.tools,.linkbox{display:flex;align-items:center;gap:12px}
header,.line,.choice,.aux{justify-content:space-between}
header{padding:8px 0 24px}
.brand{display:flex;align-items:center;gap:13px}
.badge{display:grid;place-items:center;width:47px;height:47px;border-radius:15px;background:linear-gradient(150deg,#108677,#004740);color:#f5fffa;box-shadow:0 4px 10px #00624a17}
.badge svg{width:31px;height:31px}
h1{font-size:25px;letter-spacing:.02em;line-height:1.25}
h2,legend{font-size:17px;font-weight:650;line-height:1.5;letter-spacing:.01em;padding:0}
.caption{margin-top:4px;font-size:13px;letter-spacing:.01em}
.muted,.caption,.note,small{color:var(--muted)}
.note,small{font-size:14px}
small{display:block;margin-top:2px}
.card,.console{background:var(--panel);border:1px solid var(--rule);border-radius:20px;box-shadow:var(--lift);padding:21px 23px;margin-bottom:16px}
#login,#loginCard{max-width:440px;margin:clamp(18px,10svh,100px) auto 0}
#login p.note{margin:6px 0 23px}
#loginUsername{margin-bottom:16px}
#login label,#loginCard label{font-size:14px;display:block;margin-bottom:7px;font-weight:600}
#login button.primary,#loginCard button.primary{width:100%;margin-top:18px}
.inputwrap{position:relative}
.inputwrap input{padding-right:58px}
.inputwrap button{position:absolute;top:1px;right:1px;margin:0}
input[type=password],input[type=text],input[type=url],textarea,select{display:block;min-width:0;background:var(--entry);border:1px solid var(--rule);border-radius:11px;padding:10px 12px;width:100%;line-height:1.5;font-size:16px}
input:focus,textarea:focus{border-color:var(--brand)}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:.92}
.pw input{padding-right:58px}
.primary{color:white;border-color:#006756;background:#006756}
.primary:hover{background:#005244}
.quiet{border:0;background:transparent;padding:8px 12px;color:var(--brand);font-weight:500}
#logout{margin-right:-8px}
#session[data-on]{color:var(--brand);overflow-wrap:anywhere}
#session[data-on]::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:#20ad78;margin:0 6px 1px 0}
#status,#loginmsg,#serviceMessage,#adapterMessage,#redirectMessage,#lxRedirectMessage,#lxMatchMessage{border-radius:12px;white-space:pre-line;overflow-wrap:anywhere;padding:11px 13px;font-size:14px;background:var(--tint);color:var(--brand)}
#status[data-kind=err],#loginmsg[data-kind=err],#serviceMessage[data-kind=err],#adapterMessage[data-kind=err],#redirectMessage[data-kind=err],#lxRedirectMessage[data-kind=err],#lxMatchMessage[data-kind=err]{background:var(--alert);color:var(--danger)}
#status{margin-bottom:12px}
#loginmsg{margin-top:14px}
fieldset{border:0;padding:0;min-width:0}
.search-note{padding-top:5px;margin-bottom:10px}
.chartOptions{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));column-gap:20px;margin-bottom:16px}
#userList .tools,#userCard .tools{flex-wrap:wrap;overflow-wrap:anywhere}
#userCard input{flex:1 1 160px;min-width:0}
#extraProviders{display:contents}
.choice{position:relative;min-height:55px;cursor:pointer;padding:8px 0}
.choice + .choice{border-top:1px solid var(--rule)}
.choice:last-child{margin-bottom:-9px}
.source{display:flex;align-items:center;gap:11px;font-weight:550}
.symbol{width:29px;height:29px;display:grid;place-items:center;border-radius:9px;line-height:1;background:#fff2d3;color:#7e5300;font-weight:750;font-size:15px}
.qq{background:#e3f8ea;color:#116c48}
.kg{background:#e1effe;color:#1668a8}
input[type=checkbox],input[type=radio]{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.switch{width:44px;height:26px;background:#b2bdbc;border-radius:16px;border:1px solid transparent;padding:2px;flex:none;transition:background .18s}
.switch:before{content:"";display:block;background:white;border-radius:50%;width:20px;height:20px;box-shadow:0 1px 3px #10212c33;transition:transform .18s}
input:checked + .switch{background:#00816a}
input:checked + .switch:before{transform:translateX(18px)}
input:focus-visible + .switch,.option:has(input:focus-visible){outline:3px solid #22ac9a80;outline-offset:3px}
.option{position:relative;border-radius:13px;border:1px solid var(--rule);padding:13px 14px;cursor:pointer;line-height:1.45;margin-top:10px}
.option:has(input:checked){border-color:var(--brand);background:var(--tint)}
.dot{display:grid;place-items:center;border-radius:50%;border:1.5px solid #8ba09d;width:19px;height:19px;flex:none}
input:checked + .dot{border-color:var(--brand)}
input:checked + .dot:before{content:"";display:block;width:11px;height:11px;border-radius:50%;background:var(--brand)}
strong{font-weight:600}
#redirectChoice,#lxRedirectChoice,#lxMatchChoice{margin-top:12px;border-top:1px solid var(--rule);padding-top:13px}
#legacyPanel{padding:16px 20px}
#legacyPanel>summary{font-size:15px;color:var(--muted)}
#legacyPanel[open]>summary{margin-bottom:12px}
#legacyPanel .card{box-shadow:none;background:var(--entry);padding:16px}
#legacyPanel .modes{margin-bottom:12px}
#lxStreamPanel{margin-bottom:4px}
#custom{border-top:1px solid var(--rule);margin-top:14px;padding-top:14px}
#custom .note{margin-top:6px}
.tools{margin:14px 0 10px;gap:9px;flex-wrap:wrap}
.tools>*{flex:auto;font-size:14px;padding:9px 12px}
.pick{position:relative;overflow:hidden}
.pick input{position:absolute;opacity:0;inset:0;width:100%;height:100%;cursor:pointer}
textarea{resize:vertical;min-height:144px;max-height:55svh;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;line-height:1.52;tab-size:2}
.aux{margin-top:6px;font-size:13px;color:var(--muted)}
.aux button{font-size:14px;min-height:40px;margin-right:-10px}
details{margin-top:4px;font-size:14px}
summary{color:var(--brand);font-weight:550;cursor:pointer;padding:9px 0}
.linkbox{gap:7px;margin:3px 0 7px}
.linkbox button{white-space:nowrap}
#playlistSource{width:auto;flex:none;padding-inline:7px}
@media(max-width:480px){#neteaseSearch{flex-wrap:wrap}#neteaseQuery{flex:1 1 140px}#searchNetease{flex:1 0 auto}}
#profile{padding:12px 14px;background:var(--tint);border-radius:12px;overflow-wrap:anywhere;margin:12px 0}
#profile strong{color:var(--brand)}
#custom h2{margin-bottom:9px}
#custom .aux{gap:4px;flex-wrap:wrap}
#custom .aux button{margin:0;padding:6px}
#size{margin-right:auto}
#quality{width:auto;max-width:63%;padding-right:7px}
.quality{margin:10px 0 14px}
#webdav{margin-top:14px;border-top:1px solid var(--rule);padding-top:5px}
#webdav summary{font-size:15px}
#libraryForm label,#serviceForm label{display:block;margin-top:10px}
#libraryForm input,#serviceForm input{margin-top:4px}
#libraryStatus{overflow-wrap:anywhere}
#libraryForm .tools,#servicePanel .tools,#adapterPanel .tools{margin-bottom:0}
#servicePanel,#adapterPanel{margin-top:0}
#servicePanel>summary,#adapterPanel>summary{font-size:17px;font-weight:650;line-height:1.5;color:var(--ink);padding:0}
#serviceStatus,#adapterStatus{font-size:14px;font-weight:500;color:var(--brand);display:block;margin-top:5px}
#servicePanel[open]>summary,#adapterPanel[open]>summary{margin-bottom:12px}
#servicePanel[open] #serviceStatus:not([data-on]),#adapterPanel[open] #adapterStatus:not([data-on]){display:none}
#adapterPanel .choice{margin:8px 0;border-block:1px solid var(--rule)}
#adapterPanel .note{margin-top:6px}
#serviceInfo{overflow-wrap:anywhere;color:var(--brand);font-weight:550}
#serviceActive{background:var(--tint);padding:12px 14px;border-radius:12px;margin-bottom:14px}
#serviceActive small{color:var(--ink);margin-top:5px}
#serviceActive .tools{margin-top:8px}
#serviceMessage,#adapterMessage,#redirectMessage,#lxRedirectMessage,#lxMatchMessage,#testLXRedirect{margin-top:12px}
#serviceHelp{margin-top:14px;border-top:1px solid var(--rule);padding-top:4px}
#serviceExample{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;background:var(--entry);padding:12px;border-radius:12px;-webkit-user-select:all;user-select:all}
#copyServiceExample{flex:none}
#status{max-height:23svh;overflow:auto}
.console{position:sticky;bottom:0;padding:15px 20px max(env(safe-area-inset-bottom),15px);box-shadow:0 -6px 23px #20403a0c;z-index:2}
.actions>*{flex:1;white-space:nowrap}
.testlabel{font-size:13px;color:var(--muted);margin-bottom:10px}
#dirty{color:var(--brand);font-weight:600;white-space:nowrap}
footer{font-size:13px;color:var(--muted);text-align:center}
@media(min-width:730px){header{padding-top:25px}.modes{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.option{align-items:flex-start;gap:9px}.dot{margin-top:2px}.option small{margin-top:6px}.choices{display:flex;flex-wrap:wrap;align-items:center;gap:4px 18px}.choice{flex:1 0 145px}.choice + .choice{border:0}.choice:last-child{margin-bottom:0}.search-note{margin-bottom:3px}}
@media(max-width:480px){.wrap{width:calc(100% - 26px)}header{padding:4px 3px 18px}.card,.console{padding:16px;border-radius:17px;margin-bottom:12px}.option{padding:11px;gap:11px}.console{padding-bottom:max(env(safe-area-inset-bottom),14px)}.actions{gap:8px}.actions button{padding:10px 6px}h1{font-size:23px}.testlabel{font-size:12px}.line{gap:5px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
:root{--paper:#f5f7f8;--ink:#183032;--rule:#dfe7e6;--tint:#ddf3eb;--lift:0 2px 4px #102e2904;--bar:#8bcec2}
:root[data-theme=dark]{color-scheme:dark;--paper:#10191c;--ink:#e8f3ef;--panel:#192629;--muted:#acc0c2;--brand:#74dcc4;--tint:#173d37;--entry:#132024;--rule:#304447;--danger:#ffbcb5;--alert:#452528;--bar:#338d82}
[data-theme=dark] .primary{background:#007662}
[data-theme=dark] .symbol{filter:brightness(.85)}
[data-theme=dark] #themeToggle svg:first-child,:root:not([data-theme=dark]) #themeToggle svg:last-child{display:none}
.wrap{width:min(100% - 56px,1272px);padding-top:env(safe-area-inset-top,0px)}
header{padding:22px 0;margin:0 0 28px;border-bottom:1px solid var(--rule);gap:4px}
.brand{gap:11px;min-width:0}
.brand>div{min-width:0}
.badge{width:40px;height:40px;border-radius:12px;flex:none}
.badge svg{height:25px;width:25px;stroke-width:2.5}
h1{font-size:20px;font-weight:720;letter-spacing:-.5px}
.caption{margin-top:2px;font-size:12px}
.headerActions{display:flex;flex:none;gap:4px}
.headerActions button{color:var(--muted);min-width:42px}
.headerActions button:hover{color:var(--brand);background:var(--tint)}
#logout{margin:0}
#main,#panel{display:grid;grid-template-columns:202px minmax(0,1fr);gap:0 clamp(20px,3vw,46px);align-items:start}
nav{position:sticky;top:20px;grid-area:1/1/3;z-index:4}
[role=tablist]{display:grid;gap:6px}
[role=tab]{padding:13px 17px;gap:14px;justify-content:flex-start;background:transparent;border:0;color:var(--muted);font-weight:540;font-size:15px}
[role=tab]:hover{background:var(--panel)}
[role=tab][aria-selected=true]{color:var(--brand);background:var(--tint);font-weight:680}
.sectionTitle,[role=tabpanel]{grid-column:2;min-width:0;overflow-wrap:anywhere}
.sectionTitle h2{font-size:24px;margin:4px 0 22px;letter-spacing:-.03em}
#menuToggle{display:none}
.card,.console{border-radius:16px}
.card .card{box-shadow:none}
#lxSetup .note{margin-top:8px}
#system .systemNumbers{display:grid;gap:14px;margin:6px 0 10px;grid-template-columns:repeat(2,minmax(0,1fr))}
#system .systemNumbers label{min-width:0}
#system input[type=number]{display:block;width:100%;margin-top:8px;min-height:44px;background:var(--entry);color:var(--ink);border:1px solid var(--rule);border-radius:10px;padding:10px 12px;font:inherit}
#system .line select{width:auto;max-width:50%}
#system label.line{margin:12px 0}
#system .choice small{display:block;margin-top:4px}
#system .tools{margin-top:16px;flex-wrap:wrap}
#system .tools button{white-space:normal}
#system [role=status]{color:var(--brand)}
#system [role=status][data-kind=error]{color:var(--danger)}
#system [role=status]:empty{display:none}
#auditRows article{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--rule);padding:15px 0}
#auditRows{margin-top:16px}
#auditRows small{display:block;margin-top:4px;font-variant-numeric:tabular-nums}
#auditRows .tag{flex:none;background:var(--tint);color:var(--brand);border-radius:8px;padding:4px 9px}
#auditRows .failed{color:var(--danger);background:var(--entry)}
#auditFilter{width:auto}
.dashBar,.metric,.hourly,.tag,#serviceSnapshot,#dashboardIssues,.dashLink{font-variant-numeric:tabular-nums}
.dashBar{display:flex;align-items:center;gap:12px;justify-content:flex-end;margin:-62px 0 16px;color:var(--muted);font-size:13px}
.dashBar button{font-size:14px}
.dashBar button svg{width:16px;height:16px}
.dashMetrics,.dashGrid{display:grid;gap:16px;margin-bottom:16px;grid-template-columns:repeat(4,minmax(0,1fr))}
.dashGrid{grid-template-columns:minmax(0,1.6fr) minmax(294px,1fr)}
.dashGrid .card,.metric{min-width:0;margin:0}
.metric{display:grid;grid-template-columns:minmax(0,1fr) auto;align-content:start;text-align:left;gap:4px;color:var(--muted);font-size:14px;font-weight:500;padding:18px 20px;transition-property:border-color}
.metric strong{color:var(--ink);font-size:clamp(24px,2.45vw,32px);letter-spacing:-.035em;line-height:1.3;grid-column:1/-1}
.metric svg{width:31px;height:31px;padding:6px;background:var(--tint);color:var(--brand);border-radius:10px}
.metric small{grid-column:1/-1;font-size:12px}
.metric:hover{background:var(--panel);border-color:var(--brand)}
.hourly{display:flex;flex-direction:column}
.hourly .muted,.hourly small,#hourReading,.tag{font-size:12px}
#playPeriod,#perfMetric{width:auto;font-size:14px;padding:6px 10px}
#hourReading,#perfReading{color:var(--brand);margin:7px 0 18px;min-height:19px}
#hourChart{flex:1;min-height:146px;display:flex;flex-direction:column;margin-bottom:10px}
:is(#hourChart,#perfChart) svg{min-height:120px;height:100%;width:100%;flex:1;background:repeating-linear-gradient(to top,var(--rule) 0px,var(--rule) 1px,transparent 1px,transparent 25%)}
:is(#hourChart,#perfChart) rect{fill:var(--bar)}
:is(#hourChart,#perfChart) rect:is(.peak,[data-current]){fill:var(--brand)}
:is(#hourChart,#perfChart) rect.empty{fill:var(--rule)}
:is(#hourChart,#perfChart) div{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:6px}
.tag{display:inline-flex;gap:6px;align-items:center;border-radius:20px;background:var(--tint);color:var(--brand);font-weight:600;padding:4px 10px}
.tag:not(:empty)::before{content:'';width:6px;height:6px;border-radius:100%;background:#1eaf87}
#serviceSnapshot{display:grid;grid-template-columns:1fr auto;gap:10px;font-size:14px;margin:20px 0;min-height:142px}
#accessLinks>div{display:grid;grid-template-columns:minmax(112px,auto) minmax(0,1fr) auto;gap:10px;align-items:center;margin:10px 0}
#accessLinks span{color:var(--muted);font-size:14px}
#accessLinks input{min-width:0;font-size:14px}
#accessCard .line{flex-wrap:wrap}
@media(max-width:600px){#accessLinks>div{grid-template-columns:minmax(0,1fr) auto;gap:4px 8px}#accessLinks span{grid-column:1/-1}}
#serviceSnapshot dt,#dashboardIssues{color:var(--muted)}
#serviceSnapshot dd{margin:0;text-align:right;font-weight:600}
.dashLink{display:flex;justify-content:flex-start;gap:12px;color:var(--brand);font-size:14px;padding:14px 0 3px;border:0;border-top:1px solid var(--rule);width:100%;background:transparent;border-radius:0;text-align:left}
.dashLink svg:last-child{margin-left:auto;width:15px}
.dashLink:hover{text-decoration:underline}
#dashboardIssues{font-size:14px;margin-top:12px}
#dashboardIssues button{color:var(--danger);min-height:40px;padding:10px 0}
#dashboardIssues button:after{content:'›';font-size:18px;margin-left:auto}
.welcome .dashLink{min-height:60px;padding:12px 0}
.welcome .note{margin-bottom:20px}
#userList article{display:flex;flex-wrap:wrap;align-items:center;gap:12px;justify-content:space-between;padding:15px 0;border-top:1px solid var(--rule)}
#userList article .tools{margin:0}
#userList article .userDetails{flex:1 1 190px;min-width:0}
#userList article:not([data-state=active]) strong{color:var(--muted)}
#userList article [data-danger]{color:var(--danger)}
#userList button{min-height:40px}
#userList .userRights{width:100%;padding:14px;border-radius:12px;background:var(--entry)}
#userList .userRights button{margin-top:12px}
#userList .userRights .chartOptions{margin:0 0 12px}
#userCard>p{margin:12px 0}
#userList .userDetails span,.taskStatus{display:inline-block;padding:3px 9px;font-size:12px;border-radius:16px;color:var(--brand);background:var(--tint);white-space:nowrap}
#userList [data-state=disabled] .userDetails span,.taskRow[data-status=paused] .taskStatus{background:var(--entry);color:var(--muted)}
#userList [data-state=reset] .userDetails span,.taskRow:is([data-status=error],[data-status=conflict]) .taskStatus,#taskNotice[data-kind=err]{color:var(--danger);background:var(--alert)}
#taskNotice{font-size:14px;margin-top:12px;padding:10px 14px;background:var(--tint);color:var(--brand);border-radius:10px}
#perfCard{font-variant-numeric:tabular-nums}
#perfCard .line{flex-wrap:wrap}
#perfCard small,#perfReading{font-size:12px}
#perfStats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:16px 0;font-size:12px;color:var(--muted)}
#perfStats strong{display:block;color:var(--ink);font-size:18px;margin-top:3px}
#perfChart{margin-bottom:10px}
#perfChart svg{display:block;min-height:0;height:86px}
@media(max-width:960px){#perfStats{grid-template-columns:repeat(2,minmax(0,1fr))}}
#taskList{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,355px),1fr));align-items:start}
.taskRow{margin:0;min-width:0}
.taskRow h3{margin:0;font-size:16px}
.taskRow .taskStats,.taskRow .syncDates{display:flex;flex-wrap:wrap;gap:0 14px;margin:12px 0}
.taskRow .tools{margin-bottom:0}
.taskRow .tools button{flex:none}
.taskHistory{border-top:1px solid var(--rule);margin-top:16px}
.taskHistory summary{font-size:14px;padding:12px 0 0;color:var(--brand)}
.taskHistory p{padding-top:10px}
[role=tabpanel] h2 + p,.card .tools + pre,#loginCard input{margin-top:8px}
@media(max-width:1050px){
 #main,#panel{grid-template-columns:164px minmax(0,1fr)}
 .dashMetrics,.dashGrid{gap:12px}
 .dashMetrics{grid-template-columns:1fr 1fr}
 .dashGrid{grid-template-columns:1fr}
 .metric{grid-template-columns:1fr auto}
 .metric strong{grid-column:1;grid-row:2}
 .metric svg{grid-row:1/3;grid-column:2;width:39px;height:39px;padding:9px}
}
@media(max-width:799px){
 .wrap{width:calc(100% - 32px)}
 header{margin-bottom:16px;padding:15px 0}
 #main,#panel{display:block}
 .sectionTitle{display:none}
 nav{top:0;background:var(--paper);padding:5px 0 12px}
 nav.personal [role=tablist]{grid-template-columns:1fr 1fr}
 nav.personal [role=tab]{justify-content:center}
 nav:not(.personal) #menuToggle{display:flex;justify-content:flex-start;gap:12px;width:100%;color:var(--brand)}
 #menuToggle svg:last-child{margin-left:auto;transform:rotate(90deg);width:15px}
 #menuToggle[aria-expanded=true] svg:last-child{transform:rotate(-90deg)}
 nav:not(.personal) [role=tablist]{position:absolute;top:52px;left:0;right:0;max-height:65vh;overflow:auto;background:var(--panel);padding:10px;border:1px solid var(--rule);border-radius:14px;box-shadow:0 12px 24px #07191822}
 nav:not(.personal) [aria-expanded=false]+[role=tablist]{display:none}
 .dashBar{margin:-6px 0 6px;justify-content:space-between}
 .dashGrid,.dashMetrics{margin-bottom:12px}
 #backupCard,#mySubscriptions{scroll-margin-top:80px}
}
@media(max-width:500px){
 .wrap{width:calc(100% - 26px)}
 h1{font-size:17px}
 .headerActions{gap:0}
 .headerActions button{padding:6px}
 .brand{gap:8px}
 .badge{width:35px;height:35px}
 .metric{padding:13px;gap:2px;font-size:13px}
 .metric svg{width:26px;height:26px;padding:5px}
 .metric small{font-size:11px}
 .metric strong{font-size:24px;grid-column:1/-1}
 .metric svg{grid-row:1}
 .dashMetrics{gap:10px}
 .dashGrid .card{padding:16px}
 #hourChart{min-height:123px}
 .headerActions #logout svg{display:none}
}
#neteaseStatus{display:block;font-weight:400;color:var(--muted)}
#lxStreamMode{max-width:65%}
.result{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--brand);background:var(--tint);padding:12px;border-radius:12px;font:inherit;font-size:14px}
.result:empty{display:none}
@media(max-width:370px){.brand{gap:7px}.badge{width:36px;height:36px}h1{font-size:19px}.actions button{font-size:13px}}
`
