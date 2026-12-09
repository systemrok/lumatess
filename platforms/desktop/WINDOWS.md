# Lumatess for Windows — x64 preview

Extract all of `Lumatess-<version>-Windows-x64.zip` to a local folder, then double-click `Lumatess-<version>.exe` beside this README. Keep the `runtime` folder beside the launcher; do not run the internal `runtime/Lumatess.exe` directly. No installer, administrator rights, Node.js, or separate server is required. This preview has no publisher signature or automatic updater.

The desktop app runs its own server on 127.0.0.1:45177. Only its own window is admitted. A second launch focuses the existing window; if another program owns the port, Lumatess reports a startup error rather than opening that program. Closing the window stops the server.

Your settings, library and remembered devices are local to this Windows user, under `%APPDATA%\Lumatess`. They are not synced from the web deployment. Save/export important work before removing this directory. Updating the extracted app does not require deleting it. Factory animations and previews are bundled for local use; see `runtime/resources/app/app/resources/factory-pack/NOTICE.txt`.

Open **Animation** to browse **Factory** and **New** offline. Selecting a tile previews it in place; with a connected device, that same selection requests playback. Changing collection or category does not send a command. Under **Settings**, connect by address, discover on Ethernet or Wi-Fi, or select a saved device. Windows Firewall or network isolation can block discovery callbacks; use **Probe and select** with the device’s LAN address if needed. The application does not change firewall rules.

## Clock and Music on the desktop

Lumatess includes 7 Clock faces and 12 Music effects. No separate download is needed. To use one, open **Settings → Probe and select** (or **Use device** on a saved Tittle). Clock and Music use the device you selected by its local IPv4 address, not a pinned MAC. The app checks for a fresh supported status before each start. A scan result or saved address alone is not a selection.

Use Brightness in the header for LED output and Music’s separate Microphone sensitivity for sound response. Click the named tile once to start it at the chosen brightness. Clock uses this computer’s local date and time. Brightness follows the acknowledged mode, not the tab you are browsing. An adjustment cannot install a preset. A cached selection sends no preset data. If the device explicitly asks for the selected preset, Lumatess can send the bundled bytes on the same connection. A missing or ambiguous reply stops the transfer; Lumatess does not retry automatically. A transfer acknowledgement confirms data delivery, not playback. An acknowledgement is not proof of visible playback. Select the intended address again when switching devices. These rules apply only to Clock and Music.

## Set up a Tittle

Open **Settings**, select **Set up a Tittle**, and choose a setup method. You must switch Wi-Fi networks in Windows yourself if the method requires it. Use only the device you intend to configure: entering setup mode can disconnect it from its previous network.

- **AP setup (requires wifi)** — Hold the device’s power button for about five seconds until it blinks white, release, then hold for about three more seconds until it blinks yellow. Join `Tittle-AP` in Windows Wi-Fi settings, even if Windows says “No internet.” Return to Lumatess and choose **Continue**. This checks the laptop’s connection without sending credentials. Enter the **home** Wi-Fi name and password, then choose **Send Wi-Fi credentials**. Stay on `Tittle-AP` until the result appears. Stay on **Tittle-AP** for the finish command. Lumatess sends it when the device reports back. If asked, choose **Yes, finish setup** only when the device is blinking purple. After acknowledgment, wait for purple to go out, then reconnect to home Wi-Fi. Lumatess searches there automatically; if it could not identify the device during setup, choose its name from the results. Search never resends credentials or the finish command.
- **Smart setup (experimental)** — Connect this PC to the intended network, put only the intended device in setup mode (hold until white, then release), and choose **Continue**. Select the sending adapter and choose **Continue** again. On the Wi-Fi details page, Lumatess tries to fill in the Wi-Fi name (SSID) and access point radio address (BSSID) independently. Either value can be changed; if Windows cannot read it, enter it yourself. Enter the Wi-Fi password in the wizard. The BSSID is the access point radio address, not the Tittle’s address. If more than one sending adapter is available, select the intended one. Detection does not send credentials or confirm that the Tittle can hear that radio. For a 2.4 GHz Tittle, use a compatible network. Only choose **Send Wi-Fi credentials** in a trusted location: nearby receivers may recover the password. No automatic retry.

The wizard does not save your Wi-Fi password, change firewall rules, or change your preferred device. In AP setup, **credentials sent** means the laptop finished writing the credentials but received no address report. A reported address comes from the device; neither result confirms it joined your home Wi-Fi. If setup fails, times out, or the send outcome is unknown, check the device and your router’s client list before starting another setup. Smart setup also ends with **Done**; stay on your home network. Smart setup checks the reporting Tittle on the selected adapter. If its identity matches, Lumatess sends one setup-completion message and checks the reply. If completion is not confirmed, Lumatess does not resend credentials or retry. Done only closes the wizard. If you closed an unfinished AP result, reopen **Set up a Tittle → Resume AP setup** in the same window. To make it your current device, select it separately under **Settings**.

## Licenses

Lumatess software: Copyright (c) 2026 systemrok. Licensed under the MIT License.

Factory animations copyright 2016 SPIN-R Ltd.

## Warning

This project is experimental: Use at your own risk. This project is an independent, community-developed project and is not affiliated with, endorsed by, sponsored by, or otherwise associated with SPIN-R Ltd. See other disclaimers below.

## Disclaimer

This project is provided “as is” and “as available,” without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, accuracy, reliability, or non-infringement.

Use of this project is entirely at your own risk. To the maximum extent permitted by applicable law, the authors, contributors, and maintainers shall not be liable for any direct, indirect, incidental, special, consequential, or other damages or losses arising from the use of, inability to use, modification of, or reliance upon this project.

You are solely responsible for evaluating the suitability of this project for your intended use and for any effects its use may have on your hardware, software, systems, data, networks, or other property.

Tittle is a registered trademark of SPIN-R Ltd in the United States and/or other countries. All other trademarks, product names, and company names referenced in this project are the property of their respective owners.

No ownership of, or rights to, any SPIN-R trademark or other SPIN-R intellectual property are claimed or implied.
