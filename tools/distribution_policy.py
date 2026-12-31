"""Shared private integration guard for public source and native distributions."""
import re
from zipfile import ZipFile


# Match families of internal hosts, private channels and service integrations.
# Public data may contain ordinary references to device transfers, and the
# bundled browser has its own UMA counters and localized resource strings.
_HOST = re.compile(rb'(?<![a-z0-9])mcp[0-9]+(?=[. /:;"\'`\\_\t\r\n]|$)|tail[a-f0-9]{6,}\.ts\.net')
_CHANNEL = re.compile(
    rb'logs?[-_ /]*(?:upload|submit)|(?:upload|submit)(?:ing)?[-_ /]*logs?\b'
    rb'|rc[-_]log\b|(?:pinned|open)log(?:server|port)|hosted[-_]diagnostic[-_]sender'
    rb'|rc[-_]?diagnostics?[-_]?bundle')


def private_marker(data, *, browser=False):
    data = data.lower().replace(b'\x00', b'')
    if (b'mcp' in data or b'tail' in data) and _HOST.search(data):
        return True
    if b'log' not in data and b'diagnostic' not in data:
        return False
    if not any(x in data for x in (b'upload', b'submit', b'rc-', b'rc_', b'diagnostic', b'pinned', b'openlog')):
        return False
    if browser:
        # Only exempt individual known standard engine messages, not the file.
        standard = (rb'uma\.(?:actual)?log(?:upload)(?:interval|[.]responseorerrorcode|[.]canceled)'
                    rb'|(?:system|u)_log_(?:uploader)\.cc'
                    rb'|(?:log|upload)\s+(?:log|upload) (?:pending|underway|tertunda|sedang)')
        data = re.sub(standard, b'', data)
    return bool(_CHANNEL.search(data))


def check_archive(archive, version):
    for member in archive.infolist():
        name = member.filename
        engine = (name == 'runtime/Lumatess.exe' or name.startswith('runtime/locales/') or
                  '/Contents/Frameworks/Electron Framework.framework/' in name)
        if private_marker(name.encode()):
            raise ValueError('Private archive path: ' + name)
        with archive.open(member) as stream:
            tail = b''
            while block := stream.read(1024 * 1024):
                data = tail + block
                if private_marker(data, browser=engine):
                    raise ValueError('Private application content: ' + name)
                tail = data[-512:]


def verify_download(path, version):
    with ZipFile(path) as z:
        check_archive(z, version)


def desktop_script(name, data):
    if name != 'studio.js':
        return data
    text = data.decode('utf-8').replace('\r\n', '\n')
    start = '  // Complete capability discovery before'
    end = '  // Desktop-only bootstrap:'
    call = '  startStudio(hostedLogs,openTools);'
    if any(text.count(x) != 1 for x in (start, end, call)) or text.index(start) >= text.index(end):
        raise ValueError('Unexpected desktop bootstrap')
    text = text[:text.index(start)] + text[text.index(end):]
    return text.replace(call, '  startStudio(undefined,openTools);').encode('utf-8')
