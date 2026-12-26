'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 4318;
const ROOT_DIR = __dirname;
const MAX_BODY_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;
const MIN_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 240000;

const DEFAULT_MODEL = 'deepseek-v4.1-flash';
const DEFAULT_EFFORT = 'low';
const ALLOWED_EFFORTS = new Set(['minimal', 'low', 'medium', 'high']);
const AVAILABLE_MODELS = [
  'deepseek-v4.1-flash',
  'deepseek-v4-pro',
  'hy4.1-flash',
  'qwen4-max',
  'glm-5.4',
  'kimi-k3.2-flash',
  'minimax-m4',
  'hy4std'
];

const STATIC_WHITELIST = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/examples.js', { file: 'examples.js', type: 'application/javascript; charset=utf-8' }],
  ['/prompts.js', { file: 'prompts.js', type: 'application/javascript; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/share.js', { file: 'share.js', type: 'application/javascript; charset=utf-8' }],
  ['/README.md', { file: 'README.md', type: 'text/markdown; charset=utf-8' }]
]);

function compareVersionNames(a, b) {
  const split = (s) => s.split(/[^0-9]+/).filter(Boolean).map((n) => Number(n));
  const pa = split(a);
  const pb = split(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return vb - va;
  }
  return b.localeCompare(a);
}

function fileExists(p) {
  try {
    return Boolean(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function resolveNodeForBin(binPath) {
  const candidate = path.resolve(path.dirname(binPath), '..', '..', '..', '..', 'node.exe');
  if (fileExists(candidate)) return candidate;
  const candidateUnix = path.resolve(path.dirname(binPath), '..', '..', '..', '..', 'node');
  if (fileExists(candidateUnix)) return candidateUnix;
  return process.execPath;
}

function discoverCodeBuddy() {
  const envBin = process.env.CODEBUDDY_BIN;
  if (envBin && fileExists(envBin)) {
    const isExe = /\.exe$/i.test(envBin);
    return {
      bin: envBin,
      nodeExe: isExe ? null : resolveNodeForBin(envBin),
      label: `env:${path.basename(envBin)}`
    };
  }

  const versionsRoot = path.join(os.homedir(), '.workbuddy', 'binaries', 'node', 'versions');
  const currentBin = path.join(
    versionsRoot,
    'current',
    'node_modules',
    '@tencent-ai',
    'codebuddy-code',
    'bin',
    'codebuddy'
  );
  if (fileExists(currentBin)) {
    return {
      bin: currentBin,
      nodeExe: resolveNodeForBin(currentBin),
      label: 'current/bin/codebuddy'
    };
  }

  try {
    const entries = fs.readdirSync(versionsRoot, { withFileTypes: true });
    const dirs = entries
      .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && d.name !== '.locks' && d.name !== 'current')
      .map((d) => d.name)
      .sort(compareVersionNames);

    for (const dirName of dirs) {
      const bin = path.join(
        versionsRoot,
        dirName,
        'node_modules',
        '@tencent-ai',
        'codebuddy-code',
        'bin',
        'codebuddy'
      );
      if (fileExists(bin)) {
        return {
          bin,
          nodeExe: resolveNodeForBin(bin),
          label: `${dirName}/bin/codebuddy`
        };
      }
    }
  } catch {
    // Directory may not exist; handled below.
  }

  return null;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        reject(Object.assign(new Error('请求体超过 512 KB 上限'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('请求体不是合法的 JSON'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

function extractTextFromAssistantItem(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.content === 'string') return item.content;
  if (Array.isArray(item.content)) {
    const texts = [];
    for (const part of item.content) {
      if (!part) continue;
      if (typeof part === 'string') texts.push(part);
      else if ((part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') {
        texts.push(part.text);
      }
    }
    return texts.join('\n').trim();
  }
  return '';
}

function parseCodeBuddyOutput(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'CodeBuddy 返回为空输出' };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: true, content: trimmed, model: null, durationMs: null, usage: null };
  }

  if (Array.isArray(parsed)) {
    let lastResult = null;
    let lastAssistant = null;
    let observedModel = null;
    let finishReason = null;
    let completionTokens = null;
    let reasoningTokens = null;

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      if (item.providerData && typeof item.providerData.model === 'string') {
        observedModel = item.providerData.model;
      }
      if (item.type === 'result') lastResult = item;
      if (item.role === 'assistant') {
        lastAssistant = item;
        const ru = item.providerData && item.providerData.rawUsage;
        if (ru && typeof ru === 'object') {
          if (typeof ru.completion_tokens === 'number') completionTokens = ru.completion_tokens;
          if (typeof ru.completion_thinking_tokens === 'number') reasoningTokens = ru.completion_thinking_tokens;
          if (Array.isArray(ru.model_calls) && ru.model_calls.length > 0) {
            const mc = ru.model_calls[ru.model_calls.length - 1];
            if (mc && typeof mc.finish_reason === 'string') finishReason = mc.finish_reason;
          }
        }
      }
    }

    if (lastResult) {
      if (lastResult.is_error) {
        return {
          ok: false,
          error: typeof lastResult.result === 'string' ? lastResult.result : 'CodeBuddy 返回错误状态'
        };
      }
      const resultText =
        typeof lastResult.result === 'string' && lastResult.result.trim()
          ? lastResult.result
          : extractTextFromAssistantItem(lastAssistant);
      if (!resultText) {
        return { ok: false, error: 'CodeBuddy result 节点不包含有效文本' };
      }
      return {
        ok: true,
        content: resultText,
        model: observedModel,
        durationMs: typeof lastResult.duration_ms === 'number' ? lastResult.duration_ms : null,
        usage: lastResult.usage || null,
        finishReason,
        completionTokens,
        reasoningTokens
      };
    }

    const assistantText = extractTextFromAssistantItem(lastAssistant);
    if (assistantText) {
      return {
        ok: true,
        content: assistantText,
        model: observedModel,
        durationMs: null,
        usage: null,
        finishReason,
        completionTokens,
        reasoningTokens
      };
    }
    return { ok: false, error: '未能从 CodeBuddy JSON 数组中提取助手回复' };
  }

  if (parsed && typeof parsed === 'object') {
    if (parsed.type === 'result') {
      if (parsed.is_error) {
        return {
          ok: false,
          error: typeof parsed.result === 'string' ? parsed.result : 'CodeBuddy 返回错误状态'
        };
      }
      if (typeof parsed.result === 'string') {
        return {
          ok: true,
          content: parsed.result,
          model: null,
          durationMs: typeof parsed.duration_ms === 'number' ? parsed.duration_ms : null,
          usage: parsed.usage || null
        };
      }
    }
    if (typeof parsed.content === 'string') {
      return { ok: true, content: parsed.content, model: null, durationMs: null, usage: null };
    }
  }

  return { ok: true, content: trimmed, model: null, durationMs: null, usage: null };
}

function runCodeBuddy({ systemPrompt, userPrompt, model, effort, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const discovered = discoverCodeBuddy();
    if (!discovered) {
      reject(Object.assign(new Error('未在本机发现 CodeBuddy CLI'), { statusCode: 503 }));
      return;
    }

    const args = [];
    const cmd = discovered.nodeExe || discovered.bin;
    if (discovered.nodeExe) args.push(discovered.bin);

    args.push(
      '-p',
      '--no-session-persistence',
      '--tools',
      '',
      '--output-format',
      'json',
      '--setting-sources',
      'user'
    );

    if (systemPrompt && String(systemPrompt).trim()) {
      args.push('--system-prompt', String(systemPrompt));
    }

    const chosenModel = model && typeof model === 'string' ? model.trim() : '';
    if (chosenModel && !chosenModel.startsWith('-') && /^[A-Za-z0-9._-]+$/.test(chosenModel)) {
      args.push('--model', chosenModel);
    }

    const rawEffort = effort && typeof effort === 'string' ? effort.trim().toLowerCase() : DEFAULT_EFFORT;
    const chosenEffort = ALLOWED_EFFORTS.has(rawEffort) ? rawEffort : DEFAULT_EFFORT;
    args.push('--effort', chosenEffort);

    const startedAt = Date.now();
    const child = spawn(cmd, args, {
      cwd: os.tmpdir(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
      reject(
        Object.assign(
          new Error(`CodeBuddy 调用超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`),
          { statusCode: 504 }
        )
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(Object.assign(new Error(`启动 CodeBuddy 失败：${err.message}`), { statusCode: 500 }));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (code !== 0 && !stdout.trim()) {
        const msg = stderr.trim().slice(0, 400) || `退出码 ${code}`;
        reject(Object.assign(new Error(`CodeBuddy 执行失败：${msg}`), { statusCode: 502 }));
        return;
      }

      const parsed = parseCodeBuddyOutput(stdout);
      if (!parsed.ok) {
        const tail = stderr.trim() ? `（stderr: ${stderr.trim().slice(0, 200)}）` : '';
        reject(Object.assign(new Error(`${parsed.error}${tail}`), { statusCode: 502 }));
        return;
      }

      if (parsed.finishReason === 'length') {
        const comp = parsed.completionTokens != null ? parsed.completionTokens : '未知';
        const reas = parsed.reasoningTokens != null ? parsed.reasoningTokens : '未知';
        reject(
          Object.assign(
            new Error(
              `模型输出达到长度上限被截断（本次消耗 ${comp} tokens，其中思考 ${reas} tokens）。请在「接口设置」将模型切换为 deepseek-v4.1-flash / hy4.1-flash，或把思考深度调为 minimal / low 后重试。`
            ),
            { statusCode: 502 }
          )
        );
        return;
      }

      resolve({
        ok: true,
        content: parsed.content,
        model: parsed.model || chosenModel || DEFAULT_MODEL,
        durationMs: parsed.durationMs || Date.now() - startedAt,
        finishReason: parsed.finishReason || null,
        completionTokens: parsed.completionTokens != null ? parsed.completionTokens : null,
        reasoningTokens: parsed.reasoningTokens != null ? parsed.reasoningTokens : null,
        usage: parsed.usage || null
      });
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE if process exits early
    });
    child.stdin.end(String(userPrompt || ''), 'utf8');
  });
}

function handleStatic(req, res, pathname) {
  const entry = STATIC_WHITELIST.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const filePath = path.join(ROOT_DIR, entry.file);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(ROOT_DIR))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('File Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': entry.type,
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const rawUrl = req.url || '/';
  let pathname = '/';
  try {
    pathname = new URL(rawUrl, `http://${HOST}:${PORT}`).pathname;
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    const discovered = discoverCodeBuddy();
    sendJson(res, 200, {
      ok: true,
      bridge: 'codebuddy-local',
      codebuddyAvailable: Boolean(discovered),
      codebuddyBin: discovered ? discovered.label : null,
      nodeRuntime: discovered && discovered.nodeExe ? path.basename(discovered.nodeExe) : path.basename(process.execPath),
      defaultModel: DEFAULT_MODEL,
      defaultEffort: DEFAULT_EFFORT,
      efforts: Array.from(ALLOWED_EFFORTS),
      models: AVAILABLE_MODELS
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/chat') {
    try {
      const body = await readJsonBody(req);
      const userPrompt = typeof body.userPrompt === 'string' ? body.userPrompt : '';
      const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : '';
      if (!userPrompt.trim()) {
        sendJson(res, 400, { ok: false, error: 'userPrompt 不能为空' });
        return;
      }

      const rawTimeout = Number(body.timeoutMs);
      const timeoutMs = Number.isFinite(rawTimeout)
        ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(rawTimeout)))
        : DEFAULT_TIMEOUT_MS;

      const result = await runCodeBuddy({
        systemPrompt,
        userPrompt,
        model: body.model,
        effort: body.effort,
        timeoutMs
      });
      sendJson(res, 200, result);
    } catch (err) {
      const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
      sendJson(res, status, { ok: false, error: err && err.message ? err.message : '内部错误' });
    }
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    handleStatic(req, res, pathname);
    return;
  }

  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[错误] 端口 ${PORT} 已被占用。可设置环境变量 PORT=4319 后重试。`);
  } else {
    console.error(`[错误] 服务启动失败：${err.message}`);
  }
  process.exit(1);
});

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true
      });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    }
  } catch {
    // Browser launch is best-effort
  }
}

server.listen(PORT, HOST, () => {
  const discovered = discoverCodeBuddy();
  const url = `http://${HOST}:${PORT}`;
  console.log('====================================================');
  console.log('  AI Agent 执行报告 · 语文阅读理解（本地桥接服务）');
  console.log(`  访问地址: ${url}`);
  console.log(`  CodeBuddy: ${discovered ? `已发现 (${discovered.label})` : '未发现，仅静态/BYOK 可用'}`);
  console.log('  按 Ctrl+C 停止服务');
  console.log('====================================================');
  if (process.argv.includes('--open') && !process.env.NO_OPEN) {
    openBrowser(url);
  }
});
