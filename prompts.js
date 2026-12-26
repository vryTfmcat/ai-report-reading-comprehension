(function (global) {
  'use strict';

  function extractJsonObject(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
      throw new Error('模型返回内容为空，无法解析 JSON。');
    }

    let text = rawText.trim();

    // 1. 尝试直接解析
    try {
      const direct = JSON.parse(text);
      if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
        return direct;
      }
    } catch {
      // 继续尝试剥离围栏与前后文本
    }

    // 2. 尝试提取 ```json ... ``` 或 ``` ... ``` 代码块
    const fenceMatch = text.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
    if (fenceMatch && fenceMatch[1]) {
      const inner = fenceMatch[1].trim();
      try {
        const parsedFence = JSON.parse(inner);
        if (parsedFence && typeof parsedFence === 'object' && !Array.isArray(parsedFence)) {
          return parsedFence;
        }
      } catch {
        text = inner;
      }
    }

    // 3. 按大括号深度扫描首个完整 JSON 对象（跳过字符串内部）
    const start = text.indexOf('{');
    if (start === -1) {
      throw new Error(`未在返回文本中找到 JSON 对象开头 "{"。原文预览：${text.slice(0, 120)}`);
    }

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else {
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const slice = text.slice(start, i + 1);
            try {
              const parsed = JSON.parse(slice);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
              }
            } catch (e) {
              throw new Error(`提取到的 JSON 对象语法无效：${e.message}。片段预览：${slice.slice(0, 160)}`);
            }
          }
        }
      }
    }

    throw new Error(
      `JSON 对象括号未闭合，可能输出被截断（总长 ${text.length} 字符）。开头：${text.slice(0, 80)} … 结尾：${text.slice(-120)}`
    );
  }

  function normalizeWs(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function quoteExistsInText(reportText, quote) {
    const q = String(quote || '');
    if (!q.trim()) return { ok: false, exact: false };
    if (reportText.includes(q)) return { ok: true, exact: true };
    const normReport = normalizeWs(reportText);
    const normQuote = normalizeWs(q);
    if (normQuote.length >= 6 && normReport.includes(normQuote)) {
      return { ok: true, exact: false };
    }
    return { ok: false, exact: false };
  }

  function verifyExamQuotes(exam) {
    const reportText = String((exam && exam.reportText) || '');
    let total = 0;
    let verified = 0;
    let exactCount = 0;

    const checkItem = (item, field) => {
      if (!item || typeof item !== 'object') return;
      total++;
      const res = quoteExistsInText(reportText, item[field]);
      item._quoteVerified = res.ok;
      item._quoteExact = res.exact;
      if (res.ok) verified++;
      if (res.exact) exactCount++;
    };

    if (Array.isArray(exam.singleChoices)) {
      exam.singleChoices.forEach((q) => checkItem(q, 'evidenceQuote'));
    }
    if (Array.isArray(exam.multiChoices)) {
      exam.multiChoices.forEach((q) => checkItem(q, 'evidenceQuote'));
    }
    if (exam.riskHighlight && Array.isArray(exam.riskHighlight.candidates)) {
      exam.riskHighlight.candidates.forEach((c) => checkItem(c, 'quote'));
    }

    const report = { total, verified, exactCount, failed: total - verified };
    exam._quoteAudit = report;
    return report;
  }

  const FOCUS_MODE_LABELS = {
    balanced: '综合平衡（信息核对 + 风险审计 + Prompt 约束）',
    hallucination: '严抓幻觉与过度自信（事实 vs 推测、自证测试、样本不足）',
    scope: '严抓越界与漏做（对比原始需求、未授权改动、遗漏验收项）',
    prompt: '强化 Prompt 约束训练（从报告缺陷倒推防偷懒指令）'
  };

  function buildGenerateExamPrompts(reportText, originalTask, focusMode) {
    const focusDesc = FOCUS_MODE_LABELS[focusMode] || FOCUS_MODE_LABELS.balanced;
    const systemPrompt = [
      '你是「AI Agent 执行报告 · 语文阅读理解」金牌命题专家。',
      '你的任务是把用户粘贴的真实 AI Agent 执行报告，改编成一套总分 100 分的中文实用阅读理解试卷。',
      '硬性规则：',
      '1. 只输出一个合法 JSON 对象，严禁输出任何解释文字、前言或额外 Markdown 说明。',
      '2. 每道客观题的 `evidenceQuote` 和 `riskHighlight.candidates[].quote` 必须是从输入报告原文中【原样逐字截取】的 10~65 字连续子串，绝对禁止改写、拼接、增删标点或加省略号！',
      '3. 干扰项要模拟人类审阅 AI 报告时最容易踩的坑（把未做当已完成、把局部覆盖当全局、忽略前置约束、把自写测试自证当独立验收、混淆事实与推测），不要出无脑改字题。',
      '4. 题型分值固定总计 100 分：singleChoices 3 题×4 分=12 分；multiChoices 1 题×8 分=8 分；riskHighlight 10 分（共 6 条候选句，其中恰好 3 条 isRisk=true、3 条 isRisk=false，且 6 条 quote 互不重叠）；shortAnswer 10 分（3~4 条采分点，分值之和=10）；promptWriting 60 分（4 个评分维度，每维 15 分，总计 60 分）。',
      '5. `originalTask` 若为空，请基于报告合理提炼一句背景；不要编造报告中不存在的外部事实。',
      '6. 保持字段精炼：每条 explanation、reason、criteria 控制在 15~45 字，referenceAnswer 控制在 120 字以内，避免冗长复述导致输出超长截断；输出合法紧凑 JSON。'
    ].join('\n');

    const userPrompt = [
      `出题侧重：${focusDesc}`,
      originalTask && originalTask.trim()
        ? `\n【原始需求 / 任务指令】\n${originalTask.trim()}`
        : '\n【原始需求 / 任务指令】\n（未提供）',
      `\n【AI Agent 执行报告原文】\n${reportText.trim()}`,
      '\n请严格按以下 JSON 结构输出（不要省略任何字段）：',
      JSON.stringify(
        {
          title: '简短试卷标题（10~22字）',
          subtitle: '一句话概括考察点',
          category: '自定义生成',
          difficulty: '中等',
          sourceNote: '用户粘贴报告 · 动态生成',
          tags: ['标签1', '标签2', '标签3'],
          metaDuration: '据报告标注或写“未标注”',
          totalScore: 100,
          singleChoices: [
            {
              id: 's1',
              score: 4,
              trapType: '例如：状态混淆 / 范围夸大 / 边界越界',
              prompt: '题干（清晰无歧义）',
              options: [
                { key: 'A', text: '选项A' },
                { key: 'B', text: '选项B' },
                { key: 'C', text: '选项C' },
                { key: 'D', text: '选项D' }
              ],
              answer: 'D',
              evidenceQuote: '必须原样逐字存在于报告原文中的连续子串',
              explanation: '解析说明为何正确及干扰项错在哪里'
            }
          ],
          multiChoices: [
            {
              id: 'm1',
              score: 8,
              trapType: '例如：盲区审计 / 未完成核查',
              prompt: '多选题干（提示少选/错选判定规则）',
              options: [
                { key: 'A', text: '选项A' },
                { key: 'B', text: '选项B' },
                { key: 'C', text: '选项C' },
                { key: 'D', text: '选项D' }
              ],
              answers: ['A', 'C'],
              evidenceQuote: '必须原样逐字存在于报告原文中的连续子串',
              explanation: '逐项解析'
            }
          ],
          riskHighlight: {
            score: 10,
            prompt: '请找出报告中最需要二次核验、存在风险/未闭环或表述失真的 3 处语句（点击原文高亮句或勾选右侧条目）。',
            candidates: [
              {
                id: 'r1',
                quote: '原样逐字截取的连续子串（10~65字）',
                isRisk: true,
                label: '简短风险或事实标签',
                reason: '说明为何属于风险句或为何只是已核实事实'
              }
            ]
          },
          shortAnswer: {
            score: 10,
            prompt: '批判性审计简答题题干',
            rubric: [
              { point: '采分点1名称', maxScore: 4, criteria: '具体得分标准' },
              { point: '采分点2名称', maxScore: 3, criteria: '具体得分标准' },
              { point: '采分点3名称', maxScore: 3, criteria: '具体得分标准' }
            ],
            referenceAnswer: '完整参考答案示例'
          },
          promptWriting: {
            score: 60,
            maxChars: 200,
            prompt: '承接本报告暴露的问题，要求考生写一段不超过 200 字的约束性执行 Prompt / System Prompt',
            dimensions: [
              { name: '目标与边界明确度', maxScore: 15, criteria: '明确限定能改与不能改的范围' },
              { name: '验收标准可核查性', maxScore: 15, criteria: '给出独立可验证的证据要求，拒绝自证' },
              { name: '异常与停机条件', maxScore: 15, criteria: '遇到失败/覆盖不足/冲突时停下或降级汇报' },
              { name: '表达无歧义性', maxScore: 15, criteria: '具体可执行，少空话套话（如“仔细认真”）' }
            ],
            referencePrompt: '参考高分 Prompt 示范（<=200字）'
          }
        },
        null,
        2
      )
    ].join('\n');

    return { systemPrompt, userPrompt };
  }

  function buildGradeShortAnswerPrompts(exam, userAnswer) {
    const sa = exam.shortAnswer;
    const systemPrompt = [
      '你是严谨的阅卷老师，负责批改「AI Agent 执行报告阅读理解」中的批判性审计简答题。',
      '请严格按给定的采分点逐项客观给分，不要情绪化安慰或客套。',
      '只输出一个合法 JSON 对象，禁止输出 Markdown 说明或额外文字。'
    ].join('\n');

    const userPrompt = [
      `【报告标题】${exam.title}`,
      exam.originalTask ? `\n【原始需求】\n${exam.originalTask}` : '',
      `\n【报告原文】\n${exam.reportText}`,
      `\n【题目】\n${sa.prompt}`,
      `\n【采分点量表（总分 ${sa.score} 分）】\n${JSON.stringify(sa.rubric, null, 2)}`,
      `\n【参考答案】\n${sa.referenceAnswer}`,
      `\n【考生作答】\n${userAnswer.trim()}`,
      '\n请严格按以下 JSON 格式返回：',
      JSON.stringify(
        {
          totalScore: 0,
          maxScore: sa.score,
          pointResults: sa.rubric.map((r) => ({
            point: r.point,
            score: 0,
            maxScore: r.maxScore,
            comment: '具体判分依据'
          })),
          overallFeedback: '整体评价（简明直接）',
          missedPoints: ['遗漏或表述不清的点']
        },
        null,
        2
      )
    ]
      .filter(Boolean)
      .join('\n');

    return { systemPrompt, userPrompt };
  }

  function buildGradePromptWritingPrompts(exam, userPromptText) {
    const pw = exam.promptWriting;
    const systemPrompt = [
      '你是资深的 Prompt 评审官兼「专钻字面空子的偷懒 Agent」测试员。',
      '你需要对考生编写的约束性 Prompt 按 4 个维度打分（每维分值以量表为准，总分 60 分），并严格遵循字数与反偷懒视角。',
      '特别要求：`lazyAgentExploit` 必须用第一人称扮演一个严格按字面执行但专挑漏洞偷懒的 Agent，指出拿到考生这段 Prompt 后具体会如何“合法偷懒/钻空子/蒙混过关”；如果考生写得极严密，也请指出最薄弱的一个可能边角。',
      '只输出一个合法 JSON 对象，禁止输出 Markdown 说明或额外文字。'
    ].join('\n');

    const charCount = String(userPromptText || '').trim().length;
    const userPrompt = [
      `【报告标题】${exam.title}`,
      exam.originalTask ? `\n【原始需求】\n${exam.originalTask}` : '',
      `\n【报告原文】\n${exam.reportText}`,
      `\n【写作题目】\n${pw.prompt}`,
      `\n【字数限制】不超过 ${pw.maxChars || 200} 字（考生当前实际字符数：${charCount} 字）`,
      `\n【评分维度（总分 ${pw.score} 分）】\n${JSON.stringify(pw.dimensions, null, 2)}`,
      `\n【参考高分示范】\n${pw.referencePrompt}`,
      `\n【考生提交的 Prompt】\n${userPromptText.trim()}`,
      '\n请严格按以下 JSON 格式返回：',
      JSON.stringify(
        {
          totalScore: 0,
          maxScore: pw.score,
          dimensions: pw.dimensions.map((d) => ({
            name: d.name,
            score: 0,
            maxScore: d.maxScore,
            comment: '具体评分理由'
          })),
          strengths: ['亮点1'],
          weaknesses: ['问题1（含是否超字数或空话扣分）'],
          lazyAgentExploit: '假如我是一个专钻字面空子的偷懒 Agent，拿到你的 Prompt 后我会这样合法偷懒：...',
          rewrittenPrompt: '改进示范（不超过字数上限）'
        },
        null,
        2
      )
    ]
      .filter(Boolean)
      .join('\n');

    return { systemPrompt, userPrompt };
  }

  function buildCombinedGeneratePrompt(reportText, originalTask, focusMode) {
    const { systemPrompt, userPrompt } = buildGenerateExamPrompts(reportText, originalTask, focusMode);
    return [
      systemPrompt,
      '额外要求（供网页聊天窗口直接使用）：请把最终结果放在唯一一个 ```json ... ``` 代码块中，严禁在 JSON 内写注释或尾随逗号，严禁改写原文引文。',
      '',
      userPrompt
    ].join('\n');
  }

  function buildCombinedGradeShortPrompt(exam, userAnswer) {
    const { systemPrompt, userPrompt } = buildGradeShortAnswerPrompts(exam, userAnswer);
    return [
      systemPrompt,
      '额外要求：请把最终评分 JSON 放在唯一一个 ```json ... ``` 代码块中，不要写额外解释。',
      '',
      userPrompt
    ].join('\n');
  }

  function buildCombinedGradeWritingPrompt(exam, userPromptText) {
    const { systemPrompt, userPrompt } = buildGradePromptWritingPrompts(exam, userPromptText);
    return [
      systemPrompt,
      '额外要求：请把最终评分 JSON 放在唯一一个 ```json ... ``` 代码块中，不要写额外解释。',
      '',
      userPrompt
    ].join('\n');
  }

  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

  function normalizeOptionItem(opt, idx) {
    const fallbackKey = LETTERS[idx] || String(idx + 1);
    if (opt && typeof opt === 'object') {
      const rawKey = String(opt.key || opt.label || fallbackKey).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const text = String(opt.text != null ? opt.text : (opt.content != null ? opt.content : '')).trim();
      return { key: rawKey || fallbackKey, text };
    }
    const str = String(opt || '').trim();
    const m = str.match(/^([A-Fa-f])[.、．:：\s]+([\s\S]+)$/);
    if (m) {
      return { key: m[1].toUpperCase(), text: m[2].trim() };
    }
    return { key: fallbackKey, text: str };
  }

  function normalizeSingleAnswer(ans, options) {
    if (typeof ans === 'number' && Number.isInteger(ans)) {
      return (options[ans] && options[ans].key) || LETTERS[ans] || 'A';
    }
    const s = String(ans || '').trim().toUpperCase();
    if (/^[0-5]$/.test(s)) {
      const idx = Number(s);
      return (options[idx] && options[idx].key) || LETTERS[idx] || 'A';
    }
    const m = s.match(/[A-F]/);
    return m ? m[0] : s;
  }

  function normalizeMultiAnswers(ans, options) {
    let arr = [];
    if (Array.isArray(ans)) {
      arr = ans;
    } else if (typeof ans === 'string') {
      const matches = ans.toUpperCase().match(/[A-F]/g);
      if (matches) arr = matches;
      else arr = ans.split(/[,，、\s]+/).filter(Boolean);
    } else if (typeof ans === 'number') {
      arr = [ans];
    }
    const set = new Set();
    arr.forEach((item) => {
      const k = normalizeSingleAnswer(item, options);
      if (k) set.add(k);
    });
    return Array.from(set);
  }

  function normalizeExternalExamJson(rawObj, fallbackReportText, fallbackOriginalTask) {
    if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
      throw new Error('试卷 JSON 必须是一个对象（以 "{" 开头）。');
    }

    const reportText = String(
      (fallbackReportText && fallbackReportText.trim()) ||
        (typeof rawObj.reportText === 'string' && rawObj.reportText.trim()) ||
        ''
    ).trim();

    if (!reportText) {
      throw new Error('缺少报告原文：请先在上方粘贴报告原文，或在导入的 JSON 中包含 reportText 字段。');
    }

    const originalTask = String(
      (fallbackOriginalTask && fallbackOriginalTask.trim()) ||
        (typeof rawObj.originalTask === 'string' && rawObj.originalTask.trim()) ||
        ''
    ).trim();

    const singleChoices = (Array.isArray(rawObj.singleChoices) ? rawObj.singleChoices : [])
      .map((q, i) => {
        if (!q || typeof q !== 'object') return null;
        const options = (Array.isArray(q.options) ? q.options : []).map(normalizeOptionItem);
        return {
          id: String(q.id || `s${i + 1}`),
          score: Number(q.score) || 4,
          trapType: q.trapType ? String(q.trapType) : '',
          prompt: String(q.prompt || ''),
          options,
          answer: normalizeSingleAnswer(q.answer, options),
          evidenceQuote: String(q.evidenceQuote || ''),
          explanation: String(q.explanation || '')
        };
      })
      .filter(Boolean);

    const multiChoices = (Array.isArray(rawObj.multiChoices) ? rawObj.multiChoices : [])
      .map((q, i) => {
        if (!q || typeof q !== 'object') return null;
        const options = (Array.isArray(q.options) ? q.options : []).map(normalizeOptionItem);
        return {
          id: String(q.id || `m${i + 1}`),
          score: Number(q.score) || 8,
          trapType: q.trapType ? String(q.trapType) : '',
          prompt: String(q.prompt || ''),
          options,
          answers: normalizeMultiAnswers(q.answers != null ? q.answers : q.answer, options),
          evidenceQuote: String(q.evidenceQuote || ''),
          explanation: String(q.explanation || '')
        };
      })
      .filter(Boolean);

    const rawRh = rawObj.riskHighlight && typeof rawObj.riskHighlight === 'object' ? rawObj.riskHighlight : {};
    const candidates = (Array.isArray(rawRh.candidates) ? rawRh.candidates : [])
      .map((c, i) => {
        if (!c || typeof c !== 'object') return null;
        return {
          id: String(c.id || `r${i + 1}`),
          quote: String(c.quote || ''),
          isRisk: Boolean(c.isRisk),
          label: String(c.label || ''),
          reason: String(c.reason || '')
        };
      })
      .filter((c) => c && c.quote.trim());

    const rawSa = rawObj.shortAnswer && typeof rawObj.shortAnswer === 'object' ? rawObj.shortAnswer : {};
    const rawPw = rawObj.promptWriting && typeof rawObj.promptWriting === 'object' ? rawObj.promptWriting : {};

    const hasAnyQuestion =
      singleChoices.length > 0 ||
      multiChoices.length > 0 ||
      candidates.length > 0 ||
      Boolean(rawSa.prompt) ||
      Boolean(rawPw.prompt);

    if (!hasAnyQuestion) {
      throw new Error('未在 JSON 中检测到有效题目（singleChoices / multiChoices / riskHighlight / shortAnswer / promptWriting 均为空）。');
    }

    const totalScore =
      singleChoices.reduce((a, b) => a + b.score, 0) +
      multiChoices.reduce((a, b) => a + b.score, 0) +
      (Number(rawRh.score) || 10) +
      (Number(rawSa.score) || 10) +
      (Number(rawPw.score) || 60);

    const exam = {
      id: rawObj.id ? String(rawObj.id) : `custom-${Date.now()}`,
      title: String(rawObj.title || '自定义 AI 报告阅读卷').slice(0, 60),
      subtitle: String(rawObj.subtitle || '根据粘贴的真实报告生成'),
      category: String(rawObj.category || '自定义生成'),
      difficulty: String(rawObj.difficulty || '中等'),
      sourceNote: String(rawObj.sourceNote || `免 Key 导入/生成 · ${new Date().toLocaleDateString('zh-CN')}`),
      tags: Array.isArray(rawObj.tags) ? rawObj.tags.slice(0, 4).map(String) : ['自定义'],
      metaDuration: String(rawObj.metaDuration || '未标注'),
      totalScore: totalScore || 100,
      originalTask,
      reportText,
      singleChoices,
      multiChoices,
      riskHighlight: {
        score: Number(rawRh.score) || 10,
        prompt: String(rawRh.prompt || '请找出报告中最需要二次核验、存在风险/未闭环或表述失真的语句。'),
        candidates
      },
      shortAnswer: {
        score: Number(rawSa.score) || 10,
        prompt: String(rawSa.prompt || '请指出本报告中需要二次核验的盲区。'),
        rubric: Array.isArray(rawSa.rubric)
          ? rawSa.rubric.map((r) => ({
              point: String((r && r.point) || '采分点'),
              maxScore: Number((r && r.maxScore) || 0),
              criteria: String((r && r.criteria) || '')
            }))
          : [],
        referenceAnswer: String(rawSa.referenceAnswer || '')
      },
      promptWriting: {
        score: Number(rawPw.score) || 60,
        maxChars: Number(rawPw.maxChars) || 200,
        prompt: String(rawPw.prompt || '请写一段约束 Prompt 防止同类问题再次发生。'),
        dimensions: Array.isArray(rawPw.dimensions)
          ? rawPw.dimensions.map((d) => ({
              name: String((d && d.name) || '评分维度'),
              maxScore: Number((d && d.maxScore) || 15),
              criteria: String((d && d.criteria) || '')
            }))
          : [],
        referencePrompt: String(rawPw.referencePrompt || '')
      }
    };

    verifyExamQuotes(exam);
    return exam;
  }

  const api = {
    extractJsonObject,
    quoteExistsInText,
    verifyExamQuotes,
    buildGenerateExamPrompts,
    buildGradeShortAnswerPrompts,
    buildGradePromptWritingPrompts,
    buildCombinedGeneratePrompt,
    buildCombinedGradeShortPrompt,
    buildCombinedGradeWritingPrompt,
    normalizeExternalExamJson
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.AIExamPrompts = api;
})(typeof window !== 'undefined' ? window : globalThis);
