# Lumatess for Windows — x64 preview

Extract the entire ZIP to a local folder. Open `Lumatess-<version>.exe` beside `README.txt` and leave the `runtime` folder in place. No installer or administrator rights are required. This preview has no publisher signature or automatic updater.

**If Lumatess reports “port (45177) is in use”:** Close the other program using that port, then reopen Lumatess. You do not need to delete your saved data.

Your settings, library and remembered devices are local to this Windows user, under `%APPDATA%\Lumatess`. They are not synced from the web deployment. Save/export important work before removing this directory. Updating the extracted app does not require deleting it. Factory animations and previews are bundled for local use; see `runtime/resources/app/app/resources/factory-pack/NOTICE.txt`.

Open **Animation** to browse **Factory** and **New** offline. Selecting a tile previews it in place; with a connected device, that same selection requests playback. Changing collection or category does not send a command. Under **Settings**, connect by address, discover on Ethernet or Wi-Fi, or select a saved device. If discovery doesn’t find your Tittle, try **Probe and select** with its local IPv4 address. This still requires a network connection to the Tittle. Leave Windows Firewall enabled.

## Clock and Music on the desktop

Lumatess includes 7 Clock faces and 14 Music effects: 12 under **Factory** and Shockwave and Sound Terrain under **New** for firmware 2.10. No separate download is needed. To use one, open **Settings → Probe and select** (or **Use device** on a saved Tittle). Clock and Music use the device you selected by its local IPv4 address, not a pinned MAC. The app checks for a fresh supported status before each start. A scan result or saved address alone is not a selection.

Use Brightness in the header for LED output and Music’s separate Microphone sensitivity for sound response. Click the named tile once to start it at the chosen brightness. Clock uses this computer’s local date and time. Brightness follows the acknowledged mode, not the tab you are browsing. An adjustment cannot install a preset. A cached selection sends no preset data. If the device explicitly asks for the selected preset, Lumatess can send the bundled bytes on the same connection. A missing or ambiguous reply stops the transfer; Lumatess does not retry automatically. A transfer acknowledgement confirms data delivery, not playback. An acknowledgement is not proof of visible playback. Select the intended address again when switching devices. These rules apply only to Clock and Music.

**Weather privacy:** Current conditions are requested from `app.tittlelight.com` using the city ID. Only this HTTPS request skips certificate verification, so someone on the network could supply false conditions. Logs include the city, provider, elapsed time and result.

## Set up a new Tittle

Open **Settings → Set up a new Tittle** and choose a method. If your Tittle is already on Wi-Fi, use **Discover** instead. Entering setup mode can disconnect it from its previous network.

**AP setup**

AP setup is disabled when Windows confirms there is no Wi-Fi adapter. Use Smart setup over Private Ethernet or use a Wi-Fi device instead. Before asking for the home Wi-Fi password, Lumatess checks Wi-Fi and location access. If a setup port conflict is detected, close the other app and choose **Retry**. Open Windows Settings only if prompted; Lumatess checks again when you return. You can keep Ethernet connected and type the home Wi-Fi name manually. The actual hotspot is checked after you join **Tittle-AP**.

**1. Your Wi-Fi.** Enter your 2.4 GHz home Wi-Fi details first. Under **Wi-Fi name (SSID)**, check the suggested Wi-Fi name, choose a nearby 2.4 GHz network from the list, or type the exact name for a hidden network. If the list is empty, choose **Check Wi-Fi** or type the name. Changing the network name clears the password. Enter your home **Wi-Fi password**, not a password for Tittle-AP. Use 8–63 UTF-8 bytes or leave it blank for an open network.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

Choose **Continue**. Lumatess keeps your details only in memory for up to five minutes, including your visit to Wi-Fi settings. If they expire before you choose **Send Wi-Fi details to Tittle**, enter them again. Switching networks doesn’t send them.

**2. Prepare your Tittle.** Turn on your Tittle. Hold the power button for **5 seconds** and release it when you see the **white waterfall animation**. Hold it again for **3 seconds** and release it at the **yellow waterfall animation**.

Choose **Open Wi-Fi settings**. Join **Tittle-AP** and stay connected without internet. This is normal. Only continue if you trust this hotspot. Its name doesn’t verify its owner. Return to Lumatess. It automatically checks the hotspot. If the check fails, confirm you’re still on Tittle-AP, check Wi-Fi permissions and choose **Retry**.

Once the hotspot is verified, choose **Send Wi-Fi details to Tittle** once. Keep Lumatess in front and stay on Tittle-AP until prompted.

**Blue means** your Tittle is joining Wi-Fi. **Orange means** it has received an IP address. **Purple means** it’s finishing setup. On an uninterrupted connection, Lumatess sends the finish command automatically when your Tittle reports its address.

**Reconnect to Tittle-AP:** If the connection drops, choose **Open Wi-Fi settings**. Rejoin the same hotspot and stay connected without internet. Return to Lumatess and check the connection when prompted. Lumatess does not resend your Wi-Fi details. If the local address is unchanged, allow up to **11 seconds** for another address report. If Lumatess shows the new report and asks you to confirm, choose **Finish setup**. Choose **Yes, finish setup** only while the **purple waterfall animation** is showing. Reconnecting doesn’t restart the timer.

**If there’s no address report:** On an uninterrupted connection, the initial wait is up to 45 seconds. You then have up to 75 seconds to confirm. If prompted, look for the **purple waterfall animation** on your Tittle. Choose **Yes, finish setup** only if you see it. For solid purple or any other light, choose **Not yet**. A late report can still trigger the same finish step. This prompt comes before the finish command.

**3. Watch your Tittle.** This separate screen shows what to watch for on your Tittle. Stay connected to **Tittle-AP**. You may already have seen part of the **blue → orange → purple** sequence on your physical Tittle. The illustration loops; it doesn’t show live progress. Wait until the purple waterfall animation ends on your Tittle, then choose **Continue**.

**4. Return to your home network.** On a trusted **Private Ethernet** connection to the same home network, stay in Lumatess after **Continue**. If your Tittle sent an address report and acknowledged **Finish**, Lumatess automatically checks the wired connection. You don’t need to join home Wi-Fi if verification succeeds.

If prompted, choose **Open Wi-Fi settings**. Reconnect to your home Wi-Fi on **2.4, 5 or 6 GHz**, then return to Lumatess. You have up to two minutes from **Continue**, within five minutes of **Send Wi-Fi details to Tittle**. Retry does not restart the timer. Lumatess automatically looks for your Tittle on your home network. It must independently verify that it found the same Tittle. It then saves and selects your Tittle, then sends one Lamp command for a soft green glow. If Lumatess restored the connection, **Tittle connected and ready** means your Tittle acknowledged that command. Check the light on your Tittle.

**5. Setup complete.** Look for **Setup complete** or **Tittle connected and ready**. Choose **Done** to close the result. If Lumatess can’t verify the connection, use **Settings → Discover** on your home network. Don’t repeat setup.

**Smart setup**

**1. Your home Wi-Fi.** Before you enter a password, Lumatess checks your connection and location access. If you use Wi-Fi, connect to your home **2.4 GHz Wi-Fi** if possible. If prompted, choose **Open Wi-Fi settings**. Turn on Wi-Fi and return to Lumatess. We’ll check again automatically, or you can choose **Retry**.

**Private Ethernet (Windows only).** Use a trusted Private connection on the same network as your 2.4 GHz Wi-Fi. Choose Ethernet if prompted. Keep Ethernet connected. You can leave Wi-Fi off on this PC. Type your home Wi-Fi name and password. For nearby network suggestions, turn on Wi-Fi. You don’t need to join a network on this PC.

**Allow location access.** If Windows denies access, choose **Open Location settings**. In **Privacy & security → Location**, turn on **Location services** and allow desktop apps to access your location. Lumatess does not request coordinates. Lumatess checks again automatically when you return, or you can choose **Retry**.

Check the suggested Wi-Fi name. Choose a nearby 2.4 GHz network from the list or type the exact name, including for a hidden network. If you’re using Wi-Fi to send, the name must match your current connection.

Enter your **Wi-Fi name (SSID)** and **Wi-Fi password**. Use 8–63 UTF-8 bytes for the password, or leave it blank for an open network.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

Choose **Continue**. This doesn’t send your details. Lumatess keeps your details in memory for up to five minutes.

**2. Select an access point.**

On 2.4 GHz Wi-Fi, Lumatess uses the current access point when available. On 5 or 6 GHz, Lumatess automatically selects the strongest available 2.4 GHz access point with the same Wi-Fi name. Signal strength is measured here, not at your Tittle. In **Advanced Wi-Fi settings**, you can choose a different match, select **Refresh access points** or enter the BSSID manually. Refresh does not switch networks or replace your edits.

**Ethernet search.** With Wi-Fi on, Lumatess checks for the strongest match automatically. If Wi-Fi is off or your PC has no Wi-Fi adapter, enter the 2.4 GHz BSSID manually. Use the access point address from your router settings, not the PC’s Ethernet address. Lumatess cannot verify the BSSID over Ethernet. Your access point must forward multicast traffic from the LAN to Wi-Fi.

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

## Licenses

Lumatess is a free, non-commercial community project. Lumatess software © 2026 systemrok is licensed under the MIT License. Third-party software, data and artwork retain their own licenses and copyrights.

**Weather and location data.** The offline city picker uses [OpenWeather’s city list](https://bulk.openweathermap.org/sample/city.list.json.gz), reformatted and compressed for local search. State, province and region names are adapted from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Lumatess matches these names to city records and flags places with identical names. Current weather is requested separately through the Tittle weather service.

**Desktop software.** The Windows and macOS apps use [Electron](https://www.electronjs.org/), which includes Chromium, Node.js and FFmpeg. Electron is licensed under the [MIT License](https://github.com/electron/electron/blob/v45.6.1/LICENSE). The bundled FFmpeg library is covered by the GNU Lesser General Public License, version 2.1 or later. See the desktop distribution for license texts and third-party notices.

On Windows, see `runtime/LICENSE`, `runtime/LICENSES.chromium.html` and `runtime/resources/app/platforms/desktop/node-api-LICENSE.txt`. On macOS, see `electron-LICENSE`, `electron-LICENSES.chromium.html` and `node-api-LICENSE.txt` in the app’s `Contents/Resources` folder. For additional credits, open **Help → Credits and licenses → View third-party notices**.

**Factory animations.** Factory animations copyright 2016 SPIN-R Ltd.

## Warning

This project is experimental: Use at your own risk. This project is an independent, community-developed project and is not affiliated with, endorsed by, sponsored by, or otherwise associated with SPIN-R Ltd. See other disclaimers below.

## Disclaimer

This project is provided “as is” and “as available,” without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, accuracy, reliability, or non-infringement.

Use of this project is entirely at your own risk. To the maximum extent permitted by applicable law, the authors, contributors, and maintainers shall not be liable for any direct, indirect, incidental, special, consequential, or other damages or losses arising from the use of, inability to use, modification of, or reliance upon this project.

You are solely responsible for evaluating the suitability of this project for your intended use and for any effects its use may have on your hardware, software, systems, data, networks, or other property.

Tittle is a registered trademark of SPIN-R Ltd in the United States and/or other countries. All other trademarks, product names, and company names referenced in this project are the property of their respective owners.

No ownership of, or rights to, any SPIN-R trademark or other SPIN-R intellectual property are claimed or implied.