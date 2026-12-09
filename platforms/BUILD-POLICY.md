# Preview build policy

For each explicitly approved preview build, including a change confined to one platform, rebuild Android, Windows x64 and universal macOS from the same revision. A single-platform build is not a completed preview. Documentation-only edits do not require a new build.

The Windows, macOS, and Android apps bundle the 7 clock faces and 12 music effects in [`app/resources/mode-pack/`](../app/resources/mode-pack/). Neither users nor builders need a separate preset download. The Weather animation binaries are already in the [Factory collection](../app/resources/factory-pack/). These animation assets share the Factory animations’ [copyright notice](../app/resources/factory-pack/NOTICE.txt); the MIT license applies to the software. Run `python tools/check-public-tree.py` to verify the staged preset pack against its pinned manifest.

Bump the root `package.json` version for each new downloadable build set. Use the same version in the Android `versionName`, lockfile and app footer. Increment the integer `buildNumber` and set Android `versionCode` to that value so the APK can update an installed copy. macOS uses the same number for `CFBundleVersion`; its short version stays numeric and the app footer shows the full prerelease version. For Beta 2 the Android manifest uses `versionCode` 49; the desktop build number is 47. Before an approved Android build, check the highest existing code so the new package can update the previous one. Preserve the application ID and signing key. Do not reuse a versioned filename for different bytes.

| Target | Download | User opens |
| --- | --- | --- |
| Android | `Lumatess-<version>-Android.apk` only (no wrapper ZIP) | The APK |
| Windows x64 | `Lumatess-<version>-Windows-x64.zip` | `Lumatess-<version>.exe` after extracting the whole ZIP |
| Universal macOS | `Lumatess-<version>-macOS-universal.zip` | `Lumatess-<version>.app` after extracting the ZIP |

Pull requests run [source checks](../docs/rc-workflow.md); pushes and tags do not start builds. Both platform build workflows are manual only. Android CI uses a disposable test key for build verification only; distribute the APK built with the established local signer. Test the extracted Windows launcher and the same Mac archive on both Intel and Apple Silicon. Verify the downloaded files and their SHA-256 checksums after copying them to the intended download location.

These workflows do not tag a commit or publish a GitHub Release. Public distribution, including signing and asset redistribution review, is a separate decision.
