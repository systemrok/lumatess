# From a draft PR to a release candidate

1. **Checkpoint the source.** Open a draft PR early and push reviewable WIP commits to it. Before pushing to a public repository, stage only the intended public files and run `python tools/check-public-tree.py` from the repository root. Never push private development history, even if the tip is clean. Transfer just the approved source tree onto the existing public history and check it again there. The guard checks the entire Git index, including force-added files. A failed check on an already published PR cannot undo disclosure. Inspect the staged diff: the guard recognizes known private paths, products and key markers, not every possible secret or renamed payload.
2. **Review without building.** The PR job checks generated Help with `node tools/build-platform-guides.mjs --check`, verifies public factory-pack hashes, and runs selected offline tests for Help, scenes, weather and packet encoding. It does not discover all tests: for example, Android shared-shell tests can build an APK when none is supplied. Keep private records, owner state, signing material, live devices and private network services out of PR CI. Passing this job does not qualify a package.
3. **Freeze the inputs.** After review and merge, record the full merged GitHub commit SHA (not the PR head or temporary merge ref). In the release manifest, record the version, this SHA, and the verified digests of the tracked Clock/Music manifest and records. Record any separately supplied inputs privately. If required bytes are missing or differ, stop; do not substitute fixtures or deliver a partial candidate.
4. **Build only by explicit decision.** No push, PR or tag starts a platform build. For an approved candidate, use a clean checkout of the recorded SHA and its verified bundled preset records. Keep signing credentials in the authorized build environment. Qualify all platforms together per [preview build policy](../platforms/BUILD-POLICY.md). The manually dispatched GitHub workflows are preview checks, not a way to inject private assets or obtain a distributable Android signature.
5. **Record and deliver privately.** Only after the explicit build and qualification, record the output filenames and SHA-256 digests and tag the exact merged SHA with the approved RC version. Never move or recycle a published tag; changed bytes need a new version. Stage the verified packages and private build evidence in a private staging location. For a separately approved public beta, attach only the three qualified packages and their SHA-256 checksums to a GitHub prerelease at that tag. Before publication, run `python -B tools/check_release_assets.py <download-directory>` against the final isolated staging directory. Require the three platform filenames and their expected layouts; compare the resulting SHA-256 values with the package qualification records. Do not upload a directory glob. Verify all three downloads anonymously against the tested files. A merge, tag, prerelease or staging copy is not deployment; deploy only with separate approval for the exact artifact and target.

## Focused offline UI checks

From the checkout root with Node.js 22+ and `uv` available:

```sh
uv run test/run_ui_qa.py --check
uv run --offline test/run_ui_qa.py
```

The first command prepares the script's pinned Pillow and Playwright environment
and checks WebP, Node and the browser before collecting tests. Set
`CHROMIUM_EXECUTABLE` to an installed Chromium or Edge executable if needed.
Avoid adding other environments to `PYTHONPATH`. The second command reuses the
cached environment and runs only desktop mode feedback, Android cold startup,
preview, artwork and runner checks. No app build or physical device is involved.
The optional legacy mode test skips without `LUMATESS_TEST_ORIGINAL_MODE_DIR`;
see [the fixture notes](../test/clock-cache-fill.md).
