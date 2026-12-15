; Additions to Tauri's installer for BSA Git (bundle.windows.nsis.installerHooks).

; One of Explorer's Open in BSA Git entries, at `KEY`.
!macro BsaGitExplorerMenu KEY
  WriteRegStr SHCTX "${KEY}" "" "Open in BSA Git"
  WriteRegStr SHCTX "${KEY}" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${KEY}\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%V$\""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Uninstalling opens BSA Git's own uninstall window (bsa-git-uninstall.exe, the setup
  ; without the installers in it, installed with the app by the release build), which runs
  ; uninstall.exe silently. Tools that uninstall without a window keep uninstall.exe itself.
  ${If} ${FileExists} "$INSTDIR\bsa-git-uninstall.exe"
    WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\bsa-git-uninstall.exe$\""
    WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
  ${EndIf}

  ; The Start menu shortcut, which Windows search finds BSA Git by. The setup runs the
  ; installer with /NS, so that the desktop shortcut is its own choice, but /NS skips the
  ; Start menu shortcut too, and updates skip it always. So it's made here, as the installer
  ; makes it, whenever it's missing: updates add it for anyone installed without one. The
  ; uninstaller removes it.
  ${IfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ${EndIf}

  ; Open in BSA Git, in Explorer: on a folder's menu, and on the menu of the space inside an
  ; open folder (its background). Each starts BSA Git with the folder (%V), which opens it,
  ; or hands it to the BSA Git already running (src-tauri/src/open_folder.rs). For you, or
  ; for everyone on the PC, as BSA Git was installed (SHCTX). Updates write them again, so
  ; anyone who installed BSA Git before has them after the next update.
  !insertmacro BsaGitExplorerMenu "Software\Classes\Directory\shell\BSA Git"
  !insertmacro BsaGitExplorerMenu "Software\Classes\Directory\Background\shell\BSA Git"

  ; Tell Windows that programs' icons may have changed (SHCNE_ASSOCCHANGED, SHCNF_FLUSH), so
  ; that a new icon shows without waiting for Windows to notice.
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Explorer's Open in BSA Git entries go with BSA Git.
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\BSA Git"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\BSA Git"
!macroend
