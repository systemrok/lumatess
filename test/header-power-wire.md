# Header power: offline evidence and field check

The header controls light output. They do not switch mains power, and no generic wake/restore instruction is used.

| Action | What the existing transport shows |
|---|---|
| Manual selection | Optional `70 05 0d 0a` current-mode query. The parser returns a recognized **mode name**, not a resumable preset or a universal power bit. An absent or unsupported reply is not proof of Off. Startup verification does not issue that query. |
| Old first click | Reproduced in the mounted panel: `api/light` instead of `api/off`. The picker default `#ff6a00` at 255 encodes `10 ff 6a 00 ff 0d 0a`. The old handler initialized its next action to On on every selection; its ACK advanced the toggle to Off. |
| Explicit Off | `api/off` fixes RGB and intensity at zero: `10 00 00 00 00 0d 0a`. It is a dark Lamp command, not mode-preserving sleep. Short `00 00 0d 0a` is not sufficient without the existing peer checks; full light ACK is `00 00 10 00 0d 0a`. |
| On after a Lumatess command acknowledgement | Reuse the same selection's Lamp RGB/intensity, Music `41` preset/intensity/sensitivity, Clock `34` face/brightness with fresh local time, Animation `20` selection, or Weather `b0` city/unit/brightness with a fresh weather lookup. Clock/Music/Animation stop on a data request; never send native `24` or frame `25` data or retry as part of On. Standalone Android supports Weather through its native lookup and Wi-Fi sender. The packaged Android WebView connected to a server omits Weather; the server’s web page in a browser supports it. |

A tab, a mode name from another controller, an unconfirmed write, and an upload receipt are not a mode-start acknowledgement. If Lumatess has no current recipe, On sends nothing and asks for an explicit mode choice. Selection changes and reloads discard recipes. After a command the header no longer presents the selection-time snapshot as current. An ACK confirms the request, not what the LEDs show.

**Lamp reply paths (source and offline fixtures):** Both clients send one `10` light command; neither reads back LED output. On Windows the Electron session authorizes a loopback POST to `/api/light` or `/api/off`. Node connects to the requested private IP on TCP 9999. The current sender takes the first TCP data chunk (or EOF); it does not reassemble fragments. The route accepts only the exact long ACK, or the exact short ACK with unexpired status proof and the same re-resolved neighbor MAC. On Windows the neighbor lookup uses `arp.exe -a` for that IP. A fragmented or empty reply, or a short reply without that proof, cannot acknowledge the request.

Standalone Android instead passes the selected control token and any saved expected MAC through the WebView bridge. It binds a socket to the verified Wi-Fi route and checks fresh status on that same stream before writing. Name/firmware and positive MAC conflicts are checked; missing OS neighbor data is not itself a conflict. Its bounded reader accumulates a framed reply; exact short or long ACK can qualify after that preflight. Hosted Android uses its server’s path instead.

For both clients, **not sent** concerns the Lamp command, not read-only status traffic. **Sent; reply unverified** requires a completed local write (Node write callback or Android write/flush); it does not establish delivery or display state. An ambiguous write or lost HTTP/bridge result is **send status unknown**. No failure promotes a resume recipe or triggers a retry.
