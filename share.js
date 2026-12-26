(function (global) {
  'use strict';

  const LOGICAL_WIDTH = 820;
  const PAD_X = 44;
  const CONTENT_W = LOGICAL_WIDTH - PAD_X * 2;
  const MAX_CANVAS_PIXELS_H = 14800;

  const FONT_SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif';
  const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  function fontSpec(size, weight, mono) {
    return `${weight || 400} ${size}px ${mono ? FONT_MONO : FONT_SANS}`;
  }

  function cleanTextForCanvas(s) {
    return String(s || '')
      .replace(/\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/gi, (_, label, url) => {
        const isMd = /\.(md|markdown)(?:$|[?#])/i.test(url);
        return isMd ? `[M↓ ${label}]` : `[文件 ${label}]`;
      })
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi, '$1')
      .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/~~([^~\n]+)~~/g, '$1')
      .replace(/file:\/\/\/\S+/gi, '[本地文件路径]');
  }

  function classifyTraceLine(line) {
    const t = String(line || '').trim();
    if (!t) return null;
    if (t.length > 180 && t.includes('。')) return null;
    let cat = null;
    if (/^(?:Worked|Thought|Thinking)\s+for\s+\S+/i.test(t) || /^Timed\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b/i.test(t)) {
      cat = 'Meta';
    } else if (/^(?:A?nalyzed|Viewed|Searched|Listed|Explored)\s+\S+/i.test(t)) {
      cat = 'Analyzed';
    } else if (/^Ran\s+\S+/i.test(t)) {
      cat = 'Ran';
    } else if (/^Created\s+\S+/i.test(t)) {
      cat = 'Created';
    } else if (/^Edited\s+\S+/i.test(t)) {
      cat = 'Edited';
    } else if (/^Deleted\s+\S+/i.test(t)) {
      cat = 'Deleted';
    } else if (/^(?:Used tool:|Called tool:|Tool call:|Invoked)\s*\S+/i.test(t)) {
      cat = 'Tool';
    } else if (/^(?:思考过程|执行过程|已分析|已读取|已运行|已创建|已编辑|调用工具)[:：\s]+\S+/.test(t)) {
      cat = 'Trace';
    }
    if (!cat) return null;
    return { cat, isError: /Exited with code\s+[1-9]\d*/i.test(t) };
  }

  function isTableSepLine(line) {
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

  function drawRoundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function fillRoundRect(ctx, x, y, w, h, r, fill, stroke, lineWidth) {
    drawRoundRect(ctx, x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth || 1;
      ctx.stroke();
    }
  }

  function wrapParagraph(ctx, text, maxWidth) {
    const cleaned = String(text || '');
    if (!cleaned) return [''];
    const lines = [];
    const rawLines = cleaned.split(/\r?\n/);

    for (let r = 0; r < rawLines.length; r++) {
      const rl = rawLines[r];
      if (!rl) {
        lines.push('');
        continue;
      }
      let cur = '';
      for (const ch of Array.from(rl)) {
        const next = cur + ch;
        if (ctx.measureText(next).width > maxWidth && cur.length > 0) {
          lines.push(cur);
          cur = ch;
        } else {
          cur = next;
        }
      }
      if (cur) lines.push(cur);
    }
    return lines;
  }

  function parseReportBlocks(reportText) {
    const lines = String(reportText || '').split(/\r?\n/);
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const t = line.trim();
      if (!t) {
        i++;
        continue;
      }

      // Code fence
      if (/^```/.test(t)) {
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        blocks.push({ type: 'code', text: buf.join('\n') });
        continue;
      }

      // Table
      if (line.includes('|') && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        const headers = splitTableRow(line).map(cleanTextForCanvas);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]).map(cleanTextForCanvas));
          i++;
        }
        blocks.push({ type: 'table', headers, rows });
        continue;
      }

      // Divider
      if (/^(\s*[-*_]\s*){3,}$/.test(t)) {
        blocks.push({ type: 'hr' });
        i++;
        continue;
      }

      // Heading
      const h = t.match(/^#{1,4}\s+(.*)$/);
      if (h) {
        blocks.push({ type: 'heading', text: cleanTextForCanvas(h[1]) });
        i++;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(t)) {
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          buf.push(cleanTextForCanvas(lines[i].trim().replace(/^>\s?/, '')));
          i++;
        }
        blocks.push({ type: 'quote', text: buf.join('\n') });
        continue;
      }

      // Unordered list
      if (/^(\s*)[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)[-*+]\s+(.*)$/);
          if (!m) break;
          items.push({ nested: m[1].length >= 2, text: cleanTextForCanvas(m[2]) });
          i++;
        }
        blocks.push({ type: 'ul', items });
        continue;
      }

      // Ordered list
      if (/^(\s*)\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)(\d+)\.\s+(.*)$/);
          if (!m) break;
          items.push({ num: m[2], nested: m[1].length >= 2, text: cleanTextForCanvas(m[3]) });
          i++;
        }
        blocks.push({ type: 'ol', items });
        continue;
      }

      // Trace block (>=2 lines collapse to 1 compact pill)
      if (classifyTraceLine(line)) {
        let j = i;
        let lastEnd = i;
        let count = 0;
        let errs = 0;
        while (j < lines.length) {
          const cur = lines[j];
          if (!cur.trim()) { j++; continue; }
          const c = classifyTraceLine(cur);
          if (!c) break;
          count++;
          if (c.isError) errs++;
          j++;
          lastEnd = j;
        }
        if (count >= 2) {
          blocks.push({ type: 'trace', count, errs });
          i = lastEnd;
          continue;
        }
      }

      // Paragraph
      blocks.push({ type: 'p', text: cleanTextForCanvas(line) });
      i++;
    }

    return blocks;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function paintExamLayout(ctx, exam, prog, scores, opts, dryRun) {
    const mode = opts.mode === 'result' ? 'result' : 'blank';
    const includeReport = opts.includeReport !== false;
    const isResult = mode === 'result';

    let y = 0;

    const text = (str, x, ty, maxW, size, weight, color, lineH, mono) => {
      ctx.font = fontSpec(size, weight, mono);
      const lines = wrapParagraph(ctx, str, maxW);
      if (!dryRun) {
        ctx.fillStyle = color;
        ctx.textBaseline = 'top';
        for (let idx = 0; idx < lines.length; idx++) {
          ctx.fillText(lines[idx], x, ty + idx * lineH);
        }
      }
      return lines.length * lineH;
    };

    const drawSectionHeader = (title, rightLabel) => {
      if (!dryRun) {
        ctx.fillStyle = '#0f172a';
        fillRoundRect(ctx, PAD_X, y + 3, 4, 18, 2, '#2563eb');
        ctx.font = fontSpec(16, 700, false);
        ctx.textBaseline = 'top';
        ctx.fillText(title, PAD_X + 12, y);
        if (rightLabel) {
          ctx.font = fontSpec(12.5, 600, false);
          const rw = ctx.measureText(rightLabel).width;
          fillRoundRect(ctx, PAD_X + CONTENT_W - rw - 16, y - 1, rw + 16, 23, 11, '#eff6ff', '#bfdbfe');
          ctx.fillStyle = '#1d4ed8';
          ctx.fillText(rightLabel, PAD_X + CONTENT_W - rw - 8, y + 3.5);
        }
      }
      y += 32;
    };

    // 1. 顶部卷头卡片
    const headerPad = 28;
    const titleMaxW = isResult ? CONTENT_W - 180 : CONTENT_W - 20;
    ctx.font = fontSpec(22, 800, false);
    const titleLines = wrapParagraph(ctx, cleanTextForCanvas(exam.title || 'AI Agent 执行报告阅读卷'), titleMaxW);
    ctx.font = fontSpec(13, 400, false);
    const subLines = exam.subtitle ? wrapParagraph(ctx, cleanTextForCanvas(exam.subtitle), titleMaxW) : [];
    const headerH = Math.max(
      isResult ? 132 : 112,
      headerPad + 28 + titleLines.length * 30 + (subLines.length ? subLines.length * 20 + 6 : 0) + 26 + 20
    );

    if (!dryRun) {
      fillRoundRect(ctx, 0, 0, LOGICAL_WIDTH, headerH, 0, '#0f172a');
      fillRoundRect(ctx, PAD_X, headerPad, 74, 22, 5, '#2563eb');
      ctx.font = fontSpec(11.5, 700, false);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'top';
      ctx.fillText('语文 2036', PAD_X + 10, headerPad + 4);

      const modeBadge = isResult ? '成绩单与解析' : '挑战试卷';
      fillRoundRect(ctx, PAD_X + 82, headerPad, 88, 22, 5, 'rgba(255,255,255,0.14)');
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(modeBadge, PAD_X + 94, headerPad + 4);

      let hy = headerPad + 32;
      ctx.font = fontSpec(22, 800, false);
      ctx.fillStyle = '#f8fafc';
      titleLines.forEach((ln) => {
        ctx.fillText(ln, PAD_X, hy);
        hy += 30;
      });

      if (subLines.length) {
        hy += 2;
        ctx.font = fontSpec(13, 400, false);
        ctx.fillStyle = '#cbd5e1';
        subLines.forEach((ln) => {
          ctx.fillText(ln, PAD_X, hy);
          hy += 20;
        });
      }

      const tags = (exam.tags || []).slice(0, 4);
      let tx = PAD_X;
      const tagY = headerH - 36;
      ctx.font = fontSpec(11, 500, false);
      tags.forEach((tg) => {
        const tw = ctx.measureText(tg).width + 14;
        fillRoundRect(ctx, tx, tagY, tw, 20, 4, 'rgba(148,163,184,0.2)');
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(tg, tx + 7, tagY + 4);
        tx += tw + 6;
      });

      if (isResult) {
        const bx = LOGICAL_WIDTH - PAD_X - 150;
        const by = 24;
        fillRoundRect(ctx, bx, by, 150, headerH - 48, 12, 'rgba(30,41,59,0.95)', '#38bdf8', 1.5);
        ctx.font = fontSpec(12, 600, false);
        ctx.fillStyle = '#94a3b8';
        ctx.fillText('综合得分', bx + 48, by + 16);
        ctx.font = fontSpec(34, 800, false);
        ctx.fillStyle = '#38bdf8';
        const scoreStr = String(scores.total);
        const sw = ctx.measureText(scoreStr).width;
        ctx.fillText(scoreStr, bx + (150 - sw) / 2 - 14, by + 36);
        ctx.font = fontSpec(13, 600, false);
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(`/ ${scores.maxTotal}`, bx + (150 - sw) / 2 + sw - 10, by + 54);
        ctx.font = fontSpec(11, 500, false);
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(`用时 ${formatDuration(prog.timerSeconds || 0)}`, bx + 42, by + headerH - 72);
      }
    }

    y = headerH + 26;

    // 2. 阅读材料原文（可选）
    if (includeReport) {
      drawSectionHeader('阅读材料 · AI 执行报告原文', exam.metaDuration || '');
      const blocks = parseReportBlocks(exam.reportText || '');
      const boxPad = 18;
      const innerW = CONTENT_W - boxPad * 2;
      const boxStartY = y;

      // 内部渲染 helper（在报告卡片内留出白底边框）
      let ry = y + boxPad;
      const drawReportContent = (onlyMeasure) => {
        let cy = boxStartY + boxPad;
        const drawT = (str, x, w, sz, wt, col, lh, mono) => {
          ctx.font = fontSpec(sz, wt, mono);
          const lns = wrapParagraph(ctx, str, w);
          if (!onlyMeasure) {
            ctx.fillStyle = col;
            ctx.textBaseline = 'top';
            lns.forEach((ln, idx) => ctx.fillText(ln, x, cy + idx * lh));
          }
          cy += lns.length * lh;
        };

        for (let bi = 0; bi < blocks.length; bi++) {
          const b = blocks[bi];
          if (b.type === 'trace') {
            if (!onlyMeasure) {
              fillRoundRect(ctx, PAD_X + boxPad, cy, innerW, 28, 6, '#f1f5f9', '#cbd5e1');
              ctx.font = fontSpec(12, 600, false);
              ctx.fillStyle = b.errs > 0 ? '#b91c1c' : '#475569';
              ctx.textBaseline = 'top';
              const label = `已自动折叠 ${b.count} 条执行/思考过程日志${b.errs > 0 ? `（含 ${b.errs} 次失败退出）` : ''}`;
              ctx.fillText(label, PAD_X + boxPad + 12, cy + 7);
            }
            cy += 36;
          } else if (b.type === 'hr') {
            if (!onlyMeasure) {
              ctx.strokeStyle = '#dfe5ec';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(PAD_X + boxPad, cy + 6);
              ctx.lineTo(PAD_X + boxPad + innerW, cy + 6);
              ctx.stroke();
            }
            cy += 14;
          } else if (b.type === 'heading') {
            cy += 4;
            drawT(b.text, PAD_X + boxPad, innerW, 13.8, 700, '#0f172a', 22, false);
            cy += 4;
          } else if (b.type === 'code') {
            ctx.font = fontSpec(11.5, 400, true);
            const cLines = wrapParagraph(ctx, b.text, innerW - 20);
            const ch = cLines.length * 18 + 16;
            if (!onlyMeasure) {
              fillRoundRect(ctx, PAD_X + boxPad, cy, innerW, ch, 6, '#f1f5f9', '#dfe5ec');
              ctx.fillStyle = '#0f172a';
              ctx.textBaseline = 'top';
              cLines.forEach((ln, idx) => ctx.fillText(ln, PAD_X + boxPad + 10, cy + 8 + idx * 18));
            }
            cy += ch + 8;
          } else if (b.type === 'quote') {
            ctx.font = fontSpec(12.2, 400, false);
            const qLines = wrapParagraph(ctx, b.text, innerW - 20);
            const qh = qLines.length * 20 + 12;
            if (!onlyMeasure) {
              fillRoundRect(ctx, PAD_X + boxPad, cy, innerW, qh, 4, '#f8fafc');
              fillRoundRect(ctx, PAD_X + boxPad, cy, 3, qh, 1, '#94a3b8');
              ctx.fillStyle = '#475569';
              ctx.textBaseline = 'top';
              qLines.forEach((ln, idx) => ctx.fillText(ln, PAD_X + boxPad + 12, cy + 6 + idx * 20));
            }
            cy += qh + 8;
          } else if (b.type === 'ul' || b.type === 'ol') {
            b.items.forEach((it) => {
              const indent = it.nested ? 18 : 0;
              const bullet = b.type === 'ol' ? `${it.num}.` : '•';
              if (!onlyMeasure) {
                ctx.font = fontSpec(12.6, 600, false);
                ctx.fillStyle = '#475569';
                ctx.textBaseline = 'top';
                ctx.fillText(bullet, PAD_X + boxPad + indent, cy);
              }
              drawT(it.text, PAD_X + boxPad + indent + 16, innerW - indent - 16, 12.6, 400, '#1f2937', 20, false);
              cy += 2;
            });
            cy += 5;
          } else if (b.type === 'table') {
            const cols = Math.max(b.headers.length, ...b.rows.map((r) => r.length), 1);
            const colW = innerW / cols;
            const cellPadX = 7;
            const cellPadY = 6;
            const drawRow = (cells, isHead) => {
              ctx.font = fontSpec(11.5, isHead ? 700 : 400, false);
              const wrappedCols = [];
              let maxLines = 1;
              for (let c = 0; c < cols; c++) {
                const wl = wrapParagraph(ctx, cells[c] || '', colW - cellPadX * 2);
                wrappedCols.push(wl);
                if (wl.length > maxLines) maxLines = wl.length;
              }
              const rh = maxLines * 17 + cellPadY * 2;
              if (!onlyMeasure) {
                ctx.fillStyle = isHead ? '#f1f5f9' : '#ffffff';
                ctx.fillRect(PAD_X + boxPad, cy, innerW, rh);
                ctx.strokeStyle = '#dfe5ec';
                ctx.lineWidth = 1;
                ctx.strokeRect(PAD_X + boxPad, cy, innerW, rh);
                for (let c = 0; c < cols; c++) {
                  const cx = PAD_X + boxPad + c * colW;
                  if (c > 0) {
                    ctx.beginPath();
                    ctx.moveTo(cx, cy);
                    ctx.lineTo(cx, cy + rh);
                    ctx.stroke();
                  }
                  ctx.fillStyle = isHead ? '#334155' : '#1f2937';
                  ctx.font = fontSpec(11.5, isHead ? 700 : 400, false);
                  ctx.textBaseline = 'top';
                  wrappedCols[c].forEach((ln, idx) => {
                    ctx.fillText(ln, cx + cellPadX, cy + cellPadY + idx * 17);
                  });
                }
              }
              cy += rh;
            };
            drawRow(b.headers, true);
            b.rows.forEach((r) => drawRow(r, false));
            cy += 10;
          } else {
            drawT(b.text, PAD_X + boxPad, innerW, 12.6, 400, '#1f2937', 21, false);
            cy += 5;
          }
        }
        return cy + boxPad - boxStartY;
      };

      const cardH = drawReportContent(true);
      if (!dryRun) {
        fillRoundRect(ctx, PAD_X, boxStartY, CONTENT_W, cardH, 10, '#ffffff', '#dfe5ec', 1);
        drawReportContent(false);
      }
      y = boxStartY + cardH + 24;
    }

    // 3. 单选题
    drawSectionHeader('一、信息核对单选（12 分）', isResult ? `${scores.singleScore} / ${scores.singleMax} 分` : '');
    (exam.singleChoices || []).forEach((q, idx) => {
      const picked = prog.single && prog.single[q.id];
      const qStart = y;
      const measureOrDraw = (onlyM) => {
        let cy = qStart + 14;
        const t = (str, x, w, sz, wt, col, lh) => {
          ctx.font = fontSpec(sz, wt, false);
          const lns = wrapParagraph(ctx, cleanTextForCanvas(str), w);
          if (!onlyM) {
            ctx.fillStyle = col;
            ctx.textBaseline = 'top';
            lns.forEach((ln, k) => ctx.fillText(ln, x, cy + k * lh));
          }
          cy += lns.length * lh;
        };
        t(`${idx + 1}. ${q.prompt}`, PAD_X + 16, CONTENT_W - 32, 13.2, 700, '#0f172a', 21);
        cy += 6;
        (q.options || []).forEach((o) => {
          const isAns = o.key === q.answer;
          const isWrongPick = isResult && picked === o.key && !isAns;
          const isRightHighlight = isResult && isAns;
          let bg = '#ffffff';
          let bd = '#e2e8f0';
          let col = '#1f2937';
          let prefix = `${o.key}. `;
          if (isRightHighlight) { bg = '#f0fdf4'; bd = '#86efac'; col = '#166534'; prefix = `✓ ${o.key}. `; }
          else if (isWrongPick) { bg = '#fef2f2'; bd = '#fca5a5'; col = '#991b1b'; prefix = `✗ ${o.key}. `; }
          ctx.font = fontSpec(12.4, 400, false);
          const optLns = wrapParagraph(ctx, cleanTextForCanvas(prefix + o.text), CONTENT_W - 52);
          const oh = optLns.length * 19 + 12;
          if (!onlyM) {
            fillRoundRect(ctx, PAD_X + 16, cy, CONTENT_W - 32, oh, 6, bg, bd, 1);
            ctx.fillStyle = col;
            ctx.textBaseline = 'top';
            optLns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 26, cy + 6 + k * 19));
          }
          cy += oh + 5;
        });
        if (isResult && q.explanation) {
          cy += 3;
          t(`解析：${q.explanation}`, PAD_X + 16, CONTENT_W - 32, 11.8, 400, '#475569', 18);
        }
        return cy + 12 - qStart;
      };
      const ch = measureOrDraw(true);
      if (!dryRun) {
        fillRoundRect(ctx, PAD_X, qStart, CONTENT_W, ch, 8, '#f8fafc', '#dfe5ec', 1);
        measureOrDraw(false);
      }
      y = qStart + ch + 10;
    });

    y += 12;

    // 4. 多选题
    drawSectionHeader('二、盲区审计多选（8 分）', isResult ? `${scores.multiScore} / ${scores.multiMax} 分` : '');
    (exam.multiChoices || []).forEach((q, idx) => {
      const pickedSet = new Set((prog.multi && prog.multi[q.id]) || []);
      const ansSet = new Set(q.answers || []);
      const qStart = y;
      const measureOrDraw = (onlyM) => {
        let cy = qStart + 14;
        const t = (str, x, w, sz, wt, col, lh) => {
          ctx.font = fontSpec(sz, wt, false);
          const lns = wrapParagraph(ctx, cleanTextForCanvas(str), w);
          if (!onlyM) {
            ctx.fillStyle = col;
            ctx.textBaseline = 'top';
            lns.forEach((ln, k) => ctx.fillText(ln, x, cy + k * lh));
          }
          cy += lns.length * lh;
        };
        t(`${idx + 1}. ${q.prompt}`, PAD_X + 16, CONTENT_W - 32, 13.2, 700, '#0f172a', 21);
        cy += 6;
        (q.options || []).forEach((o) => {
          const isAns = ansSet.has(o.key);
          const isPicked = pickedSet.has(o.key);
          let bg = '#ffffff';
          let bd = '#e2e8f0';
          let col = '#1f2937';
          let prefix = `☐ ${o.key}. `;
          if (isResult && isAns) { bg = '#f0fdf4'; bd = '#86efac'; col = '#166534'; prefix = `✓ ${o.key}. `; }
          else if (isResult && isPicked && !isAns) { bg = '#fef2f2'; bd = '#fca5a5'; col = '#991b1b'; prefix = `✗ ${o.key}. `; }
          ctx.font = fontSpec(12.4, 400, false);
          const optLns = wrapParagraph(ctx, cleanTextForCanvas(prefix + o.text), CONTENT_W - 52);
          const oh = optLns.length * 19 + 12;
          if (!onlyM) {
            fillRoundRect(ctx, PAD_X + 16, cy, CONTENT_W - 32, oh, 6, bg, bd, 1);
            ctx.fillStyle = col;
            ctx.textBaseline = 'top';
            optLns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 26, cy + 6 + k * 19));
          }
          cy += oh + 5;
        });
        if (isResult && q.explanation) {
          cy += 3;
          t(`答案：${(q.answers || []).join('、')} · ${q.explanation}`, PAD_X + 16, CONTENT_W - 32, 11.8, 400, '#475569', 18);
        }
        return cy + 12 - qStart;
      };
      const ch = measureOrDraw(true);
      if (!dryRun) {
        fillRoundRect(ctx, PAD_X, qStart, CONTENT_W, ch, 8, '#f8fafc', '#dfe5ec', 1);
        measureOrDraw(false);
      }
      y = qStart + ch + 18;
    });

    // 5. 风险句划线
    const rh = exam.riskHighlight || { score: 10, prompt: '', candidates: [] };
    drawSectionHeader('三、原文风险句划线（10 分）', isResult ? `${scores.riskScore} / ${scores.riskMax} 分` : '');
    y += text(cleanTextForCanvas(rh.prompt || ''), PAD_X, y, CONTENT_W, 12.6, 600, '#334155', 20, false) + 8;
    const pickedRisks = new Set(prog.risks || []);
    (rh.candidates || []).forEach((c) => {
      const picked = pickedRisks.has(c.id);
      let bg = '#f8fafc';
      let bd = '#dfe5ec';
      let badge = '';
      if (isResult) {
        if (picked && c.isRisk) { bg = '#f0fdf4'; bd = '#86efac'; badge = '【命中风险】'; }
        else if (!picked && c.isRisk) { bg = '#fff7ed'; bd = '#fdba74'; badge = '【漏找风险】'; }
        else if (picked && !c.isRisk) { bg = '#fef2f2'; bd = '#fca5a5'; badge = '【误判】'; }
        else { badge = '【正常事实】'; }
      }
      const lineStr = `${badge ? badge + ' ' : '☐ '}「${cleanTextForCanvas(c.quote)}」`;
      ctx.font = fontSpec(12.2, 400, false);
      const qLns = wrapParagraph(ctx, lineStr, CONTENT_W - 28);
      const rLns = isResult && c.reason ? wrapParagraph(ctx, cleanTextForCanvas(`${c.label || ''}：${c.reason}`), CONTENT_W - 28) : [];
      const ch = qLns.length * 19 + (rLns.length ? rLns.length * 17 + 6 : 0) + 16;
      if (!dryRun) {
        fillRoundRect(ctx, PAD_X, y, CONTENT_W, ch, 6, bg, bd, 1);
        ctx.fillStyle = '#1f2937';
        ctx.font = fontSpec(12.2, 500, false);
        ctx.textBaseline = 'top';
        qLns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 14, y + 8 + k * 19));
        if (rLns.length) {
          ctx.fillStyle = '#475569';
          ctx.font = fontSpec(11.4, 400, false);
          rLns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 14, y + 8 + qLns.length * 19 + 4 + k * 17));
        }
      }
      y += ch + 6;
    });

    y += 14;

    // 6. 批判性审计简答
    const sa = exam.shortAnswer || { score: 10, prompt: '', rubric: [] };
    drawSectionHeader(
      '四、批判性审计简答（10 分）',
      isResult && scores.shortScore != null ? `${scores.shortScore} / ${scores.shortMax} 分` : ''
    );
    const saStart = y;
    const drawSa = (onlyM) => {
      let cy = saStart + 14;
      const t = (str, sz, wt, col, lh) => {
        ctx.font = fontSpec(sz, wt, false);
        const lns = wrapParagraph(ctx, cleanTextForCanvas(str), CONTENT_W - 32);
        if (!onlyM) {
          ctx.fillStyle = col;
          ctx.textBaseline = 'top';
          lns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 16, cy + k * lh));
        }
        cy += lns.length * lh;
      };
      t(sa.prompt || '', 13, 600, '#0f172a', 20);
      if (isResult) {
        if (prog.shortAnswerText && prog.shortAnswerText.trim()) {
          cy += 8;
          t(`考生作答：${prog.shortAnswerText.trim().slice(0, 260)}`, 12, 400, '#334155', 18);
        }
        if (prog.shortGrade && prog.shortGrade.overallFeedback) {
          cy += 6;
          t(`AI 总评：${prog.shortGrade.overallFeedback}`, 12, 500, '#1d4ed8', 18);
        }
      } else {
        cy += 10;
        if (!onlyM) {
          ctx.strokeStyle = '#cbd5e1';
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(PAD_X + 16, cy + 12);
          ctx.lineTo(PAD_X + CONTENT_W - 16, cy + 12);
          ctx.moveTo(PAD_X + 16, cy + 36);
          ctx.lineTo(PAD_X + CONTENT_W - 16, cy + 36);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        cy += 44;
      }
      return cy + 12 - saStart;
    };
    const saH = drawSa(true);
    if (!dryRun) {
      fillRoundRect(ctx, PAD_X, saStart, CONTENT_W, saH, 8, '#f8fafc', '#dfe5ec', 1);
      drawSa(false);
    }
    y = saStart + saH + 18;

    // 7. Prompt 约束写作
    const pw = exam.promptWriting || { score: 60, maxChars: 200, prompt: '', dimensions: [] };
    drawSectionHeader(
      `五、写作：Prompt 约束指令（${pw.score || 60} 分）`,
      isResult && scores.promptScore != null ? `${scores.promptScore} / ${scores.promptMax} 分` : `≤ ${pw.maxChars || 200} 字`
    );
    const pwStart = y;
    const drawPw = (onlyM) => {
      let cy = pwStart + 14;
      const t = (str, x, w, sz, wt, col, lh) => {
        ctx.font = fontSpec(sz, wt, false);
        const lns = wrapParagraph(ctx, cleanTextForCanvas(str), w);
        if (!onlyM) {
          ctx.fillStyle = col;
          ctx.textBaseline = 'top';
          lns.forEach((ln, k) => ctx.fillText(ln, x, cy + k * lh));
        }
        cy += lns.length * lh;
      };
      t(pw.prompt || '', PAD_X + 16, CONTENT_W - 32, 13, 600, '#0f172a', 20);
      if (isResult && prog.promptGrade) {
        const g = prog.promptGrade;
        cy += 8;
        if (Array.isArray(g.dimensions)) {
          g.dimensions.forEach((d) => {
            t(`• ${d.name}：${d.score}/${d.maxScore} — ${d.comment || ''}`, PAD_X + 16, CONTENT_W - 32, 11.8, 400, '#334155', 18);
          });
        }
        if (g.lazyAgentExploit) {
          cy += 10;
          ctx.font = fontSpec(11.8, 400, false);
          const exLns = wrapParagraph(ctx, cleanTextForCanvas(g.lazyAgentExploit), CONTENT_W - 60);
          const eh = 26 + exLns.length * 18 + 12;
          if (!onlyM) {
            fillRoundRect(ctx, PAD_X + 16, cy, CONTENT_W - 32, eh, 8, '#1f2937');
            fillRoundRect(ctx, PAD_X + 16, cy, 4, eh, 2, '#f59e0b');
            ctx.fillStyle = '#fbbf24';
            ctx.font = fontSpec(12, 700, false);
            ctx.textBaseline = 'top';
            ctx.fillText('偷懒 Agent 钻空子演示', PAD_X + 28, cy + 9);
            ctx.fillStyle = '#f3f4f6';
            ctx.font = fontSpec(11.8, 400, false);
            exLns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 28, cy + 29 + k * 18));
          }
          cy += eh + 8;
        }
        if (g.rewrittenPrompt) {
          ctx.font = fontSpec(11.8, 400, false);
          const rwLns = wrapParagraph(ctx, cleanTextForCanvas(g.rewrittenPrompt), CONTENT_W - 56);
          const rh2 = 24 + rwLns.length * 18 + 12;
          if (!onlyM) {
            fillRoundRect(ctx, PAD_X + 16, cy, CONTENT_W - 32, rh2, 8, '#f0fdf4', '#86efac', 1);
            ctx.fillStyle = '#15803d';
            ctx.font = fontSpec(12, 700, false);
            ctx.textBaseline = 'top';
            ctx.fillText('高分改写示范', PAD_X + 28, cy + 8);
            ctx.fillStyle = '#166534';
            ctx.font = fontSpec(11.8, 400, false);
            rwLns.forEach((ln, k) => ctx.fillText(ln, PAD_X + 28, cy + 27 + k * 18));
          }
          cy += rh2 + 6;
        }
      } else if (isResult && prog.promptText) {
        cy += 8;
        t(`考生提交：${prog.promptText}`, PAD_X + 16, CONTENT_W - 32, 12, 400, '#334155', 18);
      } else {
        cy += 10;
        if (!onlyM) {
          fillRoundRect(ctx, PAD_X + 16, cy, CONTENT_W - 32, 58, 6, '#ffffff', '#cbd5e1', 1);
          ctx.font = fontSpec(11.5, 400, false);
          ctx.fillStyle = '#94a3b8';
          ctx.textBaseline = 'top';
          ctx.fillText('（请在此处作答：要求可执行、无歧义、能堵住 Agent 偷懒与自证退路）', PAD_X + 26, cy + 20);
        }
        cy += 64;
      }
      return cy + 12 - pwStart;
    };
    const pwH = drawPw(true);
    if (!dryRun) {
      fillRoundRect(ctx, PAD_X, pwStart, CONTENT_W, pwH, 8, '#f8fafc', '#dfe5ec', 1);
      drawPw(false);
    }
    y = pwStart + pwH + 24;

    // 8. 页脚
    const footerH = 44;
    if (!dryRun) {
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD_X, y);
      ctx.lineTo(PAD_X + CONTENT_W, y);
      ctx.stroke();
      ctx.font = fontSpec(11.5, 600, false);
      ctx.fillStyle = '#64748b';
      ctx.textBaseline = 'top';
      ctx.fillText('AI Agent 执行报告 · 语文阅读理解', PAD_X, y + 14);
      const site = 'vrytfmcat.github.io/ai-report-reading-comprehension';
      ctx.font = fontSpec(11.5, 400, true);
      const sw = ctx.measureText(site).width;
      ctx.fillText(site, PAD_X + CONTENT_W - sw, y + 14);
    }
    return y + footerH;
  }

  function renderExamShareCanvas(exam, prog, scores, options) {
    const opts = options || {};
    const makeCanvas =
      typeof opts.createCanvas === 'function'
        ? opts.createCanvas
        : () => document.createElement('canvas');

    const measureCanvas = makeCanvas();
    measureCanvas.width = LOGICAL_WIDTH;
    measureCanvas.height = 200;
    const mctx = measureCanvas.getContext('2d');

    const logicalHeight = Math.ceil(paintExamLayout(mctx, exam, prog || {}, scores || {}, opts, true));
    let dpr = 2;
    if (logicalHeight * dpr > MAX_CANVAS_PIXELS_H) dpr = 1.5;
    if (logicalHeight * dpr > MAX_CANVAS_PIXELS_H) dpr = 1;
    const clampedLogicalH = Math.min(logicalHeight, Math.floor(MAX_CANVAS_PIXELS_H / dpr));

    const canvas = makeCanvas();
    canvas.width = Math.round(LOGICAL_WIDTH * dpr);
    canvas.height = Math.round(clampedLogicalH * dpr);
    const ctx = canvas.getContext('2d');
    if (typeof ctx.scale === 'function') ctx.scale(dpr, dpr);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, LOGICAL_WIDTH, clampedLogicalH);
    paintExamLayout(ctx, exam, prog || {}, scores || {}, opts, false);

    return {
      canvas,
      width: canvas.width,
      height: canvas.height,
      dpr,
      logicalHeight: clampedLogicalH,
      truncated: clampedLogicalH < logicalHeight
    };
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      if (typeof canvas.toBlob !== 'function') {
        reject(new Error('当前环境不支持 canvas.toBlob'));
        return;
      }
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('生成 PNG Blob 失败'));
      }, 'image/png');
    });
  }

  async function downloadCanvasPng(canvas, filename) {
    const blob = await canvasToBlob(canvas);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'ai-report-exam.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return blob;
  }

  async function copyCanvasPng(canvas) {
    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
      throw new Error('当前浏览器环境不支持直接复制图片，请点击「下载 PNG 图片」');
    }
    const blob = await canvasToBlob(canvas);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return blob;
  }

  const api = {
    cleanTextForCanvas,
    parseReportBlocks,
    renderExamShareCanvas,
    canvasToBlob,
    downloadCanvasPng,
    copyCanvasPng
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.AIExamShare = api;
})(typeof window !== 'undefined' ? window : globalThis);
