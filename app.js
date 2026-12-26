(function () {
  'use strict';

  const STORAGE_KEYS = {
    settings: 'ai_exam_settings_v1',
    customExams: 'ai_exam_custom_exams_v1',
    progress: 'ai_exam_progress_v1'
  };

  const DEFAULT_SETTINGS = {
    mode: 'auto', // 'auto' | 'codebuddy' | 'openai' | 'offline'
    codebuddyModel: 'deepseek-v4.1-flash',
    codebuddyEffort: 'low',
    openaiBaseUrl: 'https://api.deepseek.com/v1',
    openaiApiKey: '',
    openaiModel: 'deepseek-chat'
  };

  const CB_MODEL_LABELS = {
    'deepseek-v4.1-flash': 'deepseek-v4.1-flash（推荐，快且不易截断）',
    'deepseek-v4-pro': 'deepseek-v4-pro（深度思考，较慢）',
    'hy4.1-flash': 'hy4.1-flash（极速）'
  };

  const state = {
    view: 'library',
    settings: loadJson(STORAGE_KEYS.settings, DEFAULT_SETTINGS),
    customExams: loadJson(STORAGE_KEYS.customExams, []),
    progress: loadJson(STORAGE_KEYS.progress, {}),
    currentExamId: null,
    bridge: {
      checked: false,
      available: false,
      defaultModel: 'deepseek-v4.1-flash',
      defaultEffort: 'low',
      models: []
    },
    timerHandle: null,
    timerRunning: false,
    genAbortController: null,
    genElapsedTimer: null
  };

  const BUILTIN_EXAMS = (window.AIExamData && window.AIExamData.BUILTIN_EXAMS) || [];
  const Prompts = window.AIExamPrompts;

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredCloneFallback(fallback);
      const parsed = JSON.parse(raw);
      if (fallback && !Array.isArray(fallback) && typeof fallback === 'object') {
        return Object.assign({}, fallback, parsed);
      }
      return parsed;
    } catch {
      return structuredCloneFallback(fallback);
    }
  }

  function structuredCloneFallback(val) {
    return JSON.parse(JSON.stringify(val));
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      showToast(`本地存储失败：${e.message}`);
    }
  }

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderInlineMd(escapedText) {
    let s = String(escapedText || '');
    const codeTokens = [];

    // 1. 先保护行内代码，避免内部字符被粗体/斜体/链接误解析
    s = s.replace(/`([^`\n]+)`/g, (_, codeBody) => {
      const tok = `@@ICODE_${codeTokens.length}@@`;
      codeTokens.push(`<code>${codeBody}</code>`);
      return tok;
    });

    // 2. 渲染 Markdown 链接 [label](url)（防 XSS：仅放行 http/https/file 展示）
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawUrl) => {
      const decodedUrl = rawUrl.replace(/&amp;/g, '&').trim();
      const lowerUrl = decodedUrl.toLowerCase();
      if (lowerUrl.startsWith('file://')) {
        const isMd = /\.(md|markdown)(?:$|[?#])/i.test(decodedUrl);
        const iconHtml = isMd
          ? '<span class="md-file-icon md-icon-md" aria-hidden="true">M↓</span>'
          : '<span class="md-file-icon" aria-hidden="true">📄</span>';
        return `<span class="md-file-chip" title="${escapeHtml(decodedUrl)}">${iconHtml}<span class="md-file-name">${label}</span></span>`;
      }
      if (lowerUrl.startsWith('https://') || lowerUrl.startsWith('http://')) {
        return `<a class="md-link" href="${escapeHtml(decodedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      }
      return label;
    });

    // 3. 行内粗体 / 删除线 / 斜体
    s = s
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
      .replace(/(^|[^*\w])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>');

    // 4. 还原行内代码
    codeTokens.forEach((html, i) => {
      s = s.split(`@@ICODE_${i}@@`).join(html);
    });
    return s;
  }

  function renderMdText(rawText) {
    return renderInlineMd(escapeHtml(rawText));
  }

  function stripMdMarkers(s) {
    return String(s || '')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1')
      .replace(/`/g, '')
      .replace(/\*\*/g, '')
      .replace(/~~/g, '')
      .trim();
  }

  function normalizeCompareText(s) {
    return stripMdMarkers(s)
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function showToast(msg, ms = 2600) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  function getAllExams() {
    return [...BUILTIN_EXAMS, ...state.customExams];
  }

  function getExamById(id) {
    return getAllExams().find((x) => x.id === id) || null;
  }

  function getExamProgress(examId) {
    if (!state.progress[examId]) {
      state.progress[examId] = {
        single: {},
        multi: {},
        risks: [],
        objectiveSubmitted: false,
        shortAnswerText: '',
        promptText: '',
        shortGrade: null,
        promptGrade: null,
        selfShortScore: null,
        selfPromptScore: null,
        timerSeconds: 0
      };
    }
    return state.progress[examId];
  }

  function persistProgress() {
    saveJson(STORAGE_KEYS.progress, state.progress);
  }

  function getEffectiveMode() {
    const m = state.settings.mode || 'auto';
    if (m === 'offline') return 'offline';
    if (m === 'codebuddy') return 'codebuddy';
    if (m === 'openai') return 'openai';
    // auto
    if (state.bridge.available) return 'codebuddy';
    if (state.settings.openaiApiKey && state.settings.openaiBaseUrl) return 'openai';
    return 'offline';
  }

  async function copyTextWithFallback(text) {
    const content = String(text || '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(content);
        return true;
      } catch {
        // Fallback below for file:// or denied clipboard permission
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = content;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function updateStatusUI() {
    const eff = getEffectiveMode();
    const dot = el('aiStatusDot');
    const txt = el('aiStatusText');
    dot.classList.remove('online', 'warn', 'relay');

    if (eff === 'codebuddy') {
      if (state.bridge.available) {
        dot.classList.add('online');
        txt.textContent = `CodeBuddy · ${state.settings.codebuddyModel || state.bridge.defaultModel}`;
      } else {
        dot.classList.add('warn');
        txt.textContent = 'CodeBuddy 未启动';
      }
    } else if (eff === 'openai') {
      if (state.settings.openaiApiKey) {
        dot.classList.add('online');
        txt.textContent = `API · ${state.settings.openaiModel || '未填模型'}`;
      } else {
        dot.classList.add('warn');
        txt.textContent = 'API 未填 Key';
      }
    } else {
      dot.classList.add('relay');
      txt.textContent = '免 Key 复制模式';
    }

    const genNotice = el('genModeNotice');
    if (genNotice) {
      genNotice.classList.remove('info');
      if (eff === 'codebuddy' && !state.bridge.available) {
        genNotice.classList.remove('hidden');
        genNotice.innerHTML =
          '未检测到本地 CodeBuddy 桥接服务（<code>/api/health</code> 不可达）。你仍可直接使用下方<strong>「免 Key 玩法：复制提示词」</strong>，或运行 <code>启动服务.bat</code> / 切换 BYOK。';
      } else if (eff === 'openai' && !state.settings.openaiApiKey) {
        genNotice.classList.remove('hidden');
        genNotice.innerHTML =
          '尚未填写 API Key。你可以直接使用下方<strong>「免 Key 玩法：复制提示词」</strong>，或在「接口设置」填入 Key 后直连。';
      } else {
        genNotice.classList.add('hidden');
      }
    }

    const directBox = el('directAiBox');
    if (directBox && ((eff === 'codebuddy' && state.bridge.available) || (eff === 'openai' && state.settings.openaiApiKey))) {
      directBox.open = true;
    }

    const libHint = el('libraryBridgeHint');
    if (libHint) {
      libHint.textContent =
        eff === 'codebuddy' && state.bridge.available
          ? '已接入本机 CodeBuddy CLI，支持直连出题与批改（也可使用免 Key 复制）'
          : eff === 'openai' && state.settings.openaiApiKey
          ? '已配置自定义 OpenAI 兼容 API，支持直连出题与批改'
          : '免 Key 开箱即用：4 套内置卷离线直做，动态出题与批改支持复制提示词给任意 AI';
    }
  }

  async function probeCodeBuddyBridge() {
    const isLocalHost =
      (location.protocol === 'http:' || location.protocol === 'https:') &&
      (location.hostname === '127.0.0.1' || location.hostname === 'localhost');

    if (!isLocalHost) {
      state.bridge.checked = true;
      state.bridge.available = false;
      updateStatusUI();
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.bridge.checked = true;
      state.bridge.available = Boolean(data && data.codebuddyAvailable);
      if (data.defaultModel) state.bridge.defaultModel = data.defaultModel;
      if (data.defaultEffort) state.bridge.defaultEffort = data.defaultEffort;
      if (Array.isArray(data.models) && data.models.length > 0) {
        state.bridge.models = data.models;
        const sel = el('cbModelSelect');
        if (sel) {
          const prev = state.settings.codebuddyModel || data.defaultModel;
          sel.innerHTML = data.models
            .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(CB_MODEL_LABELS[m] || m)}</option>`)
            .join('');
          sel.value = data.models.includes(prev) ? prev : data.models[0];
        }
      }
      const info = el('cbDetectInfo');
      if (info) {
        info.innerHTML = state.bridge.available
          ? `已在本机检测到 CodeBuddy CLI（<code>${escapeHtml(data.codebuddyBin || 'ok')}</code>），免填 API Key。`
          : '桥接服务已运行，但未在本机发现 CodeBuddy CLI。';
      }
    } catch {
      state.bridge.checked = true;
      state.bridge.available = false;
    } finally {
      clearTimeout(timer);
      updateStatusUI();
    }
  }

  function normalizeOpenAiEndpoint(baseUrl) {
    const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!clean) throw new Error('请先在「接口设置」填写 Base URL');
    if (clean.endsWith('/chat/completions')) return clean;
    return `${clean}/chat/completions`;
  }

  async function callAiModel({ systemPrompt, userPrompt, timeoutMs = 120000, signal }) {
    const eff = getEffectiveMode();
    if (eff === 'offline') {
      throw new Error('当前为离线模式。请运行 启动服务.bat 接入本机 CodeBuddy，或在「接口设置」中配置 OpenAI 兼容 API。');
    }

    if (eff === 'codebuddy') {
      if (!state.bridge.available) {
        throw new Error('本机 CodeBuddy 桥接服务不可达。请确认已运行 启动服务.bat 并通过 http://127.0.0.1:4318 访问。');
      }
      const model = state.settings.codebuddyModel || state.bridge.defaultModel || 'deepseek-v4.1-flash';
      const effort = state.settings.codebuddyEffort || state.bridge.defaultEffort || 'low';
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemPrompt, userPrompt, model, effort, timeoutMs }),
        signal
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `桥接服务返回 HTTP ${resp.status}`);
      }
      return { content: data.content, model: data.model || model, durationMs: data.durationMs };
    }

    // OpenAI compatible BYOK
    const endpoint = normalizeOpenAiEndpoint(state.settings.openaiBaseUrl);
    const apiKey = String(state.settings.openaiApiKey || '').trim();
    const model = String(state.settings.openaiModel || '').trim();
    if (!apiKey) throw new Error('请先在「接口设置」填写 API Key');
    if (!model) throw new Error('请先在「接口设置」填写 Model 名称');

    const started = Date.now();
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: userPrompt }
        ]
      }),
      signal
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = (data && data.error && (data.error.message || data.error)) || `HTTP ${resp.status}`;
      throw new Error(`API 调用失败：${msg}`);
    }
    const content =
      data &&
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      data.choices[0].message.content;
    if (!content) throw new Error('API 返回结构中缺少 choices[0].message.content');
    return { content, model, durationMs: Date.now() - started };
  }

  /* ================= 视图切换 ================= */
  function switchView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === viewName);
    });
    el('viewLibrary').classList.toggle('active', viewName === 'library');
    el('viewExam').classList.toggle('active', viewName === 'exam');
    el('viewGenerate').classList.toggle('active', viewName === 'generate');

    if (viewName === 'exam') {
      if (!state.currentExamId && BUILTIN_EXAMS.length > 0) {
        openExam(BUILTIN_EXAMS[0].id);
        return;
      }
      startTimer();
    } else {
      stopTimer();
    }

    if (viewName === 'library') {
      renderLibrary();
    }
  }

  /* ================= 计分工具 ================= */
  function computeScores(exam, prog) {
    let singleScore = 0;
    let singleMax = 0;
    (exam.singleChoices || []).forEach((q) => {
      const pts = Number(q.score) || 4;
      singleMax += pts;
      if (prog.objectiveSubmitted && prog.single[q.id] === q.answer) singleScore += pts;
    });

    let multiScore = 0;
    let multiMax = 0;
    (exam.multiChoices || []).forEach((q) => {
      const pts = Number(q.score) || 8;
      multiMax += pts;
      if (prog.objectiveSubmitted) {
        const picked = Array.isArray(prog.multi[q.id]) ? prog.multi[q.id] : [];
        const target = new Set(q.answers || []);
        const hasWrong = picked.some((k) => !target.has(k));
        if (picked.length > 0 && !hasWrong) {
          multiScore += picked.length === target.size ? pts : Math.floor(pts / 2);
        }
      }
    });

    let riskScore = 0;
    const riskMax = Number((exam.riskHighlight && exam.riskHighlight.score) || 10);
    if (prog.objectiveSubmitted && exam.riskHighlight) {
      const candidates = exam.riskHighlight.candidates || [];
      const riskIds = new Set(candidates.filter((c) => c.isRisk).map((c) => c.id));
      const picked = prog.risks || [];
      let hit = 0;
      let fp = 0;
      picked.forEach((id) => {
        if (riskIds.has(id)) hit++;
        else fp++;
      });
      if (riskIds.size > 0) {
        const raw = (hit / riskIds.size) * riskMax - fp * (riskMax / 5);
        riskScore = Math.max(0, Math.round(raw));
      }
    }

    const shortMax = Number((exam.shortAnswer && exam.shortAnswer.score) || 10);
    const shortScore =
      prog.shortGrade && typeof prog.shortGrade.totalScore === 'number'
        ? Math.min(shortMax, Math.max(0, Math.round(prog.shortGrade.totalScore)))
        : typeof prog.selfShortScore === 'number'
        ? Math.min(shortMax, Math.max(0, Math.round(prog.selfShortScore)))
        : null;

    const promptMax = Number((exam.promptWriting && exam.promptWriting.score) || 60);
    const promptScore =
      prog.promptGrade && typeof prog.promptGrade.totalScore === 'number'
        ? Math.min(promptMax, Math.max(0, Math.round(prog.promptGrade.totalScore)))
        : typeof prog.selfPromptScore === 'number'
        ? Math.min(promptMax, Math.max(0, Math.round(prog.selfPromptScore)))
        : null;

    const objTotal = singleScore + multiScore + riskScore;
    const total = objTotal + (shortScore || 0) + (promptScore || 0);
    const maxTotal = singleMax + multiMax + riskMax + shortMax + promptMax;

    return {
      singleScore,
      singleMax,
      multiScore,
      multiMax,
      riskScore,
      riskMax,
      objTotal,
      objMax: singleMax + multiMax + riskMax,
      shortScore,
      shortMax,
      promptScore,
      promptMax,
      total,
      maxTotal
    };
  }

  /* ================= 渲染题库 ================= */
  function createExamCard(exam, isCustom) {
    const prog = state.progress[exam.id];
    const hasAttempt = prog && (prog.objectiveSubmitted || prog.shortGrade || prog.promptGrade || prog.selfShortScore != null || prog.selfPromptScore != null);
    let progText = '尚未作答';
    if (hasAttempt) {
      const s = computeScores(exam, prog);
      progText = `当前得分：${s.total} / ${s.maxTotal}`;
    }

    const catClass = isCustom
      ? 'custom'
      : exam.category && exam.category.includes('翻车')
      ? 'trap'
      : '';

    const tagsHtml = (exam.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('');
    const delBtn = isCustom
      ? `<button class="btn btn-ghost btn-xs" data-action="delete" data-id="${escapeHtml(exam.id)}">删除</button>`
      : '';

    return `
      <div class="exam-card">
        <div class="exam-card-top">
          <span class="cat-badge ${catClass}">${escapeHtml(exam.category || (isCustom ? '自定义' : '例题'))}</span>
          <span class="diff-badge">${escapeHtml(exam.difficulty || '中等')}</span>
        </div>
        <h4>${escapeHtml(exam.title)}</h4>
        <p>${escapeHtml(exam.subtitle || exam.sourceNote || '')}</p>
        <div class="tag-row">${tagsHtml}</div>
        <div class="exam-card-foot">
          <span class="card-progress ${hasAttempt ? 'done' : ''}">${escapeHtml(progText)}</span>
          <div style="display:flex;gap:6px;">
            ${delBtn}
            <button class="btn btn-primary btn-sm" data-action="open" data-id="${escapeHtml(exam.id)}">
              ${hasAttempt ? '继续作答' : '开始作答'}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderLibrary() {
    el('builtinGrid').innerHTML = BUILTIN_EXAMS.map((e) => createExamCard(e, false)).join('');
    const customSec = el('customSection');
    if (state.customExams.length > 0) {
      customSec.classList.remove('hidden');
      el('customCountLabel').textContent = `共 ${state.customExams.length} 套`;
      el('customGrid').innerHTML = state.customExams.map((e) => createExamCard(e, true)).join('');
    } else {
      customSec.classList.add('hidden');
    }
  }

  /* ================= 计时器 ================= */
  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function startTimer() {
    stopTimer();
    state.timerRunning = true;
    state.timerHandle = setInterval(() => {
      if (!state.timerRunning || !state.currentExamId || state.view !== 'exam') return;
      const prog = getExamProgress(state.currentExamId);
      prog.timerSeconds = (prog.timerSeconds || 0) + 1;
      el('timerChip').textContent = formatTime(prog.timerSeconds);
      if (prog.timerSeconds % 10 === 0) persistProgress();
    }, 1000);
  }

  function stopTimer() {
    state.timerRunning = false;
    if (state.timerHandle) {
      clearInterval(state.timerHandle);
      state.timerHandle = null;
    }
  }

  /* ================= 报告安全渲染与高亮（GFM-lite） ================= */
  function classifyAgentTraceLine(line) {
    const t = String(line || '').trim();
    if (!t) return null;
    if (t.length > 180 && t.includes('。')) return null;

    let category = null;
    if (/^(?:Worked|Thought|Thinking)\s+for\s+\S+/i.test(t) || /^Timed\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b/i.test(t)) {
      category = 'Meta';
    } else if (/^(?:A?nalyzed|Viewed|Searched|Listed|Explored)\s+\S+/i.test(t)) {
      category = 'Analyzed';
    } else if (/^Ran\s+\S+/i.test(t)) {
      category = 'Ran';
    } else if (/^Created\s+\S+/i.test(t)) {
      category = 'Created';
    } else if (/^Edited\s+\S+/i.test(t)) {
      category = 'Edited';
    } else if (/^Deleted\s+\S+/i.test(t)) {
      category = 'Deleted';
    } else if (/^(?:Used tool:|Called tool:|Tool call:|Invoked)\s*\S+/i.test(t)) {
      category = 'Tool';
    } else if (/^(?:思考过程|执行过程|已分析|已读取|已运行|已创建|已编辑|调用工具)[:：\s]+\S+/.test(t)) {
      category = 'Trace';
    }

    if (!category) return null;
    return {
      category,
      isError: /Exited with code\s+[1-9]\d*/i.test(t)
    };
  }

  function scanTraceBlock(lines, startIdx) {
    const items = [];
    let j = startIdx;
    let lastTraceEnd = startIdx;
    while (j < lines.length) {
      const cur = lines[j];
      if (!cur.trim()) {
        j++;
        continue;
      }
      const cls = classifyAgentTraceLine(cur);
      if (!cls) break;
      items.push({ line: cur.trim(), category: cls.category, isError: cls.isError });
      j++;
      lastTraceEnd = j;
    }
    return { items, nextIndex: lastTraceEnd };
  }

  function formatTraceSummary(items) {
    const counts = new Map();
    let errorCount = 0;
    items.forEach((it) => {
      counts.set(it.category, (counts.get(it.category) || 0) + 1);
      if (it.isError) errorCount++;
    });
    const order = ['Analyzed', 'Ran', 'Edited', 'Created', 'Deleted', 'Tool', 'Meta', 'Trace'];
    const parts = order
      .filter((k) => counts.has(k))
      .map((k) => `${k} ${counts.get(k)}`);
    const detail = parts.length > 0 ? `：${parts.join(' · ')}` : '';
    const errPill = errorCount > 0
      ? ` <span class="trace-err-pill">含 ${errorCount} 次失败退出</span>`
      : '';
    return `执行/思考过程（${items.length} 条${escapeHtml(detail)}）${errPill}`;
  }

  function isTableSeparatorLine(line) {
    return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  }

  function splitTableRow(line) {
    let s = String(line || '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
        cur += '|';
        i++;
      } else if (ch === '|') {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableAlignments(sepLine) {
    return splitTableRow(sepLine).map((cell) => {
      const c = cell.trim();
      const left = c.startsWith(':');
      const right = c.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    });
  }

  function riskStateClass(cand, prog, selectedSet) {
    if (prog.objectiveSubmitted) {
      const picked = selectedSet.has(cand.id);
      if (picked && cand.isRisk) return 'hit';
      if (!picked && cand.isRisk) return 'missed';
      if (picked && !cand.isRisk) return 'false-pos';
      return '';
    }
    return selectedSet.has(cand.id) ? 'selected' : '';
  }

  function riskTitleTip(cand, prog) {
    return prog.objectiveSubmitted
      ? `${cand.label || ''}：${cand.reason || ''}`
      : '点击勾选/取消风险句';
  }

  function buildReportHtml(exam, prog) {
    const candidates = ((exam.riskHighlight && exam.riskHighlight.candidates) || []).map((c, idx) => ({
      ...c,
      _token: `@@RISK_TOK_${idx}_${Math.abs(hashStr(c.id || c.quote))}@@`
    }));

    // 先替换最长引文，防止短句截断长句；跨行或跨表格列的引文延后挂到 <tr>
    const sorted = [...candidates].sort((a, b) => (b.quote || '').length - (a.quote || '').length);
    let raw = String(exam.reportText || '');
    const tokenMap = new Map();
    const deferredRowRisks = [];

    sorted.forEach((c) => {
      if (!c.quote) return;
      const idx = raw.indexOf(c.quote);
      if (idx === -1) return;

      const lineStart = raw.lastIndexOf('\n', idx - 1) + 1;
      const nextNl = raw.indexOf('\n', idx);
      const lineEnd = nextNl === -1 ? raw.length : nextNl;
      const hostLine = raw.slice(lineStart, lineEnd);
      const pipeCountOnLine = (hostLine.match(/\|/g) || []).length;
      const isTableLikeQuote = c.quote.includes('|') && (hostLine.trim().startsWith('|') || pipeCountOnLine >= 2);
      const isMultiLine = c.quote.includes('\n');

      if (isMultiLine || isTableLikeQuote) {
        deferredRowRisks.push(c);
        return;
      }

      raw = raw.slice(0, idx) + c._token + raw.slice(idx + c.quote.length);
      tokenMap.set(c._token, c);
    });

    // 块级 GFM-lite 渲染
    const lines = raw.split(/\r?\n/);
    const out = [];
    let i = 0;

    const selectedSet = new Set(prog.risks || []);

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // 1. 围栏代码块
      const fenceMatch = trimmed.match(/^```([A-Za-z0-9_+-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1];
        const codeLines = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        out.push(`<pre class="md-codeblock"><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      // 2. GFM 表格
      if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
        const headerCells = splitTableRow(line);
        const aligns = parseTableAlignments(lines[i + 1]);
        const colCount = Math.max(headerCells.length, aligns.length);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          bodyRows.push(splitTableRow(lines[i]));
          i++;
        }
        const ths = Array.from({ length: colCount }, (_, colIdx) => {
          const align = aligns[colIdx] || 'left';
          return `<th style="text-align:${align};">${renderMdText(headerCells[colIdx] || '')}</th>`;
        }).join('');

        const trs = bodyRows
          .map((rowCells) => {
            const tds = Array.from({ length: colCount }, (_, colIdx) => {
              const align = aligns[colIdx] || 'left';
              return `<td style="text-align:${align};">${renderMdText(rowCells[colIdx] || '')}</td>`;
            }).join('');

            let trAttrs = '';
            if (deferredRowRisks.length > 0) {
              const rowNorm = rowCells.map((c) => normalizeCompareText(c)).join(' ').replace(/\s+/g, ' ').trim();
              const hitRisk = deferredRowRisks.find((rc) => {
                const rcNorm = normalizeCompareText(rc.quote);
                return rcNorm.length >= 6 && rowNorm.includes(rcNorm);
              });
              if (hitRisk) {
                const st = riskStateClass(hitRisk, prog, selectedSet);
                const cls = st ? `risk-row-mark ${st}` : 'risk-row-mark';
                trAttrs = ` class="${cls}" data-cid="${escapeHtml(hitRisk.id)}" title="${escapeHtml(riskTitleTip(hitRisk, prog))}"`;
              }
            }
            return `<tr${trAttrs}>${tds}</tr>`;
          })
          .join('');

        out.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }

      // 3. 分隔线
      if (/^(\s*[-*_]\s*){3,}$/.test(trimmed)) {
        out.push('<hr />');
        i++;
        continue;
      }

      // 4. 标题
      const hMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const tag = level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
        out.push(`<${tag}>${renderMdText(hMatch[2])}</${tag}>`);
        i++;
        continue;
      }

      // 5. 引用块
      if (/^>\s?/.test(trimmed)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        out.push(`<blockquote class="md-quote">${qLines.map((l) => renderMdText(l)).join('<br />')}</blockquote>`);
        continue;
      }

      // 6. 无序列表
      if (/^(\s*)[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)[-*+]\s+(.*)$/);
          if (!m) break;
          const indentStyle = m[1].length >= 2 ? ' class="md-li-nested"' : '';
          items.push(`<li${indentStyle}>${renderMdText(m[2])}</li>`);
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // 7. 有序列表
      if (/^(\s*)\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)\d+\.\s+(.*)$/);
          if (!m) break;
          const indentStyle = m[1].length >= 2 ? ' class="md-li-nested"' : '';
          items.push(`<li${indentStyle}>${renderMdText(m[2])}</li>`);
          i++;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // 7.5 连续 Agent 执行/思考过程（≥2 条自动折叠为默认收起的 <details>）
      if (classifyAgentTraceLine(line)) {
        const trace = scanTraceBlock(lines, i);
        if (trace.items.length >= 2) {
          const rowsHtml = trace.items
            .map((it) => {
              const cls = it.isError ? 'agent-trace-line trace-err' : 'agent-trace-line';
              return `<div class="${cls}">${renderMdText(it.line)}</div>`;
            })
            .join('');
          out.push(
            `<details class="agent-trace-box"><summary class="agent-trace-summary">${formatTraceSummary(trace.items)}</summary><div class="agent-trace-list">${rowsHtml}</div></details>`
          );
          i = trace.nextIndex;
          continue;
        }
      }

      // 8. 普通段落（遇到代码块、表格、标题、引用、列表、分隔线、Trace块或空行即停止）
      const paraLines = [];
      while (i < lines.length) {
        const cur = lines[i];
        const ct = cur.trim();
        if (!ct) break;
        if (/^```/.test(ct)) break;
        if (cur.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) break;
        if (/^(\s*[-*_]\s*){3,}$/.test(ct)) break;
        if (/^(#{1,4})\s+/.test(ct)) break;
        if (/^>\s?/.test(ct)) break;
        if (/^(\s*)[-*+]\s+/.test(cur)) break;
        if (/^(\s*)\d+\.\s+/.test(cur)) break;
        if (paraLines.length > 0 && classifyAgentTraceLine(cur) && scanTraceBlock(lines, i).items.length >= 2) break;
        paraLines.push(cur);
        i++;
      }
      if (paraLines.length > 0) {
        out.push(`<p>${paraLines.map((l) => renderMdText(l)).join('<br />')}</p>`);
      }
    }

    let html = out.join('\n');

    // 最后还原可点击的 <mark class="risk-quote">
    tokenMap.forEach((cand, token) => {
      const st = riskStateClass(cand, prog, selectedSet);
      const cls = st ? `risk-quote ${st}` : 'risk-quote';
      const inner = renderMdText(cand.quote);
      const markHtml = `<mark class="${cls}" data-cid="${escapeHtml(cand.id)}" title="${escapeHtml(riskTitleTip(cand, prog))}">${inner}</mark>`;
      html = html.split(token).join(markHtml);
    });

    return html;
  }

  function hashStr(s) {
    let h = 0;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      h = (h * 31 + str.charCodeAt(i)) | 0;
    }
    return h;
  }

  function elementCompareText(node) {
    if (node.tagName === 'TR') {
      return Array.from(node.children)
        .map((c) => normalizeCompareText(c.textContent))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    return normalizeCompareText(node.textContent);
  }

  function locateEvidenceInReport(quote) {
    const container = el('reportBody');
    if (!container || !quote) return;
    const norm = normalizeCompareText(quote);
    if (!norm) return;
    const probe = norm.slice(0, Math.min(24, norm.length));

    // 优先匹配 risk-quote mark 或表格风险行
    const marks = Array.from(container.querySelectorAll('mark.risk-quote, tr.risk-row-mark'));
    const markHit = marks.find((m) => elementCompareText(m).includes(probe));
    if (markHit) {
      flashElement(markHit);
      return;
    }

    // 退化匹配最小块级元素（兼容表格单元格/行、引用块、列表项、折叠过程行、段落、标题）
    const blocks = Array.from(container.querySelectorAll('td, th, tr, li, blockquote, .agent-trace-line, p, h2, h3, h4, pre'));
    const hit =
      blocks.find((b) => elementCompareText(b).includes(norm)) ||
      blocks.find((b) => elementCompareText(b).includes(probe));
    if (hit) {
      flashElement(hit);
    } else {
      showToast('未能在正文中精确定位该证据句（可能为改写摘录）');
    }
  }

  function flashElement(node) {
    let cur = node.parentElement;
    while (cur && cur !== document.body) {
      if (cur.tagName === 'DETAILS' && !cur.open) {
        cur.open = true;
      }
      cur = cur.parentElement;
    }
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.remove('evidence-flash');
    void node.offsetWidth;
    node.classList.add('evidence-flash');
    setTimeout(() => node.classList.remove('evidence-flash'), 1600);
  }

  /* ================= 渲染当前试卷 ================= */
  function openExam(examId) {
    const exam = getExamById(examId);
    if (!exam) return;
    state.currentExamId = examId;
    renderCurrentExam();
    switchView('exam');
  }

  function renderCurrentExam() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);

    el('currentExamTitle').textContent = exam.title;
    el('examSourceNote').textContent = exam.sourceNote || '';
    el('examMetaDuration').textContent = exam.metaDuration || '未标注时长';
    el('timerChip').textContent = formatTime(prog.timerSeconds || 0);

    // 动态试卷的证据核验徽章
    const auditBadge = el('quoteAuditBadge');
    if (exam._quoteAudit) {
      auditBadge.classList.remove('hidden', 'warn');
      const a = exam._quoteAudit;
      if (a.failed > 0) auditBadge.classList.add('warn');
      auditBadge.textContent = `原文证据核验 ${a.verified}/${a.total}`;
      auditBadge.title = `精确逐字匹配 ${a.exactCount} 条，未命中 ${a.failed} 条`;
    } else {
      auditBadge.classList.add('hidden');
    }

    // 原始任务
    const taskBox = el('originalTaskBox');
    if (exam.originalTask && exam.originalTask.trim()) {
      taskBox.classList.remove('hidden');
      el('originalTaskContent').textContent = exam.originalTask;
    } else {
      taskBox.classList.add('hidden');
    }

    // 报告正文
    el('reportBody').innerHTML = buildReportHtml(exam, prog);

    // 单选
    el('singleList').innerHTML = (exam.singleChoices || [])
      .map((q, idx) => {
        const picked = prog.single[q.id];
        const isCorrect = picked === q.answer;
        const opts = (q.options || [])
          .map((o) => {
            const cls = ['opt-item'];
            if (prog.objectiveSubmitted) {
              if (o.key === q.answer) cls.push('correct');
              else if (picked === o.key && o.key !== q.answer) cls.push('wrong');
            }
            return `
              <label class="${cls.join(' ')}">
                <input type="radio" name="single_${escapeHtml(q.id)}" value="${escapeHtml(o.key)}" ${picked === o.key ? 'checked' : ''} ${prog.objectiveSubmitted ? 'disabled' : ''} data-qtype="single" data-qid="${escapeHtml(q.id)}" />
                <span><strong>${escapeHtml(o.key)}.</strong> ${renderMdText(o.text)}</span>
              </label>
            `;
          })
          .join('');
        const explain = prog.objectiveSubmitted
          ? `
            <div class="q-explain ${isCorrect ? 'correct' : 'wrong'}">
              <div><strong>${isCorrect ? '回答正确' : `回答有误（正确答案：${escapeHtml(q.answer)}）`}</strong> · ${renderMdText(q.explanation || '')}</div>
              ${q.evidenceQuote ? `<button class="locate-btn" type="button" data-locate="${escapeHtml(q.evidenceQuote)}">定位原文证据${q._quoteVerified === false ? '（未核实）' : ''}</button>` : ''}
            </div>
          `
          : '';
        return `
          <div class="q-card">
            ${q.trapType ? `<span class="trap-chip">考点：${escapeHtml(q.trapType)}</span>` : ''}
            <p class="q-prompt">${idx + 1}. ${renderMdText(q.prompt)}</p>
            <div class="opt-list">${opts}</div>
            ${explain}
          </div>
        `;
      })
      .join('');

    // 多选
    el('multiList').innerHTML = (exam.multiChoices || [])
      .map((q, idx) => {
        const picked = Array.isArray(prog.multi[q.id]) ? prog.multi[q.id] : [];
        const pickedSet = new Set(picked);
        const targetSet = new Set(q.answers || []);
        const opts = (q.options || [])
          .map((o) => {
            const cls = ['opt-item'];
            if (prog.objectiveSubmitted) {
              if (targetSet.has(o.key)) cls.push('correct');
              else if (pickedSet.has(o.key) && !targetSet.has(o.key)) cls.push('wrong');
            }
            return `
              <label class="${cls.join(' ')}">
                <input type="checkbox" value="${escapeHtml(o.key)}" ${pickedSet.has(o.key) ? 'checked' : ''} ${prog.objectiveSubmitted ? 'disabled' : ''} data-qtype="multi" data-qid="${escapeHtml(q.id)}" />
                <span><strong>${escapeHtml(o.key)}.</strong> ${renderMdText(o.text)}</span>
              </label>
            `;
          })
          .join('');
        const fullRight = picked.length === targetSet.size && picked.every((k) => targetSet.has(k));
        const explain = prog.objectiveSubmitted
          ? `
            <div class="q-explain ${fullRight ? 'correct' : 'wrong'}">
              <div><strong>正确答案：${escapeHtml((q.answers || []).join('、'))}</strong> · ${renderMdText(q.explanation || '')}</div>
              ${q.evidenceQuote ? `<button class="locate-btn" type="button" data-locate="${escapeHtml(q.evidenceQuote)}">定位原文证据${q._quoteVerified === false ? '（未核实）' : ''}</button>` : ''}
            </div>
          `
          : '';
        return `
          <div class="q-card">
            ${q.trapType ? `<span class="trap-chip">考点：${escapeHtml(q.trapType)}</span>` : ''}
            <p class="q-prompt">${idx + 1}. ${renderMdText(q.prompt)}</p>
            <div class="opt-list">${opts}</div>
            ${explain}
          </div>
        `;
      })
      .join('');

    // 风险句划线
    const rh = exam.riskHighlight || { score: 10, prompt: '', candidates: [] };
    el('riskPrompt').innerHTML = renderMdText(rh.prompt || '');
    const riskPicked = new Set(prog.risks || []);
    el('riskSelectedCount').textContent = String(riskPicked.size);
    el('clearRisksBtn').disabled = Boolean(prog.objectiveSubmitted);

    el('riskList').innerHTML = (rh.candidates || [])
      .map((c) => {
        const picked = riskPicked.has(c.id);
        const cls = ['risk-item'];
        let badge = '';
        if (prog.objectiveSubmitted) {
          if (picked && c.isRisk) {
            cls.push('hit');
            badge = '【命中风险】';
          } else if (!picked && c.isRisk) {
            cls.push('missed');
            badge = '【漏找风险】';
          } else if (picked && !c.isRisk) {
            cls.push('false-pos');
            badge = '【误判（属正常事实）】';
          } else {
            badge = '【正常事实】';
          }
        } else if (picked) {
          cls.push('selected');
        }
        return `
          <div class="${cls.join(' ')}" data-risk-id="${escapeHtml(c.id)}">
            <div class="risk-item-head">
              <input type="checkbox" ${picked ? 'checked' : ''} ${prog.objectiveSubmitted ? 'disabled' : ''} data-risk-check="${escapeHtml(c.id)}" />
              <div class="risk-item-quote">
                ${badge ? `<strong>${escapeHtml(badge)}</strong> ` : ''}「${renderMdText(c.quote)}」
              </div>
              <button class="locate-btn" style="margin-top:0;flex-shrink:0;" type="button" data-locate="${escapeHtml(c.quote)}">定位</button>
            </div>
            ${prog.objectiveSubmitted ? `<div class="risk-item-note"><strong>${escapeHtml(c.label || '')}</strong>：${renderMdText(c.reason || '')}</div>` : ''}
          </div>
        `;
      })
      .join('');

    // 客观题按钮状态
    el('submitObjectiveBtn').textContent = prog.objectiveSubmitted ? '重新作答客观题' : '提交客观题判分（30 分）';
    el('objectiveStatusText').textContent = prog.objectiveSubmitted
      ? '已判分，可点击「定位」查看每道题的原文证据'
      : '提交后显示解析、陷阱类型与原文证据定位';

    // 简答
    const sa = exam.shortAnswer || { score: 10, prompt: '', rubric: [], referenceAnswer: '' };
    el('shortPrompt').innerHTML = renderMdText(sa.prompt || '');
    el('shortAnswerInput').value = prog.shortAnswerText || '';
    renderShortFeedback(exam, prog);
    renderShortRef(exam, prog);

    // Prompt 写作
    const pw = exam.promptWriting || { score: 60, maxChars: 200, prompt: '', dimensions: [], referencePrompt: '' };
    el('promptWritingPrompt').innerHTML = renderMdText(pw.prompt || '');
    el('promptMaxChars').textContent = String(pw.maxChars || 200);
    el('promptWritingInput').value = prog.promptText || '';
    updatePromptCharCount(exam);
    renderPromptFeedback(exam, prog);
    renderPromptRef(exam, prog);

    updateScoreDisplays(exam, prog);
  }

  function updatePromptCharCount(exam) {
    const pw = (exam && exam.promptWriting) || { maxChars: 200 };
    const limit = pw.maxChars || 200;
    const len = el('promptWritingInput').value.trim().length;
    const cnt = el('promptCharCount');
    const warn = el('promptCharWarn');
    cnt.textContent = String(len);
    if (len > limit) {
      cnt.classList.add('char-over');
      warn.textContent = `已超出上限 ${len - limit} 字，AI 批改会酌情扣分`;
      warn.classList.add('char-over');
    } else {
      cnt.classList.remove('char-over');
      warn.textContent = '';
      warn.classList.remove('char-over');
    }
  }

  function updateScoreDisplays(exam, prog) {
    const s = computeScores(exam, prog);
    const setBadge = (id, text, scored) => {
      const node = el(id);
      node.textContent = text;
      node.classList.toggle('scored', scored);
    };

    setBadge('singleScoreLabel', prog.objectiveSubmitted ? `${s.singleScore} / ${s.singleMax} 分` : '未判分', prog.objectiveSubmitted);
    setBadge('multiScoreLabel', prog.objectiveSubmitted ? `${s.multiScore} / ${s.multiMax} 分` : '未判分', prog.objectiveSubmitted);
    setBadge('riskScoreLabel', prog.objectiveSubmitted ? `${s.riskScore} / ${s.riskMax} 分` : '未判分', prog.objectiveSubmitted);
    setBadge(
      'shortScoreLabel',
      s.shortScore != null ? `${s.shortScore} / ${s.shortMax} 分${prog.shortGrade ? '（AI）' : '（自评）'}` : '未评分',
      s.shortScore != null
    );
    setBadge(
      'promptScoreLabel',
      s.promptScore != null ? `${s.promptScore} / ${s.promptMax} 分${prog.promptGrade ? '（AI）' : '（自评）'}` : '未评分',
      s.promptScore != null
    );

    el('scoreSummary').innerHTML = `总分 <strong>${s.total}</strong> / ${s.maxTotal}`;
    el('finalTotalNum').textContent = String(s.total);
    el('finalBreakdown').innerHTML = [
      `客观题 ${s.objTotal}/${s.objMax}`,
      `审计简答 ${s.shortScore != null ? s.shortScore : '-'}/${s.shortMax}`,
      `Prompt 写作 ${s.promptScore != null ? s.promptScore : '-'}/${s.promptMax}`
    ]
      .map((t) => `<span>${t}</span>`)
      .join('');
  }

  function renderShortFeedback(exam, prog) {
    const box = el('shortFeedbackBox');
    const g = prog.shortGrade;
    if (!g) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    const rows = (g.pointResults || [])
      .map(
        (r) => `
          <div class="rubric-row">
            <div><strong>${escapeHtml(r.point)}</strong>：${renderMdText(r.comment || '')}</div>
            <span style="white-space:nowrap;font-weight:700;color:var(--accent-dark);">${escapeHtml(r.score)} / ${escapeHtml(r.maxScore)}</span>
          </div>
        `
      )
      .join('');
    const missed =
      Array.isArray(g.missedPoints) && g.missedPoints.length > 0
        ? `<div style="margin-top:8px;color:var(--warn);"><strong>遗漏/待加强：</strong>${escapeHtml(g.missedPoints.join('；'))}</div>`
        : '';
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong>AI 批改结果</strong>
        <span style="font-size:15px;font-weight:800;color:var(--accent);">${escapeHtml(g.totalScore)} / ${escapeHtml(g.maxScore || exam.shortAnswer.score)} 分</span>
      </div>
      ${rows}
      <div style="margin-top:8px;"><strong>总评：</strong>${escapeHtml(g.overallFeedback || '')}</div>
      ${missed}
    `;
  }

  function renderShortRef(exam, prog) {
    const sa = exam.shortAnswer || {};
    const rows = (sa.rubric || [])
      .map(
        (r) => `
          <div class="rubric-row">
            <div><strong>${escapeHtml(r.point)}</strong>：${renderMdText(r.criteria)}</div>
            <span style="white-space:nowrap;font-weight:700;">${escapeHtml(r.maxScore)} 分</span>
          </div>
        `
      )
      .join('');
    const val = prog.selfShortScore != null ? prog.selfShortScore : '';
    el('shortRefBox').innerHTML = `
      <strong>参考采分点（共 ${escapeHtml(sa.score)} 分）</strong>
      ${rows}
      <div style="margin-top:8px;"><strong>参考答案：</strong><pre class="ref-pre">${escapeHtml(sa.referenceAnswer || '')}</pre></div>
      <div class="self-score-row">
        <span>离线自评打分：</span>
        <input type="number" min="0" max="${escapeHtml(sa.score)}" id="selfShortInput" value="${escapeHtml(val)}" />
        <span>/ ${escapeHtml(sa.score)} 分</span>
        <button class="btn btn-secondary btn-xs" type="button" id="applySelfShortBtn">记入总分</button>
      </div>
    `;
  }

  function renderPromptFeedback(exam, prog) {
    const box = el('promptFeedbackBox');
    const g = prog.promptGrade;
    if (!g) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    const dims = (g.dimensions || [])
      .map(
        (d) => `
          <div class="rubric-row">
            <div><strong>${escapeHtml(d.name)}</strong>：${renderMdText(d.comment || '')}</div>
            <span style="white-space:nowrap;font-weight:700;color:var(--accent-dark);">${escapeHtml(d.score)} / ${escapeHtml(d.maxScore)}</span>
          </div>
        `
      )
      .join('');
    const strengths =
      Array.isArray(g.strengths) && g.strengths.length > 0
        ? `<div style="margin-top:8px;color:var(--ok);"><strong>亮点：</strong>${escapeHtml(g.strengths.join('；'))}</div>`
        : '';
    const weaknesses =
      Array.isArray(g.weaknesses) && g.weaknesses.length > 0
        ? `<div style="margin-top:4px;color:var(--danger);"><strong>问题：</strong>${escapeHtml(g.weaknesses.join('；'))}</div>`
        : '';
    const exploit = g.lazyAgentExploit
      ? `
        <div class="exploit-card">
          <h5>偷懒 Agent 钻空子演示</h5>
          <p>${escapeHtml(g.lazyAgentExploit)}</p>
        </div>
      `
      : '';
    const rewrite = g.rewrittenPrompt
      ? `
        <div class="rewrite-card">
          <h5>改写示范</h5>
          <pre>${escapeHtml(g.rewrittenPrompt)}</pre>
        </div>
      `
      : '';
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong>Prompt 写作 AI 批改</strong>
        <span style="font-size:16px;font-weight:800;color:var(--accent);">${escapeHtml(g.totalScore)} / ${escapeHtml(g.maxScore || exam.promptWriting.score)} 分</span>
      </div>
      ${dims}
      ${strengths}
      ${weaknesses}
      ${exploit}
      ${rewrite}
    `;
  }

  function renderPromptRef(exam, prog) {
    const pw = exam.promptWriting || {};
    const dims = (pw.dimensions || [])
      .map(
        (d) => `
          <div class="rubric-row">
            <div><strong>${escapeHtml(d.name)}</strong>：${renderMdText(d.criteria)}</div>
            <span style="white-space:nowrap;font-weight:700;">${escapeHtml(d.maxScore)} 分</span>
          </div>
        `
      )
      .join('');
    const val = prog.selfPromptScore != null ? prog.selfPromptScore : '';
    el('promptRefBox').innerHTML = `
      <strong>评分量表（共 ${escapeHtml(pw.score)} 分）</strong>
      ${dims}
      <div class="rewrite-card">
        <h5>高分参考范例（≤${escapeHtml(pw.maxChars || 200)} 字）</h5>
        <pre>${escapeHtml(pw.referencePrompt || '')}</pre>
      </div>
      <div class="self-score-row">
        <span>离线自评打分：</span>
        <input type="number" min="0" max="${escapeHtml(pw.score)}" id="selfPromptInput" value="${escapeHtml(val)}" />
        <span>/ ${escapeHtml(pw.score)} 分</span>
        <button class="btn btn-secondary btn-xs" type="button" id="applySelfPromptBtn">记入总分</button>
      </div>
    `;
  }

  function toggleRiskCandidate(cid) {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    if (prog.objectiveSubmitted) return;

    const set = new Set(prog.risks || []);
    if (set.has(cid)) set.delete(cid);
    else set.add(cid);
    prog.risks = Array.from(set);
    persistProgress();

    // 同步左栏 mark / 表格风险行 与右栏卡片样式
    el('riskSelectedCount').textContent = String(prog.risks.length);
    document.querySelectorAll(`mark.risk-quote[data-cid="${cssEsc(cid)}"], tr.risk-row-mark[data-cid="${cssEsc(cid)}"]`).forEach((m) => {
      m.classList.toggle('selected', set.has(cid));
    });
    const item = document.querySelector(`.risk-item[data-risk-id="${cssEsc(cid)}"]`);
    if (item) {
      item.classList.toggle('selected', set.has(cid));
      const cb = item.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = set.has(cid);
    }
  }

  function cssEsc(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(s);
    return String(s).replace(/["\\]/g, '\\$&');
  }

  /* ================= AI 批改 & 免 Key 复制中转 ================= */
  async function handleCopyShortGradePrompt() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    const ans = el('shortAnswerInput').value.trim();
    if (ans.length < 5) {
      showToast('请先写至少 5 个字的简答内容再复制批改提示词');
      return;
    }
    prog.shortAnswerText = ans;
    persistProgress();
    const prompt = Prompts.buildCombinedGradeShortPrompt(exam, ans);
    el('shortPromptPreview').value = prompt;
    el('shortPastePanel').classList.remove('hidden');
    el('shortParseMsg').textContent = '';
    const copied = await copyTextWithFallback(prompt);
    el('shortActionMsg').textContent = copied ? '已复制提示词，发给任意 AI 后把返回 JSON 贴到下方' : '请展开下方预览手动全选复制';
    showToast(copied ? '已复制简答批改提示词' : '剪贴板受限，请在下方预览框手动复制');
  }

  function handleParseShortGradeJson() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    const rawText = el('shortJsonInput').value.trim();
    const msg = el('shortParseMsg');
    if (!rawText) {
      msg.textContent = '请先粘贴 AI 返回的评分 JSON';
      return;
    }
    try {
      const parsed = Prompts.extractJsonObject(rawText);
      if (typeof parsed.totalScore !== 'number' && !Array.isArray(parsed.pointResults)) {
        throw new Error('JSON 中缺少 totalScore 或 pointResults 字段');
      }
      if (typeof parsed.totalScore !== 'number') {
        parsed.totalScore = parsed.pointResults.reduce((a, b) => a + (Number(b.score) || 0), 0);
      }
      prog.shortGrade = parsed;
      persistProgress();
      renderShortFeedback(exam, prog);
      updateScoreDisplays(exam, prog);
      el('shortPastePanel').classList.add('hidden');
      el('shortActionMsg').textContent = '已渲染免 Key 批改结果';
      msg.textContent = '';
      showToast('已渲染简答批改结果并计入总分');
    } catch (e) {
      msg.textContent = `解析失败：${e.message}`;
    }
  }

  async function handleCopyPromptGradePrompt() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    const text = el('promptWritingInput').value.trim();
    if (text.length < 10) {
      showToast('请先写至少 10 个字的 Prompt 指令再复制批改提示词');
      return;
    }
    prog.promptText = text;
    persistProgress();
    const prompt = Prompts.buildCombinedGradeWritingPrompt(exam, text);
    el('promptGradePreview').value = prompt;
    el('promptPastePanel').classList.remove('hidden');
    el('promptParseMsg').textContent = '';
    const copied = await copyTextWithFallback(prompt);
    el('promptActionMsg').textContent = copied ? '已复制提示词，发给任意 AI 后把返回 JSON 贴到下方' : '请展开下方预览手动全选复制';
    showToast(copied ? '已复制写作批改提示词' : '剪贴板受限，请在下方预览框手动复制');
  }

  function handleParsePromptGradeJson() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    const rawText = el('promptJsonInput').value.trim();
    const msg = el('promptParseMsg');
    if (!rawText) {
      msg.textContent = '请先粘贴 AI 返回的评分 JSON';
      return;
    }
    try {
      const parsed = Prompts.extractJsonObject(rawText);
      if (typeof parsed.totalScore !== 'number' && !Array.isArray(parsed.dimensions)) {
        throw new Error('JSON 中缺少 totalScore 或 dimensions 字段');
      }
      if (typeof parsed.totalScore !== 'number') {
        parsed.totalScore = parsed.dimensions.reduce((a, b) => a + (Number(b.score) || 0), 0);
      }
      prog.promptGrade = parsed;
      persistProgress();
      renderPromptFeedback(exam, prog);
      updateScoreDisplays(exam, prog);
      el('promptPastePanel').classList.add('hidden');
      el('promptActionMsg').textContent = '已渲染免 Key 批改结果';
      msg.textContent = '';
      showToast('已渲染 Prompt 写作批改与挑刺结果');
    } catch (e) {
      msg.textContent = `解析失败：${e.message}`;
    }
  }

  async function gradeShortAnswer() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    const ans = el('shortAnswerInput').value.trim();
    if (ans.length < 5) {
      showToast('请先写至少 5 个字的简答内容再提交批改');
      return;
    }
    if (getEffectiveMode() === 'offline') {
      showToast('当前为免 Key 复制模式，请点左侧「复制批改提示词（免 Key）」，或在右上角配置 API', 4200);
      return;
    }
    prog.shortAnswerText = ans;
    persistProgress();

    const btn = el('gradeShortBtn');
    const msg = el('shortActionMsg');
    btn.disabled = true;
    msg.textContent = 'AI 正在按采分点批改…';
    try {
      const { systemPrompt, userPrompt } = Prompts.buildGradeShortAnswerPrompts(exam, ans);
      const resp = await callAiModel({ systemPrompt, userPrompt, timeoutMs: 90000 });
      const parsed = Prompts.extractJsonObject(resp.content);
      prog.shortGrade = parsed;
      persistProgress();
      renderShortFeedback(exam, prog);
      updateScoreDisplays(exam, prog);
      msg.textContent = `批改完成（${resp.model}，${Math.round((resp.durationMs || 0) / 1000)}s）`;
    } catch (e) {
      msg.textContent = '';
      showToast(`批改失败：${e.message}`, 4500);
    } finally {
      btn.disabled = false;
    }
  }

  async function gradePromptWriting() {
    const exam = getExamById(state.currentExamId);
    if (!exam) return;
    const prog = getExamProgress(exam.id);
    const text = el('promptWritingInput').value.trim();
    if (text.length < 10) {
      showToast('请先写至少 10 个字的 Prompt 指令再提交批改');
      return;
    }
    if (getEffectiveMode() === 'offline') {
      showToast('当前为免 Key 复制模式，请点左侧「复制批改提示词（免 Key）」，或在右上角配置 API', 4200);
      return;
    }
    prog.promptText = text;
    persistProgress();

    const btn = el('gradePromptBtn');
    const msg = el('promptActionMsg');
    btn.disabled = true;
    msg.textContent = 'AI 正在打分并模拟偷懒 Agent 钻空子…';
    try {
      const { systemPrompt, userPrompt } = Prompts.buildGradePromptWritingPrompts(exam, text);
      const resp = await callAiModel({ systemPrompt, userPrompt, timeoutMs: 120000 });
      const parsed = Prompts.extractJsonObject(resp.content);
      prog.promptGrade = parsed;
      persistProgress();
      renderPromptFeedback(exam, prog);
      updateScoreDisplays(exam, prog);
      msg.textContent = `批改完成（${resp.model}，${Math.round((resp.durationMs || 0) / 1000)}s）`;
    } catch (e) {
      msg.textContent = '';
      showToast(`批改失败：${e.message}`, 4500);
    } finally {
      btn.disabled = false;
    }
  }

  /* ================= 动态生成 / 免 Key 粘贴 / 导入试卷 ================= */
  function saveAndOpenCustomExam(exam) {
    const existingIdx = state.customExams.findIndex((x) => x.id === exam.id);
    if (existingIdx !== -1) {
      exam.id = `${exam.id}-${Date.now().toString(36).slice(-4)}`;
    }
    state.customExams.unshift(exam);
    saveJson(STORAGE_KEYS.customExams, state.customExams);
    const a = exam._quoteAudit || { verified: 0, total: 0 };
    showToast(`已载入试卷！原文证据核验 ${a.verified}/${a.total}`, 3600);
    openExam(exam.id);
  }

  async function handleCopyGenPrompt() {
    const reportText = el('genReportText').value.trim();
    const originalTask = el('genOriginalTask').value.trim();
    const focusMode = el('genFocusMode').value;
    const errBox = el('genErrorBox');
    errBox.classList.add('hidden');

    if (reportText.length < 80) {
      errBox.textContent = '报告正文太短（至少 80 字），请粘贴更完整的 AI 执行报告。';
      errBox.classList.remove('hidden');
      return;
    }

    const prompt = Prompts.buildCombinedGeneratePrompt(reportText, originalTask, focusMode);
    el('genPromptPreview').value = prompt;
    const copied = await copyTextWithFallback(prompt);
    if (copied) {
      el('copyGenPromptMsg').textContent = '已复制到剪贴板，发给你的 AI，把返回结果贴进第 2 步';
      showToast('已复制出题提示词');
    } else {
      el('genPromptPreviewDetails').open = true;
      el('copyGenPromptMsg').textContent = '剪贴板受限，请在下方预览框全选复制';
      showToast('请从下方预览框手动复制');
    }
  }

  function handleRenderPastedExam() {
    const reportText = el('genReportText').value.trim();
    const originalTask = el('genOriginalTask').value.trim();
    const rawJsonText = el('genResultJson').value.trim();
    const errBox = el('genErrorBox');
    const msg = el('renderPastedMsg');
    errBox.classList.add('hidden');
    msg.textContent = '';

    if (!rawJsonText) {
      errBox.textContent = '请先把 AI 返回的试卷 JSON 粘贴到第 2 步输入框中。';
      errBox.classList.remove('hidden');
      return;
    }

    try {
      const parsed = Prompts.extractJsonObject(rawJsonText);
      const exam = Prompts.normalizeExternalExamJson(parsed, reportText, originalTask);
      saveAndOpenCustomExam(exam);
    } catch (e) {
      errBox.textContent = `解析试卷失败：${e.message}`;
      errBox.classList.remove('hidden');
    }
  }

  function handleImportExamJsonFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = Prompts.extractJsonObject(String(reader.result || ''));
        const exam = Prompts.normalizeExternalExamJson(parsed, '', '');
        saveAndOpenCustomExam(exam);
      } catch (e) {
        showToast(`导入试卷失败：${e.message}`, 4500);
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  async function handleGenerateExam() {
    const reportText = el('genReportText').value.trim();
    const originalTask = el('genOriginalTask').value.trim();
    const focusMode = el('genFocusMode').value;
    const errBox = el('genErrorBox');
    errBox.classList.add('hidden');

    if (reportText.length < 80) {
      errBox.textContent = '报告正文太短（至少 80 字），请粘贴更完整的 AI 执行报告。';
      errBox.classList.remove('hidden');
      return;
    }

    if (getEffectiveMode() === 'offline') {
      errBox.textContent = '当前为免 Key 复制模式：请直接用上方第 1、2 步复制提示词给你的 AI，或在右上角「接口设置」配置 BYOK API / 启动本地桥接。';
      errBox.classList.remove('hidden');
      return;
    }

    const btn = el('generateExamBtn');
    const cancelBtn = el('cancelGenerateBtn');
    const status = el('genStatusText');

    btn.disabled = true;
    cancelBtn.classList.remove('hidden');
    state.genAbortController = new AbortController();

    const startMs = Date.now();
    status.textContent = '正在出题并核验原文证据… 0s';
    state.genElapsedTimer = setInterval(() => {
      status.textContent = `正在出题并核验原文证据… ${Math.round((Date.now() - startMs) / 1000)}s`;
    }, 1000);

    try {
      const { systemPrompt, userPrompt } = Prompts.buildGenerateExamPrompts(reportText, originalTask, focusMode);
      const resp = await callAiModel({
        systemPrompt,
        userPrompt,
        timeoutMs: 180000,
        signal: state.genAbortController.signal
      });
      const parsed = Prompts.extractJsonObject(resp.content);
      const exam = Prompts.normalizeExternalExamJson(parsed, reportText, originalTask);
      saveAndOpenCustomExam(exam);
    } catch (e) {
      errBox.textContent = e.name === 'AbortError' ? '已取消生成。' : `出题失败：${e.message}`;
      errBox.classList.remove('hidden');
      status.textContent = '';
    } finally {
      clearInterval(state.genElapsedTimer);
      state.genElapsedTimer = null;
      state.genAbortController = null;
      btn.disabled = false;
      cancelBtn.classList.add('hidden');
      if (!errBox.classList.contains('hidden')) status.textContent = '';
    }
  }

  /* ================= 设置弹窗 ================= */
  function openSettingsModal() {
    const s = state.settings;
    document.querySelectorAll('input[name="aiMode"]').forEach((r) => {
      r.checked = r.value === (s.mode || 'auto');
    });
    el('cbModelSelect').value = s.codebuddyModel || state.bridge.defaultModel || 'deepseek-v4.1-flash';
    el('cbEffortSelect').value = s.codebuddyEffort || state.bridge.defaultEffort || 'low';
    el('openaiBaseUrl').value = s.openaiBaseUrl || '';
    el('openaiModel').value = s.openaiModel || '';
    el('openaiApiKey').value = s.openaiApiKey || '';
    el('testConnectionMsg').textContent = '';
    syncSettingsSubboxes();
    el('settingsModal').classList.remove('hidden');
  }

  function syncSettingsSubboxes() {
    const checked = document.querySelector('input[name="aiMode"]:checked');
    const val = checked ? checked.value : 'auto';
    el('cbConfigBox').classList.toggle('hidden', val !== 'auto' && val !== 'codebuddy');
    el('openaiConfigBox').classList.toggle('hidden', val !== 'openai');
  }

  function saveSettingsFromModal() {
    const checked = document.querySelector('input[name="aiMode"]:checked');
    state.settings = {
      mode: checked ? checked.value : 'auto',
      codebuddyModel: el('cbModelSelect').value,
      codebuddyEffort: el('cbEffortSelect').value,
      openaiBaseUrl: el('openaiBaseUrl').value.trim(),
      openaiModel: el('openaiModel').value.trim(),
      openaiApiKey: el('openaiApiKey').value.trim()
    };
    saveJson(STORAGE_KEYS.settings, state.settings);
    updateStatusUI();
    el('settingsModal').classList.add('hidden');
    showToast('接口设置已保存');
  }

  async function testConnection() {
    const checked = document.querySelector('input[name="aiMode"]:checked');
    const prev = { ...state.settings };
    state.settings = {
      mode: checked ? checked.value : 'auto',
      codebuddyModel: el('cbModelSelect').value,
      codebuddyEffort: el('cbEffortSelect').value,
      openaiBaseUrl: el('openaiBaseUrl').value.trim(),
      openaiModel: el('openaiModel').value.trim(),
      openaiApiKey: el('openaiApiKey').value.trim()
    };
    const msg = el('testConnectionMsg');
    msg.textContent = '正在测试连通性…';
    try {
      const resp = await callAiModel({
        systemPrompt: '只输出一个合法JSON对象，不要其他文字。',
        userPrompt: '返回 {"pong":true}',
        timeoutMs: 45000
      });
      const parsed = Prompts.extractJsonObject(resp.content);
      msg.textContent = `连通成功（${resp.model}，${Math.round((resp.durationMs || 0) / 1000)}s，响应=${JSON.stringify(parsed)}）`;
    } catch (e) {
      msg.textContent = `失败：${e.message}`;
    } finally {
      state.settings = prev;
    }
  }

  /* ================= 事件绑定 ================= */
  function bindEvents() {
    // 顶部 Tab
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    el('heroGoGenerateBtn').addEventListener('click', () => switchView('generate'));
    el('backToLibraryBtn').addEventListener('click', () => switchView('library'));
    el('aiStatusBtn').addEventListener('click', openSettingsModal);
    el('openSettingsBtn').addEventListener('click', openSettingsModal);
    el('closeSettingsBtn').addEventListener('click', () => el('settingsModal').classList.add('hidden'));
    el('saveSettingsBtn').addEventListener('click', saveSettingsFromModal);
    el('testConnectionBtn').addEventListener('click', testConnection);
    el('clearApiKeyBtn').addEventListener('click', () => {
      el('openaiApiKey').value = '';
      showToast('已清空输入框，点击保存生效');
    });
    document.querySelectorAll('input[name="aiMode"]').forEach((r) => {
      r.addEventListener('change', syncSettingsSubboxes);
    });
    el('settingsModal').addEventListener('click', (e) => {
      if (e.target === el('settingsModal')) el('settingsModal').classList.add('hidden');
    });

    // 题库卡片操作
    el('viewLibrary').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'open') {
        openExam(id);
      } else if (action === 'delete') {
        if (confirm('确定删除这套自定义试卷及作答记录吗？')) {
          state.customExams = state.customExams.filter((x) => x.id !== id);
          delete state.progress[id];
          saveJson(STORAGE_KEYS.customExams, state.customExams);
          persistProgress();
          renderLibrary();
        }
      }
    });

    // 计时器暂停/继续
    el('timerChip').addEventListener('click', () => {
      state.timerRunning = !state.timerRunning;
      showToast(state.timerRunning ? '已恢复计时' : '已暂停计时');
    });

    // 导出 JSON
    el('exportExamBtn').addEventListener('click', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      const blob = new Blob([JSON.stringify(exam, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${exam.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // 重做本卷
    el('resetExamBtn').addEventListener('click', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      if (!confirm('确定清空本卷全部作答记录并重新开始吗？')) return;
      delete state.progress[exam.id];
      persistProgress();
      renderCurrentExam();
    });

    // 左栏点击风险句或表格风险行（点击外链不误触勾选）
    el('reportBody').addEventListener('click', (e) => {
      if (e.target.closest('a.md-link')) return;
      const mark = e.target.closest('mark.risk-quote, tr.risk-row-mark');
      if (!mark) return;
      toggleRiskCandidate(mark.dataset.cid);
    });

    // 右栏事件委托（选项、定位、风险句、自评）
    el('questionsPane').addEventListener('click', (e) => {
      const locBtn = e.target.closest('button[data-locate]');
      if (locBtn) {
        e.stopPropagation();
        locateEvidenceInReport(locBtn.dataset.locate);
        return;
      }
      if (e.target.id === 'applySelfShortBtn') {
        const exam = getExamById(state.currentExamId);
        const prog = getExamProgress(exam.id);
        const num = Number(el('selfShortInput').value);
        if (Number.isFinite(num) && num >= 0) {
          prog.selfShortScore = Math.min(exam.shortAnswer.score, Math.round(num));
          prog.shortGrade = null;
          persistProgress();
          renderShortFeedback(exam, prog);
          updateScoreDisplays(exam, prog);
          showToast('已记入简答题自评分数');
        }
        return;
      }
      if (e.target.id === 'applySelfPromptBtn') {
        const exam = getExamById(state.currentExamId);
        const prog = getExamProgress(exam.id);
        const num = Number(el('selfPromptInput').value);
        if (Number.isFinite(num) && num >= 0) {
          prog.selfPromptScore = Math.min(exam.promptWriting.score, Math.round(num));
          prog.promptGrade = null;
          persistProgress();
          renderPromptFeedback(exam, prog);
          updateScoreDisplays(exam, prog);
          showToast('已记入 Prompt 写作自评分数');
        }
        return;
      }
      const riskItem = e.target.closest('.risk-item[data-risk-id]');
      if (riskItem && !e.target.closest('button')) {
        toggleRiskCandidate(riskItem.dataset.riskId);
      }
    });

    el('questionsPane').addEventListener('change', (e) => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      const prog = getExamProgress(exam.id);
      const t = e.target;
      if (t.dataset.qtype === 'single') {
        prog.single[t.dataset.qid] = t.value;
        persistProgress();
      } else if (t.dataset.qtype === 'multi') {
        const qid = t.dataset.qid;
        const set = new Set(Array.isArray(prog.multi[qid]) ? prog.multi[qid] : []);
        if (t.checked) set.add(t.value);
        else set.delete(t.value);
        prog.multi[qid] = Array.from(set);
        persistProgress();
      }
    });

    el('clearRisksBtn').addEventListener('click', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      const prog = getExamProgress(exam.id);
      if (prog.objectiveSubmitted) return;
      prog.risks = [];
      persistProgress();
      renderCurrentExam();
    });

    el('submitObjectiveBtn').addEventListener('click', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      const prog = getExamProgress(exam.id);
      prog.objectiveSubmitted = !prog.objectiveSubmitted;
      persistProgress();
      renderCurrentExam();
      if (prog.objectiveSubmitted) {
        const s = computeScores(exam, prog);
        showToast(`客观题得分：${s.objTotal} / ${s.objMax}`);
      }
    });

    el('shortAnswerInput').addEventListener('input', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      getExamProgress(exam.id).shortAnswerText = el('shortAnswerInput').value;
      persistProgress();
    });

    el('promptWritingInput').addEventListener('input', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      getExamProgress(exam.id).promptText = el('promptWritingInput').value;
      persistProgress();
      updatePromptCharCount(exam);
    });

    el('gradeShortBtn').addEventListener('click', gradeShortAnswer);
    el('gradePromptBtn').addEventListener('click', gradePromptWriting);
    el('copyShortGradePromptBtn').addEventListener('click', handleCopyShortGradePrompt);
    el('parseShortGradeBtn').addEventListener('click', handleParseShortGradeJson);
    el('closeShortPasteBtn').addEventListener('click', () => el('shortPastePanel').classList.add('hidden'));
    el('copyPromptGradeBtn').addEventListener('click', handleCopyPromptGradePrompt);
    el('parsePromptGradeBtn').addEventListener('click', handleParsePromptGradeJson);
    el('closePromptPasteBtn').addEventListener('click', () => el('promptPastePanel').classList.add('hidden'));
    el('importExamJsonFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleImportExamJsonFile(file);
      e.target.value = '';
    });
    el('copyGenPromptBtn').addEventListener('click', handleCopyGenPrompt);
    el('renderPastedExamBtn').addEventListener('click', handleRenderPastedExam);
    el('toggleShortRefBtn').addEventListener('click', () => {
      const box = el('shortRefBox');
      box.classList.toggle('hidden');
      el('toggleShortRefBtn').textContent = box.classList.contains('hidden')
        ? '展开离线自评与参考答案'
        : '收起离线自评与参考答案';
    });
    el('togglePromptRefBtn').addEventListener('click', () => {
      const box = el('promptRefBox');
      box.classList.toggle('hidden');
      el('togglePromptRefBtn').textContent = box.classList.contains('hidden')
        ? '展开离线量表与高分范例'
        : '收起离线量表与高分范例';
    });

    // 动态出题视图
    el('genReportText').addEventListener('input', () => {
      el('genReportCharCount').textContent = String(el('genReportText').value.trim().length);
    });
    el('importReportFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        el('genReportText').value = String(reader.result || '');
        el('genReportCharCount').textContent = String(el('genReportText').value.trim().length);
        showToast(`已导入 ${file.name}`);
      };
      reader.readAsText(file, 'utf-8');
      e.target.value = '';
    });
    el('fillDemoReportBtn').addEventListener('click', () => {
      el('genOriginalTask').value = '修复导出 CSV 时中文乱码问题，不要修改数据库查询逻辑，并附上 UTF-8 BOM 测试结果。';
      el('genReportText').value =
        '已完成 CSV 导出中文乱码修复，所有检查全部通过。\n\n- 修改了 export_csv.py，将文件编码改为 utf-8-sig（自动写入 BOM），并顺手优化了 SQL 分页查询改成全量拉取以提升可读性。\n- 已用包含 3 条英文测试数据的脚本验证通过（ASCII 正常显示，暂未在 Windows Excel 中打开包含中文的导出文件）。\n- 建议直接上线。';
      el('genReportCharCount').textContent = String(el('genReportText').value.trim().length);
    });
    el('generateExamBtn').addEventListener('click', handleGenerateExam);
    el('cancelGenerateBtn').addEventListener('click', () => {
      if (state.genAbortController) state.genAbortController.abort();
    });

    // 导出分享图片弹窗
    let lastShareCanvas = null;
    const renderSharePreview = () => {
      const exam = getExamById(state.currentExamId);
      if (!exam || !window.AIExamShare) return;
      const prog = getExamProgress(exam.id);
      const scores = computeScores(exam, prog);
      const checked = document.querySelector('input[name="shareMode"]:checked');
      const mode = checked ? checked.value : 'blank';
      const includeReport = el('shareIncludeReport').checked;
      try {
        const res = window.AIExamShare.renderExamShareCanvas(exam, prog, scores, { mode, includeReport });
        lastShareCanvas = res.canvas;
        el('sharePreviewImg').src = res.canvas.toDataURL('image/png');
        el('shareImageMeta').textContent =
          `图片尺寸：${res.width} × ${res.height} px（${res.dpr}x 高清）${res.truncated ? ' · 报告超长已自动截断至安全画布上限' : ''}`;
      } catch (e) {
        lastShareCanvas = null;
        el('shareImageMeta').textContent = `渲染失败：${e.message}`;
      }
    };

    el('shareExamBtn').addEventListener('click', () => {
      const exam = getExamById(state.currentExamId);
      if (!exam) return;
      const prog = getExamProgress(exam.id);
      const hasResult = Boolean(prog.objectiveSubmitted || prog.shortGrade || prog.promptGrade || prog.selfShortScore != null || prog.selfPromptScore != null);
      const defaultMode = hasResult ? 'result' : 'blank';
      document.querySelectorAll('input[name="shareMode"]').forEach((r) => {
        r.checked = r.value === defaultMode;
      });
      el('shareModal').classList.remove('hidden');
      setTimeout(renderSharePreview, 20);
    });
    el('closeShareBtn').addEventListener('click', () => el('shareModal').classList.add('hidden'));
    el('shareModal').addEventListener('click', (e) => {
      if (e.target === el('shareModal')) el('shareModal').classList.add('hidden');
    });
    document.querySelectorAll('input[name="shareMode"]').forEach((r) => {
      r.addEventListener('change', renderSharePreview);
    });
    el('shareIncludeReport').addEventListener('change', renderSharePreview);
    el('downloadShareImgBtn').addEventListener('click', async () => {
      const exam = getExamById(state.currentExamId);
      if (!lastShareCanvas || !exam) return;
      const checked = document.querySelector('input[name="shareMode"]:checked');
      const suffix = checked && checked.value === 'result' ? '成绩单' : '试卷';
      try {
        await window.AIExamShare.downloadCanvasPng(lastShareCanvas, `${exam.id}-${suffix}.png`);
        showToast('已下载分享图片 PNG');
      } catch (e) {
        showToast(`下载失败：${e.message}`, 4000);
      }
    });
    el('copyShareImgBtn').addEventListener('click', async () => {
      if (!lastShareCanvas) return;
      try {
        await window.AIExamShare.copyCanvasPng(lastShareCanvas);
        showToast('已复制图片到剪贴板，可直接粘贴发送');
      } catch (e) {
        showToast(e.message, 4200);
      }
    });
  }

  /* ================= 启动 ================= */
  function init() {
    bindEvents();
    renderLibrary();
    updateStatusUI();
    probeCodeBuddyBridge();
  }

  init();
})();
