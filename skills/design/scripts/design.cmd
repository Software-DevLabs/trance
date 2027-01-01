@echo off
rem trance design shim for Windows: runs the TypeScript CLI with bun (preferred) or node >= 22.18.
rem Needs the design scripts' node_modules (pngjs, jpeg-js): run `npm install` in this scripts folder once.
setlocal
set "TRANCE_CLI=%~dp0src\cli.ts"

where bun >nul 2>nul
if errorlevel 1 goto try_node
bun "%TRANCE_CLI%" %*
exit /b %ERRORLEVEL%

:try_node
where node >nul 2>nul
if errorlevel 1 goto no_runtime
node "%TRANCE_CLI%" %*
exit /b %ERRORLEVEL%

:no_runtime
echo error[no-runtime]: trance design needs bun or node ^>= 22.18 on PATH 1>&2
exit /b 1
