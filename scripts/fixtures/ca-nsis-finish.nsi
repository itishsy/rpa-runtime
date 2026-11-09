Unicode true
Name "RPA CA NSIS Test"
OutFile "..\..\artifacts\ca-nsis-test.exe"
RequestExecutionLevel user
!include "nsDialogs.nsh"
!include "WinMessages.nsh"
!include "LogicLib.nsh"
Var Later
Var Now
!ifdef HALFWIDTH
  !define INSTALL_BUTTON "安装(&I)"
  !define FINISH_BUTTON "完成(&F)"
!else
  !define INSTALL_BUTTON "安装（I）"
  !define FINISH_BUTTON "完成（F）"
!endif
Page custom ConfirmInstall LeaveConfirmInstall
Page custom FinalPage LeaveFinalPage
Function ConfirmInstall
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 40u "点击安装按钮继续。此测试只写入测试结果，不安装任何驱动。"
  Pop $0
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:${INSTALL_BUTTON}"
  nsDialogs::Show
FunctionEnd
Function LeaveConfirmInstall
  FileOpen $0 "$EXEDIR\ca-nsis-install-clicked.txt" w
  FileWrite $0 "install-clicked"
  FileClose $0
FunctionEnd
Function FinalPage
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 35u "你的系统需要重新启动，以便完成安装。现在要重新启动吗？"
  Pop $0
  ${NSD_CreateRadioButton} 0 40u 100% 16u "是，现在重新启动(&Y)"
  Pop $Now
  ${NSD_Check} $Now
  ${NSD_CreateRadioButton} 0 65u 100% 16u "否，我稍后再自行重新启动(&N)"
  Pop $Later
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:${FINISH_BUTTON}"
  nsDialogs::Show
FunctionEnd
Function LeaveFinalPage
  ${NSD_GetState} $Later $0
  ${If} $0 != ${BST_CHECKED}
    Abort
  ${EndIf}
  FileOpen $0 "$EXEDIR\ca-nsis-test-result.txt" w
  FileWrite $0 "deferred"
  FileClose $0
FunctionEnd
Section
  ; Test fixture only: no files installed, no registry writes, and no reboot instruction.
SectionEnd
