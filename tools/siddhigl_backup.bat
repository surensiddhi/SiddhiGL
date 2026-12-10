@echo off
setlocal
REM ============================================================================
REM  SiddhiGL - LIVE database backup (structure + DATA)
REM
REM  Makes two dated files in OUTDIR:
REM    full_<date>.dump    everything (tables, functions, data). Restore with pg_restore.
REM    schema_<date>.sql   structure only, readable text (for checking / comparing)
REM
REM  The password is asked each time and is NOT saved in this file
REM  (this file is in the git project, so it must never hold a password).
REM
REM  Check once, then double-click to run:
REM    PGHOST  - from Supabase: Connect > Session pooler (port 5432). Copy the host part.
REM    OUTDIR  - where backups go (outside the project folder)
REM ============================================================================

set PGHOST=aws-1-ap-southeast-1.pooler.supabase.com
set PGPORT=5432
set PGUSER=postgres.gxejyhandboeqyeswcba
set PGDATABASE=postgres
set OUTDIR=D:\SiddhiGL\Backups

REM --- find pg_dump.exe (newest PostgreSQL install; must be 17 or newer) ---
set PGDUMP=
for /d %%V in ("C:\Program Files\PostgreSQL\*") do if exist "%%V\bin\pg_dump.exe" set PGDUMP=%%V\bin\pg_dump.exe
if not defined PGDUMP (
  echo  *** pg_dump.exe not found under C:\Program Files\PostgreSQL\
  echo      Install PostgreSQL 17 "Command Line Tools", then run again.
  goto :end
)

REM --- timestamp YYYY-MM-DD_HHMM (works on Windows 10 and 11) ---
for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HHmm"') do set STAMP=%%I

if not exist "%OUTDIR%" mkdir "%OUTDIR%"

echo.
echo ============================================================
echo  SiddhiGL LIVE backup  -  %STAMP%
echo  Server : %PGHOST%
echo  Output : %OUTDIR%
echo  Tool   : %PGDUMP%
echo ============================================================
echo.
set /p PGPASSWORD=Database password (from Supabase, typed here, not saved):
if "%PGPASSWORD%"=="" goto :failed

echo.
echo [1/2] Full backup (structure + data)...
"%PGDUMP%" --format=custom --no-owner --no-privileges --schema=public --schema=mob --file="%OUTDIR%\full_%STAMP%.dump"
if errorlevel 1 goto :failed

echo [2/2] Structure only (text)...
"%PGDUMP%" --schema-only --no-owner --no-privileges --schema=public --schema=mob --file="%OUTDIR%\schema_%STAMP%.sql"
if errorlevel 1 goto :failed

set PGPASSWORD=
echo.
echo  DONE. Files:
for %%F in ("%OUTDIR%\full_%STAMP%.dump" "%OUTDIR%\schema_%STAMP%.sql") do echo    %%~nxF   %%~zF bytes
echo.
echo  Check: the .dump file must NOT be 0 bytes.
goto :end

:failed
set PGPASSWORD=
echo.
echo  *** BACKUP FAILED. Check:
echo      - the password
echo      - PGHOST: copy it from Supabase  Connect ^> Session pooler
echo      - pg_dump version must be 17 or newer (server is 17)
echo.

:end
endlocal
pause
