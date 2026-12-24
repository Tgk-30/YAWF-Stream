; The web files get new names in each version, so an update would leave the old
; ones behind. The app has to be closed first, because someone who cancels there
; keeps the installed version and needs its files.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  RMDir /r "$INSTDIR\resources\server\web-dist"
!macroend

; The uninstaller deletes only the files its own version installed. The web
; files get new names in each version, so those from earlier versions would stay
; behind. The other folders are removed only when they are empty.
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\resources\server\web-dist"
  RMDir "$INSTDIR\resources\server"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR"
!macroend
