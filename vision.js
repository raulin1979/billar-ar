const vision = (() => {
  // Configuración de procesamiento (downscaling para ~60 FPS en móvil).
  const PROC_W = 320;

  // Clasificación de tapete verde/turquesa en RGB nativo.
  // Captura tanto el verde oscuro de los bordes como el turquesa claro bajo el foco central,
  // incluso con reflejos de iluminación central.
  function isTapete(r, g, b) {
    return g > r * 1.12 && g > 45;
  }

  // Suavizado EMA de esquinas y bloqueo tras N frames estables.
  const EMA_ALPHA = 0.35;
  const LOCK_FRAMES = 10;
  let smoothedCorners = null;
  let stableFrames = 0;
  let cornersLocked = false;
  let tableDetectedAnnounced = false;

  // Seguimiento de bolas entre frames.
  const TRACK_MAX_DIST = 45;
  const TRACK_MAX_MISSED = 6;
  let tracked = [];
  let nextTrackId = 0;

  // Canvas offscreen para downscaling del frame de cámara.
  let offscreen = null;
  let offCtx = null;

  function ensureOffscreen(procH) {
    if (!offscreen) {
      offscreen = document.createElement('canvas');
      offCtx = offscreen.getContext('2d', { willReadFrequently: true });
    }
    if (offscreen.width !== PROC_W || offscreen.height !== procH) {
      offscreen.width = PROC_W;
      offscreen.height = procH;
    }
  }

  // ---------- Utilidades de geometría ----------
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function scale(v, s) { return { x: v.x * s, y: v.y * s }; }
  function norm(v) { const d = Math.hypot(v.x, v.y) || 1; return { x: v.x / d, y: v.y / d }; }

  // Encoger cuadrilátero hacia su centro (factor 0.95 = 5% de margen interior).
  function shrinkQuad(quad, factor) {
    const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
    const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
    return quad.map(p => ({ x: cx + (p.x - cx) * factor, y: cy + (p.y - cy) * factor }));
  }

  // Devuelve true si (cx, cy) está cerca de algún hueco (4 esquinas + puntos medios de los 4 lados),
  // en espacio de proc, para ignorar detecciones de bolas que en realidad son huecos.
  function isNearPocket(cx, cy, quad) {
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const pockets = [
      quad[0], quad[1], quad[2], quad[3], // TL, TR, BR, BL
      mid(quad[0], quad[1]), // lado superior
      mid(quad[2], quad[3]), // lado inferior
      mid(quad[0], quad[3]), // lado izquierdo
      mid(quad[1], quad[2])  // lado derecho
    ];
    for (const p of pockets) {
      if (Math.hypot(cx - p.x, cy - p.y) < 25) return true;
    }
    return false;
  }

  // Test punto dentro de polígono convexo (mismo lado de cada arista).
  function pointInQuad(p, quad) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (cross !== 0) {
        const s = cross > 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (sign !== s) return false;
      }
    }
    return true;
  }

  // Ordenar 4 puntos como [TL, TR, BR, BL].
  // TL = min(x+y), BR = max(x+y), TR = max(x-y), BL = min(x-y).
  function orderCorners(pts) {
    const bySum = pts.slice().sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = bySum[0];
    const br = bySum[3];
    const rest = [bySum[1], bySum[2]];
    const tr = (rest[0].x - rest[0].y) >= (rest[1].x - rest[1].y) ? rest[0] : rest[1];
    const bl = (rest[0].x - rest[0].y) >= (rest[1].x - rest[1].y) ? rest[1] : rest[0];
    return [tl, tr, br, bl];
  }

  // ---------- Detección del tapete ----------
  function detectTable(imageData) {
    const { data, width, height } = imageData;
    const total = width * height;

    // Máscara binaria de tapete (espacio de proc).
    const isGreen = new Uint8Array(total);
    let greenCount = 0;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const i = (rowOff + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (g > r * 1.12 && g > 45) {
          isGreen[rowOff + x] = 1;
          greenCount++;
        }
      }
    }

    // Porcentaje real de píxeles verdes sobre el total (top banner muestra el % real).
    const greenPct = total > 0 ? greenCount / total : 0;

    // Componentes conexos 4-conectados (BFS) sobre los píxeles verdes.
    const visited = new Uint8Array(total);
    let bestArea = 0;
    let bestTL = null, bestTR = null, bestBR = null, bestBL = null;

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOff + x;
        if (!isGreen[idx] || visited[idx]) continue;

        // BFS 4-conectada (cola iterativa).
        const stack = [{ x, y }];
        visited[idx] = 1;
        let area = 0;
        let minSum = Infinity, maxSum = -Infinity;
        let maxDiff = -Infinity, minDiff = Infinity;
        let pxTL = null, pxTR = null, pxBR = null, pxBL = null;

        while (stack.length > 0) {
          const p = stack.pop();
          area++;
          const sum = p.x + p.y;
          const diff = p.x - p.y;
          if (sum < minSum) { minSum = sum; pxTL = p; }
          if (sum > maxSum) { maxSum = sum; pxBR = p; }
          if (diff > maxDiff) { maxDiff = diff; pxTR = p; }
          if (diff < minDiff) { minDiff = diff; pxBL = p; }

          const ny = p.y;
          if (p.x - 1 >= 0) {
            const nidx = ny * width + (p.x - 1);
            if (!visited[nidx] && isGreen[nidx]) { visited[nidx] = 1; stack.push({ x: p.x - 1, y: ny }); }
          }
          if (p.x + 1 < width) {
            const nidx = ny * width + (p.x + 1);
            if (!visited[nidx] && isGreen[nidx]) { visited[nidx] = 1; stack.push({ x: p.x + 1, y: ny }); }
          }
          if (p.y - 1 >= 0) {
            const nidx = (p.y - 1) * width + p.x;
            if (!visited[nidx] && isGreen[nidx]) { visited[nidx] = 1; stack.push({ x: p.x, y: p.y - 1 }); }
          }
          if (p.y + 1 < height) {
            const nidx = (p.y + 1) * width + p.x;
            if (!visited[nidx] && isGreen[nidx]) { visited[nidx] = 1; stack.push({ x: p.x, y: p.y + 1 }); }
          }
        }

        // Quedarse con el componente más grande (el tapete real).
        if (area > bestArea) {
          bestArea = area;
          bestTL = pxTL;
          bestTR = pxTR;
          bestBR = pxBR;
          bestBL = pxBL;
        }
      }
    }

    // Umbral mínimo de área: el tapete debe ocupar >15% de la imagen.
    if (bestArea <= total * 0.15 || !bestTL || !bestTR || !bestBR || !bestBL) {
      return { corners: null, greenPct };
    }

    return {
      corners: [bestTL, bestTR, bestBR, bestBL], // [TL, TR, BR, BL]
      greenPct
    };
  }

  // ---------- Detección y clasificación de bolas ----------
  function detectBalls(imageData, quad) {
    const { data, width, height } = imageData;
    const shrunken = shrinkQuad(quad, 0.92); // 8% de margen interior para no confundir huecos negros con bola 8
    const visited = new Uint8Array(width * height);

    function isBallPixel(x, y) {
      if (x < 0 || x >= width || y < 0 || y >= height) return false;
      const idx = y * width + x;
      if (visited[idx]) return false;
      const i = idx * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (isTapete(r, g, b)) return false; // es tapete, no bola
      if (!pointInQuad({ x, y }, shrunken)) return false;
      return true;
    }

    const blobs = [];

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        if (!isBallPixel(x, y)) continue;

        // BFS 4-conectada (pila iterativa).
        const stack = [{ x, y }];
        visited[rowOff + x] = 1;
        let px = 0, py = 0, count = 0;
        let minX = x, maxX = x, minY = y, maxY = y;
        let sumR = 0, sumG = 0, sumB = 0;
        let whiteCount = 0, darkCount = 0;

        while (stack.length > 0) {
          const p = stack.pop();
          px += p.x;
          py += p.y;
          count++;
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;

          const i = (p.y * width + p.x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          sumR += r; sumG += g; sumB += b;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if (lum > 185 && sat < 45) whiteCount++;
          if (lum < 75) darkCount++;

          const ny = p.y;
          if (p.x - 1 >= 0 && !visited[ny * width + p.x - 1] && isBallPixel(p.x - 1, ny)) { visited[ny * width + p.x - 1] = 1; stack.push({ x: p.x - 1, y: ny }); }
          if (p.x + 1 < width && !visited[ny * width + p.x + 1] && isBallPixel(p.x + 1, ny)) { visited[ny * width + p.x + 1] = 1; stack.push({ x: p.x + 1, y: ny }); }
          if (p.y - 1 >= 0 && !visited[(p.y - 1) * width + p.x] && isBallPixel(p.x, p.y - 1)) { visited[(p.y - 1) * width + p.x] = 1; stack.push({ x: p.x, y: p.y - 1 }); }
          if (p.y + 1 < height && !visited[(p.y + 1) * width + p.x] && isBallPixel(p.x, p.y + 1)) { visited[(p.y + 1) * width + p.x] = 1; stack.push({ x: p.x, y: p.y + 1 }); }
        }

        const cx = px / count;
        const cy = py / count;
        // Descartar blobs cuyo centro cae en un hueco (esquina o punto medio de lado).
        if (isNearPocket(cx, cy, quad)) continue;
        const w = maxX - minX + 1;
        const h = maxY - minY + 1;
        const r = Math.max(w, h) / 2;
        const aspect = w / h;

        // Radio esperado relativo al lado corto del tapete (espacio de proc).
        const tblW = dist(quad[0], quad[1]); // tl -> tr
        const tblH = dist(quad[0], quad[3]); // tl -> bl
        const shortSide = Math.min(tblW, tblH);
        const rMin = Math.max(3, 0.025 * shortSide);
        const rMax = Math.min(30, 0.07 * shortSide);
        if (r < rMin || r > rMax) continue;
        if (aspect < 0.7 || aspect > 1.4) continue;
        if (count < Math.PI * r * r * 0.3) continue;

        const avgR = sumR / count;
        const avgG = sumG / count;
        const avgB = sumB / count;
        const avgLum = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB;
        const avgSat = Math.max(avgR, avgG, avgB) - Math.min(avgR, avgG, avgB);
        const whitePct = whiteCount / count;

        let tipo = 'solid';
        if (avgLum < 75) {
          tipo = 'eight';
        } else if (avgLum > 175 && avgSat < 45) {
          tipo = 'cue';
        } else if (whitePct > 0.32) {
          tipo = 'striped';
        } else {
          tipo = 'solid';
        }

        blobs.push({ x: cx, y: cy, r, tipo, score: count, _lum: avgLum, _sat: avgSat, _whitePct: whitePct });
      }
    }

    // Si varias bolas califican como blanca (cue), quedarse con la de mayor lum / menor sat.
    const cues = blobs.filter(b => b.tipo === 'cue');
    if (cues.length > 1) {
      cues.sort((a, b) => (b._lum - a._lum) || (a._sat - b._sat));
      for (let k = 1; k < cues.length; k++) {
        const loser = cues[k];
        loser.tipo = loser._whitePct > 0.32 ? 'striped' : 'solid';
      }
    }

    // Limpiar campos internos antes de devolver.
    return blobs.map(({ _lum, _sat, _whitePct, ...rest }) => rest);
  }

  // ---------- Suavizado EMA y bloqueo de esquinas ----------
  function smoothCorners(corners) {
    if (cornersLocked) return smoothedCorners.map(p => ({ x: p.x, y: p.y }));
    if (!smoothedCorners) {
      smoothedCorners = corners.map(p => ({ x: p.x, y: p.y }));
      stableFrames = 1;
      if (stableFrames >= LOCK_FRAMES) cornersLocked = true;
      return smoothedCorners.map(p => ({ x: p.x, y: p.y }));
    }
    const out = [];
    for (let i = 0; i < 4; i++) {
      out.push({
        x: EMA_ALPHA * corners[i].x + (1 - EMA_ALPHA) * smoothedCorners[i].x,
        y: EMA_ALPHA * corners[i].y + (1 - EMA_ALPHA) * smoothedCorners[i].y
      });
    }
    smoothedCorners = out;
    stableFrames++;
    if (!cornersLocked && stableFrames >= LOCK_FRAMES) cornersLocked = true;
    return out.map(p => ({ x: p.x, y: p.y }));
  }

  // ---------- Seguimiento de bolas ----------
  function trackBalls(detected) {
    const now = [];
    const used = new Array(tracked.length).fill(false);
    for (const d of detected) {
      let best = -1; let bestDist = TRACK_MAX_DIST;
      for (let i = 0; i < tracked.length; i++) {
        if (used[i]) continue;
        const t = tracked[i];
        const d2 = Math.hypot(d.x - t.x, d.y - t.y);
        if (d2 < bestDist) { bestDist = d2; best = i; }
      }
      if (best >= 0) {
        const t = tracked[best];
        used[best] = true;
        t.missed = 0;
        t.x = 0.6 * d.x + 0.4 * t.x;
        t.y = 0.6 * d.y + 0.4 * t.y;
        t.r = 0.6 * d.r + 0.4 * d.r;
        if (d.tipo === 'cue' || d.tipo === 'eight' || t.tipo === null) t.tipo = d.tipo;
        now.push(t);
      } else {
        now.push({ id: nextTrackId++, tipo: d.tipo, x: d.x, y: d.y, r: d.r, missed: 0 });
      }
    }
    for (let i = 0; i < tracked.length; i++) {
      if (!used[i]) {
        tracked[i].missed++;
        if (tracked[i].missed <= TRACK_MAX_MISSED) now.push(tracked[i]);
      }
    }
    tracked = now;
    return tracked.map(t => ({ id: t.id, tipo: t.tipo, x: t.x, y: t.y, r: t.r }));
  }

  function resetTracking() {
    tracked = [];
    nextTrackId = 0;
    smoothedCorners = null;
    cornersLocked = false;
    stableFrames = 0;
    tableDetectedAnnounced = false;
  }

  // ---------- Proceso principal ----------
  function processFrame(videoEl) {
    if (!videoEl || !videoEl.videoWidth) {
      return { corners: null, balls: [], greenPct: 0, announced: false };
    }

    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const scale = PROC_W / vw;
    const procH = Math.round(vh * scale);

    ensureOffscreen(procH);
    offCtx.drawImage(videoEl, 0, 0, PROC_W, procH);
    const imageData = offCtx.getImageData(0, 0, PROC_W, procH);

    const det = detectTable(imageData);
    let corners = det.corners;
    const greenPct = det.greenPct;

    // Si el tapete está bloqueado pero este frame no lo detecta, seguir usando smoothedCorners.
    if (!corners && cornersLocked && smoothedCorners) {
      corners = smoothedCorners.map(p => ({ x: p.x, y: p.y }));
    }

    let balls = [];
    let announced = false;

    if (corners && corners.length === 4) {
      const smoothed = smoothCorners(corners);
      if (!tableDetectedAnnounced) {
        tableDetectedAnnounced = true;
        announced = true;
      }
      corners = smoothed;

      const detected = detectBalls(imageData, corners);
      const trackedBalls = trackBalls(detected);

      // Todo se detecta en espacio de proc (0..PROC_W x 0..procH). Normalizar a 0..1 antes de
      // devolver, para que camera.js pueda mapear directamente al rect visible de pantalla sin
      // depender de la resolución nativa del vídeo.
      corners = corners.map(p => ({ x: p.x / PROC_W, y: p.y / procH }));
      balls = trackedBalls.map(b => ({
        id: b.id,
        tipo: b.tipo,
        x: b.x / PROC_W,
        y: b.y / procH,
        radio: b.r / PROC_W
      }));
    }

    return { corners, balls, greenPct, announced };
  }

  return {
    processFrame,
    resetTracking,
    get tableDetectedAnnounced() { return tableDetectedAnnounced; },
    set tableDetectedAnnounced(v) { tableDetectedAnnounced = v; }
  };
})();
