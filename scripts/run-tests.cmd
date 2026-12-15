@echo off
rem Poison-proof gate entry (Windows twin of run-tests.sh).
rem Invoke directly: scripts\run-tests.cmd [--list] [args...]
set NODE_OPTIONS=
set NODE_TEST_CONTEXT=
set NODE_PATH=
node "%~dp0run-tests.mjs" %*
exit /b %ERRORLEVEL%
