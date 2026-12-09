#!/usr/bin/env bash
# Offline. No scene or caller-selected source is compiled. Default verifies only.
set -euo pipefail
cd "$(dirname "$0")"
case "$#:${1:-}" in 0:|1:--write) ;; *) printf 'usage: bash rebuild.sh [--write]\n' >&2; exit 2;; esac
work=$(mktemp -d "${TMPDIR:-/tmp}/studio-program.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
# Use native path arguments for Windows GNU tools even with MSYS path conversion disabled.
obj="$work/program"; if command -v cygpath >/dev/null; then obj=$(cygpath -am "$obj"); fi
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -mfloat-abi=soft -std=c11 -Os \
  -ffreestanding -fno-builtin -fno-unwind-tables -fno-stack-protector -nostdlib \
  -Wall -Wextra -Werror -Wl,--build-id=none,-T,../studio-build/renderer.ld program.c -o "$obj.elf"
arm-none-eabi-objcopy -O binary --only-section=.text "$obj.elf" "$obj.bin"
bin=../../app/resources/studio-build/program-2.10.bin
sha=$(sha256sum "$work/program.bin"); sha=${sha%% *}
if [[ ${1:-} == --write ]]; then cp "$work/program.bin" "$bin"; printf '%s\n' "$sha" > program-2.10.sha256; fi
cmp "$work/program.bin" "$bin"
[[ $(< program-2.10.sha256) == "$sha" ]]
printf '%s  %s (%d bytes)\n' "$sha" "$bin" "$(wc -c < "$bin")"
