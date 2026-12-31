# Lumatess setup and credits

Set up a new Tittle on 2.4 GHz Wi-Fi (Windows, macOS and standalone Android only). Desktop setup supports AP and Smart setup. Standalone Android offers AP setup and experimental Smart setup. Android provisioning is not yet verified on hardware. Web, Node.js, Docker and hosted Android can control Tittles already on your network but cannot set up Wi-Fi.

Lumatess requests network and location permissions where needed for Wi-Fi setup. It stores configuration locally and does not save or log your Wi-Fi password.

## Connecting your Tittle

Already on your network? Use **Settings → Discover** instead of repeating setup. For a new Tittle, open **Settings** in a native app. Enter your home Wi-Fi details first, then choose **Continue** before preparing your Tittle.

**Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

**Smart setup** keeps you on your home network. Enter your Wi-Fi name and password, then choose **Continue** to review the 2.4 GHz access point. Use **Advanced Wi-Fi settings** to choose another match or enter a BSSID manually. On Windows Private Ethernet, keep Wi-Fi enabled for automatic selection. Your router must forward multicast from Ethernet to Wi-Fi. For Smart setup, stop at the white waterfall animation.

**AP setup** requires Wi-Fi. After entering your details, follow the white and yellow waterfall instructions, join **Tittle-AP** and return to Lumatess. Check the home Wi-Fi name before sending.

Only **Connect** sends your Wi-Fi details. After a confirmed finish and a fresh identity check, Lumatess automatically saves and selects the verified Tittle and sends it one Lamp command for a soft green glow. If a step fails, follow the result in the app rather than repeating setup.

Step-by-step guides: [Using Smart setup](docs/Lumatess-Smart-Setup-and-BSSID.md) · [Using AP setup to connect your Tittle](docs/Lumatess-AP-Setup.md).

## Weather lookups

Weather lookups send the selected city ID to `app.tittlelight.com`. Because the provider's certificate expired, only this request skips HTTPS certificate verification. Someone on the network could supply false conditions. Logs include the city, provider, elapsed time and lookup result.

## Licenses and credits

Lumatess is a free, non-commercial community project. Lumatess software © 2026 systemrok is licensed under the [MIT License](LICENSE). Third-party software, data and artwork retain their own licenses and copyrights.

**Weather and location data.** The offline city picker uses [OpenWeather’s city list](https://bulk.openweathermap.org/sample/city.list.json.gz), reformatted and compressed for local search. State, province and region names are adapted from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Lumatess matches these names to city records and flags places with identical names. Current weather is requested separately through the Tittle weather service.

**Desktop software.** The Windows and macOS apps use [Electron](https://www.electronjs.org/), which includes Chromium, Node.js and FFmpeg. Electron is licensed under the [MIT License](https://github.com/electron/electron/blob/v45.6.1/LICENSE). The bundled FFmpeg library is covered by the GNU Lesser General Public License, version 2.1 or later. See the desktop distribution for license texts and third-party notices.

**Factory animations.** Factory animations copyright 2016 SPIN-R Ltd.
