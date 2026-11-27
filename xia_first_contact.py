"""First contact with an identified, idle native agent in a Xia terminal."""
import ctypes
import io
import json
import msvcrt
import os
import re
import struct
import subprocess
import sys
import time
import uuid
from ctypes import wintypes as win
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from live_sessions import held, lock_owners, sessions


class Unavailable(Exception):
    pass


class Unconfirmed(Exception):
    pass


class Incompatible(Exception):
    pass


def require(condition):
    if not condition:
        raise Unavailable()


def run(args):
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, check=True,
                          timeout=3, encoding='utf-8', creationflags=subprocess.CREATE_NO_WINDOW).stdout


def number(n):
    data = bytearray()
    while n >= 128:
        data.append((n & 127) | 128)
        n >>= 7
    data.append(n)
    return bytes(data)


def blob(data):
    return number(len(data)) + data


def read_exact(stream, length):
    data = bytearray()
    while len(data) < length:
        chunk = stream.read(length - len(data))
        if not chunk:
            raise EOFError()
        data.extend(chunk)
    return bytes(data)


def read_number(stream):
    value = 0
    for shift in range(0, 64, 7):
        byte = read_exact(stream, 1)[0]
        value |= (byte & 127) << shift
        if byte < 128:
            return value
    raise ValueError('invalid integer')


def read_string(stream):
    size = read_number(stream)
    require(size <= 1024)
    return read_exact(stream, size).decode('utf-8')


def write_frame(pipe, payload):
    frame = struct.pack('<I', len(payload)) + payload
    if pipe.write(frame) != len(frame):
        raise OSError('incomplete frame')


def read_frame(pipe):
    size, = struct.unpack('<I', read_exact(pipe, 4))
    require(0 < size <= 16 * 1024 * 1024)
    return io.BytesIO(read_exact(pipe, size))


def pipe_server_pid(pipe):
    actual = win.DWORD()
    get_pid = ctypes.windll.kernel32.GetNamedPipeServerProcessId
    require(get_pid(win.HANDLE(msvcrt.get_osfhandle(pipe.fileno())), ctypes.byref(actual)))
    return actual.value


def process_image(pid):
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [win.DWORD, win.BOOL, win.DWORD]
    kernel.OpenProcess.restype = win.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [win.HANDLE, win.DWORD, win.LPWSTR, ctypes.POINTER(win.DWORD)]
    kernel.CloseHandle.argtypes = [win.HANDLE]
    handle = kernel.OpenProcess(0x1000, False, pid)
    require(handle)
    try:
        size = win.DWORD(32768)
        buf = ctypes.create_unicode_buffer(size.value)
        require(kernel.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)))
        return Path(buf.value)
    finally:
        kernel.CloseHandle(handle)


def install_root(exe):
    require(exe.is_absolute())
    folder = exe.resolve().parent
    return folder.parent.parent if folder.parent.name.lower() == 'versions' else folder


def configured_root(config):
    if config.get('xiaRoot'):
        root = Path(config['xiaRoot'])
        require(root.is_absolute())
        return root.resolve()
    # Migration from 0.2.1: the recorded release need no longer exist.
    old = Path(config.get('xia') or os.environ.get('XIA_CTL') or '')
    require(old.name.lower() == 'xia-ctl.exe')
    return install_root(old)


def live_controller(root, daemon):
    daemon = daemon.resolve(strict=True)
    require(daemon.name.lower() == 'xia-daemon.exe' and install_root(daemon) == root)
    ctl = daemon.with_name('Xia-ctl.exe').resolve(strict=True)
    require(ctl.parent == daemon.parent and ctl.name.lower() == 'xia-ctl.exe' and ctl.is_file())
    return ctl


def trusted_wrapper(path, ctl):
    wrapper = Path(path)
    return (wrapper.is_absolute() and wrapper.name.lower() == 'xia-ctl.exe'
            and wrapper.resolve().name.lower() == 'xia-ctl.exe'
            and install_root(wrapper) == install_root(ctl))


class GuardedComposer:
    """Xia protocol v5, feature 11. Only use its version-checked input requests."""
    def __init__(self, pipe, daemon_pid, row):
        self.pipe = pipe
        self.row = row
        self.seq = 0
        require(pipe_server_pid(pipe) == daemon_pid)
        write_frame(pipe, b'\0' + number(5) + blob(b'terminal-session-bridge') + number(os.getpid()))
        welcome = read_frame(pipe)
        require(read_number(welcome) == 0)
        if read_number(welcome) != 5:
            raise Incompatible()
        features = re.search(r'\(features (\d+)\)', read_string(welcome))
        if not features or int(features[1]) < 11:
            raise Incompatible()
        require(read_number(welcome) == daemon_pid)
        target = number(row['id']) + blob(row['uid'].encode()) + number(row['root_pid'])
        self.stamp, self.revision = self._request(19, target)  # PrepareInput
        require(self.revision == row['input_revision'])

    def _request(self, kind, params):
        self.seq += 1
        write_frame(self.pipe, b'\x01' + number(self.seq) + number(kind) + params)
        while True:
            response = read_frame(self.pipe)
            tag = read_number(response)
            if tag == 2:  # Unrelated lifecycle notification.
                continue
            require(tag == 1 and read_number(response) == self.seq and read_number(response) == 0)
            require(read_number(response) == 12)  # Response::InputStamp
            start = response.tell()
            instance = read_string(response)
            sid, uid, pid = read_number(response), read_string(response), read_number(response)
            generation, revision = read_number(response), read_number(response)
            require(instance and sid == self.row['id'] and uid == self.row['uid'] and
                    pid == self.row['root_pid'] and generation == self.row['generation'])
            return response.getvalue()[start:response.tell()], revision

    def _checked(self, data):
        stamp, revision = self._request(20, self.stamp + blob(data))  # WriteInput
        require(revision == self.revision + 1)
        self.stamp, self.revision = stamp, revision

    def paste_message(self, message):
        self._checked(b'\x1b[200~' + message.encode('utf-8') + b'\x1b[201~')

    def submit_paste(self):
        self._checked(b'\r')

    def new_agy_conversation(self):
        self._checked(b'/new')


def same_elevation(pid):
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    security = ctypes.WinDLL('advapi32', use_last_error=True)
    kernel.OpenProcess.argtypes = [win.DWORD, win.BOOL, win.DWORD]
    kernel.OpenProcess.restype = win.HANDLE
    kernel.CloseHandle.argtypes = [win.HANDLE]
    security.OpenProcessToken.argtypes = [win.HANDLE,win.DWORD,ctypes.POINTER(win.HANDLE)]
    security.GetTokenInformation.argtypes = [win.HANDLE,ctypes.c_int,win.LPVOID,win.DWORD,ctypes.POINTER(win.DWORD)]
    def elevated(process_id):
        process = kernel.OpenProcess(0x1000, False, process_id)  # Query limited information.
        require(process)
        token = win.HANDLE()
        try:
            require(security.OpenProcessToken(process, 0x8, ctypes.byref(token)))
            value, size = win.DWORD(), win.DWORD()
            require(security.GetTokenInformation(token, 20, ctypes.byref(value), ctypes.sizeof(value), ctypes.byref(size)))
            return value.value
        finally:
            if token.value: kernel.CloseHandle(token)
            kernel.CloseHandle(process)
    return elevated(os.getpid()) == elevated(pid)


def plain_agy_launch(pid):
    # Never turn a pending resume, initial prompt, ACP server or print job into
    # a new conversation, even if the TUI briefly paints an empty composer.
    pattern = r'^\s*(?:"[^"]+"|\S+)(?:\s+--dangerously-skip-permissions|\s+--(?:agent|model|mode|effort)\s+(?:"[^"]+"|[^\s-]\S*))*\s*$'
    ps = (f"$p=Get-CimInstance Win32_Process -Filter 'ProcessId={int(pid)}';"
          f"if($p.Name -eq 'agy.exe' -and $p.CommandLine -match '{pattern}'){{'plain'}}")
    return run(['powershell.exe','-NoProfile','-NonInteractive','-Command',ps]).strip() == 'plain'


def dedicated_process(row, ctl):
    # An inline-launch wrapper waits for this one child and exits. A general
    # shell could regain the input stream when Codex exits and is ineligible.
    if row['root_pid'] == row['agent_pid']:
        return True
    root, child = int(row['root_pid']), int(row['agent_pid'])
    ps = (f"$r=Get-CimInstance Win32_Process -Filter 'ProcessId={root}';"
          f"$c=Get-CimInstance Win32_Process -Filter 'ProcessId={child}';"
          "if($c.ParentProcessId -eq $r.ProcessId -and $r.CommandLine -match "
          r"""'^\s*(?:"[^"]+"|\S+)\s+inline-launch\s' ){ $r.ExecutablePath }""")
    name = run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', ps]).strip()
    return bool(name) and trusted_wrapper(name, ctl)


def composer(ctl, sid, thread_id, client):
    meta = json.loads(run([ctl, 'dump', str(sid), '--metadata']))
    require(meta.get('display_offset') == 0)
    rows = run([ctl, 'dump', str(sid)]).splitlines()
    if client == 'agy':
        cursor = meta['cursor_row']
        require(0 <= cursor < len(rows) and meta['cursor_visible'])
        divider = lambda s: bool(re.fullmatch('[─━]{8,}', s.strip()))
        top = next((i for i in range(cursor-1, -1, -1) if divider(rows[i])), None)
        bottom = next((i for i in range(cursor+1, len(rows)) if divider(rows[i])), None)
        require(top is not None and bottom is not None and rows[top+1].lstrip().startswith('>'))
        # The empty composer advertises shortcuts. With a multiline paste the
        # CLI leaves only its mode/model/effort footer.
        footer = ' '.join(rows[bottom+1:]).strip()
        require('for shortcuts' in footer or re.search(r'\b(?:auto|plan|accept.edits|default)\s*·\s*[^·]+\s*·\s*\S', footer, re.I))
        draft = '\n'.join([rows[top+1].lstrip()[1:].lstrip(), *rows[top+2:bottom]]).strip()
        return draft, cursor == top+1 and meta['cursor_col'] == 2
    bounds = meta.get('codex_input_bounds')
    require(bounds and len(bounds) == 3)
    start, end, col = bounds
    require(0 <= start <= end < len(rows) and start <= meta['cursor_row'] <= end)
    footer = next((s.strip() for s in rows[end + 1:] if s.strip()), '')
    require(re.match(re.escape(thread_id) + r'\s*·', footer, re.I))
    first = rows[start].lstrip()
    require(first.startswith('›'))
    return '\n'.join([first[1:].lstrip(), *rows[start + 1:end + 1]]).strip(), (
        meta['cursor_row'] == start and meta['cursor_col'] == col)


def target(ctl, owner, client):
    diagnostics = json.loads(run([ctl, 'diagnostics']))
    agent_names = ('codex',) if client == 'codex' else ('agy','antigravity')
    candidates = [s for s in diagnostics['sessions'] if s['agent_pid'] == owner
                  and s['ownership'] == 'windows_job' and str(s['evidence'].get('agent')).lower() in agent_names
                  and s['state'] in ('unknown', 'idle') and not s['evidence'].get('pending_tools')
                  and not s['evidence'].get('background_work')]
    require(len(candidates) == 1 and same_elevation(owner) and dedicated_process(candidates[0], ctl))
    return diagnostics['daemon_pid'], candidates[0]


def first_contact(config, client, thread_id, message, newborn_pid=None):
    root = configured_root(config)
    sid = config.get('windowsSid') or ''
    require(re.fullmatch(r'S-1-(?:\d+-)+\d+', sid))
    require(not os.environ.get('XIA_PIPE') and not os.environ.get('HORIZYN_WIN_PIPE'))
    if newborn_pid is None:
        if client == 'codex':
            base = Path(os.environ.get('CODEX_HOME', Path.home() / '.codex')) / 'thread-writer-locks'
        else:
            base = Path(os.environ.get('ANTIGRAVITY_APP_DATA_DIR', Path.home() / '.gemini/antigravity-cli')) / 'presence'
        lock = base / (thread_id + '.lock')
        require(held(lock))
        owners = lock_owners(lock, client + '.exe')
        require(len(owners) == 1)
        owner = owners[0]
        def still_owns():
            return held(lock) and lock_owners(lock, client + '.exe') == owners
    else:
        require(client == 'agy' and message is None and newborn_pid > 0)
        owner = newborn_pid
        def still_owns():
            return not any(sessions(None, owner))
        if not still_owns():
            return 'existing'
        if not plain_agy_launch(owner):
            return 'existing'
    pipe_name = '\\\\.\\pipe\\Xia-' + sid + '-p5'
    with open(pipe_name, 'r+b', buffering=0) as pipe:
        # Query the server of this very connection. Cached paths, environment
        # variables and the newest-looking directory are not a live identity.
        server_pid = pipe_server_pid(pipe)
        ctl = live_controller(root, process_image(server_pid))
        daemon_pid, row = target(ctl, owner, client)
        require(daemon_pid == server_pid)
        guard = GuardedComposer(pipe, daemon_pid, row)
        draft, at_start = composer(ctl, row['id'], thread_id, client)
        placeholders = ('', 'Ask Codex to do anything') if client == 'codex' else (
            '', 'Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
            'Type your message', 'Type your message...')
        require(at_start and draft in placeholders and still_owns())
        if newborn_pid is not None:
            # /new allocates agy's own conversation ID without starting a model
            # turn. Only do this in a never-typed-in, unallocated native pane.
            require(guard.revision == 0)
            try:
                guard.new_agy_conversation()
                time.sleep(.18)
                require(still_owns())
                guard.submit_paste()
                return 'initialized'
            except Exception as exc:
                raise Unconfirmed() from exc
        if message is None:
            return 'ready'
        # Only literal, already-formatted peer messages enter the native agent
        # composer. Control bytes, slash commands and arbitrary keystrokes are
        # deliberately not part of this adapter's input interface.
        require(isinstance(message, str) and len(message) <= 16000 and
                re.match(r'^来自 (?:agy|Codex|Claude Code) 的消息\n\n', message) and
                not re.search(r'[\x00-\x08\x0b-\x1f\x7f-\x9f]', message))
        require(still_owns())
        try:
            guard.paste_message(message)
            # The TUI consumes pasted input asynchronously. Check the live
            # composer again and submit using the *post-paste* revision.
            header = message.split('\n', 1)[0]
            for _ in range(12):
                time.sleep(.10)
                try:
                    draft, _ = composer(ctl, row['id'], thread_id, client)
                except Unavailable:
                    continue
                if draft.startswith(header) or re.fullmatch(r'\[Pasted (?:Content|Text)[^\]]*\]', draft, re.I):
                    require(still_owns())
                    guard.submit_paste()
                    return 'submitted'
            raise Unconfirmed()
        except Exception as exc:
            # A paste or Enter may already have been accepted. Never retry.
            raise Unconfirmed() from exc


if __name__ == '__main__':
    try:
        config = json.loads((Path(__file__).parent / 'runtime.json').read_text(encoding='utf-8-sig'))
        client, address = sys.argv[1:3]
        native_message = json.loads(sys.stdin.buffer.read())
        if client == 'init-agy':
            result = first_contact(config, 'agy', None, native_message, newborn_pid=int(address))
        else:
            require(client in ('codex', 'agy'))
            result = first_contact(config, client, str(uuid.UUID(address)), native_message)
    except Unconfirmed:
        result = 'unconfirmed'
    except Incompatible:
        result = 'incompatible'
    except Exception:
        result = 'unavailable'
    print(json.dumps(result))
