// NetEase matching can map multiple source songs to the same local track.
// Manual playlists and play queues intentionally support repeated positions.
export function playlistEntries(key,ids){
 return key?.startsWith('wy:')||key?.startsWith('plsearch:wy:')?[...new Set(ids)]:ids
}
