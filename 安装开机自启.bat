@echo off
chcp 65001 >nul
rem 注册 dev-workbench 开机自启（当前用户，无需管理员；vbs 包装避免弹黑窗）
set "VBS=%~dp0svc-hub-hidden.vbs"
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v dev-workbench /t REG_SZ /d "wscript.exe \"%VBS%\"" /f
if errorlevel 1 (
  echo [失败] 请手动检查
) else (
  echo [完成] dev-workbench 已注册开机自启，登录后无窗口后台运行，并显示迷你悬浮遥控器
  reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v svc-hub /f >nul 2>&1
)
echo.
echo 卸载：运行 卸载开机自启.bat
pause
