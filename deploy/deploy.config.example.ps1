# Copy to deploy\deploy.config.ps1 (never committed) and fill in, so .\deploy\deploy.ps1 needs no arguments.
$DeployServer = '203.0.113.10'          # your server's IP address
$DeployHostKey = ''                     # optional: its host key, e.g. 'SHA256:AbCd...' (PuTTY shows it the first time you connect)
$DeployKey = ''                         # optional: path to an unencrypted .ppk key, if you don't use Pageant
