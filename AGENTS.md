# dev-workbench 项目协作说明

## 项目定位

本机零依赖开发项目工作台，当前主要面向 Windows。后端是 `svc-hub.js`（Node 18+，无 npm 依赖，端口 8630），本机服务/项目注册表是 `services.json`。

应用形态包含 Python tkinter 迷你悬浮遥控器 `svc-hub-float.py`：它只调用 `http://127.0.0.1:8630/api/*`，不要让它直接管理进程；进程监管和项目脚本执行仍归 `svc-hub.js`。

## 启动体系

- 全机只注册一个开机项：注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `dev-workbench`；安装脚本会清理旧版 `svc-hub` 启动项。
- `svc-hub-hidden.vbs` 使用自身所在目录定位脚本，并同时隐藏启动 Node 后端和 Python 悬浮窗；不要写死用户目录。
- 单独恢复悬浮窗：双击 `启动悬浮窗.vbs`。
- `安装开机自启.bat` / `卸载开机自启.bat` 只管理注册表启动项；卸载脚本不会停止当前进程。
- 悬浮窗使用 Windows 命名互斥体防止重复实例。

## 项目与扩展

- `services.json` 是本机私人配置，已被 `.gitignore` 排除；公开仓库使用 `services.example.json` 作为模板。
- `projects/<项目id>/` 是集中式项目扩展目录，真实项目目录也被 `.gitignore` 排除；公开仓库只提交 `projects/README.md` 和 `projects/_example/`。
- `tools.json` 支持 `url` 工具和 `cmd` 脚本工具；变量规则见 `projects/README.md`。
- 修改 `tools.json` 不需要重启 hub；修改 `services.json` 需要重启。
- 执行类 API 使用每次启动生成的 `.runtime/token` 做本地防护，POST 请求需要 `x-dev-workbench-token` 头。

## 验证方式

不要为了让 hub 接管服务而擅自停止用户正在运行的项目服务。常用无破坏验证：

```bash
curl -s --max-time 2 http://localhost:8630/api/status
curl -s --max-time 2 http://localhost:8630/api/projects
node --check svc-hub.js
python - <<'PY'
compile(open('svc-hub-float.py', 'r', encoding='utf-8').read(), 'svc-hub-float.py', 'exec')
print('python syntax ok')
PY
```

检查悬浮窗进程数量（PowerShell）：

```powershell
Get-CimInstance Win32_Process -Filter "name='pythonw.exe'" |
  Where-Object { $_.CommandLine -like '*svc-hub-float.py*' } |
  Measure-Object | Select-Object -ExpandProperty Count
```

## 网络与 GitHub

本机可能启用了 `127.0.0.1:<port>` 形式的系统代理，但 `gh`/Git 不一定自动继承。若 `api.github.com` 超时而 `github.com` 可访问，先检查系统代理，再在命令环境中临时设置 `HTTP_PROXY`/`HTTPS_PROXY` 后重试。

## 注意事项

- 端口在线但不是 hub 拉起的服务会显示“外部”。悬浮窗中这类服务按钮禁用，这是后端设计约束，不是悬浮窗故障。
- Web 面板和悬浮遥控器共享同一套 API；项目工具执行必须通过后端，不要在悬浮窗里直接 spawn 项目命令。
- 公开提交前检查 `git status`，确认 `services.json`、`.runtime/`、`projects/` 下的真实项目扩展目录等本地私人内容没有被纳入。
