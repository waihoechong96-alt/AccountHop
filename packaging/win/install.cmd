@echo off
chcp 65001 >nul
setlocal
rem 把切换器复制到 %LOCALAPPDATA%\Programs\AccountHop 并打开；第一次打开时它会自己在开始菜单里加快捷方式
set "SRC=%~dp0AccountHop"
set "DEST=%LOCALAPPDATA%\Programs\AccountHop"
if not exist "%SRC%\AccountHop.exe" (
  echo 找不到程序文件：请先把压缩包完整解压，再双击运行这个文件。
  pause
  exit /b 1
)
tasklist /FI "IMAGENAME eq AccountHop.exe" 2>nul | find /I "AccountHop.exe" >nul
if not errorlevel 1 (
  echo 切换器正在运行：请先在任务栏右下角的切换器图标上点右键，选“退出切换器”，再运行安装。
  pause
  exit /b 1
)
if exist "%DEST%\AccountHop.exe" rmdir /S /Q "%DEST%"
echo 正在复制到 %DEST% ...
robocopy "%SRC%" "%DEST%" /E /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
  echo 复制失败。
  pause
  exit /b 1
)
rem 去掉“从网上下载”的标记，打开程序时就不会再被 SmartScreen 拦一次
powershell -NoProfile -NonInteractive -Command "Get-ChildItem -LiteralPath $env:DEST -Recurse | Unblock-File" >nul 2>nul
start "" "%DEST%\AccountHop.exe"
echo.
echo 完成。以后在开始菜单里搜“户口切换 AccountHop”打开。
echo 如果 Windows 提示“已保护你的电脑”，点“更多信息”再点“仍要运行”（这个程序没有购买代码签名证书）。
pause
