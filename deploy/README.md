# Container deployment

Optional self-hosted deployment of the Lumatess web server. The image includes the same seven Clock and fourteen Music presets (twelve Factory effects plus Sound Terrain and Shockwave for firmware 2.10) as the Node.js checkout; no separate pack or volume is needed.

On Linux, create `data/` **before** the first start. The app runs as the unprivileged `node` user (UID 1000 in the tested image). If Docker creates the bind directory as root, the app may open but fail to save changes. From the extracted project directory, for a new installation with standard Linux Docker:

```sh
# Only for a new installation. Leave existing data and permissions intact.
if [ ! -e data ]; then
  sudo install -d -m 0750 -o 1000 -g 1000 data
fi
docker compose -f deploy/compose.yaml up -d
```

The app listens on `127.0.0.1:5177` on the host and stores runtime data in
`data/` at the repository root (mapped to `/app/data` in the container).
For an existing installation or a NAS using user mapping, check write access with `docker compose -f deploy/compose.yaml exec lumatess sh -c 'id; test -w /app/data && echo writable'`. If `writable` is missing, grant the mapped app user write access to that directory only. Do not run the app as root.

Stop it with:

```sh
docker compose -f deploy/compose.yaml down
```

## LAN discovery on Linux Docker hosts

The default bridge network also limits gallery access. Docker forwards the host’s loopback port through the bridge, so requests for restricted previews can return HTTP 403 even when the page and mode list load. For full local gallery access, run the [Node.js edition](../.github/docs/node-setup.md) directly on the same computer. For trusted LAN clients on native Linux, use the host-network configuration and gallery option below.

The default bridge-network container cannot receive discovery replies on the host’s LAN address. Manual probing by IP can still work. If a NAS assigns its LAN IPv4 to a Linux bridge rather than directly to its Ethernet port, use the optional host-network configuration on a **trusted LAN only**:

```sh
# Example values — replace both with the interface and IPv4 on your host.
export LUMATESS_LAN_BRIDGE=br0 LUMATESS_LAN_IP=192.168.20.10
docker compose -f deploy/compose.yaml -f deploy/compose.lan.yaml config -q
docker compose -f deploy/compose.yaml -f deploy/compose.lan.yaml up -d
```

Use Compose with `!reset` support. The override removes the Docker port mapping. The web server binds directly to the specified LAN IP on port 5177; **do not use `0.0.0.0` or forward this port from the internet**. Stop any other listener on that address and port before switching. Discovery also needs TCP 9999 and UDP 12345 available for replies while scanning, and sends UDP broadcast to port 10000. The host network shares those sockets with the NAS; no privileged mode or host filesystem mount is needed. Keep the same Compose project and data directory when changing modes.

Open `http://<LAN-IP>:5177/api/interfaces` before scanning. The bridge must have a private IPv4 address and a link-up physical Ethernet member in forwarding state. A VPN, Docker NAT bridge, down uplink or misspelled name does not qualify. An interface appearing in the picker is not proof a Tittle answered. Host networking alone does not enable playback or guarded gallery access. On a trusted LAN, set `LUMATESS_ENABLE_ORIGIN_PLAYBACK: "1"` under the service environment to allow playback and physical Tittle renaming from the exact `LUMATESS_PUBLIC_ORIGIN`. Renaming changes the name for every controller; local nicknames are not sent to a Tittle. Independently set `LUMATESS_ENABLE_LAN_GALLERY: "1"` to serve the Factory manifest, credits and catalog previews, plus the 42 Clock and Music preview images (PNG and WebP for 21 presets), to direct private IPv4 clients on that exact IP and port. This is an allowlist for those images, not a mount for arbitrary files or preset playback records. Raw Factory downloads and model settings remain restricted. These options do not authenticate individual LAN users; do not publish the service to the internet.

If serving the web page under a path prefix, preserve the trailing slash in the browser URL and route its relative asset and API requests to the corresponding paths at the server root. `LUMATESS_PUBLIC_ORIGIN` is the scheme, host and port only, without the path prefix. A working page under a subpath does **not** grant gallery or playback access: a reverse proxy is not a direct private-LAN client, and forwarded headers are not trusted. Do not remove proxy identity headers or relax the origin checks to make previews appear.

Notes:

- The build context is the repository root, so `.dockerignore` stays at the
  root next to the sources it filters.
- Compose reads `LUMATESS_MODEL_*` from the environment or from an `.env` file
  next to the compose file.
- The Node.js edition (`npm start`) does not need Docker.
