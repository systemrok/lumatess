# Lumatess: set up and use your Tittle

Choose your edition: [Windows](#windows) · [macOS](#macos) · [Android](#android) · [Web](#web). In-app Help shows a quick guide for your edition. Expand setup instructions or license notices when you need them.

**Already on your Wi-Fi?** Do not put the Tittle back in setup mode. [Find and select it](#find-and-select-your-tittle) instead. Windows, macOS and standalone Android offer AP and experimental Smart setup. The web app does not configure Wi-Fi.

Setup light references: SPIN-R’s [Tittle Light instruction manual](https://manuals.plus/m/3fd91e6f7ecd4d7b2acac54759e8e277d32f9641e22e0b8f832f4a6a222b73ac.pdf), “Connect to your WiFi network,” steps 4b–4f; original Android app 2.2.25, `wifi_setup_method_standard_config_guide_one_step_one`, `_one_step_two`, `_four`, `_four_2` and the `standard_config_connecting` illustration. The waterfall colors are visual cues, not confirmation of a Wi-Fi connection.

## Windows

**Tittle already on your network?** Choose **Settings → Discover** and the adapter on that network. Leave Windows Firewall enabled.

**Setting up a new Tittle?** In **Settings → Set up a new Tittle**, choose [Smart setup](#smart-setup) on 2.4 GHz Wi-Fi or Private Ethernet, or [AP setup](#ap-setup) over Wi-Fi.

## macOS

**Tittle already on your network?** Allow Local Network access, then choose **Settings → Discover**. For a trusted download that macOS blocks, use **Privacy & Security → Open Anyway**.

**Setting up a new Tittle?** In **Settings → Set up a new Tittle**, choose [Smart setup](#smart-setup) or [AP setup](#ap-setup). Enable **Location Services** for Lumatess to read Wi-Fi details, not coordinates.

## Android

**Tittle already on your network?** Join the same Wi-Fi and open **Settings → Discover**. Standalone mode needs no server.

**Setting up a new Tittle?** Hosted Android cannot set up Wi-Fi. In standalone mode, open **Settings → Set up a new Tittle** for [Smart setup](#smart-setup) or [AP setup](#ap-setup). Physical provisioning has not been verified for this beta.

Android may request network and location permissions needed for wi-fi. Allow precise location while using Lumatess to check Wi-Fi details. Lumatess doesn’t read coordinates.

**Standalone playback.** Choose from 7 Clock faces, 14 Music effects and eight bundled animations without a server. Shockwave and Sound Terrain require firmware 2.10.

## Web

**Tittle already on your network?** Open **Settings → Discover** and choose the **server’s** adapter on that network. The server must reach the Tittle. Keep controls off the public internet.

**Setting up a new Tittle?** The web app does not send Wi-Fi credentials. Connect it using Windows, macOS or standalone Android first.

## Setup safety

**Before setup:** Use 2.4 GHz Wi-Fi. Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area. If your Tittle is already connected, use Discover instead.

## Find and select your Tittle

1. Choose **Discover**. Under **Saved devices**, check the name and address, choose **Use device** and wait for confirmation.
2. Not listed? In **Settings → Connect**, enter the Tittle’s local IPv4 address and choose **Probe and select**.


## Use the controls

**Lamp.** Pick a color or favorite. **Off** darkens the Tittle. **On** restores the last confirmed mode if available. **Brightness** changes the active mode.

**Clock.** Choose a face to send your phone or computer’s local time.

**Music.** Choose an effect. **Microphone sensitivity** changes sound response, not brightness.

**Animation.** Browse **Factory** or **New**. New animations upload only if the Tittle asks.

## Weather control

**Weather (where available).** Type at least three characters, choose a city and °C or °F, then tap **Use Weather mode** to send one reading.

## Troubleshooting

**No response?** Check power, network and address.


## Credits and licenses

**Software.** Lumatess © 2026 systemrok. Licensed under the MIT License.

Factory animations copyright 2016 SPIN-R Ltd.

**Weather.** City directory data provided by [OpenWeather](https://openweathermap.org/). Regional names adapted from [GeoNames](https://www.geonames.org/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

## Desktop notices

Electron uses the MIT License. Chromium, Node.js and their dependencies retain their respective licenses. The bundled FFmpeg library is covered by the GNU Lesser General Public License, version 2.1 or later.

## Windows notices

Open the `runtime` folder beside Lumatess. See `LICENSE` for Electron, `LICENSES.chromium.html` for Chromium and FFmpeg, and `resources/app/platforms/desktop/node-api-LICENSE.txt` for Node-API.

## macOS notices

In Finder, select Lumatess, choose **Show Package Contents** from its shortcut menu and open `Contents/Resources`. See `electron-LICENSE` for Electron, `electron-LICENSES.chromium.html` for Chromium and FFmpeg, and `node-api-LICENSE.txt` for Node-API.
