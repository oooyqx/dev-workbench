# svc-hub-float — dev-workbench 迷你悬浮遥控器（零依赖，Python 3 + tkinter）
# 只消费 http://127.0.0.1:8630/api/*，不直接管理项目进程。
import json
import os
import queue
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.request
import webbrowser
import tkinter as tk

API_ROOT = 'http://127.0.0.1:8630/api/'
PANEL_URL = 'http://localhost:8630/'
POLL_SECONDS = 2.0
WINDOW_WIDTH = 312
ROOT = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(ROOT, '.runtime', 'token')

BG = '#1e1e1e'
PANEL = '#252526'
CARD = '#2d2d2d'
BORDER = '#3c3c3c'
TEXT = '#e6e6e6'
MUTED = '#969696'
GREEN = '#4caf50'
ORANGE = '#ffb74d'
GRAY = '#707070'
RED = '#ff6f68'
BLUE = '#0e639c'
TOOL_BLUE = '#35617f'
BUTTON = '#3c3c3c'
BUTTON_HOVER = '#4a4a4a'


def ensure_single_instance():
    """Windows 下用命名互斥体避免重复开出多个悬浮窗。"""
    if os.name != 'nt':
        return None
    import ctypes
    kernel32 = ctypes.windll.kernel32
    mutex = kernel32.CreateMutexW(None, False, r'Local\dev-workbench-float-mutex')
    if mutex and kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        sys.exit(0)
    return mutex


def read_token():
    try:
        with open(TOKEN_FILE, 'r', encoding='utf-8') as f:
            return f.read().strip()
    except OSError:
        return ''


def api_json(path, method='GET', timeout=1.4):
    headers = {}
    if method != 'GET':
        token = read_token()
        if token:
            headers['x-dev-workbench-token'] = token
    req = urllib.request.Request(API_ROOT + path, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode('utf-8'))


def error_message(exc):
    if isinstance(exc, urllib.error.HTTPError):
        try:
            data = json.loads(exc.read().decode('utf-8'))
            return data.get('msg') or data.get('error') or str(exc)
        except Exception:
            return str(exc)
    return str(exc)


def fetch_state():
    services = api_json('status')
    try:
        projects = api_json('projects')
    except Exception:
        projects = []
    return {'services': services, 'projects': projects}


def text_width(text):
    return sum(2 if unicodedata.east_asian_width(ch) in 'WF' else 1 for ch in text)


def ellipsize(text, max_width):
    text = str(text or '')
    if text_width(text) <= max_width:
        return text
    out = ''
    used = 0
    for ch in text:
        width = 2 if unicodedata.east_asian_width(ch) in 'WF' else 1
        if used + width + 1 > max_width:
            break
        out += ch
        used += width
    return out + '…'


def clip_text(text, limit=420):
    text = str(text or '').strip()
    if len(text) <= limit:
        return text
    return text[:limit] + '\n…'


def service_signature(services):
    return [
        (
            s.get('id'), s.get('project'), s.get('name'), s.get('port'),
            bool(s.get('running')), bool(s.get('managed')), bool(s.get('autostart'))
        )
        for s in services or []
    ]


def project_signature(projects):
    return [
        (
            p.get('id'), p.get('name'), p.get('toolsError'),
            [
                (t.get('id'), t.get('name'), t.get('kind'), bool(t.get('background')))
                for t in p.get('tools') or []
            ]
        )
        for p in projects or []
    ]


class FloatRemote:
    def __init__(self):
        self.events = queue.Queue()
        self.stop_event = threading.Event()
        self.pending = set()
        self.pending_lock = threading.Lock()
        self.services = []
        self.projects = []
        self.tool_results = {}
        self.hub_online = False
        self.collapsed = False
        self.tools_visible = False
        self.last_error = '连接中…'
        self.last_signature = None
        self.drag_offset = (0, 0)

        self.root = tk.Tk()
        self.root.title('dev-workbench 悬浮遥控器')
        self.root.overrideredirect(True)
        self.root.attributes('-topmost', True)
        self.root.attributes('-alpha', 0.94)
        self.root.configure(bg=BG)
        self.root.resizable(False, False)

        x = self.root.winfo_screenwidth() - WINDOW_WIDTH - 24
        self.root.geometry(f'{WINDOW_WIDTH}x132+{x}+72')
        self.build_ui()
        self.render()

        self.root.bind('<Escape>', lambda _e: self.close())
        self.root.after(80, self.process_events)
        threading.Thread(target=self.poll_loop, daemon=True).start()

    def build_ui(self):
        self.container = tk.Frame(
            self.root, bg=BG, highlightbackground=BORDER,
            highlightcolor=BORDER, highlightthickness=1, bd=0
        )
        self.container.pack(fill='both', expand=True)

        self.header = tk.Frame(self.container, bg=PANEL, height=30)
        self.header.pack(fill='x')
        self.header.pack_propagate(False)

        self.hub_dot = tk.Canvas(
            self.header, width=12, height=12, bg=PANEL,
            highlightthickness=0, bd=0
        )
        self.hub_dot.pack(side='left', padx=(9, 5), pady=9)
        self.hub_dot_item = self.hub_dot.create_oval(2, 2, 10, 10, fill=ORANGE, outline='')

        self.title_label = tk.Label(
            self.header, text='dev-workbench', bg=PANEL, fg=TEXT,
            font=('Microsoft YaHei UI', 9, 'bold')
        )
        self.title_label.pack(side='left')

        self.hub_state = tk.Label(
            self.header, text='连接中', bg=PANEL, fg=MUTED,
            font=('Microsoft YaHei UI', 8)
        )
        self.hub_state.pack(side='left', padx=(6, 0))

        self.close_button = self.header_button('×', self.close, '#ff8a80')
        self.close_button.pack(side='right', padx=(2, 6))
        self.collapse_button = self.header_button('▾', self.toggle_collapsed)
        self.collapse_button.pack(side='right', padx=2)
        self.detail_button = self.header_button('详情', self.open_details)
        self.detail_button.pack(side='right', padx=2)
        self.tools_button = self.header_button('工具', self.toggle_tools, '#c7e4ff')
        self.tools_button.pack(side='right', padx=2)

        for widget in (self.header, self.title_label, self.hub_state):
            widget.bind('<Button-1>', self.start_drag)
            widget.bind('<B1-Motion>', self.drag)

        self.body = tk.Frame(self.container, bg=BG)
        self.body.pack(fill='both', expand=True)
        self.rows = tk.Frame(self.body, bg=BG)
        self.rows.pack(fill='x', padx=7, pady=(5, 7))

    def header_button(self, text, command, fg=TEXT):
        return tk.Button(
            self.header, text=text, command=command,
            bg=PANEL, fg=fg, activebackground=BUTTON_HOVER,
            activeforeground=TEXT, bd=0, relief='flat', padx=5,
            font=('Microsoft YaHei UI', 8), cursor='hand2'
        )

    def action_button(self, parent, text, command=None, enabled=True, tool=False):
        btn = tk.Button(
            parent, text=text, command=command,
            bg=BLUE if enabled and text == '启动' else (TOOL_BLUE if tool and enabled else BUTTON),
            fg='#ffffff' if enabled else '#888888',
            activebackground=BUTTON_HOVER, activeforeground=TEXT,
            disabledforeground='#777777', bd=0, relief='flat',
            width=5, padx=2, pady=1,
            font=('Microsoft YaHei UI', 8),
            cursor='hand2' if enabled else 'arrow',
            state='normal' if enabled else 'disabled'
        )
        return btn

    def start_drag(self, event):
        self.drag_offset = (
            event.x_root - self.root.winfo_x(),
            event.y_root - self.root.winfo_y()
        )

    def drag(self, event):
        x = event.x_root - self.drag_offset[0]
        y = event.y_root - self.drag_offset[1]
        self.root.geometry(f'+{x}+{y}')

    def toggle_collapsed(self):
        self.collapsed = not self.collapsed
        if self.collapsed:
            self.body.pack_forget()
            self.collapse_button.config(text='▸')
        else:
            self.body.pack(fill='both', expand=True)
            self.collapse_button.config(text='▾')
        self.fit_height()

    def toggle_tools(self):
        self.tools_visible = not self.tools_visible
        self.tools_button.config(fg='#6ab0ff' if self.tools_visible else '#c7e4ff')
        self.render()

    def fit_height(self):
        self.root.update_idletasks()
        height = self.container.winfo_reqheight()
        self.root.geometry(
            f'{WINDOW_WIDTH}x{height}+{self.root.winfo_x()}+{self.root.winfo_y()}'
        )

    def open_details(self):
        webbrowser.open(PANEL_URL)

    def act(self, svc_id, action):
        with self.pending_lock:
            if svc_id in self.pending:
                return
            self.pending.add(svc_id)
        self.render()
        threading.Thread(target=self.action_worker, args=(svc_id, action), daemon=True).start()

    def action_worker(self, svc_id, action):
        try:
            api_json(f'{action}/{svc_id}', method='POST', timeout=4.0)
            time.sleep(1.0 if action == 'start' else 0.25)
            try:
                self.events.put(('state', fetch_state(), None))
            except Exception as exc:
                self.events.put(('state', None, error_message(exc)))
        except Exception as exc:
            self.events.put(('action_error', svc_id, error_message(exc)))
        finally:
            self.events.put(('action_done', svc_id, None))

    def run_tool(self, project_id, tool_id):
        key = f'tool:{project_id}:{tool_id}'
        with self.pending_lock:
            if key in self.pending:
                return
            self.pending.add(key)
        self.render()
        threading.Thread(target=self.tool_worker, args=(project_id, tool_id, key), daemon=True).start()

    def tool_worker(self, project_id, tool_id, key):
        try:
            result = api_json(
                f'tool/run/{project_id}/{tool_id}',
                method='POST',
                timeout=130.0
            )
        except Exception as exc:
            result = {'ok': False, 'msg': error_message(exc)}
        self.events.put(('tool_result', key, result))
        self.events.put(('action_done', key, None))

    def poll_loop(self):
        while not self.stop_event.is_set():
            try:
                self.events.put(('state', fetch_state(), None))
            except Exception as exc:
                self.events.put(('state', None, error_message(exc)))
            self.stop_event.wait(POLL_SECONDS)

    def process_events(self):
        changed = False
        while True:
            try:
                kind, key, value = self.events.get_nowait()
            except queue.Empty:
                break

            if kind == 'state':
                online = value is None
                if online and isinstance(key, dict):
                    self.services = key.get('services') or []
                    self.projects = key.get('projects') or []
                    self.last_error = ''
                else:
                    self.last_error = value or '无法连接 dev-workbench'
                self.hub_online = online
                sig = (online, service_signature(self.services), project_signature(self.projects))
                if sig != self.last_signature:
                    self.last_signature = sig
                    changed = True
            elif kind == 'tool_result':
                parts = key.split(':')
                project_id = parts[1] if len(parts) > 1 else ''
                msg = str(value.get('msg') or '')
                output = str(value.get('output') or '')
                text = ('[完成] ' if value.get('ok') else '[失败] ') + msg
                if output:
                    text += '\n' + output
                self.tool_results[project_id] = clip_text(text)
                changed = True
            elif kind == 'action_done':
                with self.pending_lock:
                    self.pending.discard(key)
                changed = True
            elif kind == 'action_error':
                with self.pending_lock:
                    self.pending.discard(key)
                self.last_error = value
                changed = True

        if changed:
            self.render()
        if not self.stop_event.is_set():
            self.root.after(80, self.process_events)

    def render(self):
        self.hub_dot.itemconfig(self.hub_dot_item, fill=GREEN if self.hub_online else RED)
        self.hub_state.config(
            text='在线' if self.hub_online else '离线',
            fg=MUTED if self.hub_online else RED
        )

        for child in self.rows.winfo_children():
            child.destroy()

        if not self.hub_online:
            box = tk.Frame(self.rows, bg=CARD, highlightbackground=BORDER, highlightthickness=1)
            box.pack(fill='x', pady=2, ipady=6)
            tk.Label(
                box, text='无法连接 dev-workbench (8630)', bg=CARD, fg=RED,
                font=('Microsoft YaHei UI', 9, 'bold')
            ).pack(anchor='w', padx=9, pady=(5, 0))
            tk.Label(
                box, text=ellipsize(self.last_error, 42), bg=CARD, fg=MUTED,
                font=('Microsoft YaHei UI', 8), wraplength=270, justify='left'
            ).pack(anchor='w', padx=9, pady=(2, 5))
        else:
            if not self.services:
                tk.Label(
                    self.rows, text='services.json 中暂无服务', bg=BG, fg=MUTED,
                    font=('Microsoft YaHei UI', 9), pady=8
                ).pack(fill='x')
            else:
                for svc in self.services:
                    self.render_service(svc)
            if self.tools_visible:
                self.render_tools_section()

        if not self.collapsed:
            self.fit_height()
        else:
            self.root.update_idletasks()
            self.root.geometry(
                f'{WINDOW_WIDTH}x32+{self.root.winfo_x()}+{self.root.winfo_y()}'
            )

    def render_service(self, svc):
        svc_id = svc.get('id') or ''
        name = svc.get('name') or svc_id
        port = svc.get('port') or '-'
        managed = bool(svc.get('managed'))
        running = bool(svc.get('running'))

        if managed:
            dot = GREEN if running else ORANGE
            action, enabled, command = '停止', True, lambda i=svc_id: self.act(i, 'stop')
        elif running:
            dot = GREEN
            action, enabled, command = '外部', False, None
        else:
            dot = GRAY
            action, enabled, command = '启动', True, lambda i=svc_id: self.act(i, 'start')

        with self.pending_lock:
            is_pending = svc_id in self.pending
        if is_pending:
            action, enabled, command = '…', False, None

        row = tk.Frame(self.rows, bg=CARD, highlightbackground=BORDER, highlightthickness=1)
        row.pack(fill='x', pady=2)
        row.grid_columnconfigure(1, weight=1)

        canvas = tk.Canvas(row, width=14, height=28, bg=CARD, highlightthickness=0, bd=0)
        canvas.grid(row=0, column=0, padx=(6, 2), sticky='ns')
        canvas.create_oval(3, 10, 11, 18, fill=dot, outline='')

        info = tk.Frame(row, bg=CARD)
        info.grid(row=0, column=1, sticky='ew', pady=4)
        tk.Label(
            info, text=ellipsize(name, 22), bg=CARD, fg=TEXT,
            font=('Microsoft YaHei UI', 9, 'bold'), anchor='w'
        ).pack(side='left')
        meta = f':{port}'
        if svc.get('autostart'):
            meta += ' 自启'
        if running and not managed:
            meta += ' 外部'
        elif managed and not running:
            meta += ' 启动中'
        tk.Label(
            info, text=meta, bg=CARD, fg=MUTED,
            font=('Microsoft YaHei UI', 8), anchor='w'
        ).pack(side='left', padx=(5, 0))

        btn = self.action_button(row, action, command, enabled)
        btn.grid(row=0, column=2, padx=(4, 7), pady=3, sticky='e')

    def render_tools_section(self):
        line = tk.Frame(self.rows, bg=BORDER, height=1)
        line.pack(fill='x', pady=(5, 4))
        shown = False
        for project in self.projects:
            tools = project.get('tools') or []
            if not tools and not project.get('toolsError'):
                continue
            shown = True
            tk.Label(
                self.rows, text=ellipsize((project.get('name') or project.get('id')) + ' 工具', 28),
                bg=BG, fg=MUTED, font=('Microsoft YaHei UI', 8), anchor='w'
            ).pack(fill='x', pady=(1, 1))
            if project.get('toolsError'):
                tk.Label(
                    self.rows, text='tools.json 错误：' + ellipsize(project.get('toolsError'), 34),
                    bg=BG, fg=RED, font=('Microsoft YaHei UI', 8), anchor='w', wraplength=270, justify='left'
                ).pack(fill='x', pady=(0, 2))
                continue
            for tool in tools:
                self.render_tool(project, tool)
            result = self.tool_results.get(project.get('id'))
            if result:
                box = tk.Frame(self.rows, bg='#1a1a1a', highlightbackground=BORDER, highlightthickness=1)
                box.pack(fill='x', pady=(1, 3))
                tk.Label(
                    box, text=result, bg='#1a1a1a', fg='#9cdcfe',
                    font=('Microsoft YaHei UI', 8), anchor='w', wraplength=270, justify='left'
                ).pack(fill='x', padx=6, pady=4)
        if not shown:
            tk.Label(
                self.rows, text='暂无项目工具', bg=BG, fg=MUTED,
                font=('Microsoft YaHei UI', 8), anchor='w'
            ).pack(fill='x', pady=3)

    def render_tool(self, project, tool):
        project_id = project.get('id') or ''
        tool_id = tool.get('id') or ''
        key = f'tool:{project_id}:{tool_id}'
        kind = tool.get('kind') or 'script'
        action = '打开' if kind == 'url' else '运行'
        enabled = True
        command = lambda p=project_id, t=tool_id: self.run_tool(p, t)

        with self.pending_lock:
            if key in self.pending:
                action, enabled, command = '…', False, None

        row = tk.Frame(self.rows, bg=CARD, highlightbackground=BORDER, highlightthickness=1)
        row.pack(fill='x', pady=2)
        row.grid_columnconfigure(0, weight=1)
        label = ellipsize(tool.get('name') or tool_id, 24)
        tk.Label(
            row, text=label, bg=CARD, fg=TEXT,
            font=('Microsoft YaHei UI', 8, 'bold'), anchor='w'
        ).grid(row=0, column=0, sticky='ew', padx=(8, 2), pady=4)
        tk.Label(
            row, text='链接' if kind == 'url' else '脚本', bg=CARD, fg=MUTED,
            font=('Microsoft YaHei UI', 8)
        ).grid(row=0, column=1, padx=(0, 4))
        btn = self.action_button(row, action, command, enabled, tool=True)
        btn.grid(row=0, column=2, padx=(3, 7), pady=3, sticky='e')

    def close(self):
        self.stop_event.set()
        self.root.destroy()

    def run(self):
        self.root.mainloop()


if __name__ == '__main__':
    _mutex = ensure_single_instance()
    FloatRemote().run()
