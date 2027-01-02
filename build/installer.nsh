# إضافات على مثبّت electron-builder. كلها للتحديث الصامت (--updated /S)؛ التثبيت العادي بيضل متل ما هو.

!include "getProcessInfo.nsh"
Var pid

# الفحص الأصلي (يستنى البرنامج يسكّر وبعدها يوقّفه)، ومعه تأكيد إنه ملف البرنامج صار حر فعلاً
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${if} $preparedVersion == "${VERSION}"
      !insertmacro swapUpdate
    ${endIf}
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    !insertmacro waitForFreeExe
  !endif
!macroend

# ما منترك نسخة مجهّزة أو سابقة ورا البرنامج بعد إلغاء تثبيته
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$INSTDIR.fc-update"
    RMDir /r "$INSTDIR.fc-previous"
  ${endIf}
!macroend

!ifndef BUILD_UNINSTALLER

Var prepareOnly
Var stageDir
Var previousDir
Var preparedVersion # فاضي = ما في نسخة مجهّزة، والتثبيت بيمشي بالطريقة العادية

# التحديث الصامت بيمشي بطريق سريع، وإذا ما زبط بيكمّل التثبيت العادي متل ما هو:
#   --prepare-update  والبرنامج لسا شغّال: بيفك النسخة الجديدة بمجلد جنب مجلد البرنامج وبيطلع. ما بيلمس شي من النسخة الحالية
#   بدونها            البرنامج عم يسكّر: بيبدّل المجلدين وبيفتح الجديدة. إذا ما في نسخة مجهّزة بيجهّزها هلأ
!macro customInit
  ${if} ${Silent}
  ${andIf} ${isUpdated}
    ${StdUtils.TestParameter} $prepareOnly "prepare-update"
    StrCpy $stageDir "$INSTDIR.fc-update"
    StrCpy $previousDir "$INSTDIR.fc-previous"
    ReadINIStr $preparedVersion "$stageDir\update-ready.ini" "update" "version"
    ${if} $prepareOnly != "true"
    ${andIf} $preparedVersion != "${VERSION}"
      !insertmacro showUpdatingCard
    ${endIf}
    ${if} $preparedVersion != "${VERSION}"
    ${andIf} $installMode == "CurrentUser"
    ${andIf} $hasPerMachineInstallation != "1"
    ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      !insertmacro prepareUpdate
    ${endIf}
    ${if} $prepareOnly == "true"
      ${if} $preparedVersion == "${VERSION}"
        SetErrorLevel 0
      ${else}
        SetErrorLevel 3
      ${endIf}
      Quit
    ${endIf}
  ${endIf}
!macroend

# النسخة الجديدة كاملة بمجلد $stageDir. علامة «جاهزة» ($preparedVersion والملف) بتنكتب آخر شي، وبس إذا الحجم طلع كامل
!macro prepareUpdate
  StrCpy $preparedVersion ""
  RMDir /r "$stageDir"
  ClearErrors
  CreateDirectory "$stageDir"
  ${ifNot} ${errors}
    InitPluginsDir
    SetCompress off
    File "/oname=$PLUGINSDIR\app-64.7z" "${APP_64}"
    SetCompress auto
    SetOutPath "$stageDir"
    Nsis7z::Extract "$PLUGINSDIR\app-64.7z"
    File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
    SetOutPath $TEMP
    Delete "$PLUGINSDIR\app-64.7z"
    ${GetSize} "$stageDir" "/S=0K" $0 $1 $2
    ${if} $0 >= ${APP_64_UNPACKED_SIZE}
    ${andIf} ${FileExists} "$stageDir\${APP_EXECUTABLE_FILENAME}"
      WriteINIStr "$stageDir\update-ready.ini" "update" "version" "${VERSION}"
      ReadINIStr $preparedVersion "$stageDir\update-ready.ini" "update" "version"
    ${endIf}
  ${endIf}
  ${if} $preparedVersion != "${VERSION}"
    RMDir /r "$stageDir"
  ${endIf}
!macroend

# تبديل الاسم بينجح كله أو ما بيصير منه شي، فما في لحظة فيها خليط من نسختين. النسخة السابقة بتضل بـ $previousDir، والجديدة بتمسحها بعد ما تشتغل
!macro swapUpdate
  SetOutPath $TEMP # مجلد العمل الحالي بيمنع تغيير اسم مجلد البرنامج
  RMDir /r "$previousDir"
  # ويندوز ما بيغيّر اسم المجلد لحد ما تسكّر كل عمليات البرنامج
  StrCpy $R1 0
  ${do}
    ClearErrors
    Rename "$INSTDIR" "$previousDir"
    ${ifNot} ${errors}
      ${exitDo}
    ${endIf}
    IntOp $R1 $R1 + 1
    ${if} $R1 > 500
      ${exitDo}
    ${endIf}
    Sleep 20
  ${loop}
  ${if} $R1 <= 500
    ClearErrors
    Rename "$stageDir" "$INSTDIR"
    ${if} ${errors}
      ClearErrors
      Rename "$previousDir" "$INSTDIR"
    ${else}
      Delete "$INSTDIR\update-ready.ini"
      ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "--updated"
      !insertmacro registryAddInstallInfo
      # المثبّت نفسه هو أساس التنزيل الجزئي للتحديث الجاي
      Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
      !insertmacro moveFile "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
      SetErrorLevel 0
      Quit
    ${endIf}
  ${endIf}
  RMDir /r "$stageDir"
  ClearErrors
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
