import {subscriptionActions} from '../providers/subscriptions.js'
import {backupActions} from './account-backup.js'

export const defaults=Object.freeze({import:true,subscriptions:true,backup:true,download:true})
const keys=Object.keys(defaults)

export function validPermissions(value){
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&
  keys.every(k=>Object.hasOwn(value,k)&&typeof value[k]==='boolean')
}

export function restricted(value){
 return value&&keys.some(key=>!value[key])?{permissions:value}:{}
}

export function stalePermissions(data,current){
 const expected=data.expectedPermissions
 return data.action==='setUserPermissions'&&expected!==undefined&&
  (!validPermissions(expected)||keys.some(key=>expected[key]!==current[key]))
}

export function denied(data,rights){
 const {action}=data
 if(!rights.subscriptions&&subscriptionActions.includes(action))return '此账号未开放歌单订阅。'
 if(!rights.backup&&backupActions.includes(action))return '此账号未开放个人备份与恢复。'
 if(!rights.import){
  if(['searchNeteasePlaylists','listNeteasePlaylists','importNeteasePlaylist','importNetease'].includes(action))return '此账号未开放歌单导入。'
  if(['previewBackup','restoreBackup'].includes(action)&&(data.backup?.playlists?.length||data.backup?.tracks?.length)){
   return '此账号未开放歌单导入，无法恢复含歌单或曲目的备份。'
  }
 }
}
