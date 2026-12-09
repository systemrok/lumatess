ENTRY(studio_entry)
MEMORY { PAYLOAD (rx) : ORIGIN = 0x08060000, LENGTH = 4096 }
SECTIONS {
  .text : { KEEP(*(.entry)) *(.text*) *(.rodata*) . = ALIGN(4); scene_data = .; } > PAYLOAD
  overlay_end = ORIGIN(PAYLOAD) + LENGTH(PAYLOAD);
  .writable : { *(.data*) *(.bss*) *(COMMON) } > PAYLOAD
  /DISCARD/ : { *(.comment) *(.ARM.attributes) *(.note*) *(.ARM.exidx*) *(.ARM.extab*) }
  ASSERT(studio_entry == ORIGIN(PAYLOAD), "entry is not first")
  ASSERT(SIZEOF(.writable) == 0, "no CRT or implicit writable storage")
  ASSERT(scene_data + 10 <= overlay_end, "no room for a minimal scene")
}
