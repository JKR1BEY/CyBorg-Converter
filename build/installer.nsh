# إضافات على مثبّت electron-builder. كلها للتحديث الصامت (--updated /S)؛ التثبيت العادي بيضل متل ما هو.

!include "getProcessInfo.nsh"
Var pid

# الفحص الأصلي (يستنى البرنامج يسكّر وبعدها يوقّفه)، ومعه تأكيد إنه ملف البرنامج صار حر فعلاً
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    !insertmacro waitForFreeExe
  !endif
!macroend

!ifndef BUILD_UNINSTALLER

!macro customInit
  ${if} ${Silent}
  ${andIf} ${isUpdated}
    !insertmacro showUpdatingCard
  ${endIf}
!macroend

# البرنامج مسكّر خلال التثبيت، فهالبطاقة هي الشي الوحيد اللي بيبيّن إنه التحديث ماشي.
# الصورة من scripts/make-update-card.js، ومكانها نفس مكان إشعار التحديث
!macro showUpdatingCard
  System::Store S
  InitPluginsDir
  File "/oname=$PLUGINSDIR\updating.bmp" "${BUILD_RESOURCES_DIR}\updating.bmp"
  # المثبّت مشغول وما بيرد على ويندوز، فبدون هالسطر بتنكتب عليها «لا تستجيب»
  System::Call 'user32::DisableProcessWindowsGhosting()'
  System::Call '*(i 0, i 0, i 0, i 0) p.r0'
  System::Call 'user32::SystemParametersInfo(i 0x30, i 0, p r0, i 0)' # SPI_GETWORKAREA
  System::Call '*$0(i, i, i.r1, i.r2)'
  System::Free $0
  IntOp $1 $1 - 376
  IntOp $2 $2 - 93
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\updating.bmp", i 0, i 0, i 0, i 0x10) p.r3'
  # NOACTIVATE | TOOLWINDOW | TOPMOST: فوق الكل، بس ما بتاخد التركيز ولا بتبيّن بشريط المهام
  System::Call 'user32::CreateWindowEx(i 0x08000088, t "STATIC", t "", i 0x8000000E, i r1, i r2, i 360, i 77, p 0, p 0, p 0, p 0) p.r4'
  System::Call 'user32::SendMessage(p r4, i 0x172, p 0, p r3)' # STM_SETIMAGE
  System::Call 'dwmapi::DwmSetWindowAttribute(p r4, i 33, *i 2, i 4)' # حواف مدوّرة على ويندوز 11
  System::Call 'user32::SetWindowPos(p r4, p -1, i 0, i 0, i 0, i 0, i 0x53)'
  System::Call 'user32::UpdateWindow(p r4)'
  System::Store L
!macroend

# عملية عالقة ممكن تضل ماسكة ملف البرنامج بدون ما تبيّن بالفحص الأصلي (ما إلها مسار). إذا كمّلنا والتثبيت
# على قرص غير قرص TEMP، بيطلع خليط من نسختين بدون ولا خطأ. فما منلمس شي قبل ما يتحرر الملف
!macro waitForFreeExe
  StrCpy $R1 0
  ${do}
    ${ifNot} ${FileExists} "$appExe"
      ${exitDo}
    ${endIf}
    ClearErrors
    FileOpen $R2 "$appExe" a
    ${ifNot} ${errors}
      FileClose $R2
      ${exitDo}
    ${endIf}
    IntOp $R1 $R1 + 1
    ${if} $R1 = 8
      nsExec::Exec `"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"`
      Pop $R2
    ${elseIf} $R1 > 24
      ${if} ${Silent}
        !insertmacro reopenCurrentVersion
        SetErrorLevel 2
        Quit
      ${endIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" IDRETRY +2
      Quit
      StrCpy $R1 0
    ${endIf}
    Sleep 500
  ${loop}
  ClearErrors
!macroend

# ملفات النسخة الحالية بمحلها: منرجّع نفتحها، وهي بتخبّر المستخدم إنه التحديث ما زبط
!macro reopenCurrentVersion
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
    ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "--update-failed"
  ${endIf}
!macroend

# ما قدر يشيل النسخة القديمة ورجّعها متل ما كانت. القالب الأصلي بهالحالة بيطلّع رسالة وبيترك البرنامج مسكّر
!macro customUnInstallCheck
  ${if} ${errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    Return
  ${endIf}
  ${if} $R0 != 0
    ${if} ${Silent}
      !insertmacro reopenCurrentVersion
    ${else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    ${endIf}
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${endIf}
!macroend

# النسخ 0.3.11 – 0.3.15 بتشغّل المثبّت بدون --force-run وبتتكل على مساعد بيموت إذا تسكّرت نافذته.
# منفتح البرنامج من هون؛ وإذا المساعد لسا عايش وفتحه مرة تانية، النسخة الجديدة بتتجاهلها
!macro customInstall
  ${if} ${Silent}
  ${andIf} ${isUpdated}
  ${andIfNot} ${isForceRun}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
  ${endIf}
!macroend

!endif
