# Startup diagnostics (B4-016)

**Settings → Logs** starts with the installed edition and build, followed by a compact environment snapshot. **Copy log** copies the visible text to the clipboard. Opening or copying the log does not send it anywhere. Opening Logs does not scan for Tittles or request OS permissions. A missing value means **Unavailable**, not denied, inactive or unsupported. No new grants are required.

## Reading the header

- Keep the existing `HH:mm:ss.SSS | Startup | Lumatess …` line exactly first. The next rows are `Device`, `OS` and `Platform` in that order. Each row uses `HH:mm:ss.SSS | Label | Value`; no embedded lines or field delimiters. Existing snapshots remain valid. The inbox must treat all metadata as untrusted, not an authenticated device claim.
- Device means a model or hardware family, never the owner's chosen name. A browser can report an OS family but cannot reliably identify hardware or the installed OS version. Browser family and major version are hints, not a full user agent. On the Web, `Server OS`, kernel, runtime, architecture, deployment and revision describe the server, not the client. A container's userspace and the kernel it shares with the host are different. Do not infer an image ID from the app version.
- A date and UTC offset anchor local times. Native events can precede the current page startup, including after returning from Wi-Fi settings. Device clocks can differ. Receipt time is not event time. A short session label groups events in memory only, never across installations. A renderer without native session information uses a page-scoped random label, or Unavailable if secure randomness is inaccessible.
- The viewport is measured at initialization in CSS pixels; it is not a physical screen resolution. Display metrics, language, runtime, power, capabilities and permission observations vary by edition and operating system.

For a Docker image, the optional build argument `LUMATESS_IMAGE_REVISION` accepts the intended 40-hex Git source revision. Logs display the first 12 characters when Docker is detected and the value is valid. Omit it for unknown sources. This is an operator label, **not** a verified image digest. It requires neither a Docker socket nor image inspection. The ordinary hosted view receives only the non-inventory server projection on its existing interface response; the privileged startup endpoint retains its existing access policy.

## Setup and network interpretation

Network state is passive. The browser's online/offline hint cannot establish Wi-Fi association, internet availability, VPN routing or reachability. App-specific network and permission checks remain authoritative for setup. No credentials, radio identities, interface addresses, serial numbers, account names, persistent IDs, coordinates, full OS fingerprints or raw user agents belong in **new environment fields**. The pre-existing interface and setup event logs can contain local addresses and Wi-Fi identifiers. Review all visible lines before sharing. RC builds include bounded diagnostic reply bytes from supported operations automatically. Non-RC builds omit them.

Android AP and Smart attempts are numbered separately from retained `ENTRY_OPEN` rows. Labels describe the visible snapshot: bounded history may omit earlier entries. Keep the original event codes intact; the same entries can appear in successive uploads. Acknowledgement of Finish is not proof of automatic discovery, and an acknowledgement of the Lamp command is not independent confirmation of visible color. A normal address report and a missing-report recovery are different outcomes. Desktop setup labels identify dialog visits, not additional transmissions.

## Verification boundary

Use offline fixtures for malformed metadata, legacy headers, session boundaries, selected log copying and filtering. Test the installed platform separately when approved. Metadata must not modify setup behavior, retry a command, enable reply capture, alter server access policy or silently upload anything. Never send a real setup request to test these diagnostics.
