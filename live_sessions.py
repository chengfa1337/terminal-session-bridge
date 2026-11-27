"""Read Windows live session locks, optionally matching an agy MCP parent PID."""
import ctypes
import json
import os
import sys
import uuid
from ctypes import wintypes as win
from pathlib import Path


class UniqueProcess(ctypes.Structure):
    _fields_ = [('pid', win.DWORD), ('start', win.FILETIME)]


class ProcessInfo(ctypes.Structure):
    _fields_ = [('process', UniqueProcess), ('app', win.WCHAR * 256),
                ('service', win.WCHAR * 64), ('kind', ctypes.c_int),
                ('status', win.ULONG), ('session', win.DWORD), ('restartable', win.BOOL)]


def lock_owners(path, executable):
    # Restart Manager reports processes currently holding this file. Query only.
    api = ctypes.WinDLL('rstrtmgr', use_last_error=True)
    handle = win.DWORD()
    key = ctypes.create_unicode_buffer(33)
    code = api.RmStartSession(ctypes.byref(handle), 0, key)
    if code:
        raise ctypes.WinError(code)
    try:
        paths = (win.LPCWSTR * 1)(str(path))
        code = api.RmRegisterResources(handle, 1, paths, 0, None, 0, None)
        if code:
            raise ctypes.WinError(code)
        needed, count, reason = win.UINT(), win.UINT(), win.DWORD()
        entries = None
        for _ in range(4):
            code = api.RmGetList(handle, ctypes.byref(needed), ctypes.byref(count),
                                 entries, ctypes.byref(reason))
            if code == 0:
                return [row.process.pid for row in (entries or [])[:count.value]
                        if row.app.lower() == executable]
            if code != 234:  # ERROR_MORE_DATA, including concurrent opens
                raise ctypes.WinError(code)
            count.value = needed.value
            entries = (ProcessInfo * count.value)()
        raise RuntimeError('Lock ownership changed repeatedly')
    finally:
        api.RmEndSession(handle)


def held(path):
    # The Python CRT maps lock violations to EACCES and discards the Win32
    # code. Read via Win32 to distinguish a live lock from an ACL denial.
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [win.LPCWSTR, win.DWORD, win.DWORD, win.LPVOID,
                                   win.DWORD, win.DWORD, win.HANDLE]
    kernel.CreateFileW.restype = win.HANDLE
    kernel.ReadFile.argtypes = [win.HANDLE, win.LPVOID, win.DWORD, ctypes.POINTER(win.DWORD), win.LPVOID]
    kernel.CloseHandle.argtypes = [win.HANDLE]
    handle = kernel.CreateFileW(str(path), 0x80000000, 7, None, 3, 0x80, None)
    if handle == win.HANDLE(-1).value:
        code = ctypes.get_last_error()
        if code in (2, 3, 5): return False
        if code == 32: return True
        raise ctypes.WinError(code)
    try:
        if kernel.ReadFile(handle, ctypes.create_string_buffer(1), 1, ctypes.byref(win.DWORD()), None):
            return False
        code = ctypes.get_last_error()
        if code == 33: return True
        if code == 38: return False  # EOF on an unlocked, empty file
        raise ctypes.WinError(code)
    finally:
        kernel.CloseHandle(handle)


def sessions(exact, agy_parent):
    home = Path.home()
    directories = {
        'codex': Path(os.getenv('CODEX_HOME', home / '.codex')) / 'thread-writer-locks',
        'agy': Path(os.getenv('ANTIGRAVITY_APP_DATA_DIR', home / '.gemini/antigravity-cli')) / 'presence',
    }
    for client, directory in directories.items():
        if agy_parent and client != 'agy':
            continue
        for path in directory.glob((exact or '*') + '.lock'):
            try:
                session_id = str(uuid.UUID(path.stem))
            except ValueError:
                continue
            if session_id != path.stem.lower() or not held(path):
                continue
            if agy_parent == 'owners' and client == 'agy':
                for pid in lock_owners(path, 'agy.exe'):
                    yield {'client': client, 'session_id': session_id, 'pid': pid}
            elif not agy_parent or agy_parent in lock_owners(path, 'agy.exe'):
                yield {'client': client, 'session_id': session_id}


if __name__ == '__main__':
    target = str(uuid.UUID(sys.argv[1])) if sys.argv[1] != '-' else None
    selector = sys.argv[2] if sys.argv[2] == 'owners' and target else int(sys.argv[2])
    print(json.dumps(list(sessions(target, selector))))
