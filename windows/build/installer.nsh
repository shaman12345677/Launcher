; Katalogové appky žijí v %ProgramFiles%\SeznamAplikaci.
; Instalátor launcheru už běží elevated, takže sem jednou přidá zápis
; jen aktuálnímu uživateli. Další instalace katalogu pak nepotřebují UAC.

!macro customInstall
  CreateDirectory "$PROGRAMFILES64\SeznamAplikaci"
  nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "$$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $$root = Join-Path $$env:ProgramW6432 'SeznamAplikaci'; if (-not (Test-Path -LiteralPath $$root)) { New-Item -ItemType Directory -Force -Path $$root | Out-Null }; & icacls.exe $$root /grant ('*' + $$sid + ':(OI)(CI)M') /T | Out-Null; exit $$LASTEXITCODE"`
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "Publisher" "Samek Tomáš"
!macroend
