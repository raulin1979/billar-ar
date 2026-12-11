const pool = (() => {
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');

  // Tipos de bola
  const BALL = { SOLID: 'solid', STRIPED: 'striped', EIGHT: 'eight' };
  // Dificultad -> color y número máximo de rebotes en banda
  const DIFF = {
    easy:   { color: '#2ecc71', maxBounces: 0, label: 'Verde' },
    medium: { color: '#e67e22', maxBounces: 1, label: 'Naranja' },
    hard:   { color: '#e74c3c', maxBounces: 3, label: 'Rojo' }
  };

  let ballType = BALL.SOLID;
  let difficulty = 'easy';

  // Calibración: 4 esquinas de la mesa en coordenadas de pantalla (orden: TL, TR, BR, BL).
  let calibCorners = null;
  let calibrating = false;

  // Posiciones en espacio de pantalla (overlay).
  let cue = null;      // bola blanca
  let target = null;   // bola objetivo
  let detectedBalls = []; // bolas detectadas por vision artificial

  // Radio aproximado de una bola en pantalla (px).
  const BALL_R = 14;

  // ---------- Dibujo ----------
  function clear() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawCircle(p, r, color, filled = true) {
    if (!p) return;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    if (filled) ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawDashedLine(points, color, dash = [10, 8], width = 4) {
    if (!points || points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const x0 = points[i - 1].x, y0 = points[i - 1].y;
      const x1 = points[i].x, y1 = points[i].y;
      const dx = x1 - x0, dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      const step = (dash[0] + dash[1]) / dist;
      let t = 0;
      ctx.moveTo(x0, y0);
      while (t < 1) {
        const tEnd = Math.min(t + dash[0] / dist, 1);
        ctx.lineTo(x0 + dx * tEnd, y0 + dy * tEnd);
        t = tEnd + dash[1] / dist;
        if (t < 1) ctx.moveTo(x0 + dx * t, y0 + dy * t);
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // ---------- Calibración / reproyección ----------
  function bilinearInverse(px, py, corners) {
    const c00 = corners[0], c10 = corners[1], c01 = corners[2], c11 = corners[3];
    let u = 0.5, v = 0.5;
    for (let it = 0; it < 10; it++) {
      const a = (1 - u) * (1 - v);
      const b = u * (1 - v);
      const c = (1 - u) * v;
      const d = u * v;
      const fx = a * c00.x + b * c10.x + c * c01.x + d * c11.x - px;
      const fy = a * c00.y + b * c10.y + c * c01.y + d * c11.y - py;
      const dux = -(1 - v) * c00.x + (1 - v) * c10.x - v * c01.x + v * c11.x;
      const duy = -(1 - v) * c00.y + (1 - v) * c10.y - v * c01.y + v * c11.y;
      const dvx = -(1 - u) * c00.x - u * c10.x + (1 - u) * c01.x + u * c11.x;
      const dvy = -(1 - u) * c00.y - u * c10.y + (1 - u) * c01.y + u * c11.y;
      const det = dux * dvy - duy * dvx;
      if (Math.abs(det) < 1e-9) break;
      const nu = u - (fx * dvy - fy * dvx) / det;
      const nv = v - (dux * fy - duy * fx) / det;
      if (Math.abs(nu - u) < 1e-6 && Math.abs(nv - v) < 1e-6) { u = nu; v = nv; break; }
      u = nu; v = nv;
    }
    return { u: Math.max(0, Math.min(1, u)), v: Math.max(0, Math.min(1, v)) };
  }

  function screenToTable(sx, sy) {
    if (!calibCorners) return null;
    return bilinearInverse(sx, sy, calibCorners);
  }

  // ---------- Troneras ----------
  // 6 troneras: 4 esquinas + punto medio de cada lado largo.
  function getPockets(tableRect) {
    if (!tableRect) return [];
    const { left, top, right, bottom } = tableRect;
    const mx = (left + right) / 2;
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
      { x: mx, y: top },
      { x: mx, y: bottom }
    ];
  }

  // ---------- Geometría ----------
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function scale(v, s) { return { x: v.x * s, y: v.y * s }; }
  function norm(v) { const d = Math.hypot(v.x, v.y) || 1; return { x: v.x / d, y: v.y / d }; }

  // Punto de impacto (ghost ball): centro de la blanca en el momento de golpear
  // a la bola objetivo para enviarla hacia la tronera.
  function ghostBall(targetP, pocketP) {
    const dir = norm(sub(targetP, pocketP)); // direccion de la bola objetivo tras el impacto
    return add(targetP, scale(dir, BALL_R * 2));
  }

  // Segmento intersecta un circulo (bola obstaculo).
  function segmentHitsCircle(p0, p1, circle, r) {
    const v = sub(p1, p0);
    const w = sub(circle, p0);
    const c1 = v.x * w.x + v.y * w.y;
    const c2 = v.x * v.x + v.y * v.y;
    if (c2 === 0) return dist(p0, circle) <= r;
    let t = c1 / c2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const closest = { x: p0.x + v.x * t, y: p0.y + v.y * t };
    return dist(closest, circle) <= r;
  }

  // ---------- Calculo de tiro ----------
  // Rectangulo de la mesa calibrado en pantalla, o fallback = area de video.
  function getTableRect(camera) {
    if (calibCorners && calibCorners.length === 4) {
      const xs = calibCorners.map(c => c.x);
      const ys = calibCorners.map(c => c.y);
      return {
        left: Math.min(...xs), top: Math.min(...ys),
        right: Math.max(...xs), bottom: Math.max(...ys)
      };
    }
    const r = camera.video.getBoundingClientRect();
    const or = canvas.getBoundingClientRect();
    return { left: r.left - or.left, top: r.top - or.top, right: r.right - or.left, bottom: r.bottom - or.top };
  }

  // Calcular mejor tiro para la bola objetivo dada.
  // Devuelve { cue, ghost, target, pocket, difficulty: 0-100, pathCue, pathTarget }
  function computeBestShot(camera) {
    if (!cue || !target) return null;
    const tableRect = getTableRect(camera);
    const pockets = getPockets(tableRect);
    const diff = DIFF[difficulty];
    const results = [];

    for (const pocket of pockets) {
      const ghost = ghostBall(target, pocket);
      // Solo tiros que respetan el maximo de rebotes para el camino blanca -> ghost.
      const pathCue = computeTrajectory(cue, ghost, tableRect, diff.maxBounces);
      const pathTarget = computeTrajectory(target, pocket, tableRect, 0);
      if (!pathCue.length || !pathTarget.length) continue;

      // Dificultad: angulo de corte (mas cerca de 90 = mas dificil), distancia, proximidad obstaculos.
      const cueToGhost = dist(cue, ghost);
      const targetToPocket = dist(target, pocket);
      const cutAngle = angleBetween(sub(ghost, target), sub(pocket, target));
      let score = 0;
      score += cutAngle / Math.PI * 40;            // 0-40 por angulo de corte
      score += Math.min(cueToGhost + targetToPocket, 1000) / 1000 * 30; // 0-30 por distancia
      score += 30; // base de dificultad
      score = Math.min(100, Math.max(0, score));

      results.push({ cue, ghost, target, pocket, score,
        pathCue, pathTarget, cutAngle, distTotal: cueToGhost + targetToPocket });
    }

    results.sort((a, b) => a.score - b.score);
    return results.slice(0, 3);
  }

  function angleBetween(a, b) {
    const dot = a.x * b.x + a.y * b.y;
    const na = Math.hypot(a.x, a.y) || 1;
    const nb = Math.hypot(b.x, b.y) || 1;
    const c = Math.max(-1, Math.min(1, dot / (na * nb)));
    return Math.acos(c);
  }

  // Trayectoria con rebotes (reutilizada para ambas ramas del tiro).
  function computeTrajectory(p0, p1, tableRect, maxBounces) {
    if (!p0 || !p1 || !tableRect) return [];
    const points = [p0];
    let px = p0.x, py = p0.y;
    let dx = p1.x - px, dy = p1.y - py;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return points;
    dx /= len; dy /= len;

    const { left, top, right, bottom } = tableRect;
    let bounces = 0;
    let traveled = 0;
    const maxDist = 2000;

    while (traveled < maxDist && bounces <= maxBounces) {
      let tHit = Infinity;
      let hitSide = null;
      if (dx > 1e-6) { const t = (right - px) / dx; if (t > 0 && t < tHit) { tHit = t; hitSide = 'right'; } }
      else if (dx < -1e-6) { const t = (left - px) / dx; if (t > 0 && t < tHit) { tHit = t; hitSide = 'left'; } }
      if (dy > 1e-6) { const t = (bottom - py) / dy; if (t > 0 && t < tHit) { tHit = t; hitSide = 'bottom'; } }
      else if (dy < -1e-6) { const t = (top - py) / dy; if (t > 0 && t < tHit) { tHit = t; hitSide = 'top'; } }

      if (tHit === Infinity || tHit < 0) {
        const end = { x: px + dx * (maxDist - traveled), y: py + dy * (maxDist - traveled) };
        points.push(end);
        break;
      }

      const hitX = px + dx * tHit;
      const hitY = py + dy * tHit;
      const clamped = {
        x: Math.max(left, Math.min(right, hitX)),
        y: Math.max(top, Math.min(bottom, hitY))
      };
      points.push(clamped);
      traveled += Math.hypot(clamped.x - px, clamped.y - py);
      px = clamped.x; py = clamped.y;

      if (hitSide === 'left' || hitSide === 'right') dx = -dx;
      if (hitSide === 'top' || hitSide === 'bottom') dy = -dy;
      bounces++;
      if (bounces > maxBounces) break;
    }
    return points;
  }

  // ---------- Renderizado ----------
  function drawTrajectory(camera) {
    if (!cue || !target) return;
    const tableRect = getTableRect(camera);
    const shots = computeBestShot(camera);
    if (!shots || shots.length === 0) return;

    const best = shots[0];
    const diff = DIFF[difficulty];

    // Rama blanca -> ghost ball
    drawDashedLine(best.pathCue, diff.color, [12, 10], 5);
    drawCircle(best.ghost, 10, diff.color, false); // fantasma (arillo)
    drawCircle(cue, 10, '#fff', true);

    // Rama bola objetivo -> tronera
    drawDashedLine(best.pathTarget, diff.color, [12, 10], 5);
    drawCircle(target, 10, '#000', true);
    drawCircle(best.pocket, 9, diff.color, true);

    // Alternativas siguientes (mas sutiles)
    shots.slice(1, 3).forEach((s, i) => {
      const alphaColor = i === 0 ? '#a7d7a5' : '#7fb06f';
      drawDashedLine(s.pathCue, alphaColor, [8, 6], 3);
      drawDashedLine(s.pathTarget, alphaColor, [8, 6], 3);
      drawCircle(s.ghost, 7, alphaColor, false);
    });
  }

  function drawCalibration(camera) {
    if (!calibrating) return;
    const diff = DIFF[difficulty];
    calibCorners.forEach((c) => {
      drawCircle(c, 6, diff.color, true);
    });
    if (calibCorners.length === 4) {
      const pts = [calibCorners[0], calibCorners[1], calibCorners[2], calibCorners[3], calibCorners[0]];
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = diff.color;
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function render(camera) {
    clear();
    drawTrajectory(camera);
    drawCalibration(camera);
    requestAnimationFrame(() => render(camera));
  }

  return {
    BALL, DIFF,
    setBallType(t) { ballType = t; },
    setDifficulty(d) { difficulty = d; },
    setCalibrating(v) { calibrating = v; },
    setCorners(c) { calibCorners = c; },
    setCue(p) { cue = p; },
    setTarget(p) { target = p; },
    getCue() { return cue; },
    getTarget() { return target; },
    setDetectedBalls(balls) { detectedBalls = balls; },
    getDetectedBalls() { return detectedBalls; },
    render,
    getTableRect,
    getPockets,
    computeBestShot,
    ghostBall,
    clear
  };
})();
