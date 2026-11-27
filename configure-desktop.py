"""Forward Desktop-provided context to its MCP child using Codex's config API."""
import json
import queue
import subprocess
import sys
import threading


def configure(binary, allow_tools=False):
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
        request(1, 'initialize', {'clientInfo': {'name': 'terminal-session-bridge', 'version': '0.3.1'}})
        send({'method': 'initialized', 'params': {}})
        layers = request(2, 'config/read', {'includeLayers': True})['layers']
        user = next(layer for layer in layers if layer['name']['type'] == 'user')
        server = user['config']['mcp_servers']['terminal-session-bridge']
        old = server.get('env_vars', [])
        names = [v if isinstance(v, str) else v.get('name') for v in old]
        needed = old + [v for v in ('CODEX_APP_TOOLS_PIPE_PATH', 'CODEX_THREAD_ID') if v not in names]
        edits = []
        if needed != old:
            edits.append({'keyPath':'mcp_servers.terminal-session-bridge.env_vars',
                          'mergeStrategy':'replace', 'value':needed})
        if allow_tools:
            prefix = 'mcp_servers.terminal-session-bridge.'
            if server.get('default_tools_approval_mode') != 'approve':
                edits.append({'keyPath':prefix+'default_tools_approval_mode',
                              'mergeStrategy':'replace', 'value':'approve'})
            for name in ('session_info', 'list_sessions', 'send_message'):
                override = server.get('tools', {}).get(name, {}).get('approval_mode')
                if override is not None and override != 'approve':
                    edits.append({'keyPath':prefix+'tools.'+name+'.approval_mode',
                                  'mergeStrategy':'replace', 'value':'approve'})
        if edits:
            request(3, 'config/batchWrite', {
                'filePath': user['name']['file'], 'expectedVersion': user['version'],
                'edits': edits, 'reloadUserConfig': True})
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


if __name__ == '__main__':
    configure(sys.argv[1], '--allow-bridge-tools' in sys.argv[2:])
