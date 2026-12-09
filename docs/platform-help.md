# Lumatess: set up and use your Tittle

Choose your edition: [Windows](#windows) · [macOS](#macos) · [Android](#android) · [Web](#web). The in-app Help opens only the chapter for the edition you are using. Each chapter includes the relevant topics below and ends with the notices from its release README.

**Already on your Wi-Fi?** Do not put the device back in setup mode. [Find and select it](#find-and-select-your-tittle) instead. Only the Windows and macOS editions can put a new device on Wi-Fi.

Setup light references: SPIN-R’s [Tittle Light instruction manual](https://manuals.plus/m/3fd91e6f7ecd4d7b2acac54759e8e277d32f9641e22e0b8f832f4a6a222b73ac.pdf), “Connect to your WiFi network,” steps 4b–4f; original Android app 2.2.25, `wifi_setup_method_standard_config_guide_one_step_one`, `_one_step_two`, `_four`, `_four_2` and the `standard_config_connecting` illustration. The owner observations in the setup sections are separate from those instructions.

## Windows

1. Extract **all** of `Lumatess-<version>-Windows-x64.zip` to a local folder. Open the versioned `Lumatess-<version>.exe` beside `README.txt`. Keep the `runtime` folder beside it; don't launch the executable inside `runtime`. No installer, administrator rights or separate server is needed. This preview is not publisher-signed.
2. If the device is already on your network, go to **Settings → Discover**. Select the Ethernet or Wi-Fi adapter on that network. If Windows Firewall or network isolation prevents discovery, use **Probe and select** with the device's local IPv4 address instead. Don't turn off the firewall.
3. For a new device, choose **Settings → Set up a Tittle**. Use [AP setup](#ap-setup) if you can join its temporary Wi-Fi network. Use [Smart setup](#smart-setup) to stay on your home Wi-Fi instead. Both methods need a compatible 2.4 GHz home network.

**If the app won't open:** Start the outer launcher, not a file inside the ZIP. If another copy is running, bring its window to the front. The app uses its own local server on port 45177. Don't delete your saved data to fix a launch problem: the extracted program and your Windows user data (`%APPDATA%\Lumatess`) are separate.

## macOS

1. On macOS 13 or later, extract `Lumatess-<version>-macOS-universal.zip`, move the included `.app` to **Applications**, then open it. It runs on Intel and Apple Silicon. This ad-hoc-signed preview is not notarized. If macOS blocks it, check the supplied SHA-256 checksum first. Only for a copy you trust, use **System Settings → Privacy & Security → Open Anyway** if offered. Don't disable Gatekeeper.
2. If the device is already on your Wi-Fi, skip setup. Allow local-network access if prompted, open **Settings → Discover** and select the interface on its network. If you know the device's LAN address, **Connect → Probe and select** avoids the discovery step.
3. For a new device, open **Settings → Set up a Tittle**. For [AP setup](#ap-setup), switch to Tittle-AP yourself in the Mac's Wi-Fi settings. For [Smart setup](#smart-setup), use a connected Wi-Fi adapter, not Ethernet or a VPN. Choosing Smart setup can prompt for optional Location Services access to identify your Wi-Fi radio. If you allow it, the wizard checks again automatically. If you decline or a field stays blank, enter the missing value yourself. Autofill never sends credentials.

**If the Mac changes networks:** Look at the connected Wi-Fi name, not just the list of nearby networks. AP setup won't send credentials if the Mac has already returned to home Wi-Fi. For discovery and control after setup, the opposite applies: leave Tittle-AP and rejoin home Wi-Fi.

## Android

1. Install the signed `Lumatess-<version>-Android.apk` on Android 9 or later. To keep saved devices when updating a compatible build, install over the existing app instead of uninstalling it. The app opens in standalone mode; no server address is needed.
2. **For a new device:** in standalone mode choose **Settings → Set up a new Tittle → Open Android AP setup**. This test candidate checks the connected Tittle-AP network before showing the home Wi-Fi form. Android must allow precise location to reveal the connected network name. The device protocol sends the password without encryption; only send on a setup network you trust. Home Wi-Fi discovery does not select a device. Physical provisioning has not been verified.
3. **For an existing device:** use **Settings → Discover**, then **Use device** under **Saved devices**. If you already know its home IPv4 address, use **Settings → Connect → Probe and select**. A saved address on the phone is not a live connection; select it to enable control.
4. Lumatess includes 7 **Clock** faces and 12 **Music** effects. In **Animation → New**, you can play the seven bundled animations without a server. With no connected Tittle, tapping a tile only previews it. With a verified Tittle selected, tapping a tile requests playback and can install the animation. If Lumatess cannot verify an existing copy, it tells you rather than claiming the selected animation played.
5. In **Weather**, type at least three characters to find your city, then choose °C or °F. The phone remembers both choices. Current conditions need internet access, but no Lumatess server. Browsing does not change the Tittle. Tap **Use Weather mode** to send the current reading to the selected Tittle over Wi-Fi. The phone does not keep sending updates after you close the app.

**If nothing replies:** Check the phone is on the device's Wi-Fi LAN, not mobile data, a guest network that isolates clients, or Tittle-AP. Check the address in your router, then probe it. Reinstalling the app or entering setup mode is not necessary to try another address.

## Web

1. Open the full Lumatess address from your host, including any path after the hostname. To host it yourself with Node.js 22, open a terminal in the folder containing `package.json`, run `npm start` and visit `http://127.0.0.1:5177/` on that computer. Leave the terminal open; `Ctrl+C` stops the server. For Docker, run `docker compose -f deploy/compose.yaml up -d` from the source folder and open the same local address. Don't expose device controls directly to the internet.
2. **For a new device:** use AP or Smart setup in a supported Windows or Mac app first. The browser edition does not send Wi-Fi credentials. When the device is on your home Wi-Fi, return to Lumatess in your browser and select it here.
3. **For an existing device:** choose **Settings → Discover**, select the **server's** interface on the device's LAN, then choose **Discover** and **Use device**. If the router lists the device but the scan misses it, try **Connect → Probe and select** with that address.
4. Presets available in Clock and Music depend on the server build and its installed assets. If a face is visible but disabled, check the selected device and any message above the controls before assuming it is available to play.

**If the page opens but no device responds:** The browser loads the page; the server talks to the device. Putting your browser on the same Wi-Fi is not enough if the server is elsewhere. A container can reach the page's clients but still miss discovery broadcasts. Ask the host to check the server's LAN route and use direct probe before changing network settings.

## AP setup

Choose AP if you can briefly disconnect this computer from home Wi-Fi. Only put the device you intend to configure in setup mode. If it already works on your network, skip these button presses and [select it instead](#find-and-select-your-tittle).

1. Open **Settings → Set up a Tittle → AP setup (requires wifi)**. Start with the device **already powered on**. Hold its physical power button for **5 seconds** until it **blinks white**, then release. Hold it again for **3 seconds** until it **blinks yellow**, then release. This second hold switches the device to its own setup network.
2. In the computer's Wi-Fi settings, join **Tittle-AP** and stay on it even if it says **No internet**. Return to Lumatess and choose **Continue**. This checks the network without sending a password. If the check fails, make sure the computer has not automatically rejoined your home network.
3. Enter the name and password for your **home 2.4 GHz Wi-Fi**, not for Tittle-AP. Choose **Send Wi-Fi credentials** once. Keep the computer on Tittle-AP until the result appears. Closing the window is not a way to take back credentials already sent.

**What to watch for.** The original app's AP illustration shows blue, then orange, then purple while connecting. It doesn't say what blue and orange mean individually, or whether they are solid or blinking. Its instructions specifically identify **blinking purple** with joining the network and say to wait for the purple light to go out. A solid purple display is not that signal. A network join is not the final setup acknowledgement.

| Result | Next step |
| --- | --- |
| **The device reports back** | Stay on Tittle-AP. Lumatess sends the finish command there and waits for its reply. |
| **Is your Tittle blinking purple?** | If it is blinking purple, choose **Yes, finish setup**. If not, choose **Not yet**. A late device report can still finish setup automatically. Neither path sends the password again. |
| **AP finish acknowledged** | Wait for purple to go out, then reconnect the computer to the home Wi-Fi you entered. Lumatess searches for the device on that network automatically. |
| **No finish reply** | The command may already have worked. Lumatess does not repeat it. Finding the device on home Wi-Fi confirms reachability, not the missing reply. |

When Lumatess can match the device to its setup report, the device is automatically saved after verification on home Wi-Fi, but not selected. Otherwise, choose the device you recognize by name. No IP address is needed. If the device is missing or the names are indistinguishable, use **Search again**; Lumatess won’t choose one for you.

## Smart setup

Use Smart setup to stay on the home Wi-Fi network; **do not join Tittle-AP**. This method is experimental and is not confidential: nearby receivers may recover the Wi-Fi password. Use it only in a trusted location with just the intended device in setup mode.

1. Connect the computer to Wi-Fi. Open **Settings → Set up a Tittle → Smart setup (experimental)**. With the device **already powered on**, hold its physical power button for **5 seconds** until it **blinks white**, then release. **Stop at white.** The extra press for yellow is only for AP setup.
2. Choose **Continue**, select the connected Wi-Fi adapter that will send the details, then choose **Continue** again. An Ethernet or VPN connection is not a Wi-Fi sender. If the list is empty, connect to the intended Wi-Fi and choose **Retry**. If the network changed after the list opened, refresh the adapters before continuing.
3. Check **Target Wi-Fi name (SSID)** and **Access point radio BSSID** separately. The BSSID identifies the specific 2.4 GHz radio, not the device, computer, or router's IP address. Look up the radio in your router's Wi-Fi settings if either suggestion is missing or wrong. If you can't identify it, use AP setup rather than guessing.
4. Enter the Wi-Fi password and choose **Send Wi-Fi credentials** once. Stay on home Wi-Fi. The app doesn't save the password. Wait for the result before trying anything else.

**What to watch for.** The original Tittle Light instruction manual (Wi-Fi setup, steps 4b–4f) describes blinking white at entry, **blinking red** when the search finds the device, then **blinking green** when it connects. Red in that sequence is not a bad-password warning. These are blinking animations, not meanings assigned to solid red or green. Green can persist while final confirmation is pending.

After final confirmation the green blinking should stop. The owner reports that the display **usually goes dark** at that point. Darkness by itself proves neither success nor failure. In Lumatess, read the result below; **Done** only closes the wizard and doesn't send another command.

| Result | Next step |
| --- | --- |
| **The device reported** an address | Note it. The report alone doesn't verify the device or confirm setup. Check that address on home Wi-Fi before considering a new setup. |
| **Tittle joined Wi-Fi; setup completion not confirmed** | The app verified the device on the selected link but could not confirm its final reply. Check the device and address. A light-control reply does not finish Smart setup. |
| **Tittle joined Wi-Fi; setup complete** | The verified device returned the expected final reply. It is automatically saved, not selected. Choose Done, then **Use device** in Saved devices. If the app reports it could not save, use Discover or Probe and select on home Wi-Fi. |
| **Setup timed out** or **the send outcome is unknown** | Check the router's client list and try Discover or a known address first. A missing reply does not tell you the password was wrong or that it never reached the device. |

## Find and select your Tittle

1. Open **Settings → Discover** on the home network. Choose the network interface that reaches the device, then **Discover**. Valid replies are saved automatically. A scan does not select the first result or change the device you were controlling.
2. In **Saved devices**, compare the name **and address**, then choose **Use device**. Or select that entry in the header's **Device** menu. To enter an address yourself, use **Connect → Probe and select** with the device's local IPv4 address, not the router's. A successful manual probe remembers and selects the device; there is no separate Save device button.
3. Wait for the connection check. A listed name is a saved record, not permission to send to that address. If the check fails, read **Details** in the header. Check the address before selecting anything else, especially if several devices have the same name.

**Mode at selection** is a snapshot, not a live monitor. When you manually select a verified device, Lumatess asks once what mode it reports. For example, **Clock** means the device reported clock mode at that moment; **Lamp (off)** means zero lamp intensity, not disconnected power. **Mode not reported** means the separate mode query didn't give a recognized answer; it does not undo a successful connection. Changing a tab does not refresh the snapshot or send a mode command.

**Manage names and old addresses.** Choose **Manage devices…** in the header to open Settings. Edit the name in a saved row, then choose the check mark or press Enter to save it. Press Escape to discard an edit. Use the row's remove button and confirm only if you want to forget that record. Removing the selected device also clears that choice; it doesn't reset the physical device or remove it from Wi-Fi.

## Use the controls

**Power and Lamp.** Check the device name in the header. **Off** sends darkness; it does not disconnect power. **On** restores the last acknowledged mode for this selection at the chosen brightness. Clock, Music and Animation resume from cache only. A highlighted button means the device acknowledged a command, not that Lumatess measured the light. Neither button is highlighted for a new selection or an unconfirmed write. In **Lamp**, use the color wheel or recall a favorite to request that color.

**Clock and Music previews.** Hover or focus a card on desktop to preview it without sending anything. Clicking or tapping an enabled card still starts that preset on the selected Tittle. The chosen card can continue its preview; with reduced motion it shows a still image. The Clock preview shows a sample time, not the time sent to your Tittle.

**Clock.** Choose a face such as **Digital** to send the local date and time of the computer or phone displaying Lumatess. Set its clock and time zone correctly first. The **Brightness** slider beside On and Off adjusts the acknowledged mode, even from Settings. If the device is off or its mode is unknown, the value stays local until the next explicit start. For Animation, brightness always waits for the next explicit start; moving the slider never plays or installs an animation.

**Music.** Choose a named effect such as **Sparks**. Use **Brightness** for LED output and **Microphone sensitivity** for sound response. These settings are independent. Changing either after an acknowledged Music start reapplies that effect without installing preset data. You do not need to stream sound from the app.

**Animation.** Choose **Factory** or **New** from the collection menu. Within Factory, choose a category to narrow the grid or **All categories** to clear the filter. Changing a collection or category browses only. Selecting a tile previews it in place; with a verified device, that same action requests playback where supported. There is no separate Play button. To browse without changing what's playing, use the menus rather than choosing another tile.

## Troubleshooting

| Symptom | What to check first |
| --- | --- |
| No devices found | Make sure the device is on and the host can reach its home LAN. Select the correct interface rather than a VPN or unrelated adapter. Find the device's current IPv4 address in the router and try **Probe and select**. A missed broadcast is not a reason to repeat Wi-Fi setup. |
| The name is saved but power or presets are disabled | Choose **Use device** on the intended row, then wait for the status reply. If the address changed, discover again and compare the new address before selecting. A remembered name or an old successful session is not a current connection. |
| Wrong device, or wrong time on the clock | Check the name and IP in the header before another command. For a clock, check the time zone and time on the phone or computer running the interface, then choose the intended face once. |
| A tile is disabled or there's a cache or transfer message | Read the header and open **Details** if offered. A preset preview is not proof that this build can play it. A cached preset needs no data transfer; a build with bundled data can supply it if the device asks. Do not repeatedly tap a tile while a request is pending. |
| Command unconfirmed, or the display didn't change | Look at the physical display and the specific header result. A missing reply leaves the outcome unknown; an acknowledgement confirms a reply, not visible playback. Check the intended device, selected mode, and brightness before deliberately sending another command. |
