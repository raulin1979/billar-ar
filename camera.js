const camera = (() => {
  const video = document.getElementById('cameraVideo');
  const overlay = document.getElementById('overlay');
  let stream = null;

  // Dimensiones nativas del vídeo (espacio de cámara).
  let videoWidth = 640;
  let videoHeight = 480;

  // Canvas oculto para procesar a resolución reducida (máxima fluidez).
  const procCanvas = document.createElement('canvas');
  procCanvas.width = 320;
  procCanvas.height = 180;
  const procCtx = procCanvas.getContext('2d', { willReadFrequently: true });

  // Última detección estable del tapete (4 esquinas en coordenadas de pantalla/overlay).
  let lastTableCorners = null;   // [{x,y}, {x,y}, {x,y}, {x,y}] o null
  let tableDetectedAnnounced = false;
  let lastDetectedBalls = [];    // bolas detectadas en el último frame
  let lastGreenPct = 0;          // porcentaje de pixeles verdes (tapete) en el frame

  async function start() {
    if (stream) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: 1280, height: 720 }
      });
      video.srcObject = stream;
      await new Promise((resolve) => { video.onloadedmetadata = resolve; });
      videoWidth = video.videoWidth || 640;
      videoHeight = video.videoHeight || 480;
      overlay.width = overlay.clientWidth || 1280;
      overlay.height = overlay.clientHeight || 720;
      video.play();
    } catch (err) {
      console.error('No se pudo acceder a la cámara:', err);
      throw err;
    }
  }

  function stop() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
    }
    lastTableCorners = null;
    tableDetectedAnnounced = false;
    lastDetectedBalls = [];
  }

  // Devuelve el rectángulo donde se dibuja realmente el vídeo dentro del stage
  // (objeto fit: cover), para poder mapear coordenadas pantalla <-> cámara.
  function getVideoDisplayRect() {
    const stage = document.querySelector('.stage');
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    const ar = videoWidth / videoHeight;
    const sar = sw / sh;
    let w, h, x, y;
    if (ar > sar) {
      w = sw;
      h = sw / ar;
      x = 0;
      y = (sh - h) / 2;
    } else {
      h = sh;
      w = sh * ar;
      x = (sw - w) / 2;
      y = 0;
    }
    return { x, y, w, h };
  }

  // Coordenadas de pantalla (sobre el canvas/overlay) -> coordenadas de cámara/vídeo.
  function screenToVideo(sx, sy) {
    const r = getVideoDisplayRect();
    if (sx < r.x || sx > r.x + r.w || sy < r.y || sy > r.y + r.h) return null;
    const nx = (sx - r.x) / r.w;
    const ny = (sy - r.y) / r.h;
    return { x: nx * videoWidth, y: ny * videoHeight };
  }

  // Coordenadas de cámara/vídeo -> coordenadas de pantalla (overlay).
  function videoToScreen(vx, vy) {
    const r = getVideoDisplayRect();
    const nx = vx / videoWidth;
    const ny = vy / videoHeight;
    return { x: r.x + nx * r.w, y: r.y + ny * r.h };
  }

  // ---------- Detección de tapete por proyección de filas/columnas (HSL) ----------
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) { h = s = 0; }
    else {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        case b: h = (r - g) / d + 4; break;
      }
      h /= 6;
    }
    return { h: h * 360, s: s * 100, l: l * 100 };
  }

  // Escanea el fotograma a baja resolución y devuelve las 4 esquinas del tapete
  // detectado por proyección de filas y columnas, mapeadas a coordenadas de pantalla.
  function autoDetectTable() {
    const vw = video.videoWidth || videoWidth;
    const vh = video.videoHeight || videoHeight;
    procCtx.drawImage(video, 0, 0, procCanvas.width, procCanvas.height);
    const imgData = procCtx.getImageData(0, 0, procCanvas.width, procCanvas.height);
    const data = imgData.data;
    const pw = procCanvas.width;
    const ph = procCanvas.height;

    // Máscara de píxeles de tapete (HSL: H 120-215, S > 25%, L 20-80%).
    const isTable = new Uint8Array(pw * ph);
    let tableCount = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const hsl = rgbToHsl(r, g, b);
      if (hsl.h >= 120 && hsl.h <= 215 && hsl.s > 25 && hsl.l >= 20 && hsl.l <= 80) {
        isTable[i >> 2] = 1;
        tableCount++;
      }
    }
    lastGreenPct = tableCount / (pw * ph);

    // Si el tapete ocupa menos del 15% de la imagen, no hay mesa.
    if (tableCount < pw * ph * 0.15) return null;

    // Proyección por columnas: ancho de tapete en cada columna X.
    const colCount = new Uint32Array(pw);
    // Proyección por filas: ancho de tapete en cada fila Y.
    const rowCount = new Uint32Array(ph);
    for (let y = 0; y < ph; y++) {
      let rowSum = 0;
      for (let x = 0; x < pw; x++) {
        if (isTable[y * pw + x]) {
          rowSum++;
          colCount[x]++;
        }
      }
      rowCount[y] = rowSum;
    }
    const thresholdCol = pw * 0.30;
    const thresholdRow = ph * 0.30;

    // topY: primera fila donde el ancho de tapete supera el 30% de la imagen.
    // bottomY: última fila que cumple eso.
    let topY = null, bottomY = null;
    for (let y = 0; y < ph; y++) {
      if (rowCount[y] >= thresholdCol) { topY = y; break; }
    }
    for (let y = ph - 1; y >= 0; y--) {
      if (rowCount[y] >= thresholdCol) { bottomY = y; break; }
    }
    if (topY === null || bottomY === null || bottomY <= topY) return null;

    // En la franja superior, busca el píxel de tapete más a la izquierda y derecha.
    const bandTop = Math.floor(ph * 0.15);
    const bandBot = Math.floor(ph * 0.15);
    let topLeftX = null, topRightX = null;
    let bottomLeftX = null, bottomRightX = null;

    for (let y = topY; y <= Math.min(topY + bandTop, bottomY); y++) {
      for (let x = 0; x < pw; x++) {
        if (isTable[y * pw + x]) {
          if (topLeftX === null || x < topLeftX) topLeftX = x;
          if (topRightX === null || x > topRightX) topRightX = x;
        }
      }
    }
    for (let y = Math.max(bottomY - bandBot, topY); y <= bottomY; y++) {
      for (let x = 0; x < pw; x++) {
        if (isTable[y * pw + x]) {
          if (bottomLeftX === null || x < bottomLeftX) bottomLeftX = x;
          if (bottomRightX === null || x > bottomRightX) bottomRightX = x;
        }
      }
    }
    if (topLeftX === null || topRightX === null || bottomLeftX === null || bottomRightX === null) return null;

    // Mapear de coordenadas del canvas oculto (320x180) a coordenadas de pantalla/overlay.
    const mapX = (x) => (x / pw) * overlay.clientWidth;
    const mapY = (y) => (y / ph) * overlay.clientHeight;

    return [
      { x: mapX(topLeftX),   y: mapY(topY) },    // superior-izquierda
      { x: mapX(topRightX),  y: mapY(topY) },    // superior-derecha
      { x: mapX(bottomRightX), y: mapY(bottomY) }, // inferior-derecha
      { x: mapX(bottomLeftX),  y: mapY(bottomY) }  // inferior-izquierda
    ];
  }

  // Verifica si un punto está dentro del polígono de 4 esquinas (ray casting).
  function pointInPolygon(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      if ((yi > pt.y) !== (yj > pt.y)) {
        const xInt = (xj - xi) * (pt.y - yi) / (yj - yi) + xi;
        if (pt.x < xInt) inside = !inside;
      }
    }
    return inside;
  }

  // Detecta bolas dentro del polígono del tapete (con margen interior del 4%).
  function detectBallsInTable(poly) {
    if (!poly || poly.length !== 4) return [];
    const vw = video.videoWidth || videoWidth;
    const vh = video.videoHeight || videoHeight;
    procCtx.drawImage(video, 0, 0, procCanvas.width, procCanvas.height);
    const imgData = procCtx.getImageData(0, 0, procCanvas.width, procCanvas.height);
    const data = imgData.data;
    const pw = procCanvas.width;
    const ph = procCanvas.height;

    // Color promedio del tapete en el centro de la mesa.
    const cx = Math.floor(pw / 2), cy = Math.floor(ph / 2);
    const midIdx = (cy * pw + cx) * 4;
    const tapeteR = data[midIdx], tapeteG = data[midIdx + 1], tapeteB = data[midIdx + 2];

    // Construye máscara de píxeles que contrastan con el tapete (distancia RGB > 45).
    const isBall = new Uint8Array(pw * ph);
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const d = Math.hypot(r - tapeteR, g - tapeteG, b - tapeteB);
      if (d > 45) isBall[i >> 2] = 1;
    }

    // Polígono en coordenadas del canvas oculto (320x180).
    const polyProc = poly.map((p) => ({
      x: (p.x / overlay.clientWidth) * pw,
      y: (p.y / overlay.clientHeight) * ph
    }));

    // Agrupación simple: busca píxeles de bola dentro del polígono y agrupa por proximidad.
    const visited = new Uint8Array(pw * ph);
    const balls = [];
    const margin = 0.04; // 4% de margen interior para no pillar troneras.

    function polyContainsProc(x, y) {
      return pointInPolygon({ x, y }, polyProc);
    }

    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        const idx = y * pw + x;
        if (!isBall[idx] || visited[idx]) continue;
        if (!polyContainsProc(x, y)) continue;
        // Flood fill limitado para encontrar la mancha circular.
        const stack = [{ x, y }];
        visited[idx] = 1;
        let minX = x, maxX = x, minY = y, maxY = y;
        let count = 0;
        while (stack.length > 0 && count < 2000) {
          const cur = stack.pop();
          count++;
          minX = Math.min(minX, cur.x); maxX = Math.max(maxX, cur.x);
          minY = Math.min(minY, cur.y); maxY = Math.max(maxY, cur.y);
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = cur.x + dx, ny = cur.y + dy;
            if (nx < 0 || nx >= pw || ny < 0 || ny >= ph) continue;
            const nidx = ny * pw + nx;
            if (visited[nidx] || !isBall[nidx]) continue;
            if (!polyContainsProc(nx, ny)) continue;
            visited[nidx] = 1;
            stack.push({ x: nx, y: ny });
          }
        }
        // Solo manchas de tamaño razonable (bola).
        const w = maxX - minX + 1;
        const h = maxY - minY + 1;
        const area = count;
        if (w < 6 || w > 40 || h < 6 || h > 40 || area < 20 || area > 600) continue;
        // Debe ser aproximadamente circular.
        if (Math.abs(w - h) > Math.max(w, h) * 0.4) continue;

        const cxProc = (minX + maxX) / 2;
        const cyProc = (minY + maxY) / 2;
        const rProc = Math.max(w, h) / 2;

        // Mapea de vuelta a coordenadas de pantalla.
        const scrX = (cxProc / pw) * overlay.clientWidth;
        const scrY = (cyProc / ph) * overlay.clientHeight;
        const scrR = ((rProc / Math.min(pw, ph)) * Math.min(overlay.clientWidth, overlay.clientHeight));

        // Clasifica tipo de bola por porcentaje de blanco (ignorando centro brillante).
        // Muestreo anular alrededor del centro.
        let total = 0, bright = 0;
        const innerR = Math.max(2, rProc * 0.35);
        const outerR = rProc * 0.88;
        const step = 1.5;
        for (let a = 0; a < Math.PI * 2; a += 0.25) {
          for (let rr = 0; rr < outerR; rr += step) {
            const px = cxProc + Math.cos(a) * rr;
            const py = cyProc + Math.sin(a) * rr;
            if (px < 0 || px >= pw || py < 0 || py >= ph) continue;
            const v = data[(Math.floor(py) * pw + Math.floor(px)) * 4];
            total++;
            if (v > 200) bright++;
            if (rr >= innerR && v > 200) {
              // anillo brillante -> rayada
            }
          }
        }
        const overallPct = total === 0 ? 0 : bright / total;
        let tipo = 'solid';
        if (overallPct > 0.85) tipo = 'cue';
        else if (overallPct < 0.15) tipo = 'eight';
        else if (overallPct > 0.30) tipo = 'striped';

        lastDetectedBalls.push({ id: balls.length, tipo, x: scrX, y: scrY, radio: scrR });
        balls.push({ id: balls.length, tipo, x: scrX, y: scrY, radio: scrR });
      }
    }
    return balls;
  }

  // Ejecuta una detección completa de tapete y bolas en el frame actual.
  // Devuelve { corners, balls, announced }.
  function processFrameNow() {
    const corners = autoDetectTable();
    let balls = [];
    let announced = false;
    if (corners && corners.length === 4) {
      balls = detectBallsInTable(corners);
      lastTableCorners = corners;
      if (!tableDetectedAnnounced) {
        tableDetectedAnnounced = true;
        announced = true;
      }
    } else {
      // Si se pierde el tapete por más de unos frames, resetea el anuncio.
      // (Se mantiene tableDetectedAnnounced hasta que llame resetDetection desde ui.)
    }
    lastDetectedBalls = balls;
    return { corners, balls, announced };
  }

  function resetDetection() {
    lastTableCorners = null;
    tableDetectedAnnounced = false;
    lastDetectedBalls = [];
  }

  function onResize(cb) {
    const ro = new ResizeObserver(() => cb && cb());
    ro.observe(document.querySelector('.stage'));
    ro.observe(overlay);
  }

  return {
    start, stop, screenToVideo, videoToScreen, onResize, video, overlay,
    processFrameNow, resetDetection,
    get lastCorners() { return lastTableCorners; },
    get lastBalls() { return lastDetectedBalls; },
    get lastGreenPct() { return lastGreenPct; }
  };
})();
