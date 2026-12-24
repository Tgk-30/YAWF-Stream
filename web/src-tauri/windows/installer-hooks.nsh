; The uninstaller deletes only the files its own version installed. The web
; files get new names in each version, so those from earlier versions would stay
; behind. The other folders are removed only when they are empty.
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\resources\server\web-dist"
  RMDir "$INSTDIR\resources\server"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR"
!macroend
