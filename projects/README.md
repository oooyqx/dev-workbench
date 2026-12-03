# 项目扩展工具目录

`projects/<项目id>/` 是每个已注册项目的集中扩展区。项目 id 来自 `services.json` 的 `projects[].id`，服务里的 `project` 字段也应使用同一个 id。

目录结构：

```text
projects/
  my-project/
    tools.json
    scripts/
      hello.py
```

## tools.json

```json
{
  "tools": [
    {
      "id": "hello",
      "name": "示例脚本",
      "description": "显示在按钮提示中的说明",
      "cmd": "python scripts/hello.py",
      "cwd": ".",
      "timeout": 10000
    },
    {
      "id": "open-project",
      "name": "打开项目目录",
      "cmd": "explorer .",
      "cwd": "${project.path}",
      "background": true
    },
    {
      "id": "open-site",
      "name": "打开站点",
      "url": "https://example.com"
    }
  ]
}
```

## 字段

- `id`：必填，工具唯一 id；只能使用英文、数字、下划线、短横线。
- `name`：按钮显示名。
- `description`：说明，可选。
- `url`：URL 工具；填写后会用系统默认方式打开，忽略 `cmd`。
- `cmd`：脚本/命令工具；通过 shell 执行。
- `cwd`：工作目录。相对路径以 `projects/<项目id>/` 为基准，默认 `.`。
- `background`：`true` 时后台启动后立即返回，不等待输出。
- `timeout`：前台执行超时时间，毫秒；默认 15000，最大 120000。

## 可用变量

`cmd`、`cwd`、`url` 中可以使用：

- `${project.id}`：项目 id
- `${project.name}`：项目显示名
- `${project.path}`：`services.json` 中注册的项目路径；未配置时回退到扩展目录
- `${hub.root}`：dev-workbench 根目录
- `${ext.root}`：当前项目的扩展目录，即 `projects/<项目id>/`

如果变量嵌入 shell 命令且路径可能包含空格，请在 `tools.json` 中自行加引号。

## 热更新与安全

- `tools.json` 和脚本内容不需要重启 hub，下一次点击或刷新项目列表时会重新读取。
- 新增/修改 `services.json` 中的项目注册信息仍需要重启 hub。
- 工具按钮可以执行本机命令，只应配置你信任的脚本。
- 后端会为执行接口要求本地随机令牌；令牌位于 `.runtime/token`，由 Web 面板和悬浮窗自动使用，不应提交或公开。
