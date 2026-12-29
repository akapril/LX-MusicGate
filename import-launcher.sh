#!/bin/zsh -f
umask 077
cd "${0:A:h}" || exit 1
/opt/homebrew/bin/node scripts/import-lists.mjs || read -r "?按回车关闭。"
