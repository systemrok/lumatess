# Saving and installing Lumatess animations

Saving writes editable source to this Lumatess server, not to a device. The server assigns a library ID on first save. Saving an edit or rename keeps that ID; a new animation may have the same title as another. An out-of-date editor must reload before overwriting a newer revision. A library ID is not a firmware animation number.

## Managed slots (firmware 2.10)

The installer has **no default slot range**. Configure `LUMATESS_STUDIO_SLOT_POOL` on the server with a JSON array of administrative approvals. Each entry identifies one specific device and one native-animation record. Keep an address reservation for the device. Example **format only**, not an approved number or a real device:

```json
[{"ip":"192.168.50.42","macAddress":"02:00:00:00:00:42","id":123456,"version":11,"label":"Old test pattern","available":false}]
```

- `available:false` offers that named slot for **explicit replacement**. Use this only when the owner has identified the prior animation, its last version, and approved offering it for replacement. The label describes the previously identified content; it is not a live reading from flash.
- `available:true` authorizes Lumatess to use the slot automatically for a new installation. Do not infer availability from an ID missing from the Factory catalog. Use version zero only for a slot the owner has independently established as unused; otherwise supply the last known version. Never grant a whole guessed range. A configured slot is **not** an upload receipt.
- Do not assign a slot to more than one Lumatess server or continue writing it from another app. The device does not authenticate ownership. Keep the per-device slot pool and server data together when backing up or restoring. Do not give an older restored ledger write access until its ownership/version history has been reconciled.
- Legacy `LUMATESS_STUDIO_SCENE_BINDINGS` approve a specific device, slot, version, and binary; they do not grant reusable slots. Do not put the same slot into both configurations. No existing binding is broadened by installing this release.

Play checks the server's saved revision and builds eligible firmware bytes. An unchanged binary reuses its recorded version; changed bytes advance the version without wrapping. A new scene uses an available slot, or Lumatess offers a named replacement. If there is no approved candidate, no device request is made. A new install cannot accept an unexplained cache hit as proof of its bytes.

Before managed selection, Lumatess checks firmware status and the directly attached network's resolved IP/MAC pair. Linux IPv4 ARP and Windows IPv4 neighbor output are supported. Unsupported hosts, routed devices whose MAC addresses are not visible to the Lumatess host, ambiguous replies, or a device whose IP has changed fail closed. Do not work around a mismatch by entering a router MAC. Use a direct LAN path and an owner-confirmed device address. This is a guard against accidental address reuse, not authentication on a hostile network.

Lumatess records a pending transaction before selection. Only the full expected acknowledgements complete the receipt. A timeout, interruption, lost reply, or failure to persist the receipt can leave the slot uncertain: stop, preserve the data directory, and reconcile the slot rather than retrying or deleting its journal. Receipts are historical upload evidence, not a list of everything on a device and not a measurement of physical playback. Experimental procedural scenes remain preview/build only.
