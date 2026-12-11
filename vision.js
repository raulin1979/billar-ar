const vision = (() => {
  let cv = null;
  let ready = false;
  let loadPromise = null;

  // HSV para tapete verde/turquesa en OpenCV (H: 0-180, S: 0-255, V: 0-255)
  const HSV_LOW = [70, 40, 30];
  const HSV_HIGH = [105, 255, 200];

  // Plano cenital destino (pixeles)
  const TOP_W = 1000;
  const TOP_H = 500;

  // Margen de seguridad para descartar bolas en bordes/troneras (% del lado)
  const EDGE_MARGIN_PCT = 0.04;

  // Umbral de porcentaje de blanco para clasificar rayada vs lisa
  const WHITE_PCT_THRESHOLD = 0.30;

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

  function orderCorners(pts) {
    const bySum = pts.slice().sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = bySum[0];
    const br = bySum[3];
    const rest = [bySum[1], bySum[2]].sort((a, b) => (a.x - a.y) - (b.x - b.y));
    return [tl, rest[0], br, rest[1]];
  }

  function detectTableCorners(srcMat) {
    const blurred = new cv.Mat();
    const hsv = new cv.Mat();
    const mask = new cv.Mat();
    const morph = new cv.Mat();
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    const approx = new cv.Mat();
    let corners = null;
    try {
      cv.medianBlur(srcMat, blurred, 5);
      cv.cvtColor(blurred, hsv, cv.COLOR_RGBA2HSV);
      cv.inRange(hsv, new cv.Scalar(HSV_LOW[0], HSV_LOW[1], HSV_LOW[2], 0),
                 new cv.Scalar(HSV_HIGH[0], HSV_HIGH[1], HSV_HIGH[2], 0), mask);
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(17, 17));
      cv.morphologyEx(mask, morph, cv.MORPH_CLOSE, kernel);
      cv.findContours(morph, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      let bestArea = 0; let bestIdx = -1;
      for (let i = 0; i < contours.size(); i++) {
        const area = cv.contourArea(contours.get(i));
        if (area > bestArea) { bestArea = area; bestIdx = i; }
      }
      if (bestIdx >= 0 && bestArea > 5000) {
        const cnt = contours.get(bestIdx);
        const peri = cv.arcLength(cnt, true);
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        if (approx.rows === 4) {
          const d = approx.data32S;
          const pts = [
            { x: d[0], y: d[1] },
            { x: d[2], y: d[3] },
            { x: d[4], y: d[5] },
            { x: d[6], y: d[7] }
          ];
          corners = orderCorners(pts);
        }
      }
    } finally {
      releaseM(blurred, hsv, mask, morph, contours, hierarchy, approx);
    }
    return corners;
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
    return { H, Hinv };
  }

  function mapTopDownToImage(Hinv, x, y) {
    const pt = cv.matFromArray(1, 1, cv.CV_32FC2, [x, y]);
    const out = new cv.Mat();
    cv.perspectiveTransform(pt, out, Hinv);
    const d = out.data32F;
    const res = { x: d[0], y: d[1] };
    pt.delete(); out.delete();
    return res;
  }

  function classifyBallType(grayMat, cx, cy, r) {
    let total = 0; let bright = 0; let whiteRing = 0; let ringTotal = 0;
    const innerR = Math.max(2, r * 0.35);   // ignora brillo central de lampara
    const outerR = r * 0.88;
    const step = 1.5;
    for (let a = 0; a < Math.PI * 2; a += 0.25) {
      for (let rr = 0; rr < outerR; rr += step) {
        const px = cx + Math.cos(a) * rr;
        const py = cy + Math.sin(a) * rr;
        if (px < 0 || px >= grayMat.cols || py < 0 || py >= grayMat.rows) continue;
        const v = grayMat.ucharAt(py, px);
        total++;
        if (v > 200) bright++;
        if (rr >= innerR) {
          ringTotal++;
          if (v > 200) whiteRing++;
        }
      }
    }
    const overallPct = total === 0 ? 0 : bright / total;
    const ringPct = ringTotal === 0 ? 0 : whiteRing / ringTotal;
    if (overallPct > 0.85) return 'cue';           // bola blanca casi toda blanca
    if (overallPct < 0.15) return 'eight';         // bola negra muy oscura
    if (ringPct > WHITE_PCT_THRESHOLD) return 'striped';
    return 'solid';
  }

  function detectBallsTopDown(topMat, Hinv) {
    const gray = new cv.Mat();
    const blurred = new cv.Mat();
    const circles = new cv.Mat();
    const balls = [];
    try {
      cv.cvtColor(topMat, gray, cv.COLOR_RGBA2GRAY);
      cv.medianBlur(gray, blurred, 3);
      cv.HoughCircles(blurred, circles, cv.HOUGH_GRADIENT, 1.5, 25, 80, 25, 10, 35);
      const n = circles.rows;
      for (let i = 0; i < n; i++) {
        const cx = circles.data32F[i * 3];
        const cy = circles.data32F[i * 3 + 1];
        const r = circles.data32F[i * 3 + 2];
        // Filtro de borde/troneras (4% del perimetro del tapete)
        if (cx < TOP_W * EDGE_MARGIN_PCT || cx > TOP_W * (1 - EDGE_MARGIN_PCT)) continue;
        if (cy < TOP_H * EDGE_MARGIN_PCT || cy > TOP_H * (1 - EDGE_MARGIN_PCT)) continue;
        const tipo = classifyBallType(gray, cx, cy, r);
        const imgPt = mapTopDownToImage(Hinv, cx, cy);
        balls.push({ id: i, tipo, x: imgPt.x, y: imgPt.y, radio: r });
      }
    } finally {
      releaseM(gray, blurred, circles);
    }
    return balls;
  }

  async function processFrame(videoEl) {
    const ok = await ensureOpenCV();
    if (!ok || !cv) return { corners: null, balls: [] };
    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    const tmp = document.createElement('canvas');
    tmp.width = vw; tmp.height = vh;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(videoEl, 0, 0, vw, vh);
    const src = cv.matFromImageData(tctx.getImageData(0, 0, vw, vh));
    let corners = null; let balls = [];
    try {
      corners = detectTableCorners(src);
      if (corners && corners.length === 4) {
        let Hinv = null;
        try {
          const { H, Hinv: hInv } = computeHomographies(corners);
          Hinv = hInv;
          const warped = new cv.Mat();
          try {
            cv.warpPerspective(src, warped, H, new cv.Size(TOP_W, TOP_H));
            balls = detectBallsTopDown(warped, Hinv);
          } finally { warped.delete(); H.delete(); }
        } finally { if (Hinv) Hinv.delete(); }
      }
    } finally {
      src.delete();
    }
    return { corners, balls };
  }

  return { processFrame, ensureOpenCV, ready: () => ready };
})();
