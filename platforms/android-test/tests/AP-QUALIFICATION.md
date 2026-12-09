# Android standalone AP qualification

Use these offline checks to distinguish Wi-Fi association, credential submission, a reported join and a confirmed finish. Only standalone Android has the native AP setup screen. The hosted WebView has no setup transport. The setup network does not authenticate the hotspot cryptographically and the device protocol sends home Wi-Fi credentials without encryption. Use only a trusted setup network. The WebView never handles the password.

## Verify the link before writing

Android needs foreground precise location permission and device Location enabled to read Wi-Fi identity. The app requests coarse and fine location, not background location; it does not read coordinates. Network access and Wi-Fi state permissions still apply. On Android 12 and later, Check uses a passive callback with `FLAG_INCLUDE_LOCATION_INFO` and waits for the selected network’s unblocked capabilities and link properties. Android 9–11 cross-check the legacy radio information against a single visible Wi-Fi network. The setup Wi-Fi need not be the default or have validated internet access. Check does not scan, request a network, bind the process, bypass a VPN or open a device socket. If no Wi-Fi is visible, check system and per-app network permissions rather than assuming the reason.

Reject multiple or blocked Wi-Fi networks, a VPN, a wrong or redacted SSID, invalid radio identity, or missing or conflicting IPv4 or route information. Cancel or leaving the screen invalidates Check. Only explicit **Send** writes credentials. The listener and credential and finish connections bind to the verified network and local IPv4. Recheck the original SSID, radio, interface, source address, prefix and effective direct route to the single setup gateway before writing. A route change stops the write; there is no fallback or automatic retry.

## Interpret each result separately

- The credential reply and join report are independent. The listener opens before the credential write. A queued pre-submission callback is refused; a late or missing credential ACK does not discard a valid join report. An unexpected credential reply prevents finish.
- Require a complete framed `70 08 … CR LF` report from the setup gateway with a valid private home address. The callback sends no application-layer ACK. The first reply window is 30 seconds. The join window is two minutes from submission, with a purple prompt at 45 seconds; an in-progress frame may cross the prompt but has a five-second per-peer bound. These are software limits, not measured join times.
- Stay on the setup Wi-Fi. Finish requires either a valid report or explicit confirmation that the device is **blinking purple**. Solid purple or blinking blue does not qualify. If it is not blinking purple, choose **Not yet**. On timeout check the home 2.4 GHz SSID and password; do not assume a bad password or replay credentials.
- Finish uses a new, route-checked connection. Only its matching reply acknowledges finish; it does not prove the light went out. Do not repeat an unacknowledged finish. Only an acknowledged finish arms automatic handoff. Wait for purple to go out before returning to home Wi-Fi. Discovery on the intended default home Wi-Fi is read-only: it does not select, save or prove the identity of a newly provisioned device. Share only the result stage when troubleshooting, not credentials.

## Reproduce without a handset

From the source root, with a JDK and Python installed:

```sh
python -B platforms/android-test/tests/qualify_ap.py --slow
python -B platforms/android-test/tests/test_ap_wifi_contract.py
```

The JVM fixtures exercise link checks, missing or late replies, cancellation and the manual-confirmation path on ephemeral loopback. The Python checks inspect Android wiring. Neither qualifies an APK, runtime permissions, a real network join or physical provisioning.

**API references:** [Android network callbacks, redaction flag and ordering](https://developer.android.com/reference/android/net/ConnectivityManager.NetworkCallback#FLAG_INCLUDE_LOCATION_INFO), [Wi-Fi identity redactions and deprecated address API](https://developer.android.com/reference/android/net/wifi/WifiInfo), [default versus additional networks](https://developer.android.com/develop/connectivity/network-ops/reading-network-state), [Android 12 concurrent Wi-Fi](https://developer.android.com/about/versions/12/behavior-changes-12#concurrent-connections), [GrapheneOS Network permission](https://grapheneos.org/features#network-permission-toggle).
