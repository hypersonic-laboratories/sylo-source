; Sylo's hooks into the setup Tauri's NSIS template makes (tauri.conf.json's installerHooks), included at the top of its installer.nsi, before the
; template defines its names: the function and section here are compiled at once, so they read the product's name as $(^Name) (the template's
; Name "${PRODUCTNAME}"), while the macros, inserted into the template's sections, can use its defines.
; SyloFirst runs before anything else of a setup: with a window, passive too, from .onGUIInit, before the reinstall page, which may run the old
; uninstaller (and that takes the desktop shortcut away); silent, which runs no page, from the hidden section, as it comes before the template's.

!include WinVer.nsh

!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_CUSTOMFUNCTION_GUIINIT SyloFirst
; Windows' own code for a program that needs a newer Windows.
!define /ifndef ERROR_OLD_WIN_VERSION 1150

; 1 when the desktop shortcut was there before the setup, 0 when it wasn't, empty until SyloFirst looks.
Var SyloDesktopShortcutBefore

Function SyloFirst
  ${IfNot} ${AtLeastBuild} 22000
    ${If} ${Silent}
      System::Call 'kernel32::AttachConsole(i -1)i.r0'
      ${If} $0 <> 0
        System::Call 'kernel32::GetStdHandle(i -11)i.r0'
        FileWrite $0 "$(^Name) needs Windows 11 or later.$\n"
      ${EndIf}
    ${Else}
      MessageBox MB_ICONSTOP "$(^Name) needs Windows 11 or later."
    ${EndIf}
    SetErrorLevel ${ERROR_OLD_WIN_VERSION}
    Quit
  ${EndIf}
  ${If} $SyloDesktopShortcutBefore == ""
    StrCpy $SyloDesktopShortcutBefore 0
    ${If} ${FileExists} "$DESKTOP\$(^Name).lnk"
      StrCpy $SyloDesktopShortcutBefore 1
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "-SyloFirst"
  Call SyloFirst
SectionEnd

; A setup that shows no finish page makes a desktop shortcut nobody chose.
!macro NSIS_HOOK_POSTINSTALL
  ${If} $SyloDesktopShortcutBefore == 0
    ${If} ${Silent}
    ${OrIf} $PassiveMode = 1
      Delete "$DESKTOP\$(^Name).lnk"
    ${EndIf}
  ${EndIf}
!macroend

; The template's check asks before it closes the app, so a Cancel there comes before anything is taken away.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ClearErrors
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --unregister' $0
    ${If} ${Errors}
    ${OrIf} $0 <> 0
      DetailPrint "${PRODUCTNAME} couldn't remove everything that starts it on this PC ($0)"
    ${EndIf}
    ${If} $DeleteAppDataCheckboxState = 1
      ClearErrors
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --remove-local-data' $0
      ${If} ${Errors}
      ${OrIf} $0 <> 0
        DetailPrint "${PRODUCTNAME} couldn't remove all of its data itself ($0); the folders it keeps are removed next"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
