#!/bin/sh
# Download first so a mirror outage can be retried without repeating dpkg work.
set -eu
source_file=/etc/apt/sources.list.d/debian.sources
mirror=${DEBIAN_MIRROR:-deb.debian.org}
case "$mirror" in *[![:alnum:]._-]*) echo 'Invalid DEBIAN_MIRROR host' >&2; exit 1;; esac
cp "$source_file" "$source_file.orig"
trap 'mv "$source_file.orig" "$source_file"' EXIT
download() {
  apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=15 -o APT::Update::Error-Mode=any update &&
  apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=15 -y --download-only --no-install-recommends install ffmpeg ca-certificates
}
sed "s|http://deb.debian.org/|http://$mirror/|g" "$source_file.orig" >"$source_file"
if ! download; then
  [ "$mirror" != deb.debian.org ] || exit 1
  echo 'Mirror download failed. Retrying deb.debian.org' >&2
  cp "$source_file.orig" "$source_file"
  download
fi
DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends --no-download install ffmpeg ca-certificates
