# Standalone control after returning from AP setup

An AP result is not a control connection. For Light and Off, `WifiPeer.require` checks the selected Wi-Fi network and direct route before opening the socket. A failed check does not diagnose whether provisioning succeeded.

The guard accepts the single connected Wi-Fi regardless of default, but rejects a visible VPN (even one advertising Wi-Fi), mixed transport, blocked/disconnected Wi-Fi, multiple Wi-Fis, duplicate/local IPv4 conflicts, stale network handles, non-peer and indirect/ambiguous best routes. If Android hides the network entirely, the app can report only that no eligible Wi-Fi is visible, not why. No permission change, process/network request, default-socket fallback or location requirement is added for standalone control.

Opening the native AP screen now retires the old standalone bridge. Returning starts normal Control startup: the saved preference or sole saved row can receive a fresh **read-only** status probe; no automatic selection of a setup result, actuator command or credential replay. If no device is verified, use Settings → Discover, then Use device. Standalone discovery and probe/control connections use the chosen Network and its local IPv4; service-mode networking and the native AP credential/finish protocol are outside this change.

Offline checks from the source root:

```
python -B platforms/android-test/tests/test_local_wifi.py
python -B platforms/android-test/tests/test_control_panel.py
node --test platforms/android-test/tests/standalone-selection.test.mjs
```

The connectivity fixture exercises real route/peer code on fake framework observations; the Activity result and endpoint wiring assertions are source checks. SDK compilation is not invocation of the Android connectivity service. These fixtures do not establish installed-app behavior, a home-network join, hardware response or physical display.
