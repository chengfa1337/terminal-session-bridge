"""Forward Desktop-provided context to its MCP child using Codex's config API."""
import json
import queue
import subprocess
import sys
import threading


def configure(binary):
    proc = subprocess.Popen([binary, 'app-server', '--listen', 'stdio://'],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            encoding='utf-8', creationflags=subprocess.CREATE_NO_WINDOW)
    replies = queue.Queue()

    def read():
        for line in proc.stdout:
            message = json.loads(line)
            if 'id' in message:
                replies.put(message)
        replies.put(None)

    def send(message):
        proc.stdin.write(json.dumps(message) + '\n')
        proc.stdin.flush()

    def request(seq, method, params):
        send({'id': seq, 'method': method, 'params': params})
        reply = replies.get(timeout=12)
        if not reply or reply.get('id') != seq or 'result' not in reply:
            raise RuntimeError('Codex rejected '+method+'; re-run the installer after checking the user configuration.')
        return reply['result']

    threading.Thread(target=read, daemon=True).start()
    try:
        request(1, 'initialize', {'clientInfo': {'name': 'terminal-session-bridge', 'version': '0.3.0'}})
        send({'method': 'initialized', 'params': {}})
        layers = request(2, 'config/read', {'includeLayers': True})['layers']
        user = next(layer for layer in layers if layer['name']['type'] == 'user')
        server = user['config']['mcp_servers']['terminal-session-bridge']
        old = server.get('env_vars', [])
        needed = list(dict.fromkeys([*old, 'CODEX_APP_TOOLS_PIPE_PATH', 'CODEX_THREAD_ID']))
        if needed != old:
            request(3, 'config/value/write', {
                'filePath': user['name']['file'], 'expectedVersion': user['version'],
                'keyPath': 'mcp_servers.terminal-session-bridge.env_vars',
                'mergeStrategy': 'replace', 'value': needed})
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


if __name__ == '__main__':
    configure(sys.argv[1])
