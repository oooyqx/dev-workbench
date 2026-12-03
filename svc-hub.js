// svc-hub — 本机服务管理中枢（零依赖，Node 18+）
// 开机自启仅此一个进程，各项目服务在 services.json 注册后由它拉起/监管。
const http = require('http')
const net = require('net')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')

const ROOT = __dirname
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'services.json'), 'utf8'))
const HUB_PORT = cfg.port || 8630
const PROJECTS_ROOT = path.join(ROOT, 'projects')
const RUNTIME_DIR = path.join(ROOT, '.runtime')
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

fs.mkdirSync(RUNTIME_DIR, { recursive: true })
const AUTH_TOKEN = crypto.randomBytes(24).toString('hex')
fs.writeFileSync(path.join(RUNTIME_DIR, 'token'), AUTH_TOKEN, 'utf8')

// id -> { proc, pid, startedAt, logs: [] }
const running = new Map()

function serviceList() {
  return Array.isArray(cfg.services) ? cfg.services : []
}

function pushLog(id, chunk) {
  const r = running.get(id)
  if (!r) return
  r.logs.push(chunk)
  if (r.logs.length > 200) r.logs.splice(0, r.logs.length - 200)
}

function startService(svc) {
  if (running.has(svc.id)) return { ok: false, msg: '已在运行' }
  const proc = spawn(svc.cmd, {
    cwd: svc.cwd,
    shell: true,
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: '0' },
  })
  const rec = { proc, pid: proc.pid, startedAt: Date.now(), logs: [] }
  running.set(svc.id, rec)
  proc.stdout.on('data', d => pushLog(svc.id, d.toString('utf8')))
  proc.stderr.on('data', d => pushLog(svc.id, d.toString('utf8')))
  proc.on('exit', code => {
    pushLog(svc.id, `\n[进程退出 code=${code}]`)
    running.delete(svc.id)
  })
  proc.on('error', err => {
    pushLog(svc.id, `\n[启动失败] ${err.message}`)
    running.delete(svc.id)
  })
  return { ok: true, pid: proc.pid }
}

function stopService(svc) {
  const r = running.get(svc.id)
  if (!r) return { ok: false, msg: '未在运行（或不是由 hub 启动）' }
  return new Promise(resolve => {
    const killer = spawn('taskkill', ['/pid', String(r.pid), '/T', '/F'], { windowsHide: true })
    killer.on('exit', () => resolve({ ok: true }))
    killer.on('error', err => resolve({ ok: false, msg: err.message }))
  })
}

function portOpen(port) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1')
    const done = up => { try { s.destroy() } catch (e) {} resolve(up) }
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
    s.setTimeout(800, () => done(false))
  })
}

async function statusAll() {
  const out = []
  for (const svc of serviceList()) {
    const r = running.get(svc.id)
    const up = svc.port ? await portOpen(svc.port) : !!r
    out.push({
      id: svc.id,
      project: svc.project,
      name: svc.name,
      port: svc.port,
      url: svc.url,
      autostart: !!svc.autostart,
      managed: !!r,
      running: up,
      pid: r ? r.pid : null,
      uptime: r ? Math.floor((Date.now() - r.startedAt) / 1000) : null,
    })
  }
  return out
}

function getProjects() {
  const map = new Map()
  for (const p of Array.isArray(cfg.projects) ? cfg.projects : []) {
    if (!p || !p.id) continue
    map.set(String(p.id), {
      id: String(p.id),
      name: String(p.name || p.id),
      path: typeof p.path === 'string' ? p.path : '',
    })
  }
  for (const svc of serviceList()) {
    if (!svc.project || map.has(svc.project)) continue
    map.set(String(svc.project), { id: String(svc.project), name: String(svc.project), path: '' })
  }
  return Array.from(map.values())
}

function normalizeTool(raw) {
  if (!raw || typeof raw !== 'object' || !ID_RE.test(String(raw.id || ''))) return null
  const tool = {
    id: String(raw.id),
    name: String(raw.name || raw.id),
    description: typeof raw.description === 'string' ? raw.description : '',
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    background: !!raw.background,
    timeout: Number(raw.timeout) || 15000,
  }
  if (typeof raw.url === 'string' && raw.url.trim()) tool.url = raw.url.trim()
  if (typeof raw.cmd === 'string' && raw.cmd.trim()) tool.cmd = raw.cmd.trim()
  if (!tool.url && !tool.cmd) return null
  return tool
}

function readProjectTools(project) {
  if (!ID_RE.test(project.id)) {
    return { tools: [], error: '项目 id 只能包含英文、数字、下划线和短横线' }
  }
  const file = path.join(PROJECTS_ROOT, project.id, 'tools.json')
  if (!fs.existsSync(file)) return { tools: [], error: null }
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const list = Array.isArray(data.tools) ? data.tools : []
    return { tools: list.map(normalizeTool).filter(Boolean), error: null }
  } catch (e) {
    return { tools: [], error: e.message }
  }
}

function publicTool(tool) {
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    kind: tool.url ? 'url' : 'script',
    background: !!tool.background,
  }
}

function projectsWithTools() {
  return getProjects().map(project => {
    const result = readProjectTools(project)
    return {
      id: project.id,
      name: project.name,
      path: project.path,
      tools: result.tools.map(publicTool),
      toolsError: result.error,
    }
  })
}

function findTool(projectId, toolId) {
  if (!ID_RE.test(projectId || '') || !ID_RE.test(toolId || '')) return { error: 'id 不合法', status: 400 }
  const project = getProjects().find(p => p.id === projectId)
  if (!project) return { error: '未知项目', status: 404 }
  const result = readProjectTools(project)
  if (result.error) return { error: 'tools.json 读取失败：' + result.error, status: 400 }
  const tool = result.tools.find(t => t.id === toolId)
  if (!tool) return { error: '未知工具', status: 404 }
  return { project, tool }
}

function expandVars(value, project, extDir) {
  const replacements = {
    '${project.id}': project.id,
    '${project.name}': project.name,
    '${project.path}': project.path || extDir,
    '${hub.root}': ROOT,
    '${ext.root}': extDir,
  }
  let out = String(value || '')
  for (const [key, replacement] of Object.entries(replacements)) {
    out = out.split(key).join(replacement)
  }
  return out
}

function toolCwd(tool, project, extDir) {
  const expanded = expandVars(tool.cwd || '.', project, extDir)
  return path.isAbsolute(expanded) ? expanded : path.resolve(extDir, expanded)
}

function spawnShellBackground(cmd, cwd) {
  return new Promise(resolve => {
    const child = spawn(cmd, {
      cwd,
      shell: true,
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
    })
    child.once('error', err => resolve({ ok: false, msg: err.message }))
    child.once('spawn', () => {
      child.unref()
      resolve({ ok: true, background: true, msg: '已在后台启动' })
    })
  })
}

function openTarget(target) {
  return new Promise(resolve => {
    const child = spawn('explorer.exe', [target], {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
    })
    child.once('error', err => resolve({ ok: false, msg: err.message }))
    child.once('spawn', () => {
      child.unref()
      resolve({ ok: true, background: true, msg: '已打开' })
    })
  })
}

function runShellCapture(cmd, cwd, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(cmd, {
      cwd,
      shell: true,
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: '0', PYTHONIOENCODING: 'utf-8' },
    })
    let output = ''
    let finished = false
    let timedOut = false
    const append = chunk => {
      output += chunk.toString('utf8')
      if (output.length > 12000) output = output.slice(-12000)
    }
    const finish = result => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      timedOut = true
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    }, timeoutMs)
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.once('error', err => finish({ ok: false, msg: err.message, output, timedOut }))
    child.once('exit', code => finish({
      ok: !timedOut && code === 0,
      code,
      output,
      timedOut,
      msg: timedOut ? '执行超时' : (code === 0 ? '执行完成' : `退出码 ${code}`),
    }))
  })
}

async function runTool(project, tool) {
  const extDir = path.join(PROJECTS_ROOT, project.id)
  const cwd = toolCwd(tool, project, extDir)
  if (tool.url) return openTarget(expandVars(tool.url, project, extDir))
  try {
    if (!fs.statSync(cwd).isDirectory()) return { ok: false, msg: '工作目录不存在：' + cwd }
  } catch (e) {
    return { ok: false, msg: '工作目录不存在：' + cwd }
  }
  const cmd = expandVars(tool.cmd, project, extDir)
  if (!cmd) return { ok: false, msg: '工具缺少 cmd' }
  if (tool.background) return spawnShellBackground(cmd, cwd)
  const timeout = Math.min(Math.max(Number(tool.timeout) || 15000, 1000), 120000)
  return runShellCapture(cmd, cwd, timeout)
}

function authorized(req) {
  return req.headers['x-dev-workbench-token'] === AUTH_TOKEN
}

function requireAuth(req, res) {
  if (authorized(req)) return true
  json(res, { ok: false, msg: '未授权：缺少或错误的本地令牌' }, 401)
  return false
}

const UI = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>dev-workbench 服务中枢</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box;margin:0}
body{font:14px/1.5 "Microsoft YaHei",sans-serif;background:#1e1e1e;color:#ddd;padding:14px}
h1{font-size:16px;color:#fff;margin-bottom:10px;display:flex;align-items:center;gap:8px}
h1 small{font-weight:normal;color:#888;font-size:12px}
.proj{font-size:12px;color:#888;margin:12px 0 6px;text-transform:uppercase}
.card{background:#2d2d2d;border:1px solid #3c3c3c;border-radius:8px;padding:10px 12px;margin-bottom:8px}
.row{display:flex;align-items:center;gap:10px}
.dot{width:10px;height:10px;border-radius:50%;flex:none}
.up{background:#4caf50;box-shadow:0 0 6px #4caf50}
.down{background:#666}
.name{font-weight:600;color:#fff}
.meta{color:#999;font-size:12px}
.meta a{color:#6ab0ff;text-decoration:none}
.grow{flex:1}
button{background:#3c3c3c;color:#ddd;border:1px solid #555;border-radius:5px;padding:3px 12px;cursor:pointer;font-size:12px}
button:hover{background:#4a4a4a}
button.primary{background:#0e639c;border-color:#0e639c;color:#fff}
button.danger{color:#ff8a80}
pre{background:#1a1a1a;border-radius:6px;padding:8px;margin-top:8px;font-size:11px;max-height:160px;overflow:auto;color:#9cdcfe;white-space:pre-wrap;word-break:break-all}
.tag{font-size:10px;border:1px solid #555;border-radius:3px;padding:0 4px;color:#aaa}
.tools{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 8px;padding:0 2px}
.tools .tool{border-color:#4b6a85;color:#c7e4ff}
.tools .empty{color:#666;font-size:11px;padding:3px 0}
.toolout{margin:0 0 8px}
</style></head><body>
<h1>dev-workbench <small>svc-hub · <span id="clock"></span></small></h1>
<div id="app">加载中…</div>
<script>
const HUB_TOKEN = '__HUB_TOKEN__'
let openLogs = {}
let toolOut = {}
async function api(p, m) {
  const opt = { method: m || 'GET' }
  if (opt.method !== 'GET') opt.headers = { 'x-dev-workbench-token': HUB_TOKEN }
  const r = await fetch('/api/' + p, opt)
  return r.json()
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}
function fmtUp(s) {
  if (s == null) return ''
  if (s < 60) return s + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  return Math.floor(s / 3600) + 'h' + Math.floor((s % 3600) / 60) + 'm'
}
async function render() {
  const result = await Promise.all([api('status'), api('projects')])
  const list = Array.isArray(result[0]) ? result[0] : []
  const projects = Array.isArray(result[1]) ? result[1] : []
  const pmap = {}
  projects.forEach(p => { pmap[p.id] = p })
  const groups = {}
  const order = []
  function ensureGroup(id) {
    if (!groups[id]) { groups[id] = []; order.push(id) }
  }
  list.forEach(s => { ensureGroup(s.project); groups[s.project].push(s) })
  projects.forEach(p => ensureGroup(p.id))
  let html = ''
  for (const proj of order) {
    const arr = groups[proj]
    const p = pmap[proj]
    html += '<div class="proj">' + esc(p ? p.name : proj) + '</div>'
    for (const s of arr) {
      html += '<div class="card"><div class="row">'
        + '<span class="dot ' + (s.running ? 'up' : 'down') + '"></span>'
        + '<span class="name">' + esc(s.name) + '</span>'
        + '<span class="meta">:' + esc(s.port || '-') + '</span>'
        + (s.autostart ? '<span class="tag">自启</span>' : '')
        + (s.running && !s.managed ? '<span class="tag">外部启动</span>' : '')
        + (s.uptime != null ? '<span class="meta">' + fmtUp(s.uptime) + '</span>' : '')
        + '<span class="grow"></span>'
        + (s.url && s.running ? '<a class="meta" href="' + esc(s.url) + '" target="_blank">打开</a>' : '')
        + '<button onclick="toggleLog(\\'' + esc(s.id) + '\\')">日志</button>'
        + (s.managed
          ? '<button class="danger" onclick="act(\\'' + esc(s.id) + '\\',\\'stop\\')">停止</button><button onclick="act(\\'' + esc(s.id) + '\\',\\'restart\\')">重启</button>'
          : '<button class="primary" onclick="act(\\'' + esc(s.id) + '\\',\\'start\\')">启动</button>')
        + '</div><pre id="log-' + esc(s.id) + '" style="display:' + (openLogs[s.id] ? 'block' : 'none') + '"></pre></div>'
    }
    if (p) {
      html += '<div class="tools">'
      if (p.toolsError) html += '<span class="meta">tools.json 错误：' + esc(p.toolsError) + '</span>'
      else if (!p.tools.length) html += '<span class="empty">暂无项目工具，可在 projects/' + esc(p.id) + '/tools.json 添加</span>'
      for (const t of p.tools || []) {
        html += '<button class="tool" title="' + esc(t.description || '') + '" onclick="runTool(\\'' + esc(p.id) + '\\',\\'' + esc(t.id) + '\\')">'
          + esc(t.name) + (t.kind === 'url' ? ' ↗' : '') + '</button>'
      }
      html += '</div><pre class="toolout" id="toolout-' + esc(p.id) + '" style="display:' + (toolOut[p.id] ? 'block' : 'none') + '"></pre>'
    }
  }
  document.getElementById('app').innerHTML = html
  for (const id of Object.keys(openLogs)) if (openLogs[id]) loadLog(id)
  for (const pid of Object.keys(toolOut)) {
    const el = document.getElementById('toolout-' + pid)
    if (el) el.textContent = toolOut[pid]
  }
  document.getElementById('clock').textContent = new Date().toLocaleTimeString()
}
async function act(id, a) {
  await api(a + '/' + id, 'POST')
  setTimeout(render, a === 'start' ? 1500 : 500)
}
async function runTool(pid, tid) {
  toolOut[pid] = '执行中…'
  render()
  const r = await api('tool/run/' + encodeURIComponent(pid) + '/' + encodeURIComponent(tid), 'POST')
  let text = (r.ok ? '[完成] ' : '[失败] ') + (r.msg || '')
  if (r.output) text += '\\n' + r.output
  toolOut[pid] = text
  render()
}
async function loadLog(id) {
  const r = await api('log/' + id)
  const el = document.getElementById('log-' + id)
  if (el) { el.textContent = r.log || '(暂无输出)'; el.scrollTop = el.scrollHeight }
}
function toggleLog(id) {
  openLogs[id] = !openLogs[id]
  render()
}
render()
setInterval(render, 3000)
</script></body></html>`

function json(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const rawParts = url.pathname.split('/').filter(Boolean)
  try {
    const parts = rawParts.map(decodeURIComponent)
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(UI.replaceAll('__HUB_TOKEN__', AUTH_TOKEN))
    }
    if (parts[0] === 'api' && parts[1] === 'status') return json(res, await statusAll())
    if (parts[0] === 'api' && parts[1] === 'projects') return json(res, projectsWithTools())
    if (parts[0] === 'api' && parts[1] === 'log') {
      const r = running.get(parts[2])
      return json(res, { log: r ? r.logs.slice(-80).join('') : '' })
    }
    if (parts[0] === 'api' && ['start', 'stop', 'restart'].includes(parts[1])) {
      if (req.method !== 'POST') return json(res, { ok: false, msg: '需要 POST' }, 405)
      if (!requireAuth(req, res)) return
      const svc = serviceList().find(s => s.id === parts[2])
      if (!svc) return json(res, { ok: false, msg: '未知服务' }, 404)
      if (parts[1] === 'start') return json(res, startService(svc))
      if (parts[1] === 'stop') return json(res, await stopService(svc))
      await stopService(svc)
      return json(res, startService(svc))
    }
    if (parts[0] === 'api' && parts[1] === 'tool' && parts[2] === 'run') {
      if (req.method !== 'POST') return json(res, { ok: false, msg: '需要 POST' }, 405)
      if (!requireAuth(req, res)) return
      const found = findTool(parts[3], parts[4])
      if (found.error) return json(res, { ok: false, msg: found.error }, found.status || 400)
      return json(res, await runTool(found.project, found.tool))
    }
    json(res, { error: 'not found' }, 404)
  } catch (e) {
    json(res, { error: String(e) }, 500)
  }
})

server.listen(HUB_PORT, '127.0.0.1', () => {
  console.log(`dev-workbench 就绪: http://localhost:${HUB_PORT}/`)
  // 开机拉起标记了 autostart 的服务（已在跑的不重复拉）
  ;(async () => {
    for (const svc of serviceList().filter(s => s.autostart)) {
      const up = svc.port ? await portOpen(svc.port) : false
      if (!up) {
        const r = startService(svc)
        console.log(`autostart ${svc.id}: ${r.ok ? 'pid=' + r.pid : r.msg}`)
      }
    }
  })()
})
