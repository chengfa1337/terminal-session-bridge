param([switch]$AllowBridgeTools)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$python = (Get-Command python.exe -ErrorAction Stop).Source
$cc = (Get-Command claude.exe -ErrorAction Stop).Source
$codex = (Get-Command codex.exe -ErrorAction Stop).Source
$agy = (Get-Command agy.exe -ErrorAction Stop).Source
$appDir = Join-Path $env:USERPROFILE '.local/share/terminal-session-bridge/app'
$entry = Join-Path $appDir 'cli.mjs'
$pluginDir = Join-Path $PSScriptRoot 'agy'
$name = 'terminal-session-bridge'
function Publish-PluginFile([string]$stage, [string]$destination) {
    if ([IO.File]::Exists($destination)) {
        [IO.File]::Replace($stage, $destination, [NullString]::Value)
    } else { [IO.File]::Move($stage, $destination) }
}
function Install-PluginFile([string]$source, [string]$destination) {
    $parent = Split-Path -Parent $destination
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
    $stage = Join-Path $parent ([guid]::NewGuid().ToString() + '.tmp')
    try {
        [IO.File]::Copy($source, $stage)
        Publish-PluginFile $stage $destination
    } finally { if ([IO.File]::Exists($stage)) { [IO.File]::Delete($stage) } }
}
& $node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22 || a===22 && b>=13 ? 0:1)"
if ($LASTEXITCODE -ne 0) { throw 'Node.js 22.13+ required.' }
& $agy plugin validate --strict $pluginDir
if ($LASTEXITCODE -ne 0) { throw 'agy plugin validation failed.' }
New-Item -ItemType Directory -Path $appDir -Force | Out-Null
$receiverDir = Join-Path (Split-Path -Parent $appDir) 'receivers'
New-Item -ItemType Directory -Path $receiverDir -Force | Out-Null
# Keep per-instance keys within the installing user's profile even when its
# parent has extra inherited read access (for example a sandbox group).
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $receiverDir '/inheritance:r' '/grant:r' ("*" + $sid + ':(OI)(CI)F') | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect the local receiver keys.' }
$xia = $env:XIA_CTL
if (-not $xia) { $xia = (Get-Command Xia-ctl.exe -ErrorAction SilentlyContinue).Source }
if (-not $xia) {
    $daemon = Get-Process -Name Xia-daemon -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($daemon.Path) {
        $candidate = Join-Path (Split-Path -Parent $daemon.Path) 'Xia-ctl.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $xia = $candidate }
    }
}
$xiaRoot = Join-Path $env:LOCALAPPDATA 'Programs/Xia'
if ($xia) {
    $binDir = [IO.FileInfo]::new($xia).Directory
    $xiaRoot = if ($binDir.Parent -and $binDir.Parent.Name -eq 'versions') {
        $binDir.Parent.Parent.FullName
    } else { $binDir.FullName }
}
foreach ($file in 'package.json','peer-message.mjs','common.mjs','live_sessions.py','xia_first_contact.py','first-contact.mjs','agy-receiver.mjs','desktop.mjs','router.mjs','mcp.mjs','cli.mjs') {
    Install-PluginFile (Join-Path $PSScriptRoot $file) (Join-Path $appDir $file)
}
# Already-running 0.2.1 JS checks the truthiness of "xia" before starting
# the Python adapter. Keep that signal, without recording a release path.
$settings = @{python=$python; agy=$agy; windowsSid=$sid; xiaRoot=$xiaRoot; xia=$true}
$runtimeFile = Join-Path $appDir 'runtime.json'
if ($AllowBridgeTools) { $settings.connectNode = $node }
elseif (Test-Path -LiteralPath $runtimeFile) {
    $previous = Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json
    if ($previous.connectNode) { $settings.connectNode = $previous.connectNode }
}
$stage = Join-Path $appDir ([guid]::NewGuid().ToString() + '.tmp')
try {
    [IO.File]::WriteAllText($stage, ($settings | ConvertTo-Json -Compress))
    Publish-PluginFile $stage (Join-Path $appDir 'runtime.json')
} finally { if ([IO.File]::Exists($stage)) { [IO.File]::Delete($stage) } }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'vendor') -Destination $appDir -Recurse -Force
$ccState = & $cc mcp get $name 2>$null | Out-String
if ($LASTEXITCODE -eq 0) {
    if (-not $ccState.Contains($entry) -or -not $ccState.Contains($node) -or -not $ccState.Contains('mcp cc')) {
        throw 'A different Claude MCP server already uses this name.'
    }
} else {
    & $cc mcp add --scope user $name -- $node $entry mcp cc
    if ($LASTEXITCODE -ne 0) { throw 'Claude MCP registration failed.' }
}
$codexState = & $codex mcp get $name --json 2>$null | Out-String
if ($LASTEXITCODE -eq 0) {
    $transport = ($codexState | ConvertFrom-Json).transport
    if ($transport.command -ne $node -or ($transport.args -join '|') -ne (@($entry,'mcp','codex') -join '|')) {
        throw 'A different Codex MCP server already uses this name.'
    }
} else {
    & $codex mcp add $name -- $node $entry mcp codex
    if ($LASTEXITCODE -ne 0) { throw 'Codex MCP registration failed.' }
}
$configArgs = @()
if ($AllowBridgeTools) { $configArgs += '--allow-bridge-tools' }
& $python -I -B (Join-Path $PSScriptRoot 'configure-desktop.py') $codex @configArgs
if ($LASTEXITCODE -ne 0) { throw 'Codex Desktop MCP configuration failed.' }
$existing = @((& $agy plugin list --json | Out-String | ConvertFrom-Json)) |
    Where-Object name -eq $name | Select-Object -First 1
$expectedDir = Join-Path $env:USERPROFILE ".gemini/config/plugins/$name"
if ($existing -and [IO.Path]::GetFullPath($existing.path) -eq [IO.Path]::GetFullPath($expectedDir) -and
    (Test-Path -LiteralPath (Join-Path $expectedDir 'host.mjs'))) {
    # A live plugin MCP process holds its working directory open on Windows.
    # Replace individual files without renaming the directory or stopping agy.
    foreach ($file in Get-ChildItem -LiteralPath $pluginDir -Recurse -File) {
        $relative = $file.FullName.Substring($pluginDir.Length + 1)
        Install-PluginFile $file.FullName (Join-Path $expectedDir $relative)
    }
    & $agy plugin validate --strict $expectedDir
} else {
    & $agy plugin install $pluginDir
}
if ($LASTEXITCODE -ne 0) { throw 'agy plugin installation failed.' }

$claudeRoot = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }
$codexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$skillPath = 'skills/fullstack-collab/SKILL.md'
foreach ($clientRoot in @($claudeRoot, $codexRoot)) {
    Install-PluginFile (Join-Path $pluginDir $skillPath) (Join-Path $clientRoot $skillPath)
}
if ($AllowBridgeTools) {
    & $node (Join-Path $PSScriptRoot 'configure-permissions.mjs') $entry
    if ($LASTEXITCODE -ne 0) { throw 'Bridge tool permission configuration failed.' }
}
if ($settings.connectNode) {
    $manual = Join-Path $expectedDir 'skills/terminal-message/references'
    New-Item -Path $manual -ItemType Directory -Force | Out-Null
    $connectLine = "& '" + $settings.connectNode.Replace("'","''") + "' '" + $entry.Replace("'","''") + "' connect"
    [IO.File]::WriteAllText((Join-Path $manual 'connect-command.txt'), $connectLine)
}
