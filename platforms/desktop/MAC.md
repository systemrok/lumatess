Lumatess for Mac — Universal preview (Intel and Apple Silicon)

Extract the ZIP on the Mac, drag the versioned Lumatess `.app` into Applications, and open it. macOS 13 or later is required by the bundled Electron runtime. No Node installation, Apple Developer membership, Rosetta, or subscription is required. This is an ad-hoc-signed preview, not a notarized or identified-developer release. macOS may block a downloaded copy: verify its SHA-256 against the checksum received from the distributor. Only if you trust that copy, use System Settings → Privacy & Security → Open Anyway after the initial launch attempt, if your Mac offers it. Do not disable Gatekeeper. Managed Macs may not permit an exception.

Open **Animation** to browse **Factory** and **New** offline. For an already-networked Tittle, allow local-network access if macOS asks, then open Settings to connect by address, discover on Ethernet or Wi-Fi, or select a saved device. Selecting a tile previews it in place; with a connected device, that same selection requests playback. Changing collection or category does not send a command.

**Weather privacy:** Current conditions are requested from `app.tittlelight.com` using the city ID. Only this HTTPS request skips certificate verification, so someone on the network could supply false conditions. Logs include the city, provider, elapsed time and result.

## Set up a new Tittle over Wi-Fi

Open **Settings → Set up a new Tittle** and choose a method.

**AP setup**

**1. Your Wi-Fi.** Enter your 2.4 GHz home Wi-Fi details first. Under **Wi-Fi name (SSID)**, check the suggested Wi-Fi name, choose a nearby 2.4 GHz network from the list, or type the exact name for a hidden network. If the list is empty, choose **Check Wi-Fi** or type the name. Changing the network name clears the password. Enter your home **Wi-Fi password**, not a password for Tittle-AP. Use 8–63 UTF-8 bytes or leave it blank for an open network.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

Choose **Continue**. Lumatess keeps your details only in memory for up to five minutes, including your visit to Wi-Fi settings. If they expire before you choose **Send Wi-Fi details to Tittle**, enter them again. Switching networks doesn’t send them.

**2. Prepare your Tittle.** Turn on your Tittle. Hold the power button for **5 seconds** and release it when you see the **white waterfall animation**. Hold it again for **3 seconds** and release it at the **yellow waterfall animation**.

Choose **Open Wi-Fi settings**. Join **Tittle-AP** and stay connected without internet. This is normal. Only continue if you trust this hotspot. Its name doesn’t verify its owner. Return to Lumatess. It automatically checks the hotspot. If the check fails, confirm you’re still on Tittle-AP, check Wi-Fi permissions and choose **Retry**.

Once the hotspot is verified, choose **Send Wi-Fi details to Tittle** once. Keep Lumatess in front and stay on Tittle-AP until prompted.

**Blue means** your Tittle is joining Wi-Fi. **Orange means** it has received an IP address. **Purple means** it’s finishing setup. On an uninterrupted connection, Lumatess sends the finish command automatically when your Tittle reports its address.

If your Mac can’t verify Tittle-AP, Lumatess checks again without resending your Wi-Fi details. If it still can’t verify the connection, stay on the hotspot and choose **Check again**. Reconnect only if the network actually changed.

**Reconnect to Tittle-AP:** If the connection drops, choose **Open Wi-Fi settings**. Rejoin the same hotspot and stay connected without internet. Return to Lumatess and check the connection when prompted. Lumatess does not resend your Wi-Fi details. If the local address is unchanged, allow up to **11 seconds** for another address report. If Lumatess shows the new report and asks you to confirm, choose **Finish setup**. Choose **Yes, finish setup** only while the **purple waterfall animation** is showing. Reconnecting doesn’t restart the timer.

**If there’s no address report:** On an uninterrupted connection, the initial wait is up to 45 seconds. You then have up to 75 seconds to confirm. If prompted, look for the **purple waterfall animation** on your Tittle. Choose **Yes, finish setup** only if you see it. For solid purple or any other light, choose **Not yet**. A late report can still trigger the same finish step. This prompt comes before the finish command.

**3. Watch your Tittle.** This separate screen shows what to watch for on your Tittle. Stay connected to **Tittle-AP**. You may already have seen part of the **blue → orange → purple** sequence on your physical Tittle. The illustration loops; it doesn’t show live progress. Wait until the purple waterfall animation ends on your Tittle, then choose **Continue**.

**4. Return to your home Wi-Fi.** Keep your Mac connected to Ethernet if it’s on the same trusted home network. When your Tittle has sent a complete address report and acknowledged **Finish**, Lumatess checks the reported address directly after **Continue**. You don’t need to rejoin home Wi-Fi if verification succeeds.

If prompted, choose **Open Wi-Fi settings**. Reconnect to your home Wi-Fi on **2.4, 5 or 6 GHz**, then return to Lumatess. You have up to two minutes from **Continue**, within five minutes of **Send Wi-Fi details to Tittle**. Retry does not restart the timer. Lumatess automatically looks for your Tittle on your home network. It must independently verify that it found the same Tittle. It then saves and selects your Tittle, then sends one Lamp command for a soft green glow. If Lumatess restored the connection, **Tittle connected and ready** means your Tittle acknowledged that command. Check the light on your Tittle.

**5. Setup complete.** Look for **Setup complete** or **Tittle connected and ready**. Choose **Done** to close the result.

**Smart setup**

**1. Your home Wi-Fi.** Before you enter a password, Lumatess checks your connection and location access. If you use Wi-Fi, connect to your home **2.4 GHz Wi-Fi** if possible. If prompted, choose **Open Wi-Fi settings**. Turn on Wi-Fi and return to Lumatess. We’ll check again automatically, or you can choose **Retry**.

**Ethernet on Mac.** Connect a built-in port or a USB or Thunderbolt Ethernet adapter to the same trusted network as your 2.4 GHz Wi-Fi. Allow **Local Network** access if asked. You can leave Wi-Fi off and type the network name and password without Location Services. If both connections are on the same subnet, disconnect Wi-Fi before starting to use Ethernet.

**Enable Location Services.** If access is blocked, choose **Open Location Services**. In **System Settings → Privacy & Security → Location Services**, allow Lumatess to check Wi-Fi. Lumatess checks again automatically when you return.

Check the suggested Wi-Fi name. Choose a nearby 2.4 GHz network from the list or type the exact name, including for a hidden network. If you’re using Wi-Fi to send, the name must match your current connection.

Enter your **Wi-Fi name (SSID)** and **Wi-Fi password**. Use 8–63 UTF-8 bytes for the password, or leave it blank for an open network.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

Choose **Continue**. This doesn’t send your details. Lumatess keeps your details in memory for up to five minutes.

**2. Select an access point.**

**Using Ethernet?** With Wi-Fi on and Location Services already allowed, Lumatess can suggest nearby networks without joining one. Otherwise, enter the 2.4 GHz BSSID manually from your router settings. Your router must forward multicast traffic from Ethernet to Wi-Fi.

When sending over Wi-Fi, if the first access-point scan is unavailable, Lumatess tries once more after the five-second cooldown while this screen is in front. You can still choose **Refresh access points**.

On 2.4 GHz Wi-Fi, Lumatess uses the current access point when available. On 5 or 6 GHz, Lumatess automatically selects the strongest available 2.4 GHz access point with the same Wi-Fi name. Signal strength is measured here, not at your Tittle. In **Advanced Wi-Fi settings**, you can choose a different match, select **Refresh access points** or enter the BSSID manually. Refresh does not switch networks or replace your edits.

On **5 or 6 GHz**, both bands must use the same Wi-Fi name and password. Check the **2.4 GHz BSSID** against your router settings. Use that address, not the address of your current band. Your router must forward multicast between bands. If unsure, connect to 2.4 GHz Wi-Fi and check again.

If Lumatess can’t determine your Wi-Fi band, switch to a known 2.4 GHz connection or use AP setup. If you supply missing Wi-Fi details manually on a 2.4 GHz connection, use **Discover** afterward. Typed details can’t verify the connection.

Each match shows the Wi-Fi name first, then the BSSID and signal strength. Check the selection, then choose **Continue**. If no 2.4 GHz match appears, refresh or check the name. If the bands use different names, connect to the 2.4 GHz network. A changed connection may require entering your details again.

**3. Prepare your Tittle.** Turn on your Tittle and hold its power button for **5 seconds**. Release it when you see the **white waterfall animation**. Stop at white for Smart setup.

Check the home Wi-Fi name. Choose **Cancel** to discard your details and start over. When you’re ready, choose **Connect** once.

**4. Connecting.**

Stay on your home network and keep Lumatess open for up to one minute.

Lumatess verifies which Tittle responded and checks its identity again before finishing automatically. **Cancel** stops setup but can’t take back details already sent. If unsure whether your Tittle joined, check **Settings → Discover** before trying again.

**5. Setup complete.**

Look for **Setup complete** and a soft green glow. Choose **Done** to close the result.

**Wi-Fi permissions:** Allow Lumatess in **System Settings → Privacy & Security → Location Services** to read Wi-Fi details. This is separate from Local Network access. Lumatess does not request coordinates. If macOS withholds the BSSID, check the 2.4 GHz radio in your router settings. Autofill never sends credentials. You can also choose **Lumatess → Allow Wi-Fi Autofill…**.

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

## Clock and Music on the desktop

Lumatess includes 7 Clock faces and 14 Music effects: 12 under **Factory** and Shockwave and Sound Terrain under **New** for firmware 2.10. No separate download is needed. To use one, open **Settings → Probe and select** (or **Use device** on a saved Tittle). Clock and Music use the device you selected by its local IPv4 address, not a pinned MAC. The app checks for a fresh supported status before each start. A scan result or saved address alone is not a selection.

Use Brightness in the header for LED output and Music’s separate Microphone sensitivity for sound response. Click the named tile once to start it at the chosen brightness. Clock uses this computer’s local date and time. Brightness follows the acknowledged mode, not the tab you are browsing. An adjustment cannot install a preset. A cached selection sends no preset data. If the device explicitly asks for the selected preset, Lumatess can send the bundled bytes on the same connection. A missing or ambiguous reply stops the transfer; Lumatess does not retry automatically. A transfer acknowledgement confirms data delivery, not playback. An acknowledgement is not proof of visible playback. Select the intended address again when switching devices. These rules apply only to Clock and Music.