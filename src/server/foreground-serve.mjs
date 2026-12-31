import {spawn} from 'node:child_process'

// Serve is optional. A disconnected tailnet must not stop the local listener.
export function startServe(port,launch=spawn,warn=console.warn){
 const child=launch('/usr/local/bin/tailscale',['serve','--https=10443','http://127.0.0.1:'+port],{stdio:['ignore','inherit','inherit']})
 let active=true
 function ended(){
  if(active)warn('Tailscale Serve 已退出，本地音乐服务仍在运行。')
  active=false
 }
 child.once('error',ended)
 child.once('exit',ended)
 return ()=>{
  if(!active)return
  active=false
  child.kill('SIGINT')
 }
}
