import {DatabaseSync} from 'node:sqlite'
import {constants,openSync,closeSync,fstatSync,readSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {parseLX,parseRows} from '../src/library/lx-import.mjs'
import {collection} from '../src/library/collection.mjs'
process.umask(0o077)
const appFile=join(homedir(),'Library/Application Support/lx-music-desktop/LxDatas/lx.data.db')
function fromApp(){
  const db=new DatabaseSync(appFile,{readOnly:true})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN')
    const lists=new Map([['default',{id:'default',name:'洛雪 · 默认列表',tracks:[]}],['love',{id:'love',name:'洛雪 · 我的收藏',favorite:true,tracks:[]}]])
    for(const {id,name} of db.prepare('SELECT id,name FROM my_list ORDER BY position').all()){
      if(!lists.has(id))lists.set(id,{id,name,tracks:[]})
    }
    const records=db.prepare(`SELECT m.listId, m.id, m.name, m.singer, m.source, m.interval,
      json_object('songId',json_extract(m.meta,'$.songId'),'albumName',json_extract(m.meta,'$.albumName'),'hash',json_extract(m.meta,'$.hash'),
        'albumAudioId',json_extract(m.meta,'$.albumAudioId'),'strMediaMid',json_extract(m.meta,'$.strMediaMid'),
        'id',json_extract(m.meta,'$.id')) AS meta
      FROM my_list_music_info m LEFT JOIN my_list_music_info_order o ON m.id=o.musicInfoId AND m.listId=o.listId
      ORDER BY m.listId, o."order" IS NULL, o."order",m.rowid`)
    for(const row of records.iterate())lists.get(row.listId)?.tracks.push(row)
    return parseRows([...lists.values()].filter(l=>l.tracks.length>0))
  }finally{db.close()}
}
function fromFile(path){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const info=fstatSync(fd)
    if(!info.isFile()||info.size>32*1024*1024)throw Error('file')
    const buf=Buffer.alloc(info.size)
    let pos=0
    while(pos<info.size){
      const bytes=readSync(fd,buf,pos,info.size-pos,null)
      if(!bytes)throw Error('read')
      pos+=bytes
    }
    return parseLX(buf)
  }finally{closeSync(fd)}
}
function dialog(script){
  try{return execFileSync('/usr/bin/osascript',['-e',script],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).replace(/\n$/,'')}
  catch{process.exit(0)}
}
function run(args){
  const gui=!args.length
  if(gui){
    const choice=dialog('button returned of (display dialog "选择歌单来源。只读取曲目信息，不修改洛雪原数据。" with title "导入洛雪歌单" buttons {"取消", "本机洛雪", "选择导出文件"} default button "选择导出文件" cancel button "取消")')
    args=choice==='本机洛雪'?['--mac']:['--file',dialog('POSIX path of (choose file with prompt "选择洛雪导出的 .lxmc 或 JSON 文件")')]
  }
  let lists
  if(args[0]==='--mac')lists=fromApp()
  else if(args[0]==='--file'&&args[1])lists=fromFile(args[1])
  else throw Error('args')
  const count=lists.reduce((n,l)=>n+l.tracks.length,0)
  const skipped=lists.reduce((n,l)=>n+(l.skippedLocal||0),0)
  const summary='共 '+lists.length+' 张歌单，'+count+' 条曲目记录，跳过 '+skipped+' 条本地文件引用。'
  console.log(summary)
  if(!count){console.log('没有可导入的曲目。');return}
  if(gui)dialog('display dialog "'+summary+'\\n\\n不会覆盖已有歌单。未匹配本地音频的歌曲仅保留记录。洛雪内置收藏会加入音流收藏。" with title "确认导入" buttons {"取消", "导入"} default button "导入" cancel button "取消"')
  else if(!args.slice(args[0]==='--file'?2:1).includes('--commit'))return
  const dir=fileURLToPath(new URL('../data/',import.meta.url))
  mkdirSync(dir,{recursive:true,mode:0o700})
  const c=collection(join(dir,'music.db'))
  try{
    const r=c.importLists(lists)
    const result='新增 '+r.created+' 张歌单，'+r.tracks+' 条新曲目，'+r.starred+' 条新收藏。已跳过 '+r.skipped+' 张重复歌单。'
    console.log(result)
    if(gui)dialog('display dialog "'+result+'\\n请在音流中刷新歌单或立即同步资料库。" with title "导入完成" buttons {"完成"} default button "完成"')
  }finally{c.close()}
}
try{run(process.argv.slice(2))}catch{
  console.error('导入失败。请检查本机洛雪数据库或使用洛雪导出的完整 .lxmc / JSON 文件（不超过 32 MiB）。')
  process.exitCode=1
}
