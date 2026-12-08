; Before installing over a running Prisma, close it and wait for every prisma.exe (its helpers too) to exit.
; "Failed to kill Prisma": Tauri's own check (Restart Manager on prisma.exe) aborts when one copy will not shut down. Prisma runs
; helpers under the same name (the taskbar guardian, the Win-key hook), and they exit right as Prisma quits, so the
; check raced their exit. Close Prisma gracefully first (it restores the taskbar on WM_CLOSE, invariant 2), then wait
; up to 10 s for every prisma.exe to be gone before that check runs.
!macro WAIT_FOR_PRISMA_EXIT
  StrCpy $R7 0
  ${Do}
    ; find exits 0 while a prisma.exe is listed.
    nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq ${MAINBINARYNAME}.exe" /NH | find /I "${MAINBINARYNAME}.exe"'
    Pop $R6
    ${If} $R6 != 0
      ${Break}
    ${EndIf}
    ${If} $R7 = 0
      nsExec::Exec 'taskkill /IM "${MAINBINARYNAME}.exe"'
      Pop $R6
    ${EndIf}
    Sleep 500
    IntOp $R7 $R7 + 1
  ${LoopUntil} $R7 >= 20
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro WAIT_FOR_PRISMA_EXIT
!macroend
