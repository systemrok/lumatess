# Lumatess for Android — test build

Select **Lamp**, **Clock**, **Music**, **Animation** or **Weather** directly from the main navigation. **Settings** contains Set up a new Tittle, Connect, Discover and Saved devices. The app always opens in standalone mode. A saved address is not a live connection; startup, browsing and switching tabs do not send device commands.

If your Tittle is already on Wi-Fi, connect the phone to the same network. In standalone Settings, tap **Discover**, then **Use device** under **Saved devices**. For a known private IP, use **Connect → Probe and select** instead.

## Set up a new Tittle

**Setting up a new Tittle?** Use standalone mode. Hosted Android cannot set up Wi-Fi. In **Settings → Set up a new Tittle**, choose one method below. Android may request network and location permissions needed for wi-fi. Enable Location and allow precise location while using Lumatess to check Wi-Fi details. The app does not read coordinates.

**AP setup**

**1. Your Wi-Fi.** Enter your 2.4 GHz home Wi-Fi details first. Under **Wi-Fi name (SSID)**, check the suggested Wi-Fi name, choose a nearby 2.4 GHz network from the list, or type the exact name for a hidden network. If the list is empty, choose **Check Wi-Fi** or type the name. Changing the network name clears the password. Enter your home **Wi-Fi password**, not a password for Tittle-AP. Use 8–63 UTF-8 bytes or leave it blank for an open network.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

Choose **Continue**. Lumatess keeps your details only in memory for up to five minutes, including your visit to Wi-Fi settings. If they expire before you choose **Connect**, enter them again. Switching networks doesn’t send them.

**2. Prepare your Tittle.** Turn on your Tittle. Hold the power button for **5 seconds** and release it when you see the **white waterfall animation**. Hold it again for **3 seconds** and release it at the **yellow waterfall animation**.

Choose **Open Wi-Fi settings**. Join **Tittle-AP** and stay connected without internet. This is normal. Only continue if you trust this hotspot. Its name doesn’t verify its owner. Return to Lumatess. It automatically checks the hotspot. If the check fails, confirm you’re still on Tittle-AP, check Wi-Fi permissions and choose **Retry**.

**3. Connect your Tittle.** Once Lumatess verifies the connection to **Tittle-AP**, choose **Connect** once. Stay on Tittle-AP until Lumatess asks you to switch back.

**Blue means** your Tittle is joining Wi-Fi. **Orange means** it has received an IP address. **Purple means** it’s finishing setup. On an uninterrupted connection, Lumatess sends the finish command automatically when your Tittle reports its address.

**Reconnect to Tittle-AP:** If the connection drops, choose **Open Wi-Fi settings**. Rejoin the same hotspot and stay connected without internet. Return to Lumatess and check the connection when prompted. Lumatess does not resend your Wi-Fi details. If the local address is unchanged, allow up to **11 seconds** for another address report. If Lumatess shows the new report and asks you to confirm, choose **Finish setup**. Choose **Yes, finish setup** only while the **purple waterfall animation** is showing. Reconnecting doesn’t restart the timer.

**If there’s no address report:** On an uninterrupted connection, the initial wait is up to 45 seconds. You then have up to 75 seconds to confirm. If prompted, look for the **purple waterfall animation** on your Tittle. Choose **Yes, finish setup** only if you see it. For solid purple or any other light, choose **Not yet**. A late report can still trigger the same finish step. This prompt comes before the finish command.

**4. Watch your Tittle.** This separate screen shows what to watch for on your Tittle. Stay connected to **Tittle-AP**. You may already have seen part of the **blue → orange → purple** sequence on your physical Tittle. The illustration loops; it doesn’t show live progress. Wait until the purple waterfall animation ends on your Tittle, then choose **Continue**.

**5. Return to your home Wi-Fi.** Choose **Open Wi-Fi settings**. Reconnect to your home Wi-Fi on **2.4, 5 or 6 GHz**, then return to Lumatess. You have up to two minutes from **Continue**, within five minutes of **Connect**. Retry does not restart the timer. Lumatess automatically looks for your Tittle on your home Wi-Fi. It must independently verify that it found the same Tittle. It then saves and selects your Tittle, then sends one Lamp command for a soft green glow. If Lumatess restored the connection, **Tittle connected and ready** means your Tittle acknowledged that command. Check the light on your Tittle.

**6. Setup complete.** Look for **Setup complete** or **Tittle connected and ready**. Choose **Done** to close the result.

**Smart setup**

**1. Your Wi-Fi.** If possible, connect to your home **2.4 GHz Wi-Fi**. On a direct Wi-Fi connection, choose **Check Wi-Fi**. If asked, choose the connection to your home network. If the check fails, review your connection and permissions, then choose **Retry**.

Enter your **Wi-Fi name (SSID)** and **Wi-Fi password**. Use 8–63 UTF-8 bytes for the password, or leave it blank for an open network.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

Choose **Continue**. This doesn’t send your details. Lumatess keeps your details in memory for up to five minutes.

**2. Select an access point.**

On 2.4 GHz Wi-Fi, Lumatess uses the current access point when available. On 5 or 6 GHz, Lumatess automatically selects the strongest available 2.4 GHz access point with the same Wi-Fi name. Signal strength is measured here, not at your Tittle. In **Advanced Wi-Fi settings**, you can choose a different match, select **Refresh access points** or enter the BSSID manually. Refresh does not switch networks or replace your edits.

On **5 or 6 GHz**, both bands must use the same Wi-Fi name and password. Check the **2.4 GHz BSSID** against your router settings. Use that address, not the address of your current band. Your router must forward multicast between bands. If unsure, connect to 2.4 GHz Wi-Fi and check again.

If Lumatess can’t determine your Wi-Fi band, switch to a known 2.4 GHz connection or use AP setup. If you supply missing Wi-Fi details manually on a 2.4 GHz connection, use **Discover** afterward. Typed details can’t verify the connection.

Check the selection, then choose **Continue**. To change your Wi-Fi name or password, choose **Cancel** and start again.

**3. Prepare your Tittle.** Turn on your Tittle and hold its power button for **5 seconds**. Release it when you see the **white waterfall animation**. Stop at white for Smart setup.

Check the home Wi-Fi name. To change the access point, choose **Cancel** and start again. When you’re ready, choose **Connect** once.

**4. Connecting.**

Stay on your home network and keep Lumatess open for up to one minute.

Lumatess verifies which Tittle responded and checks its identity again before finishing automatically. **Cancel** stops setup but can’t take back details already sent. If unsure whether your Tittle joined, check **Settings → Discover** before trying again.

**5. Setup complete.**

Look for **Setup complete** and a soft green glow. Choose **Done** to close the result.

Physical provisioning has not been verified for this beta.

### Setup results

**Setup complete.** Both methods require a confirmed finish and one verified match on your Wi-Fi. Lumatess automatically saves your Tittle, checks and selects that same Tittle, then sends it one Lamp command for a soft green glow. The result shows your Tittle’s name, IP address, MAC address and firmware. Check the light on your Tittle. **Done** only closes the result.

| If you see | What to do |
| --- | --- |
| **Nothing sent** | Check your 2.4 GHz Wi-Fi and app permissions. |
| **No reply** | Your Tittle may have received the details. Check **Settings → Discover** on your Wi-Fi before trying again. |
| **Setup interrupted** | The outcome may be unknown, but nothing was resent. Check Discover. |
| **Tittle not verified** | An address alone does not identify your Tittle. Check Discover. |
| **More than one Tittle responded** | Lumatess won’t guess. Check Discover and put only one Tittle in setup mode if needed. |
| **Setup stopped** | The finish command was not sent. Check Discover before trying again. |
| **No confirmation** | The finish command may have worked. Check Discover. Do not repeat setup. |

**Setup confirmed** means the Tittle acknowledged setup, but a later check didn’t finish. Don’t repeat setup. **Setup complete** means the green Lamp command was also acknowledged.

| Result | What happened |
| --- | --- |
| **Couldn’t save** | Use Discover to add your Tittle. No Lamp command was sent. |
| **Selection failed** | Your Tittle is saved. Use **Probe and select** in Settings. No Lamp command was sent. |
| **Lamp not sent** | Your Tittle was selected, but the connection changed before the command. |
| **Lamp unconfirmed** | Check the light on your Tittle. The command may have worked. Lumatess does not retry it. |

## Standalone (no server)

- Install the signed APK as an update; do not uninstall if you want to keep your saved devices. The app imports existing Android names and the preferred address once. The previous preference file is not erased.
- Connect to the device's Wi-Fi LAN. In Settings, **Probe and select** a private IP, or choose **Discover**. Discovery remembers validated replies, including their reported MAC; it does not select a device. A status frame does not contain a MAC. A saved or discovered MAC is not required to probe or use Clock and Music. A short light acknowledgement still requires matching, fresh identity evidence. Removing a saved device works offline.
- **Rename** changes the name on the Tittle itself. Use **Discover** to save its MAC, then **Use device** to select it. On firmware 2.5 or 2.10, enter 1–20 printable ASCII characters without leading or trailing spaces and confirm the change. Lumatess checks the connected Tittle’s address, MAC, firmware and name before and after the change. An unconfirmed rename is not retried. Use **Discover** to check the current name.
- A manual selection can request a current-mode snapshot after status verification. Standalone sends one read-only request on the same Wi-Fi network to that device; no reply within 900 ms, a malformed reply, or an unknown mode leaves the mode unknown without undoing selection. Discovery and idle do not request it.
- After a successful probe, use On and Off, the color wheel, or Brightness. A highlighted power button indicates an acknowledged command, not measured device state. An unverified acknowledgement is reported as unconfirmed; no automatic retry.
- **Animation:** Choose **Factory** or **New**. Changing collection or category only browses. With no connected Tittle, tapping a tile previews it; with a verified Tittle selected, the same tap requests playback. In **New** you can play the eight bundled animations without a server. The phone keeps a record of which version it has installed on each Tittle. A copy installed by a different controller is not automatically treated as verified. If the outcome is unclear, check the display; Lumatess does not retry automatically.
- Lumatess includes 7 Clock faces and 14 Music effects: 12 under **Factory** and Shockwave and Sound Terrain under **New** for firmware 2.10. No separate download is needed. Each tap verifies the bundled bytes, the explicitly probed device on the active Wi-Fi LAN, and a fresh matching firmware 2.x status. A cached selection sends no data. Only an exact request for preset data starts a transfer, on the selecting connection. Each packet requires its own indexed acknowledgement; changing the selected device or Wi-Fi stops further writes. The final data acknowledgement confirms transfer, not playback. If all data was sent but the final acknowledgement timed out, check the display. Nothing is retried automatically. Clock and Music presets do not use animation slots or consult the neighbor table.

The standalone app does not prompt for a server address.

**Weather privacy:** Current conditions are requested from `app.tittlelight.com` using the city ID. Only this HTTPS request skips certificate verification, so someone on the network could supply false conditions. Logs include the city, provider, elapsed time and result.

**Weather:** Type at least three characters to search the bundled city directory. Choose a city and °C or °F; both preferences are saved on the phone. Current conditions require internet access. To show the reading on a connected Tittle, tap **Use Weather mode**. If the lookup fails, no reading is sent. If the Tittle's acknowledgement is unclear, check its display; Lumatess does not retry. No Lumatess server or phone background service is needed for this one-time update.

## Licenses and credits

Lumatess is a free, non-commercial community project. Lumatess software © 2026 systemrok is licensed under the [MIT License](../../LICENSE). Third-party software, data and artwork retain their own licenses and copyrights.

**Weather and location data.** The offline city picker uses [OpenWeather’s city list](https://bulk.openweathermap.org/sample/city.list.json.gz), reformatted and compressed for local search. State, province and region names are adapted from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Lumatess matches these names to city records and flags places with identical names. Current weather is requested separately through the Tittle weather service.

**Factory animations.** Factory animations copyright 2016 SPIN-R Ltd.

For the full software license and data credits, open **Help → Credits and licenses → View third-party notices**.

## Build (Windows test host)

Use Android SDK platform 35/build-tools 36.0.0, a JDK, Python with Pillow, and the standard Android SDK development keystore in `~/.android/debug.keystore`. From the app checkout:

```
python platforms/android-test/build.py --out ../artifacts/android
```

The output directory receives `Lumatess-<version>-Android.apk` and `Lumatess-<version>-Android.zip`. The ZIP contains that exact signed APK and this document as `README.txt` at its root. The builder reads the version from the checkout’s `package.json` and refuses to build unless it is valid SemVer and matches the manifest’s `versionName`. For an installable update, increase `versionCode` and reuse the same package ID and signing key.

For release QA, use only reviewed non-provisioning checks with `STUDIO_TEST_APK` pinned to the approved signed candidate. Keep AP and Smart setup manual and separate from release automation. See [Android setup checks](tests/SETUP-MANUAL.md). Source contracts and encoding comparisons do not prove association, delivery or completion.

Run `python -B tests/qualify_native.py <signed-apk>` from `platforms/android-test` to rebuild and compare the APK’s DEX, run JVM proof/transport fixtures, and compare all 21 packets with the desktop sender. Use `--source-only` instead of an APK for JVM fixtures, SDK typechecking and loopback transfers of the eight Originals and 21 mode records; this path does not run D8, build an APK or verify a shipped package. The Original fixtures also require the Android Studio `layoutlib.jar` (set `WEATHER_LAYOUTLIB` if needed). Only the named-package path optionally accepts `--server-read <confirmed-base>` for a mode-catalog GET.

The builder verifies every included WebP and animation payload against the source gallery manifests, runs D8, aligns and signs the APK, and checks the signed APK’s signature, alignment and gallery contract. No Gradle, emulator or phone is needed to build. The minimum OS is Android 9 (API 28). Keep this test application ID and test key separate from production signing.