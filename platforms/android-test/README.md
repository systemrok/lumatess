# Lumatess for Android — test build

Select **Lamp**, **Clock**, **Music**, **Animation** or **Weather** directly from the main navigation. **Settings** contains Set up a new Tittle, Connect, Discover and Saved devices. The app always opens in standalone mode. A saved address is not a live connection; startup, browsing and switching tabs do not send device commands.

## Set up a new Tittle

**Settings → Set up a new Tittle → Open Android AP setup** opens the native standalone candidate. Manually join Tittle-AP. Precise foreground location permission and Location enabled are needed to check the connected SSID; the app does not read coordinates. The form opens only after the active Wi-Fi link and its gateway are verified. The device protocol sends credentials without encryption. Only explicit Send writes them. Remain on the setup network until the finish result. Home-network discovery does not select or save a guessed match. Physical provisioning has not been verified. Hosted Android has no setup transport.

If the device is already on Wi-Fi, connect the phone to the same network. In standalone Settings, tap **Discover**, then **Use device** under **Saved devices**. For a known private IP, use **Connect → Probe and select** instead.

## Standalone (no server)

- Install the signed APK as an update; do not uninstall if you want to keep your saved devices. The app imports existing Android names and the preferred address once. The previous preference file is not erased.
- Connect to the device's Wi-Fi LAN. In Settings, **Probe and select** a private IP, or choose **Discover**. Discovery remembers validated replies, including their reported MAC; it does not select a device. A status frame does not contain a MAC. A saved or discovered MAC is not required to probe or use Clock and Music. A short light acknowledgement still requires matching, fresh identity evidence. Rename and remove work offline.
- A manual selection can request a current-mode snapshot after status verification. Standalone sends one read-only request on the same Wi-Fi network to that device; no reply within 900 ms, a malformed reply, or an unknown mode leaves the mode unknown without undoing selection. Discovery and idle do not request it.
- After a successful probe, use On and Off, the color wheel, or Brightness. A highlighted power button indicates an acknowledged command, not measured device state. An unverified acknowledgement is reported as unconfirmed; no automatic retry.
- **Animation:** Choose **Factory** or **New**. Changing collection or category only browses. With no connected Tittle, tapping a tile previews it; with a verified Tittle selected, the same tap requests playback. In **New** you can play the seven bundled animations without a server. The phone keeps a record of which version it has installed on each Tittle. A copy installed by a different controller is not automatically treated as verified. If the outcome is unclear, check the display; Lumatess does not retry automatically.
- Lumatess includes 7 Clock faces and 12 Music effects. No separate download is needed. Each tap verifies the bundled bytes, the explicitly probed device on the active Wi-Fi LAN, and a fresh matching firmware 2.x status. A cached selection sends no data. Only an exact request for preset data starts a transfer, on the selecting connection. Each packet requires its own indexed acknowledgement; changing the selected device or Wi-Fi stops further writes. The final data acknowledgement confirms transfer, not playback. If all data was sent but the final acknowledgement timed out, check the display. Nothing is retried automatically. Clock and Music presets do not use animation slots or consult the neighbor table.

The standalone app does not prompt for a server address.

**Weather:** Type at least three characters to search the bundled city directory. Choose a city and °C or °F; both preferences are saved on the phone. Current conditions require internet access. To show the reading on a connected Tittle, tap **Use Weather mode**. If the lookup fails, no reading is sent. If the Tittle's acknowledgement is unclear, check its display; Lumatess does not retry. No Lumatess server or phone background service is needed for this one-time update.

## Build (Windows test host)

Use Android SDK platform 35/build-tools 36.0.0, a JDK, Python with Pillow, and the standard Android SDK development keystore in `~/.android/debug.keystore`. From the app checkout:

```
python platforms/android-test/build.py --out ../artifacts/android
```

The output directory receives `Lumatess-<version>-Android.apk` and `Lumatess-<version>-Android.zip`. The ZIP contains that exact signed APK and this document as `README.txt` at its root. The builder reads the version from the checkout’s `package.json` and refuses to build unless it is valid SemVer and matches the manifest’s `versionName`. For an installable update, increase `versionCode` and reuse the same package ID and signing key.

To test the shipped UI without hardware, set `STUDIO_TEST_APK` to the candidate and run `python platforms/android-test/tests/test_shared_shell.py -v` (Python Playwright + Chromium/Edge, Node). Use `-k setup_help` for native-launch gating in standalone, pinned HTTP and HTTPS modes. Run `python platforms/android-test/tests/qualify_ap.py` for the ephemeral-loopback AP transport checks. These fixtures intercept all requests and never contact a server or device. The full suite runs phone-size Chromium against APK members with no source fallback, plus a loopback Lumatess with injected device transports. It does not establish physical playback, provider access or an Android OS launch.

Run `python -B tests/qualify_native.py <signed-apk>` from `platforms/android-test` to rebuild and compare the APK’s DEX, run JVM proof/transport fixtures, and compare all 19 packets with the desktop sender. Use `--source-only` instead of an APK for JVM fixtures, SDK typechecking and loopback transfers of the seven Originals and 19 mode records; this path does not run D8, build an APK or verify a shipped package. The Original fixtures also require the Android Studio `layoutlib.jar` (set `WEATHER_LAYOUTLIB` if needed). Only the named-package path optionally accepts `--server-read <confirmed-base>` for a mode-catalog GET.

The builder verifies every included WebP and animation payload against the source gallery manifests, runs D8, aligns and signs the APK, and checks the signed APK’s signature, alignment and gallery contract. No Gradle, emulator or phone is needed to build. The minimum OS is Android 9 (API 28). Keep this test application ID and test key separate from production signing.
