# Installs Parakeet Transcriber on Windows (64-bit).
#
#   irm https://raw.githubusercontent.com/zerodartz/fast-transcriber-gui/main/install/install.ps1 | iex
#
# Downloads the latest installer and runs it. No administrator rights are needed.

$ErrorActionPreference = 'Stop'

$url = 'https://github.com/zerodartz/fast-transcriber-gui/releases/latest/download/Parakeet-Transcriber-Setup.exe'
$installer = Join-Path $env:TEMP 'Parakeet-Transcriber-Setup.exe'

if (-not [Environment]::Is64BitOperatingSystem) {
    Write-Error 'Parakeet Transcriber needs 64-bit Windows.'
    return
}

Write-Host 'Downloading Parakeet Transcriber…'
$previous = $ProgressPreference
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads many times slower
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $installer -UseBasicParsing
} finally {
    $ProgressPreference = $previous
}

Write-Host 'Installing…'
Start-Process -FilePath $installer -Wait
Remove-Item $installer -ErrorAction SilentlyContinue
Write-Host 'Done. Parakeet Transcriber is in the Start menu and on the desktop.'
