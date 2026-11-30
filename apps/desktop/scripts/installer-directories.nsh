!include "LogicLib.nsh"

Var luckyFinalDirectory
Var luckyNewDirectory
Var luckyOldDirectory
Var luckyOldMoved
Var luckyNewMoved
Var luckyDirectoryError
Var luckyDirectorySource
Var luckyDirectoryDestination
Var luckyRestoreError
Var luckyDirectoryLogDirectory
Var luckyRecoveryStopped

; MoveFileEx preserves the destination and exposes the Windows error before rollback changes it.
; Open files inside a directory can make its rename return access denied (5).
!macro luckyDirectoryOperation SOURCE DESTINATION RESULT PHASE
  Push $0
  Push $1
  Push $2
  StrCpy $0 0
  ${Do}
    ${If} "${DESTINATION}" == ""
      System::Call 'kernel32::RemoveDirectoryW(w "${SOURCE}") i.r1 ?e'
    ${Else}
      System::Call 'kernel32::MoveFileExW(w "${SOURCE}", w "${DESTINATION}", i 0) i.r1 ?e'
    ${EndIf}
    Pop ${RESULT}
    ${If} "${DESTINATION}" == ""
      ${If} ${RESULT} == 2
      ${OrIf} ${RESULT} == 3
        StrCpy $1 1
      ${EndIf}
    ${EndIf}
    ${If} $1 != 0
      StrCpy ${RESULT} 0
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $2 "$PLUGINSDIR\directory-operations.log" a
    ${IfNot} ${Errors}
      FileSeek $2 0 END
      FileWrite $2 "${PHASE}: Windows error: ${RESULT}$\r$\n"
      FileClose $2
    ${EndIf}
    ${If} ${RESULT} != 5
    ${AndIf} ${RESULT} != 32
    ${AndIf} ${RESULT} != 33
      ${ExitDo}
    ${EndIf}
    IntOp $0 $0 + 1
    ${If} $0 >= 10
      ${ExitDo}
    ${EndIf}
    IntOp $1 $0 * 250
    Sleep $1
  ${Loop}
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro luckyReportDirectoryFailure
  ${If} $luckyRestoreError != 0
    StrCpy $luckyRecoveryStopped "1"
  ${EndIf}
  !ifmacrodef customInstallerDirectoryFailed
    !insertmacro customInstallerDirectoryFailed
  !else
    DetailPrint "Directory operation failed ($luckyDirectoryError): $luckyDirectorySource -> $luckyDirectoryDestination; restore error: $luckyRestoreError"
  !endif
!macroend

!macro luckyExtractPayload FILE
  !ifmacrodef customInstallerExtract
    !insertmacro customInstallerExtract "${FILE}"
  !else
    nsExec::ExecToStack '"$PLUGINSDIR\lucky-7za.exe" x -y -bd -bb0 "-o$INSTDIR" "${FILE}"'
    Pop $R0
    Pop $R1
  !endif
  ${If} $R0 != 0
    DetailPrint $R1
    Call luckyRollbackDirectories
    !ifmacrodef customInstallerExtractFailed
      !insertmacro customInstallerExtractFailed "${FILE}"
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    !endif
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro luckyStageApplication
  !ifdef LUCKY_INSTALLER_LOG_DIR
    ; electron-builder defines the cache name after including our function bodies, before this section expands.
    StrCpy $luckyDirectoryLogDirectory "${LUCKY_INSTALLER_LOG_DIR}"
  !endif
  StrCpy $luckyFinalDirectory $INSTDIR
  System::Call 'ole32::CoCreateGuid(g .r0) i .r1'
  ${If} $1 != 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $luckyNewDirectory "$INSTDIR.new-$0"
  StrCpy $luckyOldDirectory "$INSTDIR.old-$0"
  StrCpy $luckyOldMoved ""
  StrCpy $luckyNewMoved ""
  StrCpy $luckyDirectoryError 0
  StrCpy $luckyRestoreError 0
  StrCpy $luckyRecoveryStopped ""
  ClearErrors
  CreateDirectory $luckyNewDirectory
  ${If} ${Errors}
    SetErrorLevel 2
    Quit
  ${EndIf}
  File /oname=$PLUGINSDIR\lucky-7za.exe "${LUCKY_SEVENZIP_PATH}"
  StrCpy $INSTDIR $luckyNewDirectory
  SetOutPath $INSTDIR
  !insertmacro installApplicationFiles
  !ifdef LUCKY_SEVENZIP_LICENSE_DIR
    File /oname=7zip-installer-LICENSE.txt "${LUCKY_SEVENZIP_LICENSE_DIR}\LICENSE.txt"
    File /oname=7zip-installer-COPYING.txt "${LUCKY_SEVENZIP_LICENSE_DIR}\COPYING"
  !endif
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  StrCpy $INSTDIR $luckyFinalDirectory
  SetOutPath $PLUGINSDIR
!macroend

Function .onGUIEnd
  Call luckyCleanupDirectories
FunctionEnd

Function luckyCleanupDirectories
  ${If} $luckyRecoveryStopped == "1"
    Return
  ${EndIf}
  ${If} $luckyFinalDirectory != ""
    Call luckyRollbackDirectories
  ${EndIf}
FunctionEnd

; Only directories created or renamed by this installer are removed during rollback.
Function luckyRollbackDirectories
  SetOutPath $PLUGINSDIR
  ${If} $luckyNewMoved == "1"
    RMDir /r "\\?\$luckyFinalDirectory"
    StrCpy $luckyNewMoved ""
  ${EndIf}
  ${If} $luckyOldMoved == "1"
    !insertmacro luckyDirectoryOperation "$luckyOldDirectory" "$luckyFinalDirectory" $luckyRestoreError "restore"
    ${If} $luckyRestoreError != 0
      ; Leave the complete backup in place if another process prevents restoration.
      DetailPrint $luckyOldDirectory
      RMDir /r "\\?\$luckyNewDirectory"
      Return
    ${EndIf}
    StrCpy $luckyOldMoved ""
  ${EndIf}
  ${If} $luckyNewDirectory != ""
    RMDir /r "\\?\$luckyNewDirectory"
  ${EndIf}
  StrCpy $INSTDIR $luckyFinalDirectory
FunctionEnd

Function luckyPromoteDirectories
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 2
  !endif
  ; SetOutPath opens a directory handle; release it before either rename.
  SetOutPath $PLUGINSDIR
  ClearErrors
  ${If} ${FileExists} "$luckyFinalDirectory\*.*"
    StrCpy $luckyDirectorySource $luckyFinalDirectory
    StrCpy $luckyDirectoryDestination $luckyOldDirectory
    !insertmacro luckyDirectoryOperation "$luckyDirectorySource" "$luckyDirectoryDestination" $luckyDirectoryError "backup"
    ${If} $luckyDirectoryError != 0
      Call luckyRollbackDirectories
      !insertmacro luckyReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
    StrCpy $luckyOldMoved "1"
  ${Else}
    ; NSIS can create the destination before the install section starts.
    StrCpy $luckyDirectorySource $luckyFinalDirectory
    StrCpy $luckyDirectoryDestination ""
    !insertmacro luckyDirectoryOperation "$luckyDirectorySource" "" $luckyDirectoryError "remove-empty"
    ${If} $luckyDirectoryError != 0
      Call luckyRollbackDirectories
      !insertmacro luckyReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
  ${EndIf}
  ClearErrors
  StrCpy $luckyDirectorySource $luckyNewDirectory
  StrCpy $luckyDirectoryDestination $luckyFinalDirectory
  !insertmacro luckyDirectoryOperation "$luckyDirectorySource" "$luckyDirectoryDestination" $luckyDirectoryError "promote"
  ${If} $luckyDirectoryError != 0
    Call luckyRollbackDirectories
    !insertmacro luckyReportDirectoryFailure
    SetErrors
    Return
  ${EndIf}
  StrCpy $luckyNewMoved "1"
  SetOutPath $luckyFinalDirectory
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 3
  !endif
  ClearErrors
FunctionEnd

!macro luckyFinishDirectories
  StrCpy $luckyNewMoved ""
  ${If} $luckyOldMoved == "1"
    RMDir /r "\\?\$luckyOldDirectory"
    StrCpy $luckyOldMoved ""
  ${EndIf}
!macroend
