@echo off
chcp 65001 >nul
setlocal
rem 把切换器复制到 %LOCALAPPDATA%\Programs\AccountHop 并打开；第一次打开时它会自己在开始菜单里加快捷方式
set "SRC=%~dp0AccountHop"
set "DEST=%LOCALAPPDATA%\Programs\AccountHop"
if not exist "%SRC%\AccountHop.exe" (
  echo 找不到程序文件：请先把压缩包完整解压，再双击运行这个文件。
  echo Program files not found: unzip the whole package first, then double-click this file.
  pause
  exit /b 1
)
tasklist /FI "IMAGENAME eq AccountHop.exe" 2>nul | find /I "AccountHop.exe" >nul
if not errorlevel 1 (
  echo 切换器正在运行：请先在任务栏右下角的切换器图标上点右键，选“退出切换器”，再运行安装。
  echo AccountHop is running: right-click its icon in the notification area, choose "Quit AccountHop", then run the installer again.
  pause
  exit /b 1
)
if exist "%DEST%\AccountHop.exe" rmdir /S /Q "%DEST%"
echo 正在复制到 / Copying to %DEST% ...
robocopy "%SRC%" "%DEST%" /E /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
  echo 复制失败。 / Copy failed.
  pause
  exit /b 1
)
rem 去掉“从网上下载”的标记，打开程序时就不会再被 SmartScreen 拦一次
powershell -NoProfile -NonInteractive -Command "Get-ChildItem -LiteralPath $env:DEST -Recurse | Unblock-File" >nul 2>nul
start "" "%DEST%\AccountHop.exe"
echo.
echo 完成。以后在开始菜单里搜“户口切换 AccountHop”打开。
echo Done. Open it later by searching "AccountHop" in the Start menu.
echo 如果 Windows 提示“已保护你的电脑”，点“更多信息”再点“仍要运行”（这个程序没有购买代码签名证书）。
echo If Windows says "Windows protected your PC", click "More info", then "Run anyway" (this program has no paid code-signing certificate).
pause
