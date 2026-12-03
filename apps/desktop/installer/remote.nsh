; First page: a full local install, or a desktop shell bound to a remote Lucky
; server. Uses the shared window frame, brand artwork and painted controls.
!ifndef LUCKY_INSTALLER_REMOTE
!define LUCKY_INSTALLER_REMOTE

Var RemoteMode
Var RemoteUrl
Var RemoteUrlInput
Var RemoteUrlLabel
Var RemoteLocalRadio
Var RemoteRemoteRadio
Var RemotePreserve
Var RemoteHeading
Var RemoteImage

Function LuckyRemotePageCreate
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  StrCpy $InstallerPhase "remote"
  nsDialogs::Create 1018
  Pop $InstallerDialog
  ${If} $InstallerDialog == error
    Abort
  ${EndIf}
  !insertmacro InstallerPlace $InstallerDialog 0 0 ${INSTALLER_WINDOW_SIZE} ${INSTALLER_WINDOW_SIZE}
  !insertmacro InstallerControlColors $HWNDPARENT
  !insertmacro InstallerControlColors $InstallerDialog
  !insertmacro InstallerPixelFont $InstallerFont ${INSTALLER_BUTTON_FONT_SIZE} 500
  !insertmacro InstallerPixelFont $InstallerSmallFont ${INSTALLER_STATUS_FONT_SIZE} 400
  System::Call '*(i 1, p 0, i 0, i 0) p.r0'
  System::Call 'gdiplus::GdiplusStartup(*p .r1, p r0, p 0) i.r2'
  StrCpy $InstallerGdiToken $1
  System::Free $0
  ${If} $2 != 0
    MessageBox MB_OK|MB_ICONSTOP "$(INSTALLER_UI_ERROR)"
    SetErrorLevel 2
    Quit
  ${EndIf}

  ${NSD_CreateLabel} 0 0 0 0 ""
  Pop $4
  !insertmacro InstallerPlace $4 0 0 504 48
  ${NSD_AddStyle} $4 ${SS_NOTIFY}
  ${NSD_OnClick} $4 InstallerDrag
  !insertmacro InstallerControlColors $4
  ${NSD_CreateButton} 0 0 0 0 "−"
  Pop $4
  StrCpy $InstallerMinimizeButton $4
  !insertmacro InstallerPlace $4 504 8 40 32
  ${NSD_OnClick} $4 InstallerMinimize
  ${NSD_OnNotify} $4 InstallerPaintButton
  ${NSD_CreateButton} 0 0 0 0 "×"
  Pop $4
  StrCpy $InstallerCloseButton $4
  !insertmacro InstallerPlace $4 548 8 40 32
  ${NSD_OnClick} $4 InstallerClose
  ${NSD_OnNotify} $4 InstallerPaintButton

  ${NSD_CreateBitmap} 0 0 0 0 ""
  Pop $4
  !insertmacro InstallerPlace $4 0 ${INSTALLER_BRAND_Y} ${INSTALLER_WINDOW_SIZE} ${INSTALLER_BRAND_HEIGHT}
  StrCpy $5 "brand"
  ${If} $InstallerTheme == "dark"
    StrCpy $5 "brand-dark"
  ${EndIf}
  ${If} $InstallerDpi <= 96
    ${NSD_SetStretchedImage} $4 "$PLUGINSDIR\$5.bmp" $RemoteImage
  ${Else}
    ${NSD_SetStretchedImage} $4 "$PLUGINSDIR\$5-2x.bmp" $RemoteImage
  ${EndIf}

  ${NSD_CreateLabel} 0 0 0 0 "$(INSTALLER_MODE_TITLE)"
  Pop $RemoteHeading
  !insertmacro InstallerPlace $RemoteHeading 64 386 472 24
  SendMessage $RemoteHeading ${WM_SETFONT} $InstallerFont 1
  !insertmacro InstallerControlColors $RemoteHeading

  ${NSD_CreateRadioButton} 0 0 0 0 "$(INSTALLER_MODE_LOCAL)"
  Pop $RemoteLocalRadio
  !insertmacro InstallerPlace $RemoteLocalRadio 64 418 472 22
  SendMessage $RemoteLocalRadio ${WM_SETFONT} $InstallerSmallFont 1
  ${NSD_OnNotify} $RemoteLocalRadio LuckyRemotePaintOption
  ${NSD_OnClick} $RemoteLocalRadio LuckyRemoteModeChanged
  !insertmacro InstallerControlColors $RemoteLocalRadio
  ${NSD_CreateRadioButton} 0 0 0 0 "$(INSTALLER_MODE_REMOTE)"
  Pop $RemoteRemoteRadio
  !insertmacro InstallerPlace $RemoteRemoteRadio 64 444 472 22
  SendMessage $RemoteRemoteRadio ${WM_SETFONT} $InstallerSmallFont 1
  ${NSD_OnNotify} $RemoteRemoteRadio LuckyRemotePaintOption
  ${NSD_OnClick} $RemoteRemoteRadio LuckyRemoteModeChanged
  !insertmacro InstallerControlColors $RemoteRemoteRadio

  ${NSD_CreateLabel} 0 0 0 0 "$(INSTALLER_MODE_URL)"
  Pop $RemoteUrlLabel
  !insertmacro InstallerPlace $RemoteUrlLabel 64 474 472 18
  SendMessage $RemoteUrlLabel ${WM_SETFONT} $InstallerSmallFont 1
  !insertmacro InstallerControlColors $RemoteUrlLabel
  ${NSD_CreateBitmap} 0 0 0 0 ""
  Pop $InstallerEditFrame
  !insertmacro InstallerPlace $InstallerEditFrame 64 496 384 34
  Call InstallerDrawEditFrame
  ${NSD_CreateText} 0 0 0 0 ""
  Pop $RemoteUrlInput
  System::Call 'user32::GetWindowLongW(p $RemoteUrlInput, i -16) i.r0'
  IntOp $0 $0 & 0xFF7FFFFF
  System::Call 'user32::SetWindowLongW(p $RemoteUrlInput, i -16, i r0)'
  System::Call 'user32::GetWindowLongW(p $RemoteUrlInput, i -20) i.r0'
  IntOp $0 $0 & 0xFFFFFDFF
  System::Call 'user32::SetWindowLongW(p $RemoteUrlInput, i -20, i r0)'
  SendMessage $RemoteUrlInput ${WM_SETFONT} $InstallerSmallFont 1
  System::Call 'user32::GetDC(p $RemoteUrlInput) p.r4'
  System::Call 'gdi32::SelectObject(p r4, p $InstallerSmallFont) p.r5'
  System::Alloc 60
  Pop $6
  System::Call 'gdi32::GetTextMetricsW(p r4, p r6)'
  System::Call '*$6(i .r7)'
  System::Free $6
  System::Call 'gdi32::SelectObject(p r4, p r5)'
  System::Call 'user32::ReleaseDC(p $RemoteUrlInput, p r4)'
  System::Call 'kernel32::MulDiv(i 76, i $InstallerDpi, i 96) i.r0'
  System::Call 'kernel32::MulDiv(i 496, i $InstallerDpi, i 96) i.r1'
  System::Call 'kernel32::MulDiv(i 360, i $InstallerDpi, i 96) i.r2'
  System::Call 'kernel32::MulDiv(i 34, i $InstallerDpi, i 96) i.r3'
  IntOp $3 $3 - $7
  IntOp $3 $3 / 2
  IntOp $1 $1 + $3
  System::Call 'user32::MoveWindow(p $RemoteUrlInput, i r0, i r1, i r2, i r7, i 1)'
  System::Call 'user32::SetWindowPos(p $RemoteUrlInput, p 0, i 0, i 0, i 0, i 0, i 0x33)'
  SendMessage $RemoteUrlInput ${EM_SETLIMITTEXT} 180 0
  !insertmacro InstallerControlColors $RemoteUrlInput

  ${NSD_CreateButton} 0 0 0 0 "$(INSTALLER_MODE_CONTINUE)"
  Pop $InstallerButton
  !insertmacro InstallerPlace $InstallerButton ${INSTALLER_BUTTON_X} 544 ${INSTALLER_BUTTON_WIDTH} ${INSTALLER_BUTTON_HEIGHT}
  SendMessage $InstallerButton ${WM_SETFONT} $InstallerFont 1
  ${NSD_OnClick} $InstallerButton LuckyRemoteNext
  ${NSD_OnNotify} $InstallerButton InstallerPaintButton

  ${If} ${FileExists} "$PROFILE\.lucky\remote.mode"
    ${NSD_SetState} $RemoteRemoteRadio ${BST_CHECKED}
  ${Else}
    ${NSD_SetState} $RemoteLocalRadio ${BST_CHECKED}
  ${EndIf}
  Call LuckyRemoteRender
  System::Call 'user32::SetPropW(p $HWNDPARENT, w "LuckyInstaller.Ready", p 1)'
  ShowWindow $InstallerDialog 5
  ShowWindow $HWNDPARENT 5
  nsDialogs::Show
  ${NSD_FreeImage} $RemoteImage
  ${NSD_FreeImage} $InstallerEditFrameBitmap
  System::Call 'gdiplus::GdiplusShutdown(p $InstallerGdiToken)'
  System::Call 'gdi32::DeleteObject(p $InstallerFont)'
  System::Call 'gdi32::DeleteObject(p $InstallerSmallFont)'
FunctionEnd

Function LuckyRemoteRender
  ${NSD_GetState} $RemoteRemoteRadio $0
  ${If} $0 == ${BST_CHECKED}
    EnableWindow $RemoteUrlLabel 1
    EnableWindow $RemoteUrlInput 1
  ${Else}
    EnableWindow $RemoteUrlLabel 0
    EnableWindow $RemoteUrlInput 0
  ${EndIf}
  System::Call 'user32::RedrawWindow(p $RemoteLocalRadio, p 0, p 0, i 0x85)'
  System::Call 'user32::RedrawWindow(p $RemoteRemoteRadio, p 0, p 0, i 0x85)'
FunctionEnd

Function LuckyRemoteModeChanged
  Pop $0
  Call LuckyRemoteRender
FunctionEnd

Function LuckyRemoteNext
  Pop $0
  SendMessage $HWNDPARENT ${WM_NOTIFY_OUTER_NEXT} 1 0
FunctionEnd

Function LuckyRemotePageLeave
  ${NSD_GetState} $RemoteRemoteRadio $0
  ${If} $0 == ${BST_CHECKED}
    ${NSD_GetText} $RemoteUrlInput $RemoteUrl
    StrLen $1 $RemoteUrl
    ${If} $1 < 8
      MessageBox MB_ICONEXCLAMATION|MB_OK "$(INSTALLER_MODE_URL_INVALID)"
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
        MessageBox MB_ICONEXCLAMATION|MB_OK "$(INSTALLER_MODE_URL_INVALID)"
        Abort
      ${EndIf}
    ${EndIf}
  ${Else}
    StrCpy $RemoteMode 0
  ${EndIf}
FunctionEnd

; NM_CUSTOMDRAW radio: ring plus inner dot in the palette's primary ink, with
; the caption in the current text colour.
Function LuckyRemotePaintOption
  Pop $R0
  Pop $R1
  Pop $R2
  ${If} $R1 != -12
    Return
  ${EndIf}
  System::Call '*$R2(p, p, i, i .R3, p .R4, i .R5, i .R6, i .R7, i .R8, p, i .R9)'
  ${If} $R3 != 1
    Return
  ${EndIf}
  System::Call 'gdi32::SaveDC(p R4)'
  System::Alloc 16
  Pop $R2
  System::Call 'user32::GetClientRect(p R0, p R2)'
  System::Call 'gdi32::CreateSolidBrush(i $InstallerBgColorref) p.R3'
  System::Call 'user32::FillRect(p R4, p R2, p R3)'
  System::Call 'gdi32::DeleteObject(p R3)'

  System::Call 'kernel32::MulDiv(i 18, i $InstallerDpi, i 96) i.R3'
  System::Call '*$R2(i .r5, i .r6, i .r7, i .r8)'
  ; The GDI+ output below reuses $R2; the client rect is read before that.
  System::Free $R2
  IntOp $0 $R8 - $R6
  IntOp $0 $0 - $R3
  IntOp $0 $0 / 2
  SendMessage $R0 ${BM_GETCHECK} 0 0 $1

  System::Call 'gdiplus::GdipCreatePath(i 0, *p .R1)'
  System::Call 'gdiplus::GdipAddPathEllipseI(p R1, i 1, i $0, i R3, i R3)'
  System::Call 'gdiplus::GdipCreateFromHDC(p R4, *p .r2)'
  System::Call 'gdiplus::GdipSetSmoothingMode(p r2, i 4)'
  System::Call 'gdiplus::GdipCreatePen1(i $InstallerBorder, i 0x3F000000, i 2, *p .r3)'
  System::Call 'gdiplus::GdipDrawPath(p r2, p r3, p R1)'
  System::Call 'gdiplus::GdipDeletePen(p r3)'
  ${If} $1 == ${BST_CHECKED}
    ; Dot geometry stays off $R4: the caption below still paints on that HDC.
    System::Call 'kernel32::MulDiv(i 8, i $InstallerDpi, i 96) i.r5'
    IntOp $6 $R3 - $5
    IntOp $6 $6 / 2
    IntOp $6 $6 + $0
    System::Call 'gdiplus::GdipCreateSolidFill(i $InstallerPrimary, *p .r3)'
    System::Call 'gdiplus::GdipFillEllipseI(p r2, p r3, i 1, i $6, i $5, i $5)'
    System::Call 'gdiplus::GdipDeleteBrush(p r3)'
  ${EndIf}
  System::Call 'gdiplus::GdipDeletePath(p R1)'
  System::Call 'gdiplus::GdipDeleteGraphics(p r2)'

  System::Call 'gdi32::SetBkMode(p R4, i 1)'
  System::Call 'gdi32::SetTextColor(p R4, i $InstallerTextColorref)'
  System::Call 'gdi32::SelectObject(p R4, p $InstallerSmallFont)'
  ${NSD_GetText} $R0 $1
  System::Call 'kernel32::MulDiv(i 30, i $InstallerDpi, i 96) i.r5'
  System::Alloc 16
  Pop $R2
  System::Call 'user32::SetRect(p R2, i r5, i 0, i r7, i r8)'
  System::Call 'user32::DrawTextW(p R4, w $1, i -1, p R2, i 0x25)'
  IntOp $R9 $R9 & 16
  ${If} $R9 != 0
    System::Call 'user32::InflateRect(p R2, i -4, i -4)'
    System::Call 'user32::DrawFocusRect(p R4, p R2)'
  ${EndIf}
  System::Call 'gdi32::RestoreDC(p R4, i -1)'
  System::Free $R2
  ${NSD_Return} 4
FunctionEnd

!endif
