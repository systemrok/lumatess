<h1 align="center"><img src=".github/docs/lumatess.png" alt="Lumatess — Open source apps for the Tittle light" width="1200"></h1>

<p align="center">
  <a href="LICENSE"><img alt="software license: MIT" src="https://img.shields.io/badge/software%20license-MIT-27826d?style=flat"></a>
  <a href="#builds-and-downloads"><img alt="Platforms: Windows, macOS, Android, Web" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Android%20%C2%B7%20Web-355c7d?style=flat"></a>
  <a href="#disclaimer"><img alt="status: experimental" src="https://img.shields.io/badge/status-experimental-a65e16?style=flat"></a>
</p>

Lumatess is an open source app for the [Tittle light](https://www.instagram.com/tittlelight/), an 8 × 8 × 8 RGB LED display launched on [Indiegogo](https://www.indiegogo.com/en/projects/davidau/tittle-light-the-captivating-3d-led-smart-lamp) by SPIN-R in 2016. The original Tittle iOS and Android apps no longer work or are not available in app stores. Lumatess provides an alternative with most of the functionality so your Tittle can keep lighting up your life!

<br>

<p align="center">
  <img src=".github/docs/tittle-fireworks.webp" alt="A Tittle light playing fireworks on the left, beside the Lumatess New Year Fireworks preview on the right">
</p>

## Features ##

- Set up a new Tittle on 2.4 GHz Wi-Fi (Windows, macOS and standalone Android only).
- Discover and name Tittle on your network.
- Select lamp mode, weather mode, 12 Factory music visualizers plus Shockwave and Sound Terrain for firmware 2.10 and 7 clock modes with time sync.
- View 138 original factory Tittle animations and 8 brand new animations.
- Accurate animation previews based on a software emulation of the Tittle. 
- Supports known Tittle firmware 2.5 and 2.10. 

## Known limitations ##

- Lumatess does not support the timer, alarm and paint functions of the original Tittle app.
- Tittle online weather service no longer functions correctly, so the weather conditions only update once when the mode is changed.
- Weather lookups send the selected city ID to `app.tittlelight.com`. Because the provider's certificate expired, only this request skips HTTPS certificate verification. Someone on the network could supply false conditions. Logs include the city, provider, elapsed time and lookup result.
- Tittle firmware 2.5 does not support weather temperatures in Fahrenheit. Newer firmware 2.10 supports both Celsius and Fahrenheit. 
- Lumatess does not currently support Tittle firmware upgrades.
- Desktop setup supports AP and Smart setup. Standalone Android offers AP setup and experimental Smart setup. Android provisioning is not yet verified on hardware.
- The Windows launcher is not publisher-signed. The Mac app is ad-hoc signed, and the Android APK uses the project’s Android signing key.
- Lumatess requests network and location permissions where needed for Wi-Fi setup. It stores configuration locally and does not save or log your Wi-Fi password.
- Web, Node.js, Docker and hosted Android can control Tittles already on your network but cannot set up Wi-Fi.

## Connecting your Tittle

Already on your network? Use **Settings → Discover** instead of repeating setup. For a new Tittle, open **Settings** in a native app. Enter your home Wi-Fi details first, then choose **Continue** before preparing your Tittle.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

**Smart setup** keeps you on your home network. Enter your Wi-Fi name and password, then choose **Continue** to review the 2.4 GHz access point. Use **Advanced Wi-Fi settings** to choose another match or enter a BSSID manually. On Windows Private Ethernet, keep Wi-Fi enabled for automatic selection. Your router must forward multicast from Ethernet to Wi-Fi. For Smart setup, stop at the white waterfall animation.

**AP setup** requires Wi-Fi. After entering your details, follow the white and yellow waterfall instructions, join **Tittle-AP** and return to Lumatess. Check the home Wi-Fi name before sending.

Only **Connect** sends your Wi-Fi details. After a confirmed finish and a fresh identity check, Lumatess automatically saves and selects the verified Tittle and sends it one Lamp command for a soft green glow. If a step fails, follow the result in the app rather than repeating setup.

Step-by-step guides: [Using Smart setup](docs/Lumatess-Smart-Setup-and-BSSID.md) · [Using AP setup to connect your Tittle](docs/Lumatess-AP-Setup.md).

## Future development plans

- Creating your own animations using an AI model, including new music visualizers
- Playlists
- A workaround to enable live weather updates
- Multi-Tittle synchronization
- Improvements to Tittle firmware

## Builds and downloads

Visit [Lumatess Releases](https://github.com/systemrok/lumatess/releases) for Windows, macOS, and Android downloads, source archives, and release notes.

- **Windows x64:** Extract the whole ZIP to a local folder and open the Lumatess executable. Windows may ask for firewall permission.
- **macOS 13 or later:** Extract the app and move it to Applications. Allow Lumatess in System Settings → Privacy & Security → Open Anyway and System Settings → Privacy & Security → Location Services for wi-fi access. See [Mac setup](platforms/desktop/MAC.md).
- **Android 9 or later:** Install the APK. Android may request network and location permissions needed for wi-fi.

**Self-hosting:** Follow the [Node.js 22 setup guide](.github/docs/node-setup.md) or the [Docker instructions](deploy/README.md). The desktop and Android apps don’t require either runtime.

Report problems in the [issue tracker](https://github.com/systemrok/lumatess/issues). Include your platform, app version, and what happened.

## Licenses and credits

Lumatess is a free, non-commercial community project. Lumatess software © 2026 systemrok is licensed under the [MIT License](LICENSE). Third-party software, data and artwork retain their own licenses and copyrights.

**Weather and location data.** The offline city picker uses [OpenWeather’s city list](https://bulk.openweathermap.org/sample/city.list.json.gz), reformatted and compressed for local search. State, province and region names are adapted from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Lumatess matches these names to city records and flags places with identical names. Current weather is requested separately through the Tittle weather service.

**Desktop software.** The Windows and macOS apps use [Electron](https://www.electronjs.org/), which includes Chromium, Node.js and FFmpeg. Electron is licensed under the [MIT License](https://github.com/electron/electron/blob/v45.6.1/LICENSE). The bundled FFmpeg library is covered by the GNU Lesser General Public License, version 2.1 or later. See the desktop distribution for license texts and third-party notices.

**Factory animations.** Factory animations copyright 2016 SPIN-R Ltd.

## Disclaimer

This project is experimental: Use at your own risk. This project is an independent, community-developed project and is not affiliated with, endorsed by, sponsored by, or otherwise associated with SPIN-R. 

This project is provided “as is” and “as available,” without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, accuracy, reliability, or non-infringement.

Use of this project is entirely at your own risk. To the maximum extent permitted by applicable law, the authors, contributors, and maintainers shall not be liable for any direct, indirect, incidental, special, consequential, or other damages or losses arising from the use of, inability to use, modification of, or reliance upon this project.

You are solely responsible for evaluating the suitability of this project for your intended use and for any effects its use may have on your hardware, software, systems, data, networks, or other property.

Tittle is a registered trademarks of SPIN-R Ltd in the United States and/or other countries. All other trademarks, product names, and company names referenced in this project are the property of their respective owners.

No ownership of, or rights to, any SPIN-R trademark or other SPIN-R intellectual property are claimed or implied.
