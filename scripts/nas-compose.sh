#!/bin/sh
# Run from the NAS project directory. Keep the original Compose project and volume.
set -eu
umask 077
local_file=docker-compose.nas.local.yml
source_build=0
if [ "${1:-}" = --source ]; then source_build=1; shift; fi
compose() {
  if [ -f "$local_file" ]; then set -- -f "$local_file" "$@"; fi
  if [ "$source_build" = 1 ]; then set -- -f docker-compose.nas.build.yml "$@"; fi
  docker compose -f docker-compose.nas.yml "$@"
}
if [ "${1:-}" != up ] || [ -f "$local_file" ]; then compose "$@"; exit; fi
tmp=$(mktemp -d)
trap 'rm -f "$tmp/log" "$tmp/routes"; rmdir "$tmp"' EXIT
if compose "$@" 2>"$tmp/log"; then cat "$tmp/log" >&2; exit 0; else code=$?; fi
cat "$tmp/log" >&2
grep -Eiq 'could not find an available, non-overlapping IPv4 address pool|all predefined address pools have been fully subnetted' "$tmp/log" || exit "$code"

# Include VPN routes, interface addresses and unused Docker bridges. Fail closed
# when the host cannot provide either inventory. Never prune another network.
ip -4 route show table all >"$tmp/routes"
test -s "$tmp/routes"
ids=$(docker network ls -q)
test -n "$ids"
# Docker returns whitespace-separated hexadecimal IDs.
docker network inspect --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' $ids >>"$tmp/routes"
subnet=$(awk '
  function num(ip, a){split(ip,a,"."); return ((a[1]*256+a[2])*256+a[3])*256+a[4]}
  {
    for(i=1;i<=NF;i++){
      if($i !~ /^[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+(\/[0-9]+)?$/)continue
      n=split($i,c,"/"); bits=n==1?32:c[2]
      if(bits==0)continue
      size=2^(32-bits); lo[++count]=int(num(c[1])/size)*size; hi[count]=lo[count]+size-1
    }
  }
  END{
    for(i=0;i<256;i++){
      ip="10." ((244+i)%256) ".0.0"
      start=num(ip)
      for(j=1;j<=count;j++)if(start<=hi[j] && start+7>=lo[j])break
      if(j>count){print ip "/29";exit}
    }
    exit 1
  }
' "$tmp/routes") || { echo '未找到空闲的 NAS 候选网段，请手动指定。' >&2; exit 1; }
# Never replace an existing operator override.
(set -C; printf 'networks:\n  default:\n    ipam:\n      config:\n        - subnet: %s\n' "$subnet" >"$local_file")
echo "已将候选网段 $subnet 写入 $local_file，重试启动。" >&2
compose "$@"
