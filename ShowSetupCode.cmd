@echo off
if exist "%LOCALAPPDATA%\PulseGrid\setup-code.txt" (
  echo Enter this one-time code only on your local PulseGrid setup page.
  type "%LOCALAPPDATA%\PulseGrid\setup-code.txt"
  echo.
) else (
  echo Setup code unavailable. Start PulseGrid first or sign in if already configured.
)
pause
cls
