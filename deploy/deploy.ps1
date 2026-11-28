# Deploys this folder to your server and (re)starts it, from Windows PowerShell:
#   .\deploy\deploy.ps1 -Server 203.0.113.10 -Setup -Domain waivers.example.com -TimeZone America/Denver -BusinessName "Mountain Escapes"
#        first time: installs Docker, firewall and nightly backups, creates the server's .env, starts the app
#   .\deploy\deploy.ps1 -Server 203.0.113.10
#        later: uploads the current code and restarts
# Put your server's details in deploy\deploy.config.ps1 (copy deploy.config.example.ps1; it's never
# committed) so a plain .\deploy\deploy.ps1 works.
# Uses PuTTY's plink/pscp with your SSH key loaded in Pageant (or -Key with an unencrypted .ppk).
# Never uploads your local .env or data. On a Mac or Linux use deploy/deploy.sh instead.
param(
  [string]$Server = '',
  [string]$Key = '',
  [string]$HostKey = '',
  [switch]$Setup,
  [string]$Domain = '',
  [string]$TimeZone = '',
  [string]$BusinessName = ''
)
$config = Join-Path $PSScriptRoot 'deploy.config.ps1'
if (Test-Path $config) { . $config }
if (-not $Server) { $Server = $DeployServer }
if (-not $HostKey) { $HostKey = $DeployHostKey }
if (-not $Key -and $DeployKey) { $Key = $DeployKey }
if (-not $Server) { throw 'Which server? Pass -Server <ip> or set $DeployServer in deploy\deploy.config.ps1.' }

# Native tools print progress to stderr; PowerShell 5.1 would treat that as fatal under 'Stop',
# so success is judged by exit codes instead.
$ErrorActionPreference = 'Continue'
$plink = 'C:\Program Files\PuTTY\plink.exe'
$pscp = 'C:\Program Files\PuTTY\pscp.exe'
# The server's host key fingerprint (shown the first time you connect with PuTTY) lets this run
# without prompts. Without it, plink asks you to confirm the server once.
$common = @('-agent')
if ($HostKey) { $common = @('-batch', '-hostkey', $HostKey) + $common }
if ($Key) { $common += @('-i', $Key) }
$root = Split-Path $PSScriptRoot -Parent
$bundle = Join-Path $env:TEMP 'waiver-deploy.tgz'

Write-Host 'Packing app...'
Push-Location $root
try {
  tar -czf $bundle --exclude=node_modules --exclude=./data --exclude=./.env --exclude=./.git --exclude=./.claude --exclude=./test `
    --exclude=./deploy/server.env --exclude=./deploy/deploy.config.ps1 --exclude=./loadtest/local.env --exclude="*.ppk" --exclude="*_key.txt" .
  if ($LASTEXITCODE) { throw 'Packing failed.' }
} finally { Pop-Location }

Write-Host 'Uploading...'
& $pscp @common $bundle "root@${Server}:/tmp/waiver-deploy.tgz"
if ($LASTEXITCODE) { throw 'Upload failed.' }

$q = { param($v) "'" + ($v -replace "'", "'\''") + "'" }
$steps = @(
  'exec 2>&1',
  'mkdir -p /opt/waiver',
  'umask 022',
  'tar --warning=no-unknown-keyword --no-same-permissions --no-same-owner -xzf /tmp/waiver-deploy.tgz -C /opt/waiver',
  'chmod -R go-w /opt/waiver',
  'rm /tmp/waiver-deploy.tgz',
  "sed -i 's/\r$//' /opt/waiver/deploy/*.sh"
)
if ($Setup) {
  $zone = if ($TimeZone) { $TimeZone } else { 'America/New_York' }
  $name = if ($BusinessName) { $BusinessName } else { 'My Escape Room' }
  $steps += "bash /opt/waiver/deploy/setup-server.sh $(& $q $Server) $(& $q $Domain) $(& $q $zone) $(& $q $name)"
}
$steps += @(
  'cd /opt/waiver',
  'docker compose up -d --build',
  'docker image prune -f > /dev/null',
  'docker compose ps'
)
Write-Host 'Building and starting on the server (first time takes a few minutes)...'
& $plink -ssh @common "root@$Server" ($steps -join ' && ')
if ($LASTEXITCODE) { throw 'Server step failed.' }

if ($Setup) {
  # Keep a local copy of the server settings (it has the admin password). Never committed.
  & $pscp @common "root@${Server}:/opt/waiver/.env" (Join-Path $PSScriptRoot 'server.env')
  Write-Host "Server settings saved to deploy\server.env (it has the first admin password; keep it private)."
}
Write-Host 'Done.'
