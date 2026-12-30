import type { CanvasRenderingContext2D } from "nsh";

/* Dock 图标的画法：纯函数，进去一个状态，出来一张图。`App.tsx` 负责算状态，
   这里不读任何 signal。 */

export type IconState = {
  /* 还没做完的任务数：画成右上角的数字 */
  left: number;
  /* 三条条纹的颜色：优先的三个任务各自的象限颜色 */
  stripes: [string, string, string];
  /* 火爆：有任务只剩不到 15 分钟（超时也算） */
  hot: boolean;
  /* 清闲：没有未完成的任务 */
  idle: boolean;
  /* 动画帧号：只有火爆表情用得上 */
  frame: number;
};

const BASE = "#1b1b1b";
const WHITE = "#ffffff";
const RED = "#ff453a";
const INK = "#1a0505";

/* 右上角的剩余待办数。`bg` / `fg` 跟着底色走：深色底上红底白字，火底上反过来。 */
function drawCount(cx: CanvasRenderingContext2D, size: number, left: number, bg: string, fg: string) {
  if (left <= 0) return;
  const label = left > 99 ? "99+" : String(left);
  const r = size * (label.length > 1 ? 0.17 : 0.14);
  const bx = size - r - size * 0.04;
  const by = r + size * 0.04;
  cx.fillStyle = bg;
  cx.beginPath();
  cx.roundRect(bx - r, by - r, r * 2, r * 2, r);
  cx.fill();
  cx.fillStyle = fg;
  cx.font = `700 ${Math.round(r * 1.25)}px "Helvetica Neue", sans-serif`;
  cx.textAlign = "center";
  cx.textBaseline = "middle";
  cx.fillText(label, bx, by + r * 0.06);
}

/* 平常的图标：深色圆角底 + 白色粗斜体 3 + 三条向左错位的彩色条纹。三条条纹就是
   优先的三个任务：条纹颜色 = 任务的象限颜色。剩余待办数自绘在右上角：nsh 的
   Notifications.setBadge 和 NSDockTile.showsApplicationBadge 在这个宿主上都不
   显示（实测标签写进去了、读回也对，Dock 就是不画）。 */
function drawCalm(cx: CanvasRenderingContext2D, size: number, state: IconState) {
  cx.clearRect(0, 0, size, size);
  cx.fillStyle = BASE;
  cx.beginPath();
  cx.roundRect(0, 0, size, size, size * 0.22);
  cx.fill();

  cx.font = `italic 900 ${Math.round(size * 0.62)}px "Avenir Next", "Helvetica Neue", sans-serif`;
  cx.textAlign = "center";
  cx.textBaseline = "middle";
  const shifts = [size * 0.12, size * 0.08, size * 0.04];
  for (let i = 0; i < 3; i++) {
    cx.fillStyle = state.stripes[i];
    cx.fillText("3", size / 2 - shifts[i], size * 0.52);
  }
  cx.fillStyle = WHITE;
  cx.fillText("3", size / 2, size * 0.52);

  drawCount(cx, size, state.left, RED, WHITE);
}

/* 两个 #rrggbb 颜色按 t 混合。火爆表情的底色每帧都在呼吸，用它算出一个实色
   一次填完 —— 少一次整幅带透明度的填充，光栅化能省一半。 */
function mix(a: string, b: string, t: number): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  const out = [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t));
  return "#" + out.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/* 火爆表情：底色在深红和橙之间呼吸，顶上一排火舌乱窜，眉毛往中间压、眼睛瞪圆、
   嘴一张一合地喊，整张脸跟着抖。`frame` 是动画帧号。 */
function drawHot(cx: CanvasRenderingContext2D, size: number, state: IconState) {
  const s = size;
  const t = state.frame;
  cx.clearRect(0, 0, s, s);

  /* 底：深红和橙按呼吸混成一个实色，一次填完 */
  const breath = 0.5 + 0.5 * Math.sin(t * 0.55);
  cx.fillStyle = mix("#a30d0d", "#ff6a00", 0.22 + 0.48 * breath);
  cx.beginPath();
  cx.roundRect(0, 0, s, s, s * 0.22);
  cx.fill();

  /* 火舌：后一层又高又暗，前一层又矮又亮，两层错着相位抖 */
  const base = s * 0.3;
  for (const layer of [
    { count: 5, tall: 0.24, swing: 0.09, width: 0.1, colors: ["#ff3b30", "#ff6a00"], phase: 0.7 },
    { count: 7, tall: 0.14, swing: 0.07, width: 0.075, colors: ["#ffd60a", "#ff9f0a"], phase: 0 },
  ]) {
    for (let i = 0; i < layer.count; i++) {
      const x = s * (0.14 + (0.72 * i) / (layer.count - 1));
      const h = s * (layer.tall + layer.swing * Math.sin(t * 1.3 + i * 1.9 + layer.phase));
      const w = s * layer.width;
      cx.fillStyle = layer.colors[i % 2];
      cx.beginPath();
      cx.moveTo(x - w, base);
      cx.bezierCurveTo(x - w, base - h * 0.55, x - w * 0.2, base - h * 0.7, x, base - h);
      cx.bezierCurveTo(x + w * 0.2, base - h * 0.7, x + w, base - h * 0.55, x + w, base);
      cx.closePath();
      cx.fill();
    }
  }

  /* 脸：整体跟着抖 */
  cx.save();
  cx.translate(s * 0.012 * Math.sin(t * 2.3), s * 0.01 * Math.cos(t * 2.9));

  /* 眼睛：瞪圆，眼珠乱转 */
  const eyeY = s * 0.5;
  for (const side of [-1, 1]) {
    const ex = s * 0.5 + side * s * 0.17;
    cx.fillStyle = WHITE;
    cx.beginPath();
    cx.ellipse(ex, eyeY, s * 0.085, s * 0.1, 0, 0, Math.PI * 2);
    cx.fill();
    cx.fillStyle = INK;
    cx.beginPath();
    cx.arc(
      ex + s * 0.022 * Math.sin(t * 1.7 + side),
      eyeY + s * 0.016 * Math.cos(t * 2.1),
      s * 0.034,
      0,
      Math.PI * 2,
    );
    cx.fill();
  }

  /* 眉毛：往中间压下去 */
  cx.strokeStyle = INK;
  cx.lineWidth = s * 0.045;
  cx.lineCap = "round";
  for (const side of [-1, 1]) {
    cx.beginPath();
    cx.moveTo(s * 0.5 + side * s * 0.3, s * 0.34);
    cx.lineTo(s * 0.5 + side * s * 0.08, s * 0.42);
    cx.stroke();
  }

  /* 嘴：一张一合地喊，上排牙跟着露出来 */
  const mouthY = s * 0.75;
  const open = s * (0.05 + 0.045 * Math.abs(Math.sin(t * 1.4)));
  cx.fillStyle = "#2a0606";
  cx.beginPath();
  cx.ellipse(s * 0.5, mouthY, s * 0.17, open, 0, 0, Math.PI * 2);
  cx.fill();
  cx.save();
  cx.clip();
  cx.fillStyle = WHITE;
  cx.fillRect(s * 0.5 - s * 0.17, mouthY - open, s * 0.34, s * 0.034);
  cx.restore();

  cx.restore();

  drawCount(cx, s, state.left, WHITE, RED);
}

/* 清闲：没有未完成的任务时的表情（一条都没有，或者全做完了）。一片安静的青绿，
   眯成两道弯的眼睛，慢慢咧开的嘴，两点腮红，右上角飘一朵云。它不动 —— 悠闲
   就是不动。 */
function drawIdle(cx: CanvasRenderingContext2D, size: number) {
  const s = size;
  cx.clearRect(0, 0, s, s);

  /* 底：上亮下暗的青绿 */
  const base = cx.createLinearGradient(0, 0, 0, s);
  base.addColorStop(0, "#1f5a50");
  base.addColorStop(1, "#0f2b27");
  cx.fillStyle = base;
  cx.beginPath();
  cx.roundRect(0, 0, s, s, s * 0.22);
  cx.fill();

  /* 云：三团圆叠在一起，飘在右上角 */
  cx.fillStyle = "rgba(255,255,255,0.85)";
  for (const [dx, dy, r] of [
    [0.68, 0.24, 0.075],
    [0.76, 0.21, 0.095],
    [0.85, 0.25, 0.07],
  ] as const) {
    cx.beginPath();
    cx.arc(s * dx, s * dy, s * r, 0, Math.PI * 2);
    cx.fill();
  }

  /* 眼睛：两道往上弯的弧，眯着 */
  cx.strokeStyle = WHITE;
  cx.lineWidth = s * 0.042;
  cx.lineCap = "round";
  for (const side of [-1, 1]) {
    cx.beginPath();
    cx.arc(s * 0.5 + side * s * 0.17, s * 0.53, s * 0.085, Math.PI * 1.15, Math.PI * 1.85);
    cx.stroke();
  }

  /* 嘴：一道往下弯的弧 */
  cx.beginPath();
  cx.arc(s * 0.5, s * 0.6, s * 0.16, Math.PI * 0.18, Math.PI * 0.82);
  cx.stroke();

  /* 腮红 */
  cx.globalAlpha = 0.62;
  cx.fillStyle = "#ff9a9a";
  for (const side of [-1, 1]) {
    cx.beginPath();
    cx.ellipse(s * 0.5 + side * s * 0.3, s * 0.66, s * 0.06, s * 0.034, 0, 0, Math.PI * 2);
    cx.fill();
  }
  cx.globalAlpha = 1;
}

/* macOS 的图标网格：1024 的画布四周留 100，图形本身占 824（约 80%）。满幅画的
   图标在 Dock 和 Command-Tab 里会比别的应用整整大一圈 —— 圆角底一路顶到格子
   边上，别的图标都有那圈留白。 */
const INSET = 100 / 1024;

export function drawIcon(cx: CanvasRenderingContext2D, size: number, state: IconState) {
  const pad = size * INSET;
  const art = size - pad * 2;
  /* 画布是复用的：留白那圈上一帧的残影要先擦掉。 */
  cx.clearRect(0, 0, size, size);
  cx.save();
  cx.translate(pad, pad);
  if (state.hot) {
    drawHot(cx, art, state);
  } else if (state.idle) {
    drawIdle(cx, art);
  } else {
    drawCalm(cx, art, state);
  }
  cx.restore();
}
