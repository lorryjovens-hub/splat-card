/** 画一张暮色山谷插画作为示例图，带明显的远近线索，深度模型容易估出层次。 */
export async function makeDemoImage(): Promise<Blob> {
  const W = 1200;
  const H = 900;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  // 天空
  const sky = g.createLinearGradient(0, 0, 0, H * 0.68);
  sky.addColorStop(0, '#120e2c');
  sky.addColorStop(0.42, '#452768');
  sky.addColorStop(0.76, '#b3527e');
  sky.addColorStop(1, '#f3a05f');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);

  // 星星
  for (let i = 0; i < 170; i++) {
    const x = rnd() * W;
    const y = rnd() * H * 0.42;
    const r = rnd() * 1.5 + 0.3;
    g.globalAlpha = 0.2 + rnd() * 0.65;
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;

  // 太阳
  const sx = W * 0.68;
  const sy = H * 0.56;
  const glow = g.createRadialGradient(sx, sy, 0, sx, sy, H * 0.52);
  glow.addColorStop(0, 'rgba(255,240,196,1)');
  glow.addColorStop(0.07, 'rgba(255,214,148,.95)');
  glow.addColorStop(0.3, 'rgba(255,150,90,.32)');
  glow.addColorStop(1, 'rgba(255,120,80,0)');
  g.fillStyle = glow;
  g.beginPath();
  g.arc(sx, sy, H * 0.52, 0, Math.PI * 2);
  g.fill();

  // 远山（由远及近）
  const ridges: Array<[number, number, string, number]> = [
    [H * 0.615, 70, '#c06e92', 0.3],
    [H * 0.655, 105, '#8d4f9e', 1.1],
    [H * 0.705, 140, '#5a3172', 2.2],
    [H * 0.775, 190, '#2f1a45', 3.4],
  ];
  for (const [base, amp, color, off] of ridges) {
    g.beginPath();
    g.moveTo(-10, base);
    for (let x = -10; x <= W + 10; x += 10) {
      const y =
        base -
        amp *
          (0.55 +
            0.25 * Math.sin(x * 0.008 + off) +
            0.2 * Math.sin(x * 0.021 + off * 2.3) +
            0.12 * Math.sin(x * 0.049 + off * 1.7));
      g.lineTo(x, y);
    }
    g.lineTo(W + 10, H);
    g.lineTo(-10, H);
    g.closePath();
    g.fillStyle = color;
    g.fill();
  }

  // 雾气
  const mist = g.createLinearGradient(0, H * 0.54, 0, H * 0.72);
  mist.addColorStop(0, 'rgba(255,205,220,0)');
  mist.addColorStop(0.5, 'rgba(255,205,220,.28)');
  mist.addColorStop(1, 'rgba(255,205,220,0)');
  g.fillStyle = mist;
  g.fillRect(0, H * 0.54, W, H * 0.18);

  // 河流（透视引导）
  const horizon = H * 0.64;
  const river = g.createLinearGradient(0, horizon, 0, H);
  river.addColorStop(0, '#ffe2cf');
  river.addColorStop(0.35, '#e3b1cf');
  river.addColorStop(0.7, '#8f63a8');
  river.addColorStop(1, '#3a2358');
  g.beginPath();
  g.moveTo(W * 0.47, horizon);
  g.bezierCurveTo(W * 0.42, H * 0.72, W * 0.18, H * 0.8, W * 0.14, H);
  g.lineTo(W * 0.66, H);
  g.bezierCurveTo(W * 0.6, H * 0.8, W * 0.52, H * 0.72, W * 0.5, horizon);
  g.closePath();
  g.fillStyle = river;
  g.fill();

  // 河面反光
  for (let i = 0; i < 40; i++) {
    const t = rnd();
    const y = horizon + t * (H - horizon - 10);
    const cx = W * (0.47 + 0.13 * t + (rnd() - 0.5) * 0.1);
    const w = 14 + t * 110 * (0.4 + rnd() * 0.8);
    g.globalAlpha = 0.1 + rnd() * 0.28;
    g.fillStyle = '#fff2e2';
    g.beginPath();
    g.ellipse(cx, y, w, 1.6 + t * 3, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;

  // 前景山崖剪影
  const cliff = (pts: Array<[number, number]>, rimX: number, rimY: number) => {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) g.lineTo(p[0], p[1]);
    g.closePath();
    g.fillStyle = '#130c24';
    g.fill();
    const rim = g.createLinearGradient(rimX, rimY, rimX, H);
    rim.addColorStop(0, 'rgba(214,160,236,.55)');
    rim.addColorStop(0.4, 'rgba(214,160,236,0)');
    g.strokeStyle = rim;
    g.lineWidth = 2;
    g.stroke();
  };
  cliff(
    [
      [-10, H + 10],
      [-10, H * 0.6],
      [W * 0.075, H * 0.68],
      [W * 0.17, H * 0.76],
      [W * 0.255, H * 0.87],
      [W * 0.27, H + 10],
    ],
    W * 0.08,
    H * 0.68,
  );
  cliff(
    [
      [W + 10, H + 10],
      [W + 10, H * 0.57],
      [W * 0.93, H * 0.66],
      [W * 0.83, H * 0.76],
      [W * 0.75, H * 0.87],
      [W * 0.73, H + 10],
    ],
    W * 0.9,
    H * 0.66,
  );

  // 暗角
  const vig = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.85);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,.42)');
  g.fillStyle = vig;
  g.fillRect(0, 0, W, H);

  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('示例图生成失败'))), 'image/jpeg', 0.92);
  });
}
