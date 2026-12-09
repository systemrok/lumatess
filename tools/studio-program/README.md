# Fixed 2.10 procedural overlay — offline build and parity

Run from the checkout root. The only source compiled is the fixed `program.c`; animation input is data. `rebuild.sh` uses the legacy `tools/studio-build/renderer.ld` directly. Arm GNU Toolchain 14.2.Rel1 (`gcc 14.2.1`, binutils 2.43.1) reproduces the binary; no SDK downloads. Set `TMPDIR` to a writable scratch directory. Default build checks both the binary and its SHA-256, without updating either. Use `--write` only for an intentional prefix change; the JS compiler must pin the reviewed new hash separately.

```sh
bash tools/studio-program/rebuild.sh
uv run --offline --no-project --with unicorn==2.1.4 python -B tools/studio-program/test_program.py
```

`uv --offline` needs Unicorn in the local cache; alternatively run the scripts with any Python environment already containing `unicorn==2.1.4`. The suite also needs Node. Set `STUDIO_TEST_TMP` for a dedicated test scratch directory.

**Compare a real Lumatess export.** Use a fresh empty output directory. `export-parity.mjs` calls `buildScene`, `parseScene`, and `renderPage` directly. Existing `.bin` and `.rgb` may instead be passed straight to `verify.py`.

```sh
node tools/studio-program/export-parity.mjs path/to/plots.scene path/to/output-directory
uv run --offline --no-project --with unicorn==2.1.4 python -B tools/studio-program/verify.py path/to/output-directory/program.bin path/to/output-directory/program.rgb
```

The reference `.rgb` is exactly `loop * 1536` bytes with no header. The verifier rejects unknown prefixes, malformed extents, extra data (apart from zero alignment padding), excessive records and incorrect RGB lengths. It executes the supplied file's Thumb init/tick routines in Unicorn, not a Python implementation of the RPN evaluator. It models only the registration/binding, init, clear, plot and present ABI boundaries. It checks draw counts, coordinate bounds, every RGB byte through a full loop and phase zero after wrap, as well as the phase and hold counters. It steps the first and last hold ticks and skips the identical intervening countdown ticks. No firmware timing, physical output or hardware qualification is implied.

`fixture.mjs <existing-empty-directory>` emits `fixture.bin`/`fixture.rgb` independently of Lumatess source parsing to exercise every opcode, unsigned wrap before division/remainder, zero divisors, rim lookup, maximum expression length/depth and draw order. `test_program.py` also runs malformed payloads directly through the native entry and checks they do not clear, plot or present. The fixed overlay bounds reads to its 4096-byte slot; only the host additionally knows the actual file extent.
