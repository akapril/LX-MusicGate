#!/bin/zsh -f
umask 077
cd "$HOME/LX-Subsonic" || exit 1
/opt/homebrew/bin/node import-lists.mjs || read -r "?按回车关闭。"
