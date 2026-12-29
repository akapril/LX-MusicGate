const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
export const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const normText=s=>norm(s).replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,'')

export function matchesTrackMetadata(target,candidate){
 if(!target||!candidate)return false
 const tFull=normText(target.title),cFull=normText(candidate.title)
 const tBase=normText(stripParens(target.title)),cBase=normText(stripParens(candidate.title))
 if((!tFull||tFull!==cFull)&&(!tBase||!cBase||tBase!==cBase))return false
 const tArtist=normText(stripParens(target.artist)||target.artist)
 const cArtist=normText(stripParens(candidate.artist)||candidate.artist)
 if(tArtist&&cArtist&&!cArtist.includes(tArtist)&&!tArtist.includes(cArtist))return false
 if(target.duration>0&&candidate.duration>0&&Math.abs(target.duration-candidate.duration)>5)return false
 return true
}

// Playback retries require a different provider. Search deduplication and imports do not.
export function matchesFallbackTrack(target,candidate){
 return !!target&&!!candidate&&target.source!==candidate.source&&matchesTrackMetadata(target,candidate)
}
