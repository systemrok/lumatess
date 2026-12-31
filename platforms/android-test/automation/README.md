# Private Android automation mode

This is a test-only **application**, not a preference or hidden intent in the normal app. The regular package remains `local.lumatess.preview`. The separate package `local.lumatess.automation` runs the shared Studio UI in Android WebView under instrumentation, with its own UID and storage. It has **no permissions, no launcher, no exported activity and no network sender**. It does not open another app, clear its data, enable debugging, change system rotation, open setup, copy logs or ask for permissions.

## What runs

* Start on Lamp with a synthetic saved preference. Display that entry, but suppress the automatic saved-peer probe in this projection. A second, native boundary aborts if any probe, discovery, command or unrecognized bridge operation is requested. The only permitted calls are empty interface inventory, local city search using the packaged directory, and an offline current-conditions failure. No weather provider is contacted.
* Run the ordered steps in `QaSession.STEPS`. Exercise the two-row navigation, color wheel, favorites, header brightness, Clock and Music galleries, sensitivity, Factory and New animations, Droplight preview, city search, temperature unit and Logs. Reload and recheck the stored preference, favorite and unit without reconnecting. Uses actual DOM IDs, the native select element's change event and a QA-only stable Original slug selector. This tests UI behavior, not OS menu gestures, keyboard, physical controls or actual live acknowledgements.
* Each run initializes only the private fixture's test keys. No production history, real saved devices or previous owner data are imported. Reload persistence is not upgrade or process-death coverage. Select portrait and landscape in **separate** runs to test both layouts. Ignored orientation, blank captures, wrong step order, focus loss and timeouts are not passes.
* Android has a 120-second monotonic budget starting before activity creation; the host has a separate 165-second window including verification. These are not transferable hardware leases. `PixelCopy` captures only the test window's WebView. Nine PNGs and `report.json` go to a fresh app-specific external-files folder, not the media gallery. The host validates the exact receipt and emits `verified.json` only after checking every expected image and matching the installed digest again. An attempt file is not a pass. Preserve partial folders for diagnosis.

## Source verification — no APK

From `platforms/android-test` with the existing QA Python, Playwright, Pillow, Edge/Chromium, JDK and API 35 installed:

```text
python -IB tests/test_automation_mode.py -v
python -IB tests/test_automation_operator.py -v
python -IB tests/test_versioned_build.py -v
```

Set `CHROMIUM_EXECUTABLE` to the approved Chromium path. `LUMATESS_QA_EVIDENCE` can point to a fresh empty directory for desktop-rendered fixture captures. The source tests stage assets, run JVM policy checks, type-check against android.jar and replay the projected renderer against an isolated browser bridge fixture. They do not sign, assemble, install or launch an APK. Renderer success does not establish WebView HTTPS asset interception with network loads blocked on a specific device. Never grant network access to work around a blank view.

## Private operation — only after separate explicit approval

1. Use the normal non-RC Android inputs. The explicit build selector is `build.py --automation --out <private-directory>`. This is a separate local development-key path and produces only a `-QA-OFFLINE.apk`, never a tester ZIP. The regular/CI build does not enable this selector. Do not include the QA APK in a public release. Check version, application ID, single signer and digest before any separately authorized install. Never replace or uninstall the regular app to run this suite.
2. Use a trusted ADB path and independently pinned SHA-256 for the tool, the approved QA APK and each device serial. Keep identifiers private. Before running, put the selected unlocked device on its launcher, with no active setup or foreground work. Do not use a device someone is using. Require an authorized existing ADB transport. Use only within an approved window with room for host timeout and cleanup. The runner will neither wake nor unlock a device, switch users, install an APK, nor accept prompts.
3. Invoke `python -IB automation/run.py --help` for the required arguments. Example **shape only**:

```text
python -IB automation/run.py --run-offline --device pixel --orientation portrait --version <versionName> --adb <absolute-adb-path> --adb-sha256 <tool-pin> --serial-sha256 <hardware-pin> --apk-sha256 <qa-pin> --out <new-private-run-directory>
```

Use `samsung` for SM-T390. Keep the shared `.lumatess-offline-controller.lock` across each run, never launch concurrently. Do not rerun an ambiguous attempt. A host STOP prevents further host work, not an immediate stop of a phone already executing the bounded offline suite. There is no phone network egress. Confirm the instrumentation process ended before proceeding after an interruption.

## Hardware is a different authority

The automated UI suite cannot send to any Tittle. `peer.Probe` is a **separate host-only integration point** for a trusted operator to constrain a *single read-only status request*. It is not exposed to the app or CLI. No live grant, default target, hardware transport, or automatic follow-up is included. Before integrating an operator, supply a one-use reservation directory, a single authorized private IPv4/MAC pair, the original absolute monotonic cutoff in ns, monotonic clock and a trusted owner callback. That callback must recheck the lease, route, identity, STOP state, independent observation and readback capability at every stage. The adapter must use bounded, immediate, unbuffered I/O and never retry, queue or write on close. It must expose the connected `(host, port)` and bound each stage to the same cutoff. The gate issues only status, never playback. Revalidate the raw reply separately. An unqualified sender, a mock, an allowlisted address or a UI pass does not establish live authority. Never count a host action as handset playback.
