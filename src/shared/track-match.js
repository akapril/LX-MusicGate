import {validPlatform} from './lx-platforms.js'

const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
export const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const normText=s=>norm(s).replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,'')

// Keep recording markers even when parenthesized subtitles are ignored for title matching.
const versionTags=/(?<![a-z])(?:live|cover|demo|inst)(?![a-z])|dj|remix|混音|重混|伴奏|纯音乐|純音樂|翻唱|3d|环绕|现场|現場|演唱会|演唱會|ktv|karaoke|instrumental|acoustic|sped|slowed|加速版|慢速版|电音|降调|升调|钢琴版|吉他版|笛子版|合唱版|对唱版|男女对唱/g
export function versionSignature(title){
 const tags=String(title??'').normalize('NFKC').toLowerCase().match(versionTags)
 return tags?tags.sort().join(','):''
}

function artistCredits(artist){
 const names=stripParens(artist)||String(artist??'')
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
