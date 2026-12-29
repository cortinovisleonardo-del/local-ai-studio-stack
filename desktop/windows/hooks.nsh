; Uninstalling stops the background services too. Models, settings and code-llm stay in C:\Tools\llama-cpp.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} ${FileExists} "C:\Tools\llama-cpp\start-llama.ps1"
    nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "C:\Tools\llama-cpp\start-llama.ps1" -stop'
    Pop $0
  ${EndIf}
!macroend
