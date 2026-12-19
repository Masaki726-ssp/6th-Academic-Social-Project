/**
 * ============================================================================
 * js/omr.js
 * เอนจินตรวจกระดาษคำตอบ OMR (Live Camera + 4-Corner Tracking + Auto-Scan
 * + OpenCV.js / Canvas Perspective Transform + Adaptive Thresholding)
 * รองรับคำตอบถูกหลายข้อ (Multi-Correct) และข้อฟรี (Free/Bonus)
 * ============================================================================
 */

(function (global) {
  'use strict';

  const WARP_W = 1000;
  const WARP_H = 1414;

  let mediaStream = null;
  let trackingRafId = null;
  let stableFrames = 0;
  let lastCorners = null;
  let isAutoScanning = false;

  function checkOpenCVReady() {
    return typeof global.cv !== 'undefined' && global.cv && typeof global.cv.Mat === 'function';
  }

  function playBeep(freq = 880, durationMs = 110) {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.16, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + durationMs / 1000);
    } catch (_) {}
  }

  function rgbaToGrayscale(rgba, width, height) {
    const len = width * height;
    const gray = new Uint8Array(len);
    let sum = 0;
    for (let i = 0, p = 0; i < len; i++, p += 4) {
      const g = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
      gray[i] = g;
      sum += g;
    }
    return { gray, meanBrightness: sum / len };
  }

  function blur3x3(gray, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        out[i] = (
          gray[i - w - 1] + 2 * gray[i - w] + gray[i - w + 1] +
          2 * gray[i - 1] + 4 * gray[i] + 2 * gray[i + 1] +
          gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1]
        ) >> 4;
      }
    }
    return out;
  }

  function adaptiveThreshold(gray, w, h, blockRadius = 14, offsetC = 12) {
    const integral = new Int32Array((w + 1) * (h + 1));
    const stride = w + 1;
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      const gRow = y * w;
      const iRow = (y + 1) * stride;
      const pRow = y * stride;
      for (let x = 0; x < w; x++) {
        rowSum += gray[gRow + x];
        integral[iRow + x + 1] = integral[pRow + x + 1] + rowSum;
      }
    }

    const bin = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - blockRadius);
      const y2 = Math.min(h - 1, y + blockRadius);
      const gRow = y * w;
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - blockRadius);
        const x2 = Math.min(w - 1, x + blockRadius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * stride + (x2 + 1)] -
          integral[y1 * stride + (x2 + 1)] -
          integral[(y2 + 1) * stride + x1] +
          integral[y1 * stride + x1];
        bin[gRow + x] = gray[gRow + x] < (sum / area - offsetC) ? 1 : 0;
      }
    }
    return bin;
  }

  function detectFourCornerMarkers(bin, w, h) {
    const visited = new Uint8Array(w * h);
    const minSide = Math.max(6, Math.round(Math.min(w, h) * 0.018));
    const maxSide = Math.round(Math.min(w, h) * 0.14);
    const minArea = minSide * minSide * 0.55;
    const maxArea = maxSide * maxSide * 1.15;

    const searchRegions = [
      { key: 'tl', x0: 0, y0: 0, x1: Math.floor(w * 0.44), y1: Math.floor(h * 0.40), targetX: 0, targetY: 0 },
      { key: 'tr', x0: Math.floor(w * 0.56), y0: 0, x1: w - 1, y1: Math.floor(h * 0.40), targetX: w, targetY: 0 },
      { key: 'bl', x0: 0, y0: Math.floor(h * 0.60), x1: Math.floor(w * 0.44), y1: h - 1, targetX: 0, targetY: h },
      { key: 'br', x0: Math.floor(w * 0.56), y0: Math.floor(h * 0.60), x1: w - 1, y1: h - 1, targetX: w, targetY: h }
    ];

    const queue = new Int32Array(w * h);
    const found = {};

    for (const reg of searchRegions) {
      let best = null;
      let bestScore = -1e9;

      for (let y = reg.y0; y <= reg.y1; y += 2) {
        const rowOffset = y * w;
        for (let x = reg.x0; x <= reg.x1; x += 2) {
          const idx = rowOffset + x;
          if (bin[idx] !== 1 || visited[idx]) continue;

          let qHead = 0, qTail = 0;
          queue[qTail++] = idx;
          visited[idx] = 1;
          let minX = x, maxX = x, minY = y, maxY = y;
          let count = 0, sumX = 0, sumY = 0;

          while (qHead < qTail) {
            const curr = queue[qHead++];
            const cy = Math.floor(curr / w);
            const cx = curr - cy * w;
            count++; sumX += cx; sumY += cy;
            if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
            if (count > maxArea * 1.6) continue;

            if (cx > 0 && bin[curr - 1] === 1 && !visited[curr - 1]) { visited[curr - 1] = 1; queue[qTail++] = curr - 1; }
            if (cx < w - 1 && bin[curr + 1] === 1 && !visited[curr + 1]) { visited[curr + 1] = 1; queue[qTail++] = curr + 1; }
            if (cy > 0 && bin[curr - w] === 1 && !visited[curr - w]) { visited[curr - w] = 1; queue[qTail++] = curr - w; }
            if (cy < h - 1 && bin[curr + w] === 1 && !visited[curr + w]) { visited[curr + w] = 1; queue[qTail++] = curr + w; }
          }

          const bw = maxX - minX + 1;
          const bh = maxY - minY + 1;
          if (bw < minSide || bh < minSide || bw > maxSide || bh > maxSide) continue;
          if (count < minArea || count > maxArea) continue;

          const aspect = bw / bh;
          if (aspect < 0.62 || aspect > 1.6) continue;
          const fillRatio = count / (bw * bh);
          if (fillRatio < 0.58) continue;

          const ringPad = Math.max(2, Math.round(Math.min(bw, bh) * 0.22));
          const rx0 = Math.max(0, minX - ringPad), ry0 = Math.max(0, minY - ringPad);
          const rx1 = Math.min(w - 1, maxX + ringPad), ry1 = Math.min(h - 1, maxY + ringPad);
          let ringTotal = 0, ringWhite = 0;
          for (let ry = ry0; ry <= ry1; ry++) {
            for (let rx = rx0; rx <= rx1; rx++) {
              if (rx >= minX && rx <= maxX && ry >= minY && ry <= maxY) continue;
              ringTotal++;
              if (bin[ry * w + rx] === 0) ringWhite++;
            }
          }
          const quietRatio = ringTotal > 0 ? ringWhite / ringTotal : 0;
          if (quietRatio < 0.55) continue;

          const cx = sumX / count, cy = sumY / count;
          const distToCorner = Math.hypot(cx - reg.targetX, cy - reg.targetY) / Math.hypot(w, h);
          const score = fillRatio * 2.2 + quietRatio * 1.8 + (1 - Math.abs(1 - aspect)) * 1.2 - distToCorner * 1.4;
          if (score > bestScore) {
            bestScore = score;
            best = { x: Math.round(cx), y: Math.round(cy), w: bw, h: bh, score };
          }
        }
      }
      if (best) found[reg.key] = best;
    }

    const foundCount = ['tl', 'tr', 'bl', 'br'].filter((k) => Boolean(found[k])).length;
    let geometryValid = false;
    if (foundCount === 4) {
      const topW = Math.hypot(found.tr.x - found.tl.x, found.tr.y - found.tl.y);
      const botW = Math.hypot(found.br.x - found.bl.x, found.br.y - found.bl.y);
      const leftH = Math.hypot(found.bl.x - found.tl.x, found.bl.y - found.tl.y);
      const rightH = Math.hypot(found.br.x - found.tr.x, found.br.y - found.tr.y);
      if (topW > w * 0.35 && leftH > h * 0.35 && Math.min(topW, botW) / Math.max(topW, botW, 1) > 0.65 && Math.min(leftH, rightH) / Math.max(leftH, rightH, 1) > 0.65) {
        geometryValid = true;
      }
    }

    return {
      corners: [found.tl || null, found.tr || null, found.bl || null, found.br || null],
      foundCount,
      allFound: foundCount === 4 && geometryValid
    };
  }

  function computeHomography(dstPts, srcPts) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const x = dstPts[i].x, y = dstPts[i].y, u = srcPts[i].x, v = srcPts[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const n = 8;
    for (let i = 0; i < n; i++) {
      let maxRow = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
      [A[i], A[maxRow]] = [A[maxRow], A[i]];
      [b[i], b[maxRow]] = [b[maxRow], b[i]];
      const pivot = A[i][i] || 1e-12;
      for (let j = i; j < n; j++) A[i][j] /= pivot;
      b[i] /= pivot;
      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const factor = A[k][i];
        for (let j = i; j < n; j++) A[k][j] -= factor * A[i][j];
        b[k] -= factor * b[i];
      }
    }
    return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
  }

  function warpPerspectiveToCanvas(srcCanvas, corners, outW = WARP_W, outH = WARP_H) {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;

    if (checkOpenCVReady()) {
      try {
        const srcMat = global.cv.imread(srcCanvas);
        const dstMat = new global.cv.Mat();
        const srcTri = global.cv.matFromArray(4, 1, global.cv.CV_32FC2, [
          corners[0].x, corners[0].y, corners[1].x, corners[1].y,
          corners[2].x, corners[2].y, corners[3].x, corners[3].y
        ]);
        const dstTri = global.cv.matFromArray(4, 1, global.cv.CV_32FC2, [0, 0, outW, 0, 0, outH, outW, outH]);
        const M = global.cv.getPerspectiveTransform(srcTri, dstTri);
        global.cv.warpPerspective(srcMat, dstMat, M, new global.cv.Size(outW, outH), global.cv.INTER_LINEAR, global.cv.BORDER_CONSTANT, new global.cv.Scalar(255, 255, 255, 255));
        global.cv.imshow(outCanvas, dstMat);
        srcMat.delete(); dstMat.delete(); srcTri.delete(); dstTri.delete(); M.delete();
        return { canvas: outCanvas, engine: 'OpenCV.js' };
      } catch (err) {
        console.warn('OpenCV.js fallback:', err);
      }
    }

    const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const sw = srcCanvas.width, sh = srcCanvas.height;
    const sData = sCtx.getImageData(0, 0, sw, sh).data;
    const dCtx = outCanvas.getContext('2d');
    const dImg = dCtx.createImageData(outW, outH);
    const dData = dImg.data;

    const H = computeHomography(
      [{ x: 0, y: 0 }, { x: outW - 1, y: 0 }, { x: 0, y: outH - 1 }, { x: outW - 1, y: outH - 1 }],
      corners
    );

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const denom = H[6] * x + H[7] * y + H[8];
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;
        const ix = Math.floor(sx), iy = Math.floor(sy);
        const dstIdx = (y * outW + x) * 4;
        if (ix >= 0 && ix < sw - 1 && iy >= 0 && iy < sh - 1) {
          const fx = sx - ix, fy = sy - iy;
          const p00 = (iy * sw + ix) * 4, p10 = p00 + 4, p01 = p00 + sw * 4, p11 = p01 + 4;
          for (let c = 0; c < 3; c++) {
            dData[dstIdx + c] = (sData[p00 + c] * (1 - fx) + sData[p10 + c] * fx) * (1 - fy) + (sData[p01 + c] * (1 - fx) + sData[p11 + c] * fx) * fy;
          }
          dData[dstIdx + 3] = 255;
        } else {
          dData[dstIdx] = 255; dData[dstIdx + 1] = 255; dData[dstIdx + 2] = 255; dData[dstIdx + 3] = 255;
        }
      }
    }
    dCtx.putImageData(dImg, 0, 0);
    return { canvas: outCanvas, engine: 'Canvas CV' };
  }

  function measureBubbleFill(bin, w, h, cx, cy, rx, ry) {
    const innerRx = Math.max(2, rx * 0.72);
    const innerRy = Math.max(2, ry * 0.72);
    const x0 = Math.max(0, Math.floor(cx - innerRx)), x1 = Math.min(w - 1, Math.ceil(cx + innerRx));
    const y0 = Math.max(0, Math.floor(cy - innerRy)), y1 = Math.min(h - 1, Math.ceil(cy + innerRy));
    let total = 0, dark = 0;
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) / innerRy, dy2 = dy * dy, row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / innerRx;
        if (dx * dx + dy2 <= 1.0) {
          total++;
          if (bin[row + x] === 1) dark++;
        }
      }
    }
    return total > 0 ? dark / total : 0;
  }

  /**
   * ตรวจว่าคำตอบของนักเรียนตรงกับเฉลยหรือไม่ (รองรับเฉลยเดี่ยว, เฉลยถูกหลายข้อ Array, และข้อฟรี 'FREE')
   */
  function evaluateAnswer(exam, qNum, selectedChoice, isMulti) {
    const weight = (exam.questionWeights && Number(exam.questionWeights[qNum])) || Number(exam.scorePerItem) || 1;
    const rawKey = exam.answerKey ? exam.answerKey[qNum] : undefined;

    // ข้อฟรี (ให้คะแนนทุกคน)
    if (rawKey === 'FREE') {
      return { status: 'correct', earned: weight, weight, correctChoices: [], isFree: true };
    }

    const correctChoices = Array.isArray(rawKey)
      ? rawKey.map(Number)
      : (rawKey !== undefined && rawKey !== null ? [Number(rawKey)] : []);

    if (isMulti) {
      return { status: 'multi', earned: 0, weight, correctChoices, isFree: false };
    }
    if (selectedChoice === null || selectedChoice === undefined) {
      return { status: 'blank', earned: 0, weight, correctChoices, isFree: false };
    }
    if (correctChoices.includes(Number(selectedChoice))) {
      return { status: 'correct', earned: weight, weight, correctChoices, isFree: false };
    }
    return { status: 'wrong', earned: 0, weight, correctChoices, isFree: false };
  }

  /**
   * ประมวลผลภาพและตรวจข้อสอบครบชุด
   */
  function gradeImageSource(sourceEl, exam, options = {}) {
    const fillThreshold = typeof options.fillThreshold === 'number' ? options.fillThreshold : 0.36;
    const adaptiveOffset = typeof options.adaptiveOffset === 'number' ? options.adaptiveOffset : 12;
    const paperSize = options.paperSize || 'A4';
    const idDigits = options.idDigits || exam.idDigits || 5;

    const srcW = sourceEl.videoWidth || sourceEl.naturalWidth || sourceEl.width;
    const srcH = sourceEl.videoHeight || sourceEl.naturalHeight || sourceEl.height;
    if (!srcW || !srcH) throw new Error('ไม่พบข้อมูลภาพจากกล้องหรือไฟล์ที่อัปโหลด');

    const ratio = Math.min(1, 1400 / Math.max(srcW, srcH));
    const workCanvas = document.createElement('canvas');
    workCanvas.width = Math.round(srcW * ratio);
    workCanvas.height = Math.round(srcH * ratio);
    workCanvas.getContext('2d', { willReadFrequently: true }).drawImage(sourceEl, 0, 0, workCanvas.width, workCanvas.height);

    const detScale = Math.min(1, 480 / workCanvas.width);
    const detCanvas = document.createElement('canvas');
    detCanvas.width = Math.round(workCanvas.width * detScale);
    detCanvas.height = Math.round(workCanvas.height * detScale);
    const dCtx = detCanvas.getContext('2d', { willReadFrequently: true });
    dCtx.drawImage(workCanvas, 0, 0, detCanvas.width, detCanvas.height);

    const { gray: detGray, meanBrightness } = rgbaToGrayscale(dCtx.getImageData(0, 0, detCanvas.width, detCanvas.height).data, detCanvas.width, detCanvas.height);
    if (meanBrightness < 42) {
      throw new Error('แสงสว่างน้อยเกินไป (ภาพมืด) กรุณาเพิ่มแสงสว่างแล้วลองสแกนใหม่');
    }

    const detBin = adaptiveThreshold(blur3x3(detGray, detCanvas.width, detCanvas.height), detCanvas.width, detCanvas.height, 13, adaptiveOffset);
    const markerRes = detectFourCornerMarkers(detBin, detCanvas.width, detCanvas.height);
    if (!markerRes.allFound) {
      throw new Error(`พบจุดมาร์กมุมกระดาษเพียง ${markerRes.foundCount}/4 มุม กรุณาจัดให้เห็นสี่เหลี่ยมดำครบ 4 มุมชัดเจนโดยไม่มีเงาบัง`);
    }

    const scaledCorners = markerRes.corners.map((c) => ({ x: c.x / detScale, y: c.y / detScale }));
    const warped = warpPerspectiveToCanvas(workCanvas, scaledCorners, WARP_W, WARP_H);
    const warpCanvas = warped.canvas;
    const warpCtx = warpCanvas.getContext('2d', { willReadFrequently: true });
    const { gray: warpGray } = rgbaToGrayscale(warpCtx.getImageData(0, 0, WARP_W, WARP_H).data, WARP_W, WARP_H);
    const warpBin = adaptiveThreshold(blur3x3(warpGray, WARP_W, WARP_H), WARP_W, WARP_H, 16, adaptiveOffset);

    const layout = global.SheetGenerator.computeOMRLayout({
      paperSize, totalQuestions: exam.totalQuestions, choicesPerQuestion: exam.choicesPerQuestion, choiceStyle: exam.choiceStyle || 'TH', idDigits
    });

    // อ่านรหัสนักเรียน
    let studentId = '';
    const idOverlays = [];
    layout.idBubbles.forEach((col) => {
      let best = null;
      col.forEach((b) => {
        const px = b.nx * WARP_W, py = b.ny * WARP_H, rx = b.nrx * WARP_W, ry = b.nry * WARP_H;
        const fill = measureBubbleFill(warpBin, WARP_W, WARP_H, px, py, rx, ry);
        if (fill >= fillThreshold && (!best || fill > best.fill)) {
          best = { value: b.value, px, py, rx, ry, fill };
        }
      });
      if (best) { studentId += String(best.value); idOverlays.push(best); }
      else { studentId += '?'; }
    });

    const answers = {};
    const details = [];
    let totalScore = 0, maxScore = 0, correctCount = 0, wrongCount = 0, blankCount = 0, multiCount = 0;

    layout.answerBubbles.forEach((row) => {
      const qNum = row.qNum;
      const measured = row.choices.map((ch) => {
        const px = ch.nx * WARP_W, py = ch.ny * WARP_H, rx = ch.nrx * WARP_W, ry = ch.nry * WARP_H;
        return { ...ch, px, py, rx, ry, fill: measureBubbleFill(warpBin, WARP_W, WARP_H, px, py, rx, ry) };
      });
      const marked = measured.filter((m) => m.fill >= fillThreshold);
      const isMulti = marked.length > 1;
      const selectedChoice = marked.length === 1 ? marked[0].choiceIndex : null;

      const ev = evaluateAnswer(exam, qNum, selectedChoice, isMulti);
      maxScore += ev.weight;
      totalScore += ev.earned;

      if (ev.status === 'correct') correctCount++;
      else if (ev.status === 'wrong') wrongCount++;
      else if (ev.status === 'multi') multiCount++;
      else blankCount++;

      answers[qNum] = selectedChoice;
      details.push({ qNum, selectedChoice, ...ev, measured });
    });

    // วาด Visual Feedback Overlay (เขียว=ถูก, แดง=ผิด+น้ำเงินชี้เฉลย, เหลือง=ฝนซ้ำ/เว้นว่าง)
    warpCtx.lineWidth = 3.5;
    idOverlays.forEach((b) => {
      warpCtx.strokeStyle = '#7c3aed';
      warpCtx.fillStyle = 'rgba(124, 58, 237, 0.22)';
      warpCtx.beginPath(); warpCtx.ellipse(b.px, b.py, b.rx * 1.15, b.ry * 1.15, 0, 0, Math.PI * 2); warpCtx.fill(); warpCtx.stroke();
    });

    details.forEach((d) => {
      if (d.status === 'correct' && d.selectedChoice !== null) {
        const m = d.measured[d.selectedChoice];
        warpCtx.strokeStyle = '#16a34a';
        warpCtx.fillStyle = 'rgba(22, 163, 74, 0.28)';
        warpCtx.beginPath(); warpCtx.ellipse(m.px, m.py, m.rx * 1.25, m.ry * 1.25, 0, 0, Math.PI * 2); warpCtx.fill(); warpCtx.stroke();
      } else if (d.status === 'wrong' && d.selectedChoice !== null) {
        const m = d.measured[d.selectedChoice];
        warpCtx.strokeStyle = '#dc2626';
        warpCtx.fillStyle = 'rgba(220, 38, 38, 0.26)';
        warpCtx.beginPath(); warpCtx.ellipse(m.px, m.py, m.rx * 1.25, m.ry * 1.25, 0, 0, Math.PI * 2); warpCtx.fill(); warpCtx.stroke();
        d.correctChoices.forEach((ci) => {
          const c = d.measured[ci];
          if (!c) return;
          warpCtx.strokeStyle = '#2563eb';
          warpCtx.beginPath(); warpCtx.ellipse(c.px, c.py, c.rx * 1.35, c.ry * 1.35, 0, 0, Math.PI * 2); warpCtx.stroke();
        });
      } else if (d.status === 'multi' || d.status === 'blank') {
        d.measured.filter((m) => m.fill >= fillThreshold).forEach((m) => {
          warpCtx.strokeStyle = '#eab308';
          warpCtx.fillStyle = 'rgba(234, 179, 8, 0.30)';
          warpCtx.beginPath(); warpCtx.ellipse(m.px, m.py, m.rx * 1.25, m.ry * 1.25, 0, 0, Math.PI * 2); warpCtx.fill(); warpCtx.stroke();
        });
        d.correctChoices.forEach((ci) => {
          const c = d.measured[ci];
          if (!c) return;
          warpCtx.strokeStyle = '#2563eb';
          warpCtx.beginPath(); warpCtx.ellipse(c.px, c.py, c.rx * 1.35, c.ry * 1.35, 0, 0, Math.PI * 2); warpCtx.stroke();
        });
      }
    });

    playBeep(880, 120);

    return {
      studentId: studentId.replace(/\?/g, ''),
      rawStudentId: studentId,
      score: Math.round(totalScore * 100) / 100,
      maxScore: Math.round(maxScore * 100) / 100,
      percentage: maxScore > 0 ? Math.round((totalScore / maxScore) * 10000) / 100 : 0,
      correctCount, wrongCount, blankCount, multiCount,
      answers, details, engineUsed: warped.engine,
      gradedImageDataUrl: warpCanvas.toDataURL('image/jpeg', 0.86)
    };
  }

  async function startLiveCamera(videoEl, overlayCanvas, callbacks = {}) {
    stopLiveCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const err = new Error('เบราว์เซอร์ไม่รองรับกล้องสด (ต้องเปิดผ่าน HTTPS เช่น GitHub Pages/Vercel)');
      err.code = 'UNSUPPORTED';
      throw err;
    }

    const constraintsList = [
      { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false },
      { video: { facingMode: 'environment' }, audio: false },
      { video: true, audio: false }
    ];

    let stream = null, lastErr = null;
    for (const c of constraintsList) {
      try { stream = await navigator.mediaDevices.getUserMedia(c); break; }
      catch (e) { lastErr = e; }
    }

    if (!stream) {
      const denied = lastErr && (lastErr.name === 'NotAllowedError' || lastErr.name === 'PermissionDeniedError');
      const err = new Error(
        denied
          ? 'ไม่ได้รับสิทธิ์ใช้งานกล้อง (Permission Denied) กรุณากดที่ไอคอนรูปแม่กุญแจ/กล้องบนแถบที่อยู่ของเบราว์เซอร์เพื่ออนุญาตสิทธิ์ หรือสลับไปใช้โหมดอัปโหลดภาพแทน'
          : `ไม่สามารถเปิดกล้องได้ (${lastErr ? lastErr.message : 'ไม่พบอุปกรณ์กล้อง'})`
      );
      err.code = denied ? 'PERMISSION_DENIED' : 'CAMERA_ERROR';
      throw err;
    }

    mediaStream = stream;
    videoEl.srcObject = stream;
    videoEl.setAttribute('playsinline', 'true');
    await videoEl.play();

    stableFrames = 0; lastCorners = null; isAutoScanning = false;
    const procCanvas = document.createElement('canvas');
    const pCtx = procCanvas.getContext('2d', { willReadFrequently: true });
    let lastTick = 0;

    const loop = (now) => {
      if (!mediaStream) return;
      trackingRafId = requestAnimationFrame(loop);
      if (videoEl.readyState < 2 || !videoEl.videoWidth || now - lastTick < 140) return;
      lastTick = now;

      const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
      if (overlayCanvas.width !== vw || overlayCanvas.height !== vh) {
        overlayCanvas.width = vw; overlayCanvas.height = vh;
      }
      const oCtx = overlayCanvas.getContext('2d');
      oCtx.clearRect(0, 0, vw, vh);

      // กรอบ Guideline สีเหลืองทอง 4 มุม
      const padX = vw * 0.08, padY = vh * 0.07, len = Math.min(vw, vh) * 0.075;
      oCtx.strokeStyle = 'rgba(245, 158, 11, 0.92)';
      oCtx.lineWidth = Math.max(3, vw * 0.0045);
      const drawBracket = (x, y, dx, dy) => {
        oCtx.beginPath(); oCtx.moveTo(x + dx * len, y); oCtx.lineTo(x, y); oCtx.lineTo(x, y + dy * len); oCtx.stroke();
      };
      drawBracket(padX, padY, 1, 1); drawBracket(vw - padX, padY, -1, 1);
      drawBracket(padX, vh - padY, 1, -1); drawBracket(vw - padX, vh - padY, -1, -1);

      const detW = 320, detH = Math.round((vh / vw) * detW);
      procCanvas.width = detW; procCanvas.height = detH;
      pCtx.drawImage(videoEl, 0, 0, detW, detH);
      const { gray, meanBrightness } = rgbaToGrayscale(pCtx.getImageData(0, 0, detW, detH).data, detW, detH);
      const offsetVal = callbacks.getAdaptiveOffset ? callbacks.getAdaptiveOffset() : 12;
      const bin = adaptiveThreshold(blur3x3(gray, detW, detH), detW, detH, 11, offsetVal);
      const det = detectFourCornerMarkers(bin, detW, detH);

      const sx = vw / detW, sy = vh / detH;
      const labels = ['TL', 'TR', 'BL', 'BR'];
      det.corners.forEach((pt, idx) => {
        if (!pt) return;
        const cx = pt.x * sx, cy = pt.y * sy;
        oCtx.fillStyle = 'rgba(34, 197, 94, 0.34)';
        oCtx.strokeStyle = '#22c55e';
        oCtx.lineWidth = 4;
        oCtx.beginPath(); oCtx.arc(cx, cy, Math.max(12, vw * 0.018), 0, Math.PI * 2); oCtx.fill(); oCtx.stroke();
        oCtx.fillStyle = '#ffffff';
        oCtx.font = `bold ${Math.max(14, Math.round(vw * 0.018))}px Prompt, sans-serif`;
        oCtx.fillText(labels[idx], cx + 14, cy + 5);
      });

      if (det.allFound) {
        const [tl, tr, bl, br] = det.corners.map((p) => ({ x: p.x * sx, y: p.y * sy }));
        oCtx.strokeStyle = '#22c55e'; oCtx.lineWidth = 4; oCtx.fillStyle = 'rgba(34, 197, 94, 0.10)';
        oCtx.beginPath(); oCtx.moveTo(tl.x, tl.y); oCtx.lineTo(tr.x, tr.y); oCtx.lineTo(br.x, br.y); oCtx.lineTo(bl.x, bl.y); oCtx.closePath();
        oCtx.fill(); oCtx.stroke();

        const steady = lastCorners && Math.max(...det.corners.map((p, i) => Math.hypot(p.x - lastCorners[i].x, p.y - lastCorners[i].y))) < 12;
        lastCorners = det.corners;
        stableFrames = steady ? stableFrames + 1 : 1;

        if (callbacks.onStatus) callbacks.onStatus({ locked: true, foundCount: 4, text: `ล็อกครบ 4 มุมแล้ว! (${Math.min(stableFrames, 3)}/3)` });
        if ((callbacks.isAutoScanEnabled ? callbacks.isAutoScanEnabled() : true) && stableFrames >= 3 && !isAutoScanning) {
          isAutoScanning = true; stableFrames = 0;
          if (callbacks.onAutoCapture) callbacks.onAutoCapture(videoEl);
          setTimeout(() => { isAutoScanning = false; }, 1800);
        }
      } else {
        stableFrames = 0; lastCorners = null;
        if (callbacks.onStatus) callbacks.onStatus({ locked: false, foundCount: det.foundCount, text: `กำลังหาจุดมาร์ก ${det.foundCount}/4 มุม${meanBrightness < 45 ? ' (แสงน้อย)' : ''}` });
      }
    };
    trackingRafId = requestAnimationFrame(loop);
  }

  function stopLiveCamera(videoEl, overlayCanvas) {
    if (trackingRafId) { cancelAnimationFrame(trackingRafId); trackingRafId = null; }
    if (mediaStream) { mediaStream.getTracks().forEach((t) => t.stop()); mediaStream = null; }
    if (videoEl) videoEl.srcObject = null;
    if (overlayCanvas) overlayCanvas.getContext('2d').clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    stableFrames = 0; lastCorners = null; isAutoScanning = false;
  }

  global.OMREngine = {
    WARP_W, WARP_H, checkOpenCVReady, detectFourCornerMarkers, evaluateAnswer,
    gradeImageSource, startLiveCamera, stopLiveCamera, isCameraActive: () => Boolean(mediaStream)
  };
})(typeof window !== 'undefined' ? window : globalThis);
