@echo off
chcp 65001 >nul
setlocal
rem 删除程序、开始菜单快捷方式和开机启动项。各户口的登录和数据在 %APPDATA%\AccountHop，不会删除
set "DEST=%LOCALAPPDATA%\Programs\AccountHop"
tasklist /FI "IMAGENAME eq AccountHop.exe" 2>nul | find /I "AccountHop.exe" >nul
if not errorlevel 1 (
  echo 切换器正在运行：请先在任务栏右下角的切换器图标上点右键，选“退出切换器”，再运行卸载。
  echo AccountHop is running: right-click its icon in the notification area, choose "Quit AccountHop", then uninstall again.
  pause
  exit /b 1
)
if exist "%DEST%\AccountHop.exe" rmdir /S /Q "%DEST%"
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\户口切换 AccountHop.lnk" 2>nul
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "AccountHop" /f >nul 2>nul
echo 已卸载。 / Uninstalled.
echo 注意：其他户口的登录和窗口数据还保存在 %APPDATA%\AccountHop。
echo 如果以后不再用，先在切换器里切回你最常用的户口再卸载；确定不要了再手动删除那个文件夹。
echo The other accounts' logins and window data are still in %APPDATA%\AccountHop. Before uninstalling for good, switch back to your main account; delete that folder by hand once you are sure.
pause
