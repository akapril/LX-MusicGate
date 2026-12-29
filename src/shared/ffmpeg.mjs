import {accessSync,constants} from 'node:fs'
import {delimiter,isAbsolute,join} from 'node:path'

// The transcoder runs with a minimal environment. Resolve binaries before spawning it.
const dirs=['/opt/homebrew/bin','/usr/local/bin','/usr/bin',...(process.env.PATH||'').split(delimiter)]
function binary(name){
 for(const dir of dirs){
  if(!isAbsolute(dir))continue
  const path=join(dir,name)
  try{
   accessSync(path,constants.X_OK)
   return path
  }catch{}
 }
 return name
}

export const ffmpeg=binary('ffmpeg')
export const ffprobe=binary('ffprobe')
