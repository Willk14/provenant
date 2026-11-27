# Save the SMTP sign-in for Provenant's work emails into the git-ignored backend/.env, asking in this window, then send a
# test email. Gmail (with an app password) or Brevo. The password or key is hidden as you type and is never printed.
# Usage, from backend/:  powershell -ExecutionPolicy Bypass -File .\scripts\set-email.ps1 [-Provider gmail|brevo]
param([ValidateSet("gmail", "brevo", "")][string]$Provider = "")
$ErrorActionPreference = "Stop"
$backend = Split-Path $PSScriptRoot -Parent
$envFile = Join-Path $backend ".env"

function Read-Hidden([string]$prompt) {
    $secure = Read-Host $prompt -AsSecureString
    # Terminals that use bracketed paste wrap pasted text in ESC[200~ ... ESC[201~, which Windows PowerShell's hidden
    # prompt keeps; keys and app passwords never contain control characters or spaces (Gmail shows its app passwords
    # in groups of four, but the spaces are not part of the password), so drop those too.
    [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)) -replace "\x1b\[20[01]~", "" -replace "[\x00-\x20\x7f]", ""
}

if (-not $Provider) {
    $choice = (Read-Host "Send through Gmail (g) or Brevo (b)? [g]").Trim().ToLower()
    $Provider = if ($choice -in "b", "brevo") { "brevo" } else { "gmail" }
}

if ($Provider -eq "gmail") {
    Write-Host "Gmail: create an app password at https://myaccount.google.com/apppasswords (2-Step Verification must be on)."
    Write-Host "Emails are sent from your Gmail address; Gmail allows about 500 a day."
    Write-Host ""
    $login = (Read-Host "Gmail address").Trim()
    $key = Read-Hidden "App password, 16 letters (hidden)"
    if ($key.Length -ne 16) { throw "A Gmail app password has 16 letters; that was $($key.Length). Copy it again." }
    $sender, $smtpHost = $login, "smtp.gmail.com"
} else {
    Write-Host "Brevo: SMTP & API -> SMTP tab shows your SMTP login and lets you generate an SMTP key."
    Write-Host "The sender must be an address you have verified in Brevo (Senders, domains & dedicated IPs)."
    Write-Host ""
    $login = (Read-Host "SMTP login (looks like xxxx@smtp-brevo.com)").Trim()
    $key = Read-Hidden "SMTP key (hidden)"
    $sender = (Read-Host "Sender email you verified in Brevo").Trim()
    $smtpHost = "smtp-relay.brevo.com"
}
if (-not $login -or -not $key -or $sender -notmatch "@") { throw "The login, the password or key, and a sender email are all needed." }

$values = [ordered]@{
    "PROVENANT_SMTP_HOST" = $smtpHost
    "PROVENANT_SMTP_PORT" = "587"
    "PROVENANT_SMTP_USER" = $login
    "PROVENANT_SMTP_PASSWORD" = $key
    "PROVENANT_SMTP_FROM" = "Provenant <$sender>"
}
$lines = if (Test-Path $envFile) { [IO.File]::ReadAllLines($envFile) } else { @() }
$out = New-Object System.Collections.Generic.List[string]
$done = @{}
foreach ($line in $lines) {
    $name = ($line -split "=", 2)[0].Trim()
    if ($values.Contains($name)) { $out.Add("$name=$($values[$name])"); $done[$name] = $true } else { $out.Add($line) }
}
foreach ($name in $values.Keys) { if (-not $done[$name]) { $out.Add("$name=$($values[$name])") } }
[IO.File]::WriteAllLines($envFile, $out, (New-Object Text.UTF8Encoding $false))  # no byte-order mark

Write-Host ""
Write-Host "Saved to backend/.env (git-ignored). Sending a test email to $sender ..."
Push-Location $backend
try { & .\.venv\Scripts\python scripts\send_test_email.py $sender } finally { Pop-Location }
Write-Host ""
Write-Host "This PC: restart Provenant (Stop Provenant, then Provenant) so it uses these settings."
Write-Host "Online: powershell -ExecutionPolicy Bypass -File ..\deploy\fly\deploy.ps1 -SecretsOnly, then"
Write-Host "        fly secrets deploy --app provenant-ke-api   (restarts the API with the new settings, no rebuild)."
