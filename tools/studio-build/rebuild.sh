#!/usr/bin/env bash
# No downloads. Only the fixed renderer enters the compiler; never pass scene text.
set -euo pipefail
cd "$(dirname "$0")"
bin=../../app/resources/studio-build/renderer-2.10.bin
case "${1:-}" in --write|'') ;; *) printf 'usage: bash rebuild.sh [--write]\n' >&2; exit 2;; esac
work=$(mktemp -d "${TMPDIR:-/tmp}/studio-renderer.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -mfloat-abi=soft -std=c11 -Os \
  -ffreestanding -fno-builtin -fno-unwind-tables -fno-stack-protector -nostdlib \
  -Wall -Wextra -Werror -Wl,--build-id=none,-T,renderer.ld renderer.c -o "$work/renderer.elf"
arm-none-eabi-objcopy -O binary --only-section=.text "$work/renderer.elf" "$work/renderer.bin"
if [[ ${1:-} == --write ]]; then mkdir -p "$(dirname "$bin")"; cp "$work/renderer.bin" "$bin"; fi
cmp "$work/renderer.bin" "$bin"
sha256sum "$bin"
