Lumatess for Mac — Universal preview (Intel and Apple Silicon)

Extract the ZIP on the Mac, drag the versioned Lumatess `.app` into Applications, and open it. macOS 13 or later is required by the bundled Electron runtime. No Node installation, Apple Developer membership, Rosetta, or subscription is required. This is an ad-hoc-signed preview, not a notarized or identified-developer release. macOS may block a downloaded copy: verify its SHA-256 against the checksum received from the distributor. Only if you trust that copy, use System Settings → Privacy & Security → Open Anyway after the initial launch attempt, if your Mac offers it. Do not disable Gatekeeper. Managed Macs may not permit an exception.

Open **Animation** to browse **Factory** and **New** offline. For an already-networked Tittle, allow local-network access if macOS asks, then open Settings to connect by address, discover on Ethernet or Wi-Fi, or select a saved device. Selecting a tile previews it in place; with a connected device, that same selection requests playback. Changing collection or category does not send a command.

## Set up a Tittle over Wi-Fi

Open **Settings → Set up a Tittle** and choose a method.

**AP setup:** Put the Tittle in yellow AP mode as shown in the wizard. In the Mac’s Wi-Fi settings, join **Tittle-AP**, stay on it even without internet, then return to Lumatess and choose **Continue**. Enter your home Wi-Fi details and choose **Send Wi-Fi credentials** once. If Lumatess cannot verify the setup network and its route, it will not send. Stay on **Tittle-AP** for the finish command. Lumatess sends it when the device reports back. If asked, choose **Yes, finish setup** only when the device is blinking purple. After acknowledgment, wait for purple to go out, then reconnect to home Wi-Fi. Lumatess searches there automatically; if it could not identify the device during setup, choose its name from the results. Search never resends credentials or the finish command.

**Smart setup (experimental):** Connect the Mac to Wi-Fi and choose the sending adapter. Ethernet and VPN adapters are not Smart senders. If no Wi-Fi sender appears, check the Mac’s connection and choose **Retry**.

Check the target 2.4 GHz Wi-Fi name (SSID) and the access point’s radio address (BSSID). The BSSID is not the Mac’s Wi-Fi address, the router’s LAN address, or the Tittle’s MAC. macOS can return a network name while withholding the BSSID. To fill it in manually, Option-click the Wi-Fi menu while connected to the target radio or look up that radio’s BSSID in the router settings.

Choosing **Smart setup** lets Lumatess ask macOS for Location Services access to read the current Wi-Fi association. This is optional and separate from Local Network access. Launching the app or choosing AP setup does not ask. You can leave the Wi-Fi details form open while deciding. If you allow access later, Lumatess checks the same adapter and fills available details without replacing your edits; you do not need to refresh. Going Back or cancelling stops these checks. Lumatess does not request coordinates. If you decline, or macOS still withholds a value, enter it manually. To review denied access, open **System Settings → Privacy & Security → Location Services**. The **Lumatess → Allow Wi-Fi Autofill…** menu remains available.

Smart setup is not confidential: nearby receivers may recover the Wi-Fi credentials. Autofill does not send them. Only choose **Send Wi-Fi credentials** when you intend to send them.

A reported address alone does not confirm setup. Lumatess checks the device’s identity on the selected link before attempting completion. If completion is not confirmed, check the device rather than assuming the display changed. Closing the result does not resend the command.

## Clock and Music on the desktop

Lumatess includes 7 Clock faces and 12 Music effects. No separate download is needed. To use one, open **Settings → Probe and select** (or **Use device** on a saved Tittle). Clock and Music use the device you selected by its local IPv4 address, not a pinned MAC. The app checks for a fresh supported status before each start. A scan result or saved address alone is not a selection.

Use Brightness in the header for LED output and Music’s separate Microphone sensitivity for sound response. Click the named tile once to start it at the chosen brightness. Clock uses this computer’s local date and time. Brightness follows the acknowledged mode, not the tab you are browsing. An adjustment cannot install a preset. A cached selection sends no preset data. If the device explicitly asks for the selected preset, Lumatess can send the bundled bytes on the same connection. A missing or ambiguous reply stops the transfer; Lumatess does not retry automatically. A transfer acknowledgement confirms data delivery, not playback. An acknowledgement is not proof of visible playback. Select the intended address again when switching devices. These rules apply only to Clock and Music.
