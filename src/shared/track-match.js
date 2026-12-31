import {validPlatform} from './lx-platforms.js'

const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
// Fold common Japanese shinjitai and Traditional Chinese characters to Simplified for cross-platform matching.
const foldFrom='譲讓広廣黒沢澤浜濱斉斎齊龍竜葉楽樂愛櫻桜雲電聴聽辺邊島東紅華風鳥夢遙戀淚飛國學會來時間說話開關門語親給還這個為與無過對點寫聲響鐵鋼銀鐘長陳張劉黃楊趙吳孫鄭馮許鄧羅盧謝蕭韓蘇莊萬亞優麗倫偉傑凱動單純終絕約線經緣總溫淺滿燈獨貓環畫異傷兒兩轉輕輸遠遺難霧雙舊歲歸氣決沒熱燒營爭牆牽現禮節藍裝觀觸詞詩謎讀輝輩進連運達選遲閃閉聞陽陰際靈靜頭餘馬驚體鬱鳴實寶專將尋當應懷戰變覺見記誰請識錯離願顏魚'
const foldTo='让让广广黑泽泽滨滨齐齐齐龙龙叶乐乐爱樱樱云电听听边边岛东红华风鸟梦遥恋泪飞国学会来时间说话开关门语亲给还这个为与无过对点写声响铁钢银钟长陈张刘黄杨赵吴孙郑冯许邓罗卢谢萧韩苏庄万亚优丽伦伟杰凯动单纯终绝约线经缘总温浅满灯独猫环画异伤儿两转轻输远遗难雾双旧岁归气决没热烧营争墙牵现礼节蓝装观触词诗谜读辉辈进连运达选迟闪闭闻阳阴际灵静头余马惊体郁鸣实宝专将寻当应怀战变觉见记谁请识错离愿颜鱼'
const foldMap=new Map([...foldFrom].map((ch,i)=>[ch,foldTo[i]]))
const foldChars=s=>[...s].map(ch=>foldMap.get(ch)||ch).join('')
export const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const normText=s=>foldChars(norm(s).replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,''))

// Keep recording markers even when parenthesized subtitles are ignored for title matching.
const versionTags=/(?<![a-z])(?:live|cover|demo|inst)(?![a-z])|dj|remix|混音|重混|伴奏|纯音乐|純音樂|翻唱|3d|环绕|现场|現場|演唱会|演唱會|ktv|karaoke|instrumental|acoustic|sped|slowed|加速版|慢速版|电音|降调|升调|钢琴版|吉他版|笛子版|合唱版|对唱版|男女对唱/g
export function versionSignature(title){
 const tags=String(title??'').normalize('NFKC').toLowerCase().match(versionTags)
 return tags?tags.sort().join(','):''
}

function artistCredits(artist){
 const names=(stripParens(artist)||String(artist??'')).replace(/\\+(?:&|u0026)|&amp;/gi,'&')
 return names.normalize('NFKC').split(/[、,;&/]|(?:\s+(?:feat(?:uring)?|ft)\.?\s+)/iu).map(normText).filter(Boolean)
}

export function matchesTrackMetadata(target,candidate){
 if(!target||!candidate)return false
 const tFull=normText(target.title),cFull=normText(candidate.title)
 const tBase=normText(stripParens(target.title)),cBase=normText(stripParens(candidate.title))
 if((!tFull||tFull!==cFull)&&(!tBase||!cBase||tBase!==cBase))return false
 if(versionSignature(target.title)!==versionSignature(candidate.title))return false
 // Providers sometimes omit a collaborator. Require every name in the shorter credit.
 const a=artistCredits(target.artist),b=artistCredits(candidate.artist)
 if(!a.length||!b.length)return false
 if(!a.every(name=>b.includes(name))&&!b.every(name=>a.includes(name)))return false
 if(target.duration>0&&candidate.duration>0&&Math.abs(target.duration-candidate.duration)>5)return false
 return true
}

// Playback retries require a different provider. Search deduplication and imports do not.
export function matchesFallbackTrack(target,candidate){
 return !!target&&!!candidate&&target.source!==candidate.source&&matchesTrackMetadata(target,candidate)
}

// Alternatives can outlive a search or have been saved by an earlier matcher.
export function storedFallbackTracks(row){
 const alts=Array.isArray(row?.alts)&&row.alts.length?row.alts:row?.refs?._alts
 if(!Array.isArray(alts))return []
 return alts.filter(alt=>validPlatform(alt?.source)&&alt.sourceId&&matchesFallbackTrack(row,alt))
}

// Both stores use the existing _alts field, keeping provider identifiers separate at runtime.
export function refsForStorage(row){
 const refs={...row.refs}
 const alts=storedFallbackTracks(row)
 delete refs._alts
 if(alts.length)refs._alts=alts
 return refs
}
