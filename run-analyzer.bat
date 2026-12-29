@echo off
set "DUMP_FILE=%~1"

if "%DUMP_FILE%"=="" (
    set /p "DUMP_FILE=Drag and drop a thread dump file here (or type path) and press Enter: "
)

:: Remove surrounding quotes if user dragged and dropped into the prompt
set "DUMP_FILE=%DUMP_FILE:"=%"

node "%~dp0analyze-dump.js" "%DUMP_FILE%"
echo.
pause