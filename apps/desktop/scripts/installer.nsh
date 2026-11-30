; Remote-shell install option. The standard electron-builder payload is fully
; staged, then a remote install deletes the backend/runtime trees so only the
; desktop shell remains; the shell loads the configured Lucky web origin.
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

Var RemoteMode
Var RemoteUrl
Var RemoteUrlInput
Var RemoteLocalRadio
Var RemoteRemoteRadio
Var RemotePreserve

!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  Page custom LuckyRemotePageCreate LuckyRemotePageLeave
!macroend

Function LuckyRemotePageCreate
  !insertmacro MUI_HEADER_TEXT "安装方式" "选择完整本地安装，或只安装桌面壳并连接远程 Lucky 服务器"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateRadioButton} 0 0 100% 12u "完整安装（本机运行后端、Web 与插件）"
  Pop $RemoteLocalRadio
  ${NSD_SetState} $RemoteLocalRadio ${BST_CHECKED}
  ${NSD_CreateRadioButton} 0 20u 100% 12u "仅安装桌面壳（从远程服务器加载 Web、Cordis 插件与功能）"
  Pop $RemoteRemoteRadio
  ${NSD_CreateLabel} 0 42u 100% 10u "远程服务器地址（必须包含 http:// 或 https://）："
  Pop $0
  ${If} ${FileExists} "$PROFILE\.lucky\remote.mode"
    ${NSD_SetState} $RemoteRemoteRadio ${BST_CHECKED}
  ${EndIf}
  ${NSD_CreateText} 0 54u 100% 12u ""
  Pop $RemoteUrlInput
  nsDialogs::Show
FunctionEnd

Function LuckyRemotePageLeave
  ${NSD_GetState} $RemoteRemoteRadio $0
  ${If} $0 == ${BST_CHECKED}
    ${NSD_GetText} $RemoteUrlInput $RemoteUrl
    StrLen $1 $RemoteUrl
    ${If} $1 < 8
      MessageBox MB_ICONEXCLAMATION|MB_OK "远程服务器地址不能为空。"
      Abort
    ${EndIf}
    StrCpy $2 $RemoteUrl 8
    ${If} $2 == "https://"
      StrCpy $RemoteMode 1
    ${Else}
      StrCpy $2 $RemoteUrl 7
      ${If} $2 == "http://"
        StrCpy $RemoteMode 1
      ${Else}
        MessageBox MB_ICONEXCLAMATION|MB_OK "远程服务器地址必须以 http:// 或 https:// 开头。"
        Abort
      ${EndIf}
    ${EndIf}
  ${Else}
    StrCpy $RemoteMode 0
  ${EndIf}
FunctionEnd

!macro customInstall
  StrCpy $RemotePreserve 0
  ; A silent update carries no page: preserve the existing remote selection
  ; and its URL instead of overwriting them with an empty form.
  ${If} ${isUpdated}
  ${AndIf} ${FileExists} "$PROFILE\.lucky\remote.mode"
    StrCpy $RemoteMode 1
    StrCpy $RemotePreserve 1
  ${EndIf}
  ${If} $RemoteMode == 1
    CreateDirectory "$PROFILE\.lucky"
    FileOpen $0 "$PROFILE\.lucky\remote.mode" w
    FileWrite $0 "remote$\r$\n"
    FileClose $0
    ${If} $RemotePreserve == 0
      FileOpen $0 "$PROFILE\.lucky\remote.json" w
      FileWrite $0 '{"remoteBaseUrl":"$RemoteUrl"}$\r$\n'
      FileClose $0
    ${EndIf}
    ; The shell loads the remote web app; its local backend/runtime are unused.
    RMDir /r "$INSTDIR\resources\backend"
    RMDir /r "$INSTDIR\resources\runtime"
  ${Else}
    Delete "$PROFILE\.lucky\remote.mode"
    Delete "$PROFILE\.lucky\remote.json"
  ${EndIf}
!macroend
