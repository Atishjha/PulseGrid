@echo off
type "%LOCALAPPDATA%\PulseGrid\monitor-status.json"
echo.
schtasks /Query /TN "PulseGrid Wave City" /FO LIST
pause
