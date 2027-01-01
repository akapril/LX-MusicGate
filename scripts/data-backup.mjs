// Offline Node/NAS snapshots. Keep this file standalone for the runtime image.
import {createCipheriv,createDecipheriv,randomBytes,scryptSync} from 'node:crypto'
import {constants,openSync,closeSync,readSync,writeFileSync,readFileSync,fsyncSync,
 copyFileSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,readdirSync,rmSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname,resolve,relative,isAbsolute,sep} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'
import {DatabaseSync} from 'node:sqlite'

process.umask(0o077)
const settings=new Set([
 'users.json','users.key','users-active.json','source-settings.json','connected-library.json',
 'panel-key','panel-origin','private-origin','authorized-service.json','lx-adapter.json',
 'admin-audit.json','display-settings.json','recommendations.json','maintenance.json','fallback-jobs.json',
 'public-redirect.json','lx-redirect.json','lx-match.json','lx-stream.json','discovery-pool.json'
])
const database=name=>name==='music.db'||/^users\/[a-z0-9_-]{1,32}\.db$/i.test(name)
const allowed=name=>typeof name==='string'&&(settings.has(name)||database(name))
const stat=path=>lstatSync(path,{throwIfNoEntry:false})
function check(condition,message='备份结构损坏'){
 if(!condition)throw Error(message)
}

async function readPass(create){
 const tty=process.stdin.isTTY
 const lines=createInterface({input:process.stdin,terminal:!!tty,output:new Writable({write(_data,_enc,done){done()}})})
 try{
  if(!tty){
   for await(const line of lines)return line
   return ''
  }
  lines.on('SIGINT',()=>lines.close())
  process.stderr.write('请输入备份口令（至少 12 个字符，不回显） ')
  const pass=await lines.question('')
  if(create){
   process.stderr.write('\n请再次输入口令 ')
   check(pass===await lines.question(''),'两次口令不一致')
  }
  return pass
 }finally{
  lines.close()
  if(tty)process.stderr.write('\n')
 }
}

// Never traverse other files on the NAS. Include committed WAL pages but rebuild
// the shared-memory index in scratch space, so the source volume stays untouched.
function inventory(root){
 check(stat(root)?.isDirectory(),'数据目录不存在或是符号链接')
 const users=join(root,'users')
 if(stat(users))check(stat(users).isDirectory(),'users 目录不能是链接')
 const names=readdirSync(root)
 if(stat(users))for(const entry of readdirSync(users))names.push('users/'+entry)
 const files=new Map()
 for(const name of names.sort()){
  if(database(name.replace(/-journal$/,''))&&name.endsWith('-journal'))throw Error('数据库有未处理的事务日志，请先正常启动再停止服务')
  if(!allowed(name)&&!(name.endsWith('-wal')&&database(name.slice(0,-4))))continue
  const info=stat(join(root,name))
  check(info?.isFile()&&info.nlink===1,'只支持常规文件，不可使用链接')
  files.set(name,[info.size,info.ino,info.mtimeMs,info.ctimeMs])
 }
 check(files.has('music.db'),'数据目录缺少主数据库 music.db')
 for(const name of files.keys())if(name.endsWith('-wal'))check(files.has(name.slice(0,-4)),'数据库缺少主文件')
 return files
}

function validate(dir,names){
 for(const name of names){
  const file=join(dir,name)
  if(database(name)){
   try{
    check(stat(file).size>0)
    const db=new DatabaseSync(file)
    try{
     db.exec('PRAGMA trusted_schema=OFF; PRAGMA wal_checkpoint(TRUNCATE)')
     check(db.prepare('PRAGMA quick_check').get().quick_check==='ok')
    }finally{db.close()}
   }catch{throw Error('数据库校验失败，请确认服务已停止、数据库及日志完整')}
  }else if(name.endsWith('.json')){
   let obj
   try{obj=JSON.parse(readFileSync(file,'utf8'))}catch{throw Error('设置文件损坏')}
   if(name==='users.json'&&Object.values(obj).some(row=>row?.credential)){
    check(stat(join(dir,'users.key'))?.size===32,'账号密钥 users.key 缺失或损坏')
   }
  }
 }
}

// v1 = magic + random salt + nonce + AES-GCM(manifest length, manifest, file bytes) + tag.
// Only the fixed-size header is parsed before authentication. No external archive utilities.
const magic=Buffer.from('LXMG-DATA-1\n'),saltSize=16,nonceSize=12,tagSize=16
const headerSize=magic.length+saltSize+nonceSize
function derive(pass,header){
 return scryptSync(pass,header.subarray(magic.length,magic.length+saltSize),32,{N:65536,r:8,p:1,maxmem:96*1024*1024})
}
function exact(fd,size,position=null){
 const buf=Buffer.alloc(size)
 for(let n=0;n<size;){
  const bytes=readSync(fd,buf,n,size-n,position===null?null:position+n)
  check(bytes>0,'备份被截断或损坏')
  n+=bytes
 }
 return buf
}
function transfer(fd,size,write){
 while(size>0){
  const n=Math.min(size,512*1024)
  write(exact(fd,n))
  size-=n
 }
}
function exclusive(file,write){
 check(!stat(file),'目标文件已存在，拒绝覆盖')
 const fd=openSync(file,'wx',0o600)
 try{
  try{write(fd);fsyncSync(fd)}finally{closeSync(fd)}
 }catch(error){rmSync(file,{force:true});throw error}
}
function create(archive,root,temp,pass){
 const files=inventory(root)
 const rel=relative(realpathSync(root),realpathSync(dirname(archive)))
 check(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep),'备份文件必须放在数据目录外')
 mkdirSync(join(temp,'users'))
 for(const name of files.keys())copyFileSync(join(root,name),join(temp,name),constants.COPYFILE_EXCL)
 check(JSON.stringify([...inventory(root)])===JSON.stringify([...files]),'数据已变化，请停服后重试')
 const names=[...files.keys()].filter(allowed)
 validate(temp,names)
 const entries=names.map(name=>[name,stat(join(temp,name)).size])
 const manifest=Buffer.from(JSON.stringify(entries))
 check(manifest.length<=4*1024*1024,'文件清单过大')
 const length=Buffer.alloc(4)
 length.writeUInt32BE(manifest.length)
 const header=Buffer.concat([magic,randomBytes(saltSize+nonceSize)])
 const cipher=createCipheriv('aes-256-gcm',derive(pass,header),header.subarray(-nonceSize))
 cipher.setAAD(header)
 exclusive(archive,out=>{
  const write=chunk=>writeFileSync(out,cipher.update(chunk))
  writeFileSync(out,header)
  write(length)
  write(manifest)
  for(const [name,size] of entries){
   const fd=openSync(join(temp,name),'r')
   try{transfer(fd,size,write)}finally{closeSync(fd)}
  }
  writeFileSync(out,cipher.final())
  writeFileSync(out,cipher.getAuthTag())
 })
 return names.length
}
function decrypt(archive,temp,pass){
 const info=stat(archive)
 check(info?.isFile()&&info.size>headerSize+tagSize,'备份文件不存在或损坏')
 const fd=openSync(archive,'r')
 try{
  const header=exact(fd,headerSize)
  check(header.subarray(0,magic.length).equals(magic),'备份格式不支持或已损坏')
  const cipher=createDecipheriv('aes-256-gcm',derive(pass,header),header.subarray(-nonceSize),{authTagLength:tagSize})
  cipher.setAAD(header)
  cipher.setAuthTag(exact(fd,tagSize,info.size-tagSize))
  exclusive(temp,out=>{
   transfer(fd,info.size-headerSize-tagSize,chunk=>writeFileSync(out,cipher.update(chunk)))
   try{writeFileSync(out,cipher.final())}catch{throw Error('备份校验失败，请检查口令及文件完整性')}
  })
 }finally{closeSync(fd)}
}
function empty(dir){
 check(!stat(dir)||(stat(dir).isDirectory()&&readdirSync(dir).length===0),'请指定新目录或空目录，拒绝覆盖现有数据')
}
function restore(archive,dst,temp,pass){
 empty(dst)
 const plain=join(temp,'payload')
 decrypt(archive,plain,pass)
 const fd=openSync(plain,'r'),names=new Set()
 try{
  const length=exact(fd,4).readUInt32BE()
  check(length>0&&length<=4*1024*1024)
  const entries=JSON.parse(exact(fd,length))
  check(Array.isArray(entries))
  mkdirSync(join(temp,'users'))
  for(const [name,size] of entries){
   check(allowed(name)&&!names.has(name)&&Number.isSafeInteger(size)&&size>=0)
   names.add(name)
   exclusive(join(temp,name),out=>transfer(fd,size,chunk=>writeFileSync(out,chunk)))
  }
  check(names.has('music.db')&&!readSync(fd,Buffer.alloc(1)))
 }finally{closeSync(fd)}
 rmSync(plain)
 validate(temp,names)
 // Support an already mounted empty Docker volume. Never unlink pre-existing files.
 empty(dst)
 const created=!stat(dst),written=[]
 if(created)mkdirSync(dst)
 const users=join(dst,'users')
 try{
  mkdirSync(users)
  try{
   for(const name of names){
    const file=join(dst,name)
    copyFileSync(join(temp,name),file,constants.COPYFILE_EXCL)
    written.push(file)
   }
  }catch(error){
   for(const file of written)rmSync(file,{force:true})
   rmdirSync(users)
   throw error
  }
 }catch(error){if(created)rmdirSync(dst);throw error}
 return names.size
}
async function run(){
 const [mode,file,dir,...rest]=process.argv.slice(2)
 if(rest.length||!file||!(mode==='create'||mode==='restore'&&dir)){
  throw Error('用法 node scripts/data-backup.mjs create <备份文件> [数据目录] 或 restore <备份文件> <空目录>')
 }
 const pass=await readPass(mode==='create')
 check(pass.trim().length>=12,'备份口令至少需要 12 个字符')
 const temp=mkdtempSync(join(tmpdir(),'lx-backup-'))
 try{
  const count=mode==='create'?create(resolve(file),resolve(dir||'data'),temp,pass):restore(resolve(file),resolve(dir),temp,pass)
  console.log((mode==='create'?'已备份':'已恢复')+' '+count+' 个文件')
 }finally{rmSync(temp,{recursive:true,force:true})}
}
run().catch(error=>{
 console.error(error.code?'操作失败，请检查路径、权限和磁盘空间（'+error.code+'）':error.message)
 process.exitCode=1
})
