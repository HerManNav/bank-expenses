@echo off
setlocal
pushd "%~dp0" || exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$saved = Test-Path -LiteralPath '.bankexpenses-url'; if ($saved) { $value = Get-Content -LiteralPath '.bankexpenses-url' -Raw } else { $value = Read-Host 'Enter the HTTPS URL of your deployed BankExpenses Worker' }; $address = $null; if (-not [uri]::TryCreate($value.Trim(), [UriKind]::Absolute, [ref]$address) -or $address.Scheme -ne 'https' -or -not $address.IsDefaultPort -or $address.HostNameType -ne [UriHostNameType]::Dns -or $address.UserInfo -or $address.Query -or $address.Fragment -or $address.AbsolutePath -ne '/') { Write-Host 'Enter the Worker HTTPS origin with no path, query or login details.'; exit 1 }; $origin = $address.GetLeftPart([UriPartial]::Authority); try { Start-Process -FilePath $origin -ErrorAction Stop; if (-not $saved) { Set-Content -LiteralPath '.bankexpenses-url' -Value $origin -Encoding ascii -ErrorAction Stop } } catch { Write-Host 'Could not open BankExpenses or save its URL.'; exit 1 }"
set "bankExit=%errorlevel%"
if "%bankExit%"=="0" if exist ".bankexpenses-setup.dpapi" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$choice = Read-Host 'For first-time passkey setup, enter C to copy your setup code to the clipboard. Otherwise press Enter'; if ($choice -eq 'C') { try { $ErrorActionPreference = 'Stop'; $null = [Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a'); $wrapped = [Convert]::FromBase64String([IO.File]::ReadAllText('.bankexpenses-setup.dpapi')); $bytes = [Security.Cryptography.ProtectedData]::Unprotect($wrapped, $null, 'CurrentUser'); Set-Clipboard -Value ([Text.Encoding]::ASCII.GetString($bytes)) } catch { Write-Host 'Could not copy the setup code from this Windows account.'; Read-Host 'Press Enter to close' } }"
)
popd
if not "%bankExit%"=="0" pause
exit /b %bankExit%
