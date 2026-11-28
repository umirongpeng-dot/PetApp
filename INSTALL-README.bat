@echo off
chcp 936 >nul 2>nul
setlocal
if "%PETAPP_HOLD%"=="1" goto :run
set PETAPP_HOLD=1
cmd /k call "%~f0" %*
exit /b

:run
title 专家层 README 补装复核
echo 本窗口会保持不关，看完再手动关闭即可
echo.
echo 目标目录 : %~dp0
echo.
if not exist "%~dp0README.md" goto :no_readme
if not exist "%~dp0brain\expert\cli.js" goto :no_framework

where node >nul 2>nul
if not errorlevel 1 goto :got_node
if exist "%~dp0..\..\桌宠.exe" goto :got_electron
goto :no_runtime

:got_node
set "NODECMD=node"
echo 运行时   : PATH 上的 node
goto :have_runtime

:got_electron
set "NODECMD=%~dp0..\..\桌宠.exe"
set "ELECTRON_RUN_AS_NODE=1"
echo 运行时   : Electron 自带 Node  [桌宠.exe]
goto :have_runtime

:have_runtime
echo.
echo README.md 已在本目录，正在跑 43 条专项反证 ...
echo 期望：共 43 项，通过 43，跳过 0，失败 0；S-15 为 PASS。
echo.
"%NODECMD%" "%~dp0brain\expert\cli.js" --audit
if errorlevel 1 goto :bad
echo.
echo S-15 已执行，计数钉子不再空转。
echo 本包只放了一份文档，不需要重启桌宠。
echo 本窗口保持开启，看完可直接关闭。
pause
exit /b

:no_readme
echo 当前目录没有 README.md。请把补装包整个解压到 D:\PetApp\resources\app。
goto :endbad
:no_framework
echo 缺少 brain\expert 框架文件。请先装阶段1终版与阶段2增量包。
goto :endbad
:no_runtime
echo 没找到 node，也没找到 ..\..\桌宠.exe。
goto :endbad
:bad
echo 反证未通过，请看上面的输出。红的就是红的，不要跳过。
goto :endbad

:endbad
echo 本窗口保持开启，看完可直接关闭。
pause
exit /b 1
