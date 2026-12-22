@echo off
setlocal
set "runtime=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist "%runtime%" goto bundled
py -3 -E -s -c "import sys; sys.exit(sys.version_info < (3,10))" >nul 2>nul
if not errorlevel 1 goto launcher
python -E -s -c "import sys; sys.exit(sys.version_info < (3,10))" >nul 2>nul
if not errorlevel 1 goto python
echo Se necesita Python 3.10 o posterior.
exit /b 1

:bundled
"%runtime%" -E -s -B -X utf8 "%~dp0copilot_probe.py" %*
exit /b %errorlevel%
:launcher
py -3 -E -s -B -X utf8 "%~dp0copilot_probe.py" %*
exit /b %errorlevel%
:python
python -E -s -B -X utf8 "%~dp0copilot_probe.py" %*
exit /b %errorlevel%
