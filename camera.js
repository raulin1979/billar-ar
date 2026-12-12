const camera = (() => {
  const video = document.getElementById('cameraVideo');
  const overlay = document.getElementById('overlay');
  let stream = null;

  let videoWidth = 640;
  let videoHeight = 480;

  let lastTableCorners = null;
  let tableDetectedAnnounced = false;
  let lastDetectedBalls = [];
  let lastGreenPct = 0;

  function syncOverlaySize() {
    const stage = document.querySelector('.stage');
    if (stage && overlay) {
      overlay.width = stage.clientWidth || window.innerWidth;
      overlay.height = stage.clientHeight || window.innerHeight;
    }
  }

  async function start() {
    if (stream) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      video.srcObject = stream;
      await new Promise((resolve) => { video.onloadedmetadata = resolve; });
      videoWidth = video.videoWidth || 640;
      videoHeight = video.videoHeight || 480;
      syncOverlaySize();
      await video.play();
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

  function getVideoDisplayRect() {
    const stage = document.querySelector('.stage');
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    const ar = videoWidth / videoHeight;
    const sar = sw / sh;
    let w, h, x, y;
    if (ar > sar) {
      h = sh;
      w = sh * ar;
      x = (sw - w) / 2;
      y = 0;
    } else {
      w = sw;
      h = sw / ar;
      x = 0;
      y = (sh - h) / 2;
    }
    return { x, y, w, h };
  }

  function screenToVideo(sx, sy) {
    const r = getVideoDisplayRect();
    if (sx < r.x || sx > r.x + r.w || sy < r.y || sy > r.y + r.h) return null;
    const nx = (sx - r.x) / r.w;
    const ny = (sy - r.y) / r.h;
    return { x: nx * videoWidth, y: ny * videoHeight };
  }

  function videoToScreen(vx, vy) {
    const r = getVideoDisplayRect();
    const nx = vx / videoWidth;
    const ny = vy / videoHeight;
    return { x: r.x + nx * r.w, y: r.y + ny * r.h };
  }

  async function processFrameNow(videoEl) {
    syncOverlaySize();
    const result = await vision.processFrame(videoEl);
    const corners = (result.corners || []).map((p) => videoToScreen(p.x, p.y));
    const disp = getVideoDisplayRect();
    const sx = disp.w / videoWidth;
    const sy = disp.h / videoHeight;
    const balls = (result.balls || []).map((b) => {
      const s = videoToScreen(b.x, b.y);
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
    const ro = new ResizeObserver(() => {
      syncOverlaySize();
      if (cb) cb();
    });
    ro.observe(document.querySelector('.stage'));
    ro.observe(overlay);
  }

  window.addEventListener('resize', syncOverlaySize);

  return {
    start, stop, screenToVideo, videoToScreen, onResize, video, overlay,
    processFrameNow, resetDetection, syncOverlaySize,
    get lastCorners() { return lastTableCorners; },
    get lastBalls() { return lastDetectedBalls; },
    get lastGreenPct() { return lastGreenPct; }
  };
})();
