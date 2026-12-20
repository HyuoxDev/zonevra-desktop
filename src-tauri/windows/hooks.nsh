; Zonevra 2 (Rust) reemplaza a la versión anterior hecha con Electron (1.x).
; Antes de instalar se quita la anterior sin preguntar, para que no queden dos Zonevra ni accesos directos repetidos.
; Los ajustes de la anterior se conservan (la app nueva los copia la primera vez).

!macro ZV_REMOVE_OLD_AT DIR
  ${If} ${FileExists} "${DIR}\Uninstall Zonevra.exe"
    DetailPrint "Quitando la versión anterior de Zonevra…"
    ; _?= hace que el desinstalador corra en su lugar y que el instalador espere a que termine
    ExecWait '"${DIR}\Uninstall Zonevra.exe" /currentuser /S _?=${DIR}'
    Delete "${DIR}\Uninstall Zonevra.exe"
    RMDir "${DIR}"
  ${EndIf}
!macroend

!macro ZV_REMOVE_OLD KEY
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${KEY}" "InstallLocation"
  ${If} $R0 != ""
    !insertmacro ZV_REMOVE_OLD_AT "$R0"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Cierra la versión anterior si quedó abierta (solo la de Electron, por su carpeta)
  nsExec::Exec `powershell -NoProfile -NonInteractive -Command "Get-Process Zonevra -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path -notlike '$INSTDIR*' -and (Test-Path (Join-Path (Split-Path $$_.Path) 'Uninstall Zonevra.exe')) } | Stop-Process -Force"`
  Pop $R1
  !insertmacro ZV_REMOVE_OLD "3d8d5fbf-4821-5b09-a950-5edf70cb5fbb"
  !insertmacro ZV_REMOVE_OLD "{3d8d5fbf-4821-5b09-a950-5edf70cb5fbb}"
  ; Por si no quedó registrada: la carpeta de siempre
  !insertmacro ZV_REMOVE_OLD_AT "$LOCALAPPDATA\Programs\zonevra-desktop"
!macroend
