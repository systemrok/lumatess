# Run Lumatess with Node.js

[![Node.js: 22](https://img.shields.io/badge/Node.js-22-347a3f?style=flat)](https://nodejs.org/en/download)

These instructions are for the self-hosted Web edition. The Windows and Mac desktop apps do not need a separate Node.js installation.

1. Install [Node.js 22](https://nodejs.org/en/download). Open a terminal and run `node --version` to confirm it is installed.
2. On [Lumatess Releases](https://github.com/systemrok/lumatess/releases), choose the release you want and download **Source code (zip)** under **Assets**. Extract the ZIP. Open a terminal in the extracted folder that contains `package.json`.
3. Run `npm start`. No `npm install` step is needed.
4. On the same computer, open **http://127.0.0.1:5177/** in a browser. Leave the terminal running while you use the app. Press **Ctrl+C** in that terminal to stop it.

The server listens on loopback by default. Do not expose it to the internet. For discovery and control, the computer running Node.js must be able to reach the device on your LAN.

**Optional check:** Run `npm test` from the same folder to run the offline tests. No physical device is required.

[Back to builds and downloads](../../README.md#builds-and-downloads)
