const vision = (() => {
  let cv = null;
  let ready = false;
  let loadPromise = null;

  // HSV para tapete verde/turquesa (OpenCV: H 0-180, S 0-255, V 0-255).
  const HSV_LOW = [30, 20, 20];
  const HSV_HIGH = [120, 255, 255];

  // Plano cenital destino (pixeles), proporcion 2:1 estandar de billar.
  const TOP_W = 1000;
  const TOP_H = 500;

  // Margen para descartar detectores en bordes/troneras (% del lado).
  const EDGE_MARGIN_PCT = 0.06;

  // Suavizado temporal (EMA) de las esquinas del tapete.
  const EMA_ALPHA = 0.4;
  let smoothedCorners = null; // [{x,y}, {x,y}, {x,y}, {x,y}] en espacio de procesamiento

  // Seguimiento entre frames (espacio cenital).
  const TRACK_MAX_DIST = 70;
  const TRACK_MAX_MISSED = 6;
  let tracked = []; // {id, tipo, x, y, r, missed}
  let nextTrackId = 0;

  const MAX_PROC_W = 640; // cap de ancho para el procesamiento CV (rendimiento movil)

  // Bloqueo temporal de esquinas tras detectar establemente el tapete.
  let stableFrames = 0;
  let cornersLocked = false;

  async function ensureOpenCV() {
    if (ready) return true;
    if (loadPromise) { await loadPromise; return ready; }
    loadPromise = new Promise((resolve) => {
      if (window.cv) {
        cv = window.cv;
        ready = true;
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://docs.opencv.org/4.x/opencv.js';
      script.onload = () => {
        const ti = setInterval(() => {
          if (window.cv && window.cv.getPerspectiveTransform) {
            clearInterval(ti);
            cv = window.cv;
            ready = true;
            resolve();
          }
        }, 25);
        setTimeout(() => { clearInterval(ti); resolve(false); }, 15000);
      };
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
    await loadPromise;
    return ready;
  }

  function releaseM(...mats) { mats.forEach((m) => { if (m) m.delete(); }); }

  // Ordena 4 puntos como [esquina-sup-izq, sup-der, inf-der, inf-izq].
  function orderCorners(pts) {
    const bySum = pts.slice().sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = bySum[0];
    const br = bySum[3];
    const rest = [bySum[1], bySum[2]];
    const tr = (rest[0].x - rest[0].y) >= (rest[1].x - rest[1].y) ? rest[0] : rest[1];
    const bl = (rest[0].x - rest[0].y) >= (rest[1].x - rest[1].y) ? rest[1] : rest[0];
    return [tl, tr, br, bl];
  }

  // Extrae puntos {x,y} de un Mat de contorno (data32S: x0,y0,x1,y1,...).
  function contourPoints(cnt) {
    const d = cnt.data32S;
    const pts = [];
    for (let i = 0; i < d.length; i += 2) pts.push({ x: d[i], y: d[i + 1] });
    return pts;
  }

  // Convex hull (monotone chain) de un conjunto de puntos.
  function convexHull(pts) {
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const sorted = pts.slice().sort((a, b) => a.x === b.x ? a.y - b.y : a.x - b.x);
    if (sorted.length <= 2) return sorted;
    const lower = [];
    for (const p of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const p = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  // Aproxima las 4 esquinas del tapete a partir de un contorno. Si approxPolyDP no
  // da exactamente 4 vertices, usa el casco convejo y toma el extremo mas lejano
  // de cada cuadrante respecto al centroide.
  function getFourCorners(cnt) {
    const peri = cv.arcLength(cnt, true);
    const approx = new cv.Mat();
    let corners = null;
    try {
      cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
      if (approx.rows === 4) {
        corners = orderCorners(contourPoints(approx));
      }
    } finally { approx.delete(); }
    if (corners) return corners;

    // Fallback: casco convejo + 4 extremos por cuadrante.
    const pts = contourPoints(cnt);
    const hull = convexHull(pts);
    if (hull.length < 4) return null;
    const cx = hull.reduce((s, p) => s + p.x, 0) / hull.length;
    const cy = hull.reduce((s, p) => s + p.y, 0) / hull.length;
    const quad = { tl: null, tr: null, br: null, bl: null };
    const best = { tl: -1, tr: -1, br: -1, bl: -1 };
    for (const p of hull) {
      const dx = p.x - cx, dy = p.y - cy;
      const key = dx <= 0 && dy <= 0 ? 'tl' : dx > 0 && dy <= 0 ? 'tr' : dx > 0 && dy > 0 ? 'br' : 'bl';
      const d = dx * dx + dy * dy;
      if (d > best[key]) { best[key] = d; quad[key] = p; }
    }
    return [quad.tl, quad.tr, quad.br, quad.bl];
  }

  // Detecta las esquinas del tapete en el frame (espacio de procesamiento).
  // Devuelve { corners:[{x,y}]x4 o null, greenPct }.
  function detectTableCorners(srcMat) {
    const blurred = new cv.Mat();
    const hsv = new cv.Mat();
    const mask = new cv.Mat();
    const morph = new cv.Mat();
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    let corners = null;
    let greenPct = 0;
    let kernel = null;
    try {
      cv.medianBlur(srcMat, blurred, 5);
      cv.cvtColor(blurred, hsv, cv.COLOR_RGBA2HSV);
      const low = new cv.Mat(hsv.rows, hsv.cols, hsv.type(), [HSV_LOW[0], HSV_LOW[1], HSV_LOW[2], 0]);
      const high = new cv.Mat(hsv.rows, hsv.cols, hsv.type(), [HSV_HIGH[0], HSV_HIGH[1], HSV_HIGH[2], 255]);
      cv.inRange(hsv, low, high, mask);
      low.delete(); high.delete();
      const total = mask.rows * mask.cols;
      const count = cv.countNonZero(mask);
      greenPct = total > 0 ? count / total : 0;

      kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(25, 25));
      cv.morphologyEx(mask, morph, cv.MORPH_CLOSE, kernel);
      cv.findContours(morph, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

      let bestArea = 0; let bestIdx = -1;
      for (let i = 0; i < contours.size(); i++) {
        const area = cv.contourArea(contours.get(i));
        if (area > bestArea) { bestArea = area; bestIdx = i; }
      }
      // Umbral minimo: el tapete debe ocupar una porcion razonable del frame.
      if (bestIdx >= 0 && bestArea > srcMat.rows * srcMat.cols * 0.10) {
        corners = getFourCorners(contours.get(bestIdx));
      }
    } finally {
      releaseM(blurred, hsv, mask, morph, contours, hierarchy, kernel);
    }
    return { corners, greenPct };
  }

  // Suavizado EMA de esquinas entre frames (mismo orden de indices).
  // Una vez detectado el tapete de forma estable durante 10 frames seguidos,
  // se bloquean smoothedCorners hasta que se llame a resetTracking().
  function smoothCorners(corners) {
    if (cornersLocked) return smoothedCorners.map((p) => ({ x: p.x, y: p.y }));
    if (!smoothedCorners) {
      smoothedCorners = corners.map((p) => ({ x: p.x, y: p.y }));
      stableFrames = 1;
      if (stableFrames >= 10) cornersLocked = true;
      return smoothedCorners.map((p) => ({ x: p.x, y: p.y }));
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
    if (!cornersLocked && stableFrames >= 10) cornersLocked = true;
    return out.map((p) => ({ x: p.x, y: p.y }));
  }

  function computeHomographies(corners) {
    const src = cv.matFromArray(4, 1, cv.CV_32FC2, [
      corners[0].x, corners[0].y,
      corners[1].x, corners[1].y,
      corners[2].x, corners[2].y,
      corners[3].x, corners[3].y
    ]);
    const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0, TOP_W, 0, TOP_W, TOP_H, 0, TOP_H
    ]);
    const H = cv.getPerspectiveTransform(src, dst);
    const Hinv = cv.getPerspectiveTransform(dst, src);
    src.delete(); dst.delete();
    return { H, Hinv };
  }

  function mapTopDownToProc(Hinv, x, y) {
    const pt = cv.matFromArray(1, 1, cv.CV_32FC2, [x, y]);
    const out = new cv.Mat();
    cv.perspectiveTransform(pt, out, Hinv);
    const d = out.data32F;
    const res = { x: d[0], y: d[1] };
    pt.delete(); out.delete();
    return res;
  }

  // Clasifica el tipo de bola muestreando los pixeles internos del circulo (espacio cenital).
  function classifyBallType(grayMat, cx, cy, r) {
    let total = 0; let bright = 0;
    const innerR = Math.max(2, r * 0.30);   // ignora brillo central de lampara
    const outerR = r * 0.90;
    const step = 1.5;
    for (let a = 0; a < Math.PI * 2; a += 0.25) {
      for (let rr = innerR; rr < outerR; rr += step) {
        const px = cx + Math.cos(a) * rr;
        const py = cy + Math.sin(a) * rr;
        if (px < 0 || px >= grayMat.cols || py < 0 || py >= grayMat.rows) continue;
        const v = grayMat.ucharAt(py, px);
        total++;
        if (v > 200) bright++;
      }
    }
    const pct = total === 0 ? 0 : bright / total;
    if (pct > 0.80) return 'cue';           // blanca: mas de 80% pixeles claros
    if (pct < 0.20) return 'eight';         // negra: muy oscuro
    if (pct > 0.25 && pct < 0.55) return 'striped'; // rayada: franja blanca + color
    return 'solid';                         // lisa: color solido, poco blanco
  }

  // Supresion no maxima de circulos: elimina duplicados por proximidad de centros.
  function nmsCircles(circles) {
    // circles: [{x,y,r,score}]
    circles.sort((a, b) => b.score - a.score);
    const kept = [];
    for (const c of circles) {
      let dup = false;
      for (const k of kept) {
        const d = Math.hypot(c.x - k.x, c.y - k.y);
        if (d < 0.85 * (c.r + k.r)) { dup = true; break; }
      }
      if (!dup) kept.push(c);
    }
    return kept;
  }

  // Detecta bolas en el plano cenital yaSegmentado.
  // Devuelve bolas en espacio cenital: [{x,y,r,tipo,score}].
  function detectBallsTopDown(topMat, Hinv) {
    const gray = new cv.Mat();
    const blurred = new cv.Mat();
    const circles = new cv.Mat();
    const balls = [];
    try {
      cv.cvtColor(topMat, gray, cv.COLOR_RGBA2GRAY);
      cv.medianBlur(gray, blurred, 3);
      cv.HoughCircles(blurred, circles, cv.HOUGH_GRADIENT, 1.5, 30, 100, 30, 12, 45);

      const meanTapete = cv.mean(gray); // devuelve array JS [val0,val1,val2,val3] (no cv.Scalar)
      const tapeteGray = meanTapete[0];

      const n = circles.rows;
      const candidates = [];
      for (let i = 0; i < n; i++) {
        const cx = circles.data32F[i * 3];
        const cy = circles.data32F[i * 3 + 1];
        const r = circles.data32F[i * 3 + 2];
        // Filtro de borde/troneras.
        if (cx < TOP_W * EDGE_MARGIN_PCT || cx > TOP_W * (1 - EDGE_MARGIN_PCT)) continue;
        if (cy < TOP_H * EDGE_MARGIN_PCT || cy > TOP_H * (1 - EDGE_MARGIN_PCT)) continue;
        // Radio coherente con la escala de la mesa (pocos pixeles cenitales).
        if (r < 12 || r > 45) continue;

        // Contraste real respecto al color dominante del tapete.
        let circleGray = 0; let samples = 0;
        const step = 1.5;
        for (let a = 0; a < Math.PI * 2; a += 0.25) {
          for (let rr = r * 0.35; rr < r * 0.85; rr += step) {
            const px = cx + Math.cos(a) * rr;
            const py = cy + Math.sin(a) * rr;
            if (px < 0 || px >= gray.cols || py < 0 || py >= gray.rows) continue;
            circleGray += gray.ucharAt(py, px);
            samples++;
          }
        }
        if (samples === 0) continue;
        circleGray /= samples;
        const contrast = Math.abs(circleGray - tapeteGray);
        const isBrightCue = circleGray > 210;
        const isDarkEight = circleGray < 75;
        if (!isBrightCue && !isDarkEight && contrast < 35) continue;

        const score = r; // score simple: radio mayor = mas probable bola real
        candidates.push({ x: cx, y: cy, r, score });
      }

      const kept = nmsCircles(candidates);
      for (const c of kept) {
        const tipo = classifyBallType(gray, c.x, c.y, c.r);
        balls.push({ x: c.x, y: c.y, r: c.r, tipo });
      }
    } finally {
      releaseM(gray, blurred, circles);
    }
    return balls;
  }

  // Seguimiento por proximidad entre frames para estabilizar etiquetas.
  function trackBalls(detected) {
    const now = [];
    // Intenta emparejar cada deteccion con un rastro existente.
    const used = new Array(tracked.length).fill(false);
    for (const d of detected) {
      let best = -1; let bestDist = TRACK_MAX_DIST;
      for (let i = 0; i < tracked.length; i++) {
        if (used[i]) continue;
        const t = tracked[i];
        const dist = Math.hypot(d.x - t.x, d.y - t.y);
        if (dist < bestDist) { bestDist = dist; best = i; }
      }
      if (best >= 0) {
        const t = tracked[best];
        used[best] = true;
        t.missed = 0;
        // Suaviza posicion.
        t.x = 0.6 * d.x + 0.4 * t.x;
        t.y = 0.6 * d.y + 0.4 * t.y;
        t.r = 0.6 * d.r + 0.4 * t.r;
        // Actualiza tipo solo si la clasificacion es de alta confianza o es nuevo.
        if (d.tipo === 'cue' || d.tipo === 'eight' || t.tipo === null) t.tipo = d.tipo;
        now.push(t);
      } else {
        now.push({ id: nextTrackId++, tipo: d.tipo, x: d.x, y: d.y, r: d.r, missed: 0 });
      }
    }
    // Rastros sin deteccion: incrementa missed, conserva por unos frames.
    for (let i = 0; i < tracked.length; i++) {
      if (!used[i]) {
        tracked[i].missed++;
        if (tracked[i].missed <= TRACK_MAX_MISSED) now.push(tracked[i]);
      }
    }
    tracked = now;
    return tracked.map((t) => ({ id: t.id, tipo: t.tipo, x: t.x, y: t.y, r: t.r }));
  }

  function resetTracking() {
    tracked = [];
    nextTrackId = 0;
    smoothedCorners = null;
    cornersLocked = false;
    stableFrames = 0;
    tableDetectedAnnounced = false;
  }

  async function processFrame(videoEl) {
    const ok = await ensureOpenCV();
    if (!ok || !cv) return { corners: null, balls: [], greenPct: 0, announced: false };

    if (!videoEl || !videoEl.videoWidth) return { corners: null, balls: [], greenPct: 0, announced: false };

    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    const scale = Math.min(1, MAX_PROC_W / vw);
    const procW = Math.round(vw * scale);
    const procH = Math.round(vh * scale);

    const tmp = document.createElement('canvas');
    tmp.width = procW; tmp.height = procH;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(videoEl, 0, 0, procW, procH);
    const src = cv.matFromImageData(tctx.getImageData(0, 0, procW, procH));

    let corners = null;
    let balls = [];
    let greenPct = 0;
    let announced = false;
    const invScale = 1 / scale;

    try {
      const det = detectTableCorners(src);
      corners = det.corners;
      greenPct = det.greenPct;

      // Si el tapete esta bloqueado pero este frame no lo detecta (parpadeo),
      // seguimos usando smoothedCorners para no perder el tablero ni las bolas.
      if (!corners && cornersLocked && smoothedCorners) {
        corners = smoothedCorners.map((p) => ({ x: p.x, y: p.y }));
      }

      if (corners && corners.length === 4) {
        const smoothed = smoothCorners(corners);
        if (!tableDetectedAnnounced) {
          tableDetectedAnnounced = true;
          announced = true;
        }

        let Hinv = null;
        try {
          const { H, Hinv: hInv } = computeHomographies(smoothed);
          Hinv = hInv;
          const warped = new cv.Mat();
          try {
            cv.warpPerspective(src, warped, H, new cv.Size(TOP_W, TOP_H));
            const topBalls = detectBallsTopDown(warped, Hinv);
            const tracked = trackBalls(topBalls);
            // Mapea bolas del espacio cenital -> proc -> video (resolucion nativa).
            balls = tracked.map((b) => {
              const procPt = mapTopDownToProc(Hinv, b.x, b.y);
              const vx = procPt.x * invScale;
              const vy = procPt.y * invScale;
              const rProc = b.r * invScale;
              return { id: b.id, tipo: b.tipo, x: vx, y: vy, radio: rProc };
            });
          } finally { warped.delete(); H.delete(); }
        } finally { if (Hinv) Hinv.delete(); }

        // Devuelve las esquinas en resolucion nativa del video (proc * invScale).
        corners = smoothed.map((p) => ({ x: p.x * invScale, y: p.y * invScale }));
      } else {
        // Se perdio el tapete: no reseteamos announced inmediatamente para evitar
        // parpadeo de voz, pero dejamos de actualizar esquinas.
      }
    } finally {
      src.delete();
    }

    return { corners, balls, greenPct, announced };
  }

  let tableDetectedAnnounced = false;

  return {
    processFrame,
    ensureOpenCV,
    ready: () => ready,
    resetTracking,
    get tableDetectedAnnounced() { return tableDetectedAnnounced; },
    set tableDetectedAnnounced(v) { tableDetectedAnnounced = v; }
  };
})();
