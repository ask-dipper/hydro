#!/bin/sh
# Save an OpenAI key in the macOS keychain without showing it.
# The keychain's own prompt cuts a key off after 128 characters, and OpenAI's are longer.
set -eu
item=${DIPPER_KEYCHAIN_ITEM:-dipper-openai} # Tests use another item.
# Hide input before asking, so that a fast paste isn't shown.
if [ -t 0 ]; then
    trap 'stty echo' EXIT
    trap 'exit 130' INT
    stty -echo
fi
printf 'Paste the OpenAI key, then press Enter. It will not be shown: ' >&2
IFS= read -r key || :
echo >&2
case $key in
    sk-*[!A-Za-z0-9_-]* | sk-) echo "That key has unexpected characters. Nothing was saved." >&2; exit 1 ;;
    sk-*) ;;
    *) echo "An OpenAI key starts with sk-. Nothing was saved." >&2; exit 1 ;;
esac
# Sent on stdin, because other programs can see a command's arguments.
printf 'add-generic-password -U -a "%s" -s "%s" -w "%s"\n' "$(id -un)" "$item" "$key" | security -i
if [ "$(security find-generic-password -a "$(id -un)" -s "$item" -w)" != "$key" ]; then
    echo "The keychain did not keep the whole key." >&2
    exit 1
fi
echo "Saved all ${#key} characters."
