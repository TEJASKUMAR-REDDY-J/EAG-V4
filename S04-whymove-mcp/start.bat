@echo off
rem Starts the WhyMove case server. The first run creates a private Python environment (about 30 MB to download).
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe python -m venv .venv || goto :fail
.venv\Scripts\python -c "import fastmcp, prefab_ui" 2>nul || .venv\Scripts\python -m pip install -q -r requirements.txt || goto :fail
.venv\Scripts\python -m server.main
pause
exit /b
:fail
echo Setup failed. Install Python 3.12 or newer from python.org, then run this again.
pause
