# dev-workbench

本机零依赖开发项目工作台：统一管理多个项目的 dev server、原型预览、工作台服务，并为每个项目提供可自定义的快捷脚本工具。

当前主要面向 **Windows 11**。

## 组成

- `svc-hub.js`：Node.js 后端，负责服务注册、拉起、停止、端口状态探测、日志收集和项目工具 API。
- `svc-hub-float.py`：Python tkinter 迷你悬浮遥控器，只调用后端 API。
- `services.json`：本机私人服务/项目注册表，不会提交到仓库。
- `projects/<项目id>/`：每个项目的集中扩展目录，可放 `tools.json` 和自定义脚本。

## 特点

- 无 npm/pip 依赖，只需要 Node.js 18+ 和 Python 3。
- 一个开机自启入口同时启动后端和悬浮窗，不弹黑窗。
- Web 面板提供服务状态、启停、日志和项目工具按钮。
- 悬浮窗始终置顶，可拖动、折叠，并可直接运行项目工具。
- 外部启动的服务可以显示状态，但不会被误当作 hub 托管进程停止。
- 服务启停和项目工具执行接口需要每次启动生成的本地令牌，降低外部网页误触发的风险。

## 快速开始

1. 安装 Node.js 18+ 和 Python 3，并确认 `node`、`pythonw` 可以在 PATH 中找到。
2. 复制配置模板：

   ```bash
   cp services.example.json services.json
   ```

3. 编辑 `services.json`，填入你的项目和服务。
4. 手动启动：

   ```bash
   node svc-hub.js
   ```

   再双击 `启动悬浮窗.vbs` 打开悬浮遥控器。

5. 如需开机自启，双击 `安装开机自启.bat`。卸载开机项使用 `卸载开机自启.bat`。

面板地址：<http://localhost:8630/>

## 服务注册

`services.json` 示例：

```json
{
  "id": "example-web",
  "project": "example-project",
  "name": "示例 Web 服务",
  "cmd": "pnpm dev",
  "cwd": "C:\\path\\to\\example-project",
  "port": 3000,
  "url": "http://localhost:3000/",
  "autostart": false
}
```

修改 `services.json` 后需要重启 `svc-hub.js`。

## 项目扩展工具

每个项目可以在 `projects/<项目id>/` 下放：

```text
projects/<项目id>/
  tools.json
  scripts/
    your-script.py
```

`tools.json` 支持 URL 工具和脚本工具。最小示例：

```json
{
  "tools": [
    {
      "id": "hello",
      "name": "运行脚本",
      "cmd": "python scripts/hello.py",
      "cwd": ".",
      "timeout": 10000
    }
  ]
}
```

更多字段和变量见 [projects/README.md](projects/README.md)，可执行示例见 [projects/_example/](projects/_example/)。

## 隐私和本地文件

以下内容被 `.gitignore` 排除，不应提交：

- `services.json`：本机路径和私人项目配置
- `.runtime/`：本地 API 令牌
- `projects/` 下的真实项目扩展目录

公开仓库中只保留 `projects/README.md` 和 `projects/_example/`。

## 验证

```bash
curl http://localhost:8630/api/status
curl http://localhost:8630/api/projects
```

如果返回服务数组/项目数组，说明后端正常。
