# Weather: requested unit, response, and renderer evidence

The Weather request is 17 bytes. After a fresh matching status on the same connection, the standard reply is exactly `00 00 b0 00 0d 0a`. For firmware **2.5 only**, `00 00 0d 0a` is also accepted in reply to that Weather write. Neither reply reports the displayed temperature, unit or framebuffer. An unrecognized reply is not a reason to resend.

- **Firmware 2.5 field evidence (Windows build 50).** Six single Weather requests to the verified target each received four bytes in 23–53 ms; the app returned HTTP 502 roughly 2.5 seconds later. A separate diagnostic identified the bytes as `00 00 0d 0a`. The owner saw the Tittle switch to Weather. The timing log alone does not identify the bytes, and the observation is not a measurement of the rendered values or evidence for other firmware or commands.

- **Temperature and unit.** Byte 7 carries the offset Celsius temperature. Byte 10 selects Celsius (0) or Fahrenheit (1). Do not convert the wire temperature to Fahrenheit. Saving a preference does not send Weather.
- **Stock firmware 2.10.** The LAN dispatcher selects Weather mode 11 and treats unit byte 1 as Fahrenheit. The reply builder can return without emitting an ACK when busy; missing or malformed replies remain unconfirmed.
- **Rendering.** `0x0800ca2e` loads the offset temperature and subtracts 100. The F path zero-extends the Celsius result to 16 bits, then `0x0800e6c2` computes unsigned integer `9*x/5 + 32` and truncates to 16 bits. `0x0800ca70` chooses `%dF` or `%dC`; `0x0800cad8` passes the resulting temperature/humidity text to the renderer. A warm fixture (wire temp 120, humidity 82) produced `20C82%` vs `68F82%`. A cold fixture (97, 82) produced `-3C82%` vs **`52455F82%`**, not the correct meteorological conversion of 26.6 °F. Do not preconvert the wire field, copy that arithmetic into the host readout, or extrapolate this 2.10 defect to 2.5. These are actual formatter inputs, not measured pixels or proof of visible characters.
- **Reproduce offline.** With Unicorn installed, run `python -B test/fixtures/stock-weather-210.py <firmware-image> <producer-ram-image>` with the two inputs pinned by that fixture. They are not required for normal use or bundled with the source. The replay runs the dispatcher, ACK builder and text formatter, not UART, network, persistence or optical output.

## Projected pattern names (stock 2.10)

The `weather_icon` in the observation is the **whole 16-bit selector**, not `weather_id`, forecast prose, an OpenWeather icon, or a Factory record ID. The Weather loop loads it at `0x0800ca54` for setup and `0x0800cb44` for draw. The two bounded Thumb dispatch tables are at `0x0800a5e4` and `0x0800a804`. The names below describe the corresponding built-in routines; they do not identify what is currently lit. Addresses in the table omit the `0x0800` prefix.

| Selector | Expected pattern | Setup / draw | Basis |
|---|---|---|---|
| 1 | Sunny | ba34 / b80c | Setup logs `Sunny setup`. |
| 2 | Moon | 8da4 / 8d24 | Setup logs `moon setsup`. |
| 3, 4 | Few clouds | 70e0 / 41bc | Both select the same setup and draw. State 3 admits individual shapes periodically (`41f8`); the shape table used by `80bc` contains the same 12 coordinate pairs as the named Few Clouds geometry. |
| 5 | Scattered clouds | a4d0 / 41bc | State 5 sets the shape count to two; `0x080107ec` fills the slots with shape 3. |
| 6 | Broken clouds | 4168 / 41bc | Same shape path with four slots. The 11-pair shape-3 geometry matches the named Scattered/Broken geometry; their draw loops independently distinguish two/four slots. |
| 7 | Rain showers | a838 / 9518 | Rain setup followed by state 7; `7d0e` filters drops by a moving horizontal cutoff. |
| 8, 9 | Rain | 9600 / 9518 | Identical setup logs `Rain setup` and sets state 8; identical draw. |
| 10 | Thunderstorm | c1c8 / 9518 | Rain setup with state 10; `9582` adds the timed lightning flash routine `84d8` before drawing rain. |
| 11 | Snow | a954 / a8bc | Setup logs `snow setup`. |
| 12 | Mist | 8d0c / 9518 | Sets state 12. `9580` skips drop motion and drawing; `71f0` selects the dim randomized grayscale volume instead of the top plane (levels 0 through 6). |
| 13 | Tornado | c4bc / c1dc | Setup logs `tornado setup`. |
| 18 | Drizzle | cc00 / cb80 | The draw path calls `7744` with successive frames; it uses the six position lists at `0x08015028`. Every position and frame boundary matches the named Drizzle geometry, **not** its color indices. |

Selector 0 has Sunny *setup* but **no draw**; 14–17 return directly; 19 and larger fail the unsigned dispatch bounds. None are labeled by borrowing a nearby name or masking off the high byte. Unknown does not imply that the cube is blank. When no valid city observation exists, there is no projection to label. On an acknowledged start the app uses the fresh weather observation that actually populated the request, not an icon claimed by an ACK. The panel saves the selected city and unit in local storage when available; it does not send a command when those preferences change.

Reproduce with Capstone and `python -B test/fixtures/stock-weather-patterns-210.py <ER_IROM1_2_10.bin>`. It verifies the pinned stock dispatch branches and diagnostics and checks geometry against digest-pinned reference records. Reference records corroborate **shape names only**. The Weather tab displays the corresponding local catalog preview, not a live readback; no catalog ID or media is sent to the device. It uses the animated excerpt when available and the catalog poster for Reduce Motion or still-only records (Scattered Clouds and Broken Clouds). An unknown selector never borrows another pattern’s preview. No physical observation or renderer identity across firmware versions is asserted.

In a browser or desktop app, the Weather panel uses the server adapter. Standalone Android uses the bundled city index, a native HTTPS lookup and a direct Wi-Fi sender. Current conditions require internet access, but no separate Lumatess server. The packaged Android WebView in server mode omits Weather; on Android, open the server’s web page in a browser for server-backed Weather. Offline fixtures do not establish delivery or visible playback.
