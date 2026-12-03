@echo off
chcp 65001 >nul
rem 卸载 dev-workbench 开机自启（只删除注册表启动项，不会停止当前正在运行的进程）
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v dev-workbench /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v svc-hub /f >nul 2>&1
echo [完成] dev-workbench 开机自启已卸载
echo.
pause
