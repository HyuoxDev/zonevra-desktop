; Instalador de Zonevra: página de bienvenida, opciones (acceso directo en el escritorio) y al final
; la casilla "Abrir Zonevra" (la pone electron-builder con runAfterFinish).
; Este archivo se carga ANTES que MUI2, así que todo lo que usa macros de MUI va dentro de las macros de abajo
; (electron-builder las inserta más tarde, cuando MUI ya está cargado).

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Te damos la bienvenida a Zonevra"
  !define MUI_WELCOMEPAGE_TEXT "Este asistente instalará Zonevra para Windows.$\r$\n$\r$\nTu música en su propia ventana, con estado de Discord, teclas multimedia y la bandeja del sistema.$\r$\n$\r$\nToca Siguiente para continuar."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include LogicLib.nsh
  Var ZvDesktopBox
  Var ZvDesktop
!endif

!macro customPageAfterChangeDir
  Page custom ZvOptionsPage ZvOptionsLeave

  Function ZvOptionsPage
    !insertmacro MUI_HEADER_TEXT "Opciones" "Elige cómo quieres abrir Zonevra."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 24u "Zonevra se agrega al menú Inicio. También puedes tener un acceso directo en el escritorio:"
    Pop $0
    ${NSD_CreateCheckbox} 0 34u 100% 12u "Crear un acceso directo en el escritorio"
    Pop $ZvDesktopBox
    ${If} $ZvDesktop == ""
      StrCpy $ZvDesktop ${BST_CHECKED}
    ${EndIf}
    ${NSD_SetState} $ZvDesktopBox $ZvDesktop
    nsDialogs::Show
  FunctionEnd

  Function ZvOptionsLeave
    ${NSD_GetState} $ZvDesktopBox $ZvDesktop
  FunctionEnd
!macroend

!macro customInstall
  ; En las actualizaciones automáticas (sin ventanas) no se toca el acceso directo que ya existe
  ${ifNot} ${isUpdated}
    ${If} $ZvDesktop == ""
      StrCpy $ZvDesktop ${BST_CHECKED}
    ${EndIf}
    ${If} $ZvDesktop == ${BST_CHECKED}
      CreateShortCut "$DESKTOP\Zonevra.lnk" "$appExe" "" "$appExe" 0 "" "" "Zonevra"
    ${EndIf}
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$DESKTOP\Zonevra.lnk"
  ${endIf}
!macroend

; Actualización automática (sin ventanas): un aviso chico "Actualizando Zonevra" mientras se instala;
; al terminar Zonevra se vuelve a abrir sola.
!include FileFunc.nsh
!macro customInit
  ${If} ${Silent}
    ${GetParameters} $R8
    ClearErrors
    ${GetOptions} $R8 "--updated" $R9
    ${IfNot} ${Errors}
      Banner::show /set 76 "Actualizando Zonevra…" "Se abre sola en unos segundos."
    ${EndIf}
  ${EndIf}
!macroend
