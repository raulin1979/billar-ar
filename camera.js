const camera = (() => {
  const video = document.getElementById('cameraVideo');
  const overlay = document.getElementById('overlay');
  let stream = null;

  // Dimensiones nativas del vídeo (espacio de cámara).
  let videoWidth = 640;
  let videoHeight = 480;

  // Última detección estable del tapete (4 esquinas en coordenadas de pantalla/overlay).
  let lastTableCorners = null;
  let tableDetectedAnnounced = false;
  let lastDetectedBalls = [];
  let lastGreenPct = 0;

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
      const stage = document.querySelector('.stage');
      overlay.width = stage.clientWidth || 1280;
      overlay.height = stage.clientHeight || 720;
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

  // Rectángulo donde se dibuja realmente el vídeo dentro del stage (object-fit: cover),
  // para mapear coordenadas pantalla <-> cámara.
  function getVideoDisplayRect() {
    const stage = document.querySelector('.stage');
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    const ar = videoWidth / videoHeight;
    const sar = sw / sh;
    let w, h, x, y;
    if (ar > sar) {
      // El video llena el alto (object-fit: cover) cuando es mas ancho relativo al stage.
      h = sh;
      w = sh * ar;
      x = (sw - w) / 2;
      y = 0;
    } else {
      // El video llena el ancho cuando es mas alto relativo al stage.
      w = sw;
      h = sw / ar;
      x = 0;
      y = (sh - h) / 2;
    }
    return { x, y, w, h };
  }

  // Coordenadas de pantalla -> coordenadas de cámara/vídeo.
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

  // Ejecuta detección de tapete y bolas en el frame actual (lógica CV en vision.js).
  // Las coordenadas vienen en espacio de vídeo nativo y se convierten a pantalla (overlay).
  async function processFrameNow(videoEl) {
    const result = await vision.processFrame(videoEl);
    // Esquinas de video -> pantalla.
    const corners = (result.corners || []).map((p) => camera.videoToScreen(p.x, p.y));
    // Bolas de video -> pantalla, con radio escalado al rectangulo visible del vídeo.
    const disp = getVideoDisplayRect();
    const sx = disp.w / videoWidth;
    const sy = disp.h / videoHeight;
    const balls = (result.balls || []).map((b) => {
      const s = camera.videoToScreen(b.x, b.y);
      const radio = b.radio * Math.min(sx, sy);
      return { id: b.id, tipo: b.tipo, x: s.x, y: s.y, radio };
    });
    lastTableCorners = corners;
    lastDetectedBalls = balls;
    lastGreenPct = result.greenPct || 0;
    tableDetectedAnnounced = result.announced === true;
    return { corners, balls, announced: tableDetectedAnnounced };
  }

  function resetDetection() {
    lastTableCorners = null;
    tableDetectedAnnounced = false;
    lastDetectedBalls = [];
    vision.resetTracking();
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
