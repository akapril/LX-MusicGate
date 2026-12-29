export const settingsStyles=`
#neteaseList .line{margin:8px 0;gap:6px}
#neteaseList span{flex:1;min-width:0}
#neteaseList button{flex:none;padding:8px 12px;font-size:14px}
#subscriptionMessage{margin-top:10px}
#subscriptionBackground{margin-top:8px}
#subscriptionMessage[data-kind=err]{background:var(--alert);color:var(--danger)}
#mySubscriptions{position:relative;margin-top:14px;border-top:1px solid var(--rule)}
#mySubscriptions summary{padding:13px 90px 10px 0;font-size:15px}
#reloadSubscriptions{position:absolute;right:0;top:3px;font-size:14px}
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
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--paper:#101c1e;--ink:#e8f3ef;--panel:#19292b;--muted:#acc0c2;--brand:#7adde0;--tint:#153a37;--entry:#112022;--rule:#33494a;--danger:#ffbcb5;--alert:#452528}.primary{background:#007662}.symbol{filter:brightness(.85)}}

[role=tablist]{display:grid;grid-template-columns:1fr 1fr 1.6fr 1fr;padding:4px;background:var(--panel);border:1px solid var(--rule);border-radius:16px;margin-bottom:16px;position:sticky;top:0;z-index:3}
[role=tablist].personal{grid-template-columns:1fr 1fr}
[role=tab]{border:0;background:transparent;color:var(--muted);padding:8px 2px;font-size:clamp(13px,3.7vw,15px)}
[role=tab][aria-selected=true]{color:var(--brand);background:var(--tint)}
[role=tabpanel]{scroll-margin-top:68px;overflow-wrap:anywhere}
[role=tabpanel] h2 + p,.card .tools + pre,#loginCard input{margin-top:8px}
#neteaseStatus{display:block;font-weight:400;color:var(--muted)}
#lxStreamMode{max-width:65%}
.result{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--brand);background:var(--tint);padding:12px;border-radius:12px;font:inherit;font-size:14px}
.result:empty{display:none}
@media(max-width:370px){.brand{gap:7px}.badge{width:36px;height:36px}h1{font-size:19px}.actions button{font-size:13px}}
`
