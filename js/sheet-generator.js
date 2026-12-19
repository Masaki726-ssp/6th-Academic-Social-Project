/**
 * ============================================================================
 * js/sheet-generator.js
 * ระบบออกแบบและสร้างกระดาษคำตอบ OMR มาตรฐาน A4 / A5 (2 ชุดต่อหน้า)
 * พิกัดวงกลมคำนวณด้วยฟังก์ชัน computeOMRLayout() ชุดเดียวกับ js/omr.js 100%
 * ============================================================================
 */

(function (global) {
  'use strict';

  const CHOICE_LABELS = {
    TH: ['ก', 'ข', 'ค', 'ง', 'จ'],
    EN: ['A', 'B', 'C', 'D', 'E']
  };

  /**
   * คำนวณพิกัด Normalized (0..1) อ้างอิงจากจุดศูนย์กลางของมาร์กเกอร์สี่เหลี่ยมสีดำ 4 มุม
   */
  function computeOMRLayout(opts) {
    const paperSize = opts.paperSize === 'A5' ? 'A5' : 'A4';
    const totalQuestions = Math.max(1, Math.min(100, parseInt(opts.totalQuestions, 10) || 40));
    const choicesPerQuestion = parseInt(opts.choicesPerQuestion, 10) === 5 ? 5 : 4;
    const choiceStyle = opts.choiceStyle === 'EN' ? 'EN' : 'TH';
    const idDigits = Math.max(2, Math.min(6, parseInt(opts.idDigits, 10) || 5));
    const choiceLabels = CHOICE_LABELS[choiceStyle].slice(0, choicesPerQuestion);

    const pageW = paperSize === 'A5' ? 148.5 : 210;
    const pageH = paperSize === 'A5' ? 210 : 297;
    const scale = paperSize === 'A5' ? 0.707 : 1.0;

    const quietZone = 4.5 * scale;
    const markerSize = 9.5 * scale;
    const margin = 8.5 * scale;

    const markers = {
      tl: { cx: margin + markerSize / 2, cy: margin + markerSize / 2, x: margin, y: margin, size: markerSize },
      tr: { cx: pageW - margin - markerSize / 2, cy: margin + markerSize / 2, x: pageW - margin - markerSize, y: margin, size: markerSize },
      bl: { cx: margin + markerSize / 2, cy: pageH - margin - markerSize / 2, x: margin, y: pageH - margin - markerSize, size: markerSize },
      br: { cx: pageW - margin - markerSize / 2, cy: pageH - margin - markerSize / 2, x: pageW - margin - markerSize, y: pageH - margin - markerSize, size: markerSize }
    };

    const frame = {
      x: markers.tl.cx,
      y: markers.tl.cy,
      w: markers.tr.cx - markers.tl.cx,
      h: markers.bl.cy - markers.tl.cy
    };

    const toNormX = (mmX) => (mmX - frame.x) / frame.w;
    const toNormY = (mmY) => (mmY - frame.y) / frame.h;

    const contentLeft = margin + markerSize + quietZone;
    const contentRight = pageW - margin - markerSize - quietZone;
    const contentW = contentRight - contentLeft;
    const contentTop = margin + 1.5 * scale;
    const contentBottom = pageH - margin - markerSize - 3.5 * scale;

    const header = { x: contentLeft, y: contentTop, w: contentW, h: 26 * scale };
    const topBandY = header.y + header.h + 3 * scale;
    const topBandH = 54 * scale;

    const idBoxW = Math.min(contentW * 0.42, (16 + idDigits * 6.8) * scale);
    const idBox = { x: contentRight - idBoxW, y: topBandY, w: idBoxW, h: topBandH, digits: idDigits };
    const infoBox = { x: contentLeft, y: topBandY, w: contentW - idBoxW - 4 * scale, h: topBandH };

    const idBubbles = [];
    const idPadX = 3.2 * scale;
    const idColStep = (idBox.w - idPadX * 2) / idDigits;
    const idHeaderOffset = 13.5 * scale;
    const idRowStep = (idBox.h - idHeaderOffset - 2.5 * scale) / 10;
    const idRadius = Math.min(idColStep * 0.34, idRowStep * 0.38, 1.85 * scale);

    for (let d = 0; d < idDigits; d++) {
      const colBubbles = [];
      const cx = idBox.x + idPadX + idColStep * (d + 0.5);
      for (let num = 0; num <= 9; num++) {
        const cy = idBox.y + idHeaderOffset + idRowStep * (num + 0.5);
        colBubbles.push({
          digitIndex: d,
          value: num,
          cx,
          cy,
          r: idRadius,
          nx: toNormX(cx),
          ny: toNormY(cy),
          nrx: idRadius / frame.w,
          nry: idRadius / frame.h
        });
      }
      idBubbles.push(colBubbles);
    }

    const ansAreaTop = topBandY + topBandH + 4.5 * scale;
    const ansArea = { x: contentLeft, y: ansAreaTop, w: contentW, h: contentBottom - ansAreaTop };

    let cols = 2;
    if (totalQuestions <= 30) cols = 2;
    else if (totalQuestions <= 60) cols = 3;
    else cols = 4;

    const rowsPerCol = Math.ceil(totalQuestions / cols);
    const colGap = (cols === 4 ? 3.2 : 4.5) * scale;
    const colW = (ansArea.w - colGap * (cols - 1)) / cols;
    const colHeaderH = 7.2 * scale;
    const rowStep = Math.min((ansArea.h - colHeaderH - 2 * scale) / Math.max(rowsPerCol, 10), 8.8 * scale);

    const numColW = (cols === 4 ? 7.2 : 8.5) * scale;
    const choiceStep = (colW - numColW - 2.2 * scale) / choicesPerQuestion;
    const ansRadius = Math.min(choiceStep * 0.37, rowStep * 0.37, 2.25 * scale);

    const answerBubbles = [];
    for (let q = 1; q <= totalQuestions; q++) {
      const colIdx = Math.floor((q - 1) / rowsPerCol);
      const rowIdx = (q - 1) % rowsPerCol;
      const colX = ansArea.x + colIdx * (colW + colGap);
      const cy = ansArea.y + colHeaderH + rowStep * (rowIdx + 0.5);
      const numX = colX + numColW * 0.55;

      const choices = [];
      for (let c = 0; c < choicesPerQuestion; c++) {
        const cx = colX + numColW + choiceStep * (c + 0.5);
        choices.push({
          choiceIndex: c,
          label: choiceLabels[c],
          cx,
          cy,
          r: ansRadius,
          nx: toNormX(cx),
          ny: toNormY(cy),
          nrx: ansRadius / frame.w,
          nry: ansRadius / frame.h
        });
      }
      answerBubbles.push({ qNum: q, colIdx, rowIdx, colX, numX, cy, choices });
    }

    return {
      paperSize, pageW, pageH, scale, margin, quietZone, markerSize, markers,
      frame, header, infoBox, idBox, ansArea, cols, rowsPerCol, colGap, colW,
      colHeaderH, rowStep, numColW, choiceStep, idDigits, idBubbles, answerBubbles,
      totalQuestions, choicesPerQuestion, choiceStyle, choiceLabels
    };
  }

  function buildQRCodeMarkup(text, x, y, size) {
    const n = 21;
    const cell = size / n;
    const grid = Array.from({ length: n }, () => new Array(n).fill(0));
    const drawFinder = (r0, c0) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          grid[r0 + r][c0 + c] = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    let hash = 2166136261;
    const str = String(text || 'OMR');
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if ((r < 8 && c < 8) || (r < 8 && c >= n - 8) || (r >= n - 8 && c < 8)) continue;
        hash ^= (r * 31 + c * 17 + str.charCodeAt((r + c) % str.length));
        hash = Math.imul(hash, 16777619);
        grid[r][c] = (hash >>> 28) & 1;
      }
    }

    let rects = `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${size.toFixed(2)}" height="${size.toFixed(2)}" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.25"/>`;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (grid[r][c]) {
          rects += `<rect x="${(x + c * cell).toFixed(2)}" y="${(y + r * cell).toFixed(2)}" width="${(cell + 0.04).toFixed(2)}" height="${(cell + 0.04).toFixed(2)}" fill="#111827"/>`;
        }
      }
    }
    return rects;
  }

  function escapeXml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function buildOMRSheetSVG(exam, options = {}) {
    const layout = computeOMRLayout({
      paperSize: options.paperSize || 'A4',
      totalQuestions: exam.totalQuestions,
      choicesPerQuestion: exam.choicesPerQuestion,
      choiceStyle: exam.choiceStyle || 'TH',
      idDigits: options.idDigits || exam.idDigits || 5
    });

    const s = layout.scale;
    const orgName = options.orgName || 'ฝ่ายวิชาการและการวัดประเมินผล โครงการสังคมวิชาการ';
    const examDate = options.examDate || '';
    const showQR = options.showQR !== false;
    const examSub = [exam.subject, exam.gradeLevel, examDate].filter(Boolean).join(' • ');

    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.pageW} ${layout.pageH}" width="${layout.pageW}mm" height="${layout.pageH}mm" style="display:block;background:#ffffff;font-family:'Sarabun','Prompt',sans-serif;">`;
    svg += `<rect x="0" y="0" width="${layout.pageW}" height="${layout.pageH}" fill="#ffffff"/>`;

    // 1. จุดมาร์กเกอร์สี่เหลี่ยมสีดำทึบ 4 มุม + Quiet Zone สีขาว
    Object.values(layout.markers).forEach((m) => {
      const pad = 2.8 * s;
      svg += `<rect x="${(m.x - pad).toFixed(2)}" y="${(m.y - pad).toFixed(2)}" width="${(m.size + pad * 2).toFixed(2)}" height="${(m.size + pad * 2).toFixed(2)}" fill="#ffffff"/>`;
      svg += `<rect x="${m.x.toFixed(2)}" y="${m.y.toFixed(2)}" width="${m.size.toFixed(2)}" height="${m.size.toFixed(2)}" fill="#000000"/>`;
    });

    // 2. ส่วนหัวกระดาษ
    const h = layout.header;
    const qrSize = showQR ? 16.5 * s : 0;
    svg += `<rect x="${h.x.toFixed(2)}" y="${h.y.toFixed(2)}" width="${h.w.toFixed(2)}" height="${h.h.toFixed(2)}" rx="${(2 * s).toFixed(2)}" fill="#ffffff" stroke="#991b1b" stroke-width="${(0.55 * s).toFixed(2)}"/>`;
    svg += `<rect x="${h.x.toFixed(2)}" y="${h.y.toFixed(2)}" width="${(3.2 * s).toFixed(2)}" height="${h.h.toFixed(2)}" rx="${(1 * s).toFixed(2)}" fill="#991b1b"/>`;

    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 7.2 * s).toFixed(2)}" font-size="${(4.2 * s).toFixed(2)}" font-weight="700" fill="#991b1b">กระดาษคำตอบแบบปรนัย (ONLINE OMR ANSWER SHEET)</text>`;
    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 13 * s).toFixed(2)}" font-size="${(3.75 * s).toFixed(2)}" font-weight="700" fill="#0f172a">${escapeXml((exam.title || '').slice(0, 56))}</text>`;
    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 18.2 * s).toFixed(2)}" font-size="${(3.05 * s).toFixed(2)}" fill="#334155">${escapeXml(examSub || orgName)}</text>`;
    svg += `<text x="${(h.x + 6 * s).toFixed(2)}" y="${(h.y + 23 * s).toFixed(2)}" font-size="${(2.6 * s).toFixed(2)}" fill="#64748b">${escapeXml(orgName)} • รหัสชุด: ${escapeXml(exam.id)} • ${exam.totalQuestions} ข้อ</text>`;

    if (showQR) {
      const qrX = h.x + h.w - qrSize - 2.2 * s;
      const qrY = h.y + (h.h - qrSize) / 2 - 1.2 * s;
      svg += buildQRCodeMarkup(exam.id, qrX, qrY, qrSize);
      svg += `<text x="${(qrX + qrSize / 2).toFixed(2)}" y="${(qrY + qrSize + 2.8 * s).toFixed(2)}" font-size="${(2.1 * s).toFixed(2)}" text-anchor="middle" fill="#475569">${escapeXml(exam.id)}</text>`;
    }

    // 3. ข้อมูลผู้เข้าสอบ
    const info = layout.infoBox;
    svg += `<rect x="${info.x.toFixed(2)}" y="${info.y.toFixed(2)}" width="${info.w.toFixed(2)}" height="${info.h.toFixed(2)}" rx="${(2 * s).toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.35 * s).toFixed(2)}"/>`;
    svg += `<rect x="${info.x.toFixed(2)}" y="${info.y.toFixed(2)}" width="${info.w.toFixed(2)}" height="${(6.5 * s).toFixed(2)}" rx="${(1.5 * s).toFixed(2)}" fill="#fef2f2"/>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(info.y + 4.5 * s).toFixed(2)}" font-size="${(3.1 * s).toFixed(2)}" font-weight="700" fill="#991b1b">ข้อมูลผู้เข้าสอบ (Student Information)</text>`;

    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(info.y + 14.5 * s).toFixed(2)}" font-size="${(3.2 * s).toFixed(2)}" fill="#0f172a">ชื่อ-นามสกุล .........................................................................</text>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(info.y + 24.5 * s).toFixed(2)}" font-size="${(3.2 * s).toFixed(2)}" fill="#0f172a">ชั้น/ห้อง .............................. เลขที่ ...................</text>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(info.y + 34.5 * s).toFixed(2)}" font-size="${(3.2 * s).toFixed(2)}" fill="#0f172a">วันที่สอบ .............................. ลายมือชื่อ ........................</text>`;

    const tipY = info.y + 42.5 * s;
    svg += `<line x1="${(info.x + 3 * s).toFixed(2)}" y1="${(tipY - 4 * s).toFixed(2)}" x2="${(info.x + info.w - 3 * s).toFixed(2)}" y2="${(tipY - 4 * s).toFixed(2)}" stroke="#e2e8f0" stroke-width="${(0.3 * s).toFixed(2)}"/>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${tipY.toFixed(2)}" font-size="${(2.6 * s).toFixed(2)}" font-weight="700" fill="#991b1b">คำแนะนำการฝน:</text>`;
    svg += `<text x="${(info.x + 3.5 * s).toFixed(2)}" y="${(tipY + 4.4 * s).toFixed(2)}" font-size="${(2.5 * s).toFixed(2)}" fill="#334155">ฝนให้เต็มวงด้วยดินสอ 2B หรือปากกาเข้ม ห้ามขีดทับสี่เหลี่ยมดำ 4 มุม</text>`;

    // 4. กล่องฝนรหัสนักเรียน (ปรับจำนวนหลักได้)
    const idBox = layout.idBox;
    svg += `<rect x="${idBox.x.toFixed(2)}" y="${idBox.y.toFixed(2)}" width="${idBox.w.toFixed(2)}" height="${idBox.h.toFixed(2)}" rx="${(2 * s).toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${(0.35 * s).toFixed(2)}"/>`;
    svg += `<rect x="${idBox.x.toFixed(2)}" y="${idBox.y.toFixed(2)}" width="${idBox.w.toFixed(2)}" height="${(6.2 * s).toFixed(2)}" rx="${(1.5 * s).toFixed(2)}" fill="#fffbeb"/>`;
    svg += `<text x="${(idBox.x + idBox.w / 2).toFixed(2)}" y="${(idBox.y + 4.3 * s).toFixed(2)}" font-size="${(2.8 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#92400e">รหัสนักเรียน (${layout.idDigits} หลัก)</text>`;

    const idPadX = 3.2 * s;
    const idColStep = (idBox.w - idPadX * 2) / layout.idDigits;
    for (let d = 0; d < layout.idDigits; d++) {
      const bx = idBox.x + idPadX + d * idColStep + 0.5 * s;
      svg += `<rect x="${bx.toFixed(2)}" y="${(idBox.y + 7.2 * s).toFixed(2)}" width="${(idColStep - 1.0 * s).toFixed(2)}" height="${(5.2 * s).toFixed(2)}" fill="#ffffff" stroke="#64748b" stroke-width="${(0.28 * s).toFixed(2)}"/>`;
    }

    // ตัวเลขด้านในวงกลมสีเทาจาง (#94a3b8) เพื่อไม่ให้รบกวน Threshold
    layout.idBubbles.forEach((col) => {
      col.forEach((b) => {
        svg += `<circle cx="${b.cx.toFixed(2)}" cy="${b.cy.toFixed(2)}" r="${b.r.toFixed(2)}" fill="#ffffff" stroke="#475569" stroke-width="${(0.26 * s).toFixed(2)}"/>`;
        svg += `<text x="${b.cx.toFixed(2)}" y="${(b.cy + b.r * 0.36).toFixed(2)}" font-size="${(b.r * 1.1).toFixed(2)}" text-anchor="middle" fill="#94a3b8" font-weight="600">${b.value}</text>`;
      });
    });

    // 5. ตารางฝนคำตอบ (วงกลมขอบบาง + ตัวอักษรสีเทาจางด้านใน)
    const ans = layout.ansArea;
    for (let colIdx = 0; colIdx < layout.cols; colIdx++) {
      const colX = ans.x + colIdx * (layout.colW + layout.colGap);
      if (colIdx * layout.rowsPerCol + 1 > layout.totalQuestions) continue;

      svg += `<rect x="${colX.toFixed(2)}" y="${ans.y.toFixed(2)}" width="${layout.colW.toFixed(2)}" height="${ans.h.toFixed(2)}" rx="${(1.8 * s).toFixed(2)}" fill="#ffffff" stroke="#cbd5e1" stroke-width="${(0.32 * s).toFixed(2)}"/>`;
      svg += `<rect x="${colX.toFixed(2)}" y="${ans.y.toFixed(2)}" width="${layout.colW.toFixed(2)}" height="${layout.colHeaderH.toFixed(2)}" rx="${(1.5 * s).toFixed(2)}" fill="#991b1b"/>`;
      svg += `<text x="${(colX + layout.numColW * 0.55).toFixed(2)}" y="${(ans.y + layout.colHeaderH * 0.68).toFixed(2)}" font-size="${(2.9 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#ffffff">ข้อ</text>`;

      for (let c = 0; c < layout.choicesPerQuestion; c++) {
        const hx = colX + layout.numColW + layout.choiceStep * (c + 0.5);
        svg += `<text x="${hx.toFixed(2)}" y="${(ans.y + layout.colHeaderH * 0.68).toFixed(2)}" font-size="${(3.0 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#fef08a">${layout.choiceLabels[c]}</text>`;
      }
    }

    layout.answerBubbles.forEach((row) => {
      if (Math.floor((row.qNum - 1) / 5) % 2 === 1) {
        svg += `<rect x="${(row.colX + 0.35 * s).toFixed(2)}" y="${(row.cy - layout.rowStep / 2).toFixed(2)}" width="${(layout.colW - 0.7 * s).toFixed(2)}" height="${layout.rowStep.toFixed(2)}" fill="#f8fafc"/>`;
      }
      svg += `<text x="${row.numX.toFixed(2)}" y="${(row.cy + 1.05 * s).toFixed(2)}" font-size="${(3.15 * s).toFixed(2)}" font-weight="700" text-anchor="middle" fill="#0f172a">${row.qNum}</text>`;

      row.choices.forEach((ch) => {
        svg += `<circle cx="${ch.cx.toFixed(2)}" cy="${ch.cy.toFixed(2)}" r="${ch.r.toFixed(2)}" fill="#ffffff" stroke="#475569" stroke-width="${(0.28 * s).toFixed(2)}"/>`;
        svg += `<text x="${ch.cx.toFixed(2)}" y="${(ch.cy + ch.r * 0.36).toFixed(2)}" font-size="${(ch.r * 1.05).toFixed(2)}" text-anchor="middle" fill="#94a3b8" font-weight="600">${ch.label}</text>`;
      });
    });

    svg += `<text x="${(layout.pageW / 2).toFixed(2)}" y="${(layout.pageH - layout.margin - 2 * s).toFixed(2)}" font-size="${(2.45 * s).toFixed(2)}" text-anchor="middle" fill="#64748b">Online OMR Exam Grader • วางกระดาษให้เห็นจุดดำ 4 มุมชัดเจนขณะสแกน</text>`;
    svg += '</svg>';
    return { svg, layout };
  }

  function renderAnswerSheet(containerEl, exam, options = {}) {
    if (!containerEl || !exam) return null;
    const paperSize = options.paperSize === 'A5' ? 'A5' : 'A4';
    const built = buildOMRSheetSVG(exam, { ...options, paperSize });

    containerEl.innerHTML = paperSize === 'A5'
      ? `<div class="sheet-page a5-double"><div class="a5-half">${built.svg}</div><div class="a5-half">${built.svg}</div></div>`
      : `<div class="sheet-page a4-single">${built.svg}</div>`;

    let dynStyle = document.getElementById('dynamicPrintPageStyle');
    if (!dynStyle) {
      dynStyle = document.createElement('style');
      dynStyle.id = 'dynamicPrintPageStyle';
      document.head.appendChild(dynStyle);
    }
    dynStyle.textContent = paperSize === 'A5'
      ? '@media print { @page { size: A4 landscape; margin: 0; } }'
      : '@media print { @page { size: A4 portrait; margin: 0; } }';

    return built.layout;
  }

  function printSheet() {
    document.body.classList.remove('printing-report');
    document.body.classList.add('printing-sheet');
    window.print();
    setTimeout(() => document.body.classList.remove('printing-sheet'), 500);
  }

  global.SheetGenerator = {
    CHOICE_LABELS,
    computeOMRLayout,
    buildOMRSheetSVG,
    renderAnswerSheet,
    printSheet
  };
})(typeof window !== 'undefined' ? window : globalThis);
