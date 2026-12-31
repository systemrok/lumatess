# Preview build policy

For each explicitly approved preview build, including a change confined to one platform, rebuild Android, Windows x64 and universal macOS from the same revision. A single-platform build is not a completed preview. In private development, include registered private-only targets from the same frozen revision in the approved build plan. Record a separate result for each; never make private signing, installation or device availability a prerequisite for the public set below. Documentation-only edits do not require a new build.

The Windows, macOS, and Android apps bundle the 7 clock faces and 14 music effects (12 Factory, Shockwave and Sound Terrain) in [`app/resources/mode-pack/`](../app/resources/mode-pack/). Neither users nor builders need a separate preset download. The Weather animation binaries are already in the [Factory collection](../app/resources/factory-pack/). These animation assets share the Factory animations’ [copyright notice](../app/resources/factory-pack/NOTICE.txt); the MIT license applies to the software. Run `python tools/check-public-tree.py` to verify the staged preset pack against its pinned manifest.

**Public releases.** Local Logs and Copy log remain available. Run `python tools/check-public-tree.py` on the staged source and `python tools/check_release_assets.py <download-directory>` on the exact final ZIPs and APK before distribution. Rebuild all three packages after changing the version.

Bump the root `package.json` version for each new downloadable build set. Use the same version in the Android `versionName`, lockfile and app footer. Increment the integer `buildNumber` and set Android `versionCode` to that value so the APK can update an installed copy. macOS uses the same number for `CFBundleVersion`; its short version stays numeric and the app footer shows the full prerelease version. For Beta 2 the Android manifest uses `versionCode` 49; the desktop build number is 47. Before an approved Android build, check the highest existing code so the new package can update the previous one. Preserve the application ID and signing key. Do not reuse a versioned filename for different bytes.

| Target | Download | User opens |
| --- | --- | --- |
| Android | `Lumatess-<version>-Android.apk` only (no wrapper ZIP) | The APK |
| Windows x64 | `Lumatess-<version>-Windows-x64.zip` | `Lumatess-<version>.exe` after extracting the whole ZIP |
| Universal macOS | `Lumatess-<version>-macOS-universal.zip` | `Lumatess-<version>.app` after extracting the ZIP |

Pull requests run [source checks](../docs/rc-workflow.md); pushes and tags do not start builds. Both platform build workflows are manual only. Android CI uses a disposable test key for build verification only; distribute the APK built with the established local signer. Test the extracted Windows launcher and the same Mac archive on both Intel and Apple Silicon. Verify the downloaded files and their SHA-256 checksums after copying them to the intended download location.

Run `python -B tools/check_release_assets.py <download-directory>` before publication. Stage only the three listed downloads and optional matching `.sha256` sidecars. Keep all other artifacts outside that directory.

These workflows do not tag a commit or publish a GitHub Release. Public distribution, including signing and asset redistribution review, is a separate decision.
