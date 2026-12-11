<h1 align="center"><img src=".github/docs/lumatess-header.svg" alt="Lumatess — Open source apps for the Tittle light cube" width="1200"></h1>

<p align="center">
  <a href="LICENSE"><img alt="software license: MIT" src="https://img.shields.io/badge/software%20license-MIT-27826d?style=flat"></a>
  <a href="#builds-and-downloads"><img alt="Platforms: Windows, macOS, Android, Web" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Android%20%C2%B7%20Web-355c7d?style=flat"></a>
  <a href="#disclaimer"><img alt="status: experimental" src="https://img.shields.io/badge/status-experimental-a65e16?style=flat"></a>
</p>

Lumatess is an open source app for the [Tittle light](https://www.instagram.com/tittlelight/), an 8 × 8 × 8 RGB LED cube launched on [Indiegogo](https://www.indiegogo.com/en/projects/davidau/tittle-light-the-captivating-3d-led-smart-lamp) by SPIN-R in 2016. The original Tittle iOS and Android apps no longer work or are not available in app stores. Lumatess provides an alternative with most of the functionality so your Tittle can keep lighting up your life!

<br>

<p align="center">
  <img src=".github/docs/tittle-fireworks.webp" alt="A Tittle light playing fireworks on the left, beside the Lumatess New Year Fireworks preview on the right">
</p>

## Features ##

- Set up a new Tittle using wifi (Windows, Android and Mac only).
- Discover and name Tittle on your network.
- Select lamp mode, weather mode, 12 music visualizer modes and 7 clock modes with time sync.
- View 138 original factory Tittle animations and 7 brand new animations.
- Accurate animation previews based on a software emulation of the Tittle. 
- Supports known Tittle firmware 2.5 and 2.10. 

## Known limitations ##

- Lumatess does not support the timer, alarm and paint functions of the original Tittle app.
- Tittle online weather service no longer functions correctly, so the weather conditions only update once when the mode is changed.
- Tittle firmware 2.5 does not support weather temperatures in Fahrenheit. Newer firmware 2.10 supports both Celsius and Fahrenheit. 
- Lumatess does not currently support Tittle firmware upgrades.
- Desktop setup supports AP and Smart setup. Standalone Android supports AP setup only.
- The Windows launcher is not publisher-signed. The Mac app is ad-hoc signed, and the Android APK uses the project’s Android signing key.
- Lumatess requests network and location permissions that are necessary to setup the Tittle on wi-fi. Lumatess only stores your configuration locally and does not store or share any other information.

## Future development plans

- Android support for smart setup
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

## Licenses

Lumatess software: Copyright (c) 2026 systemrok. Licensed under the MIT License.

Factory animations copyright 2016 SPIN-R Ltd.

## Disclaimer

This project is experimental: Use at your own risk. This project is an independent, community-developed project and is not affiliated with, endorsed by, sponsored by, or otherwise associated with SPIN-R. 

This project is provided “as is” and “as available,” without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, accuracy, reliability, or non-infringement.

Use of this project is entirely at your own risk. To the maximum extent permitted by applicable law, the authors, contributors, and maintainers shall not be liable for any direct, indirect, incidental, special, consequential, or other damages or losses arising from the use of, inability to use, modification of, or reliance upon this project.

You are solely responsible for evaluating the suitability of this project for your intended use and for any effects its use may have on your hardware, software, systems, data, networks, or other property.

Tittle is a registered trademarks of SPIN-R Ltd in the United States and/or other countries. All other trademarks, product names, and company names referenced in this project are the property of their respective owners.

No ownership of, or rights to, any SPIN-R trademark or other SPIN-R intellectual property are claimed or implied.
