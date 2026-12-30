import {
  Canvas,
  type CanvasRenderingContext2D,
  effect,
  type MacOsBackdrop,
  mount,
  OffscreenCanvas,
  openUrl,
  platform,
  Scroll,
  signal,
  Storage,
  Text,
  untracked,
  View,
  type ViewStyle,
} from "nsh";
import { DatePicker, Input } from "nsh/base";
import { Application, currentWindow, type Display, displays, Tray } from "nsh/desktop";
import { drawIcon, type IconState } from "./icon";
import { Calendar as Cal, Dock } from "three-native";

type Todo = {
  id: string;
  text: string;
  done: boolean;
  /* 四象限：重要 / 紧急两个开关，组合出四种紧急程度 */
  important: boolean;
  urgent: boolean;
  /* 预计截止时间（毫秒时间戳），null = 没定 */
  dueAt: number | null;
  /* 已写进 macOS 日历的事件 id */
  eventId: string | null;
};
type CalEvent = {
  id: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  calendar: string;
  location: string;
};
type Filter = "all" | "active" | "done" | "calendar" | "trash";
type Mode = "full" | "mini" | "bar" | "edge";

/* 回收站里的一条：任务本身 + 被清掉的时间。恢复时把 clearedAt 去掉。 */
type Trashed = Todo & { clearedAt: number };

const STORE_KEY = "three.todos";
const TRASH_KEY = "three.trash";
/* 吸附到哪块屏的哪条边：下次启动原样贴回去。null 表示没吸附。 */
const EDGE_KEY = "three.edge";
/* 回收站最多留这么多条，超了把最老的挤掉（连它写进日历的事件一起删）。 */
const TRASH_MAX = 200;
const MONO = "Menlo, Monaco, 'Courier New', monospace";

const FULL_W = 420;
const FULL_H = 520;
const MINI_W = 148;
const MINI_H = 44;
/* 最小化后的标题条：有未完成任务时 277 像素滚动条；没有时同样 277 像素，
   静止显示一句鼓励的话（原来 100 像素只放得下 "three" 三个字母）。 */
const BAR_W = 277;
const BAR_IDLE_W = 277;
const BAR_H = 28;

/* ---- 贴边吸附 ---- */
/* 窗口拖到屏幕左 / 右边缘就收成一条 2 像素的竖条，鼠标靠上去再展开。
   竖条本身只有 2 像素，但窗口留 10 像素宽：多出来的 8 像素是透明的命中区，
   2 像素的窗口鼠标根本戳不中（macOS 的自动隐藏菜单栏也是这么做的）。 */
const EDGE_STRIP_W = 2;
const EDGE_HIT_W = 10;
const EDGE_H = 320;
/* 展开就是完整面板：宽度高度都跟面板一样，布局一行都不用改。 */
const EDGE_OPEN_W = FULL_W;
const EDGE_OPEN_H = FULL_H;
/* 离边缘多近算吸附（拖放手时判定）；脱扣要离得更远，免得手一抖就弹开。 */
const EDGE_SNAP = 14;
const EDGE_UNSNAP = 48;
/* 展开后鼠标移开多久收起。留一点余量：鼠标从面板挪到日期弹层上不算离开。 */
const EDGE_CLOSE_MS = 450;
const PANEL_BORDER = "#3a3a40";
const GREEN = "#63f5a0";
const GREY = "#6e6e73";
const TEXT = "#e8e8ed";
const MUTED = "#8e8e93";
const CELL = "#232428";
const BAR_BLUE = "#0a84ff";
const RED = "#ff453a";
const AMBER = "#ff9f0a";
/* 文字里的链接：蓝色加下划线，跟正文一眼分得开 */
const LINK = "#5ac8fa";
const YELLOW = "#ffd60a";

/* 圆角：窗口 12pt（macOS 窗口的量级），里面一层比一层小 2pt，全部走
   `borderCurve: "continuous"` —— 曲率连续的圆角（Apple 的圆角矩形），比
   圆弧圆角少一圈生硬的转折。 */
const RADIUS_PANEL = 12;
const RADIUS_CELL = 8;
const RADIUS_CHIP = 6;
/* 蓝条是一颗胶囊：圆角取高度的一半，走 `circular` 曲线。玻璃材质、染色和裁切
   遮罩必须共用同一条边，continuous 和 circular 混用会让边缘错开一条缝。 */
const RADIUS_BAR = BAR_H / 2;

/* ---- Liquid Glass ---- */

/* macOS 26 之前没有原生玻璃：靠 behindWindow 的 NSVisualEffectView 打底，上面垫
   一层中性灰，否则背后的桌面会又尖又亮地透上来。原生玻璃那一支什么都不垫。 */
const BAR_WASH_PRE_GLASS = "rgba(28,28,32,0.78)";
const BAR_WASH_OTHER = "rgba(28,28,32,0.72)";
const BAR_OPAQUE = "#1c1c20";
/* 玻璃上的悬停 / 按下：只加一层很淡的白。不透明色块贴到玻璃上像补丁。 */
const BAR_HOVER_WASH = "rgba(255,255,255,0.10)";
const BAR_ACTIVE_WASH = "rgba(255,255,255,0.18)";
const BAR_BLUR = "blur(24px) saturate(1.6)";

const HOUR = 3600000;
const DAY = 86400000;
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/* 四象限（艾森豪威尔矩阵）：颜色即紧急程度 */
const QUADRANTS = [
  { label: "又紧急又重要", tag: "急·重", color: RED, important: true, urgent: true },
  { label: "重要不紧急", tag: "重要", color: BAR_BLUE, important: true, urgent: false },
  { label: "紧急不重要", tag: "紧急", color: AMBER, important: false, urgent: true },
  /* “闲”原来用灰色，压在玻璃上几乎看不见，改成白色 */
  { label: "既不紧急也不重要", tag: "闲", color: "#ffffff", important: false, urgent: false },
] as const;

function quadrantIndex(important: boolean, urgent: boolean): number {
  return important ? (urgent ? 0 : 1) : urgent ? 2 : 3;
}

function quadrantOf(t: Todo) {
  return QUADRANTS[quadrantIndex(t.important, t.urgent)];
}

/* 时间是否充裕：截止时间减去预计耗时，还剩多久 */
type Slack = "overdue" | "tight" | "soon" | "ample" | "none";
const SLACK: Record<Slack, { color: string; label: string }> = {
  overdue: { color: RED, label: "已超时" },
  tight: { color: AMBER, label: "紧迫" },
  soon: { color: YELLOW, label: "偏紧" },
  ample: { color: GREEN, label: "充裕" },
  none: { color: MUTED, label: "无截止" },
};

/* 离截止还剩多久：小于 0 是已超时。不再扣“预计耗时” —— 那个选项已经拿掉了。 */
function slackMs(t: Todo, now: number): number {
  if (t.dueAt === null) return Number.POSITIVE_INFINITY;
  return t.dueAt - now;
}

function slackOf(t: Todo, now: number): Slack {
  if (t.dueAt === null) return "none";
  const ms = slackMs(t, now);
  if (ms < 0) return "overdue";
  if (ms < 2 * HOUR) return "tight";
  if (ms < DAY) return "soon";
  return "ample";
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "active", label: "待办" },
  { id: "done", label: "已完成" },
  { id: "calendar", label: "日历" },
  { id: "trash", label: "回收站" },
];

/* 5x7 dot-matrix alphabet: one string per row, 1 = lit dot. */
const GLYPHS: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
};

function DotText(props: {
  text: string;
  color: () => string;
  step?: number;
  radius?: number;
  letterGap?: number;
}) {
  const step = props.step ?? 3.4;
  const radius = props.radius ?? 1.25;
  const letterGap = props.letterGap ?? 5;
  const width = props.text.length * (5 * step + letterGap) - letterGap;
  const height = 7 * step;
  return (
    <Canvas
      style={{ width, height }}
      draw={(cx) => {
        cx.fillStyle = props.color();
        cx.beginPath();
        let ox = 0;
        for (const ch of props.text) {
          const rows = GLYPHS[ch];
          if (rows) {
            for (let r = 0; r < 7; r++) {
              for (let c = 0; c < 5; c++) {
                if (rows[r][c] === "1") {
                  const x = ox + c * step + radius;
                  const y = r * step + radius;
                  cx.moveTo(x + radius, y);
                  cx.arc(x, y, radius, 0, Math.PI * 2);
                }
              }
            }
          }
          ox += 5 * step + letterGap;
        }
        cx.fill();
      }}
    />
  );
}

/* ---- 时间 ---- */

const clock = signal(Date.now());

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/* `DatePicker` 的值：本地时间的 ISO（"2026-12-29T18:00"） */
function isoLocal(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseIsoLocal(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)).getTime();
}

function dueLabel(ms: number, now: number): string {
  const d = new Date(ms);
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `明天 ${time}`;
  if (days === -1) return `昨天 ${time}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

/* ---- 待办数据 ---- */

const todos = signal<Todo[]>([]);
/* 回收站：清除和删除都不再真删，先进这里，随时能恢复。 */
const trash = signal<Trashed[]>([]);
const filter = signal<Filter>("all");
const draft = signal("");
const draftQuadrant = signal(3);
const draftDue = signal<number | null>(null);
const notice = signal("输入任务后按回车添加；点条目切换完成");

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/* ---- 任务文字里的链接 ---- */

/* 一条任务里混着的普通文字和链接。链接按 http(s) 认；句末的中文标点、括号不算
   链接的一部分 —— 贴进来的工单描述常把链接放在句末。 */
type Segment = { text: string; url: boolean };

const URL_RE = /https?:\/\/[^\s<>"'\u201c\u201d\u2018\u2019]+/g;
const TAIL_PUNCT = /[),.;:!?\uff0c\u3002\uff1b\uff1a\uff01\uff1f\u3001\uff09\u3011\u300b\u300d\u300f\u201d\u2019]+$/;

function splitLinks(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    const url = m[0].replace(TAIL_PUNCT, "");
    if (!url) continue;
    if (start > last) out.push({ text: text.slice(last, start), url: false });
    out.push({ text: url, url: true });
    last = start + url.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), url: false });
  return out;
}

async function openLink(url: string) {
  try {
    const r = await openUrl(url);
    if (!r.opened) notice.set("没有应用能打开这个链接");
  } catch (e) {
    notice.set("打不开链接：" + errorMessage(e));
  }
}

/* ---- 展开全文 ---- */

/* 默认两行封顶；点“展示全文”才把整条撑开。状态按任务 id 记，删掉任务时顺手清掉。 */
const expanded = signal<Record<string, boolean>>({});

const isExpanded = (id: string) => expanded()[id] === true;

function toggleExpand(id: string) {
  expanded.update((m) => ({ ...m, [id]: !m[id] }));
}

/* 文字会不会超过两行：按宽度估，一个汉字算一格，西文算六成。面板里一行大约 23
   格，两行就是 46。估高了只是多一个按钮，估低了会看不到全文，所以宁可多给。 */
function isLong(text: string): boolean {
  let cells = 0;
  for (const ch of text) cells += ch.charCodeAt(0) > 0x2e80 ? 1 : 0.6;
  return cells > 46 || text.includes("\n");
}

function remaining(): number {
  return todos().filter((t) => !t.done).length;
}

function visible(): Todo[] {
  const list = todos();
  const f = filter();
  if (f === "active") return list.filter((t) => !t.done);
  if (f === "done") return list.filter((t) => t.done);
  /* 日历和回收站各有自己的视图，列表区不画任务行 */
  if (f === "calendar" || f === "trash") return [];
  /* 完成的沉到下面，没完成的留在上面。两组内部保持原来的先后（新的在前），
     只挪组、不重排 —— 勾掉一条，它就落到已完成那堆的最后。 */
  return [...list.filter((t) => !t.done), ...list.filter((t) => t.done)];
}

/* 优先的三个任务：未完成在前，然后按象限（又紧急又重要最先），再按时间
   宽裕度（越紧越前）。Dock 图标的三条条纹、蓝条的滚动内容和 Tray 菜单
   都用它，三处说的是同一批任务。 */
function priority(): Todo[] {
  const now = clock();
  return [...todos()]
    .sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const qa = quadrantIndex(a.important, a.urgent);
      const qb = quadrantIndex(b.important, b.urgent);
      if (qa !== qb) return qa - qb;
      return slackMs(a, now) - slackMs(b, now);
    })
    .slice(0, 3);
}

function normalizeTodo(raw: unknown): Todo | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.id !== "string" || typeof t.text !== "string" || typeof t.done !== "boolean") {
    return null;
  }
  return {
    id: t.id,
    text: t.text,
    done: t.done,
    important: t.important === true,
    urgent: t.urgent === true,
    dueAt: typeof t.dueAt === "number" && Number.isFinite(t.dueAt) ? t.dueAt : null,
    eventId: typeof t.eventId === "string" ? t.eventId : null,
  };
}

function parseTodos(raw: string | null): Todo[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalizeTodo).filter((t): t is Todo => t !== null);
}

function normalizeTrashed(raw: unknown): Trashed | null {
  const t = normalizeTodo(raw);
  if (!t) return null;
  const at = (raw as Record<string, unknown>).clearedAt;
  return { ...t, clearedAt: typeof at === "number" && Number.isFinite(at) ? at : 0 };
}

function parseTrash(raw: string | null): Trashed[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalizeTrashed).filter((t): t is Trashed => t !== null);
}

async function load() {
  try {
    const [list, bin] = await Promise.all([Storage.getItem(STORE_KEY), Storage.getItem(TRASH_KEY)]);
    todos.set(parseTodos(list));
    trash.set(parseTrash(bin));
  } catch (e) {
    notice.set("读取存档失败：" + errorMessage(e));
  }
}

function save() {
  Storage.setItem(STORE_KEY, JSON.stringify(todos())).catch((e) => {
    notice.set("保存失败：" + errorMessage(e));
  });
  Storage.setItem(TRASH_KEY, JSON.stringify(trash())).catch((e) => {
    notice.set("回收站保存失败：" + errorMessage(e));
  });
}

let seq = 0;

function addTodo(text: string) {
  const t = text.trim();
  if (!t) {
    notice.set("先输入内容再添加");
    return;
  }
  const q = QUADRANTS[draftQuadrant()];
  const id = Date.now().toString(36) + "-" + (seq++).toString(36);
  todos.update((list) => [
    {
      id,
      text: t,
      done: false,
      important: q.important,
      urgent: q.urgent,
      dueAt: draftDue(),
      eventId: null,
    },
    ...list,
  ]);
  draft.set("");
  draftDue.set(null);
  save();
  notice.set("已添加：" + t);
}

function patchTodo(id: string, patch: Partial<Todo>) {
  todos.update((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  save();
}

function toggleTodo(id: string) {
  const t = todos().find((item) => item.id === id);
  if (!t) return;
  patchTodo(id, { done: !t.done });
}

/* 把几条任务挪进回收站。写进日历的事件先留着 —— 恢复了还能接上；只有彻底删除
   才去动日历。 */
function moveToTrash(items: Todo[]) {
  if (!items.length) return;
  const now = Date.now();
  const ids = new Set(items.map((t) => t.id));
  const kept = [...items.map((t) => ({ ...t, clearedAt: now })), ...trash()];
  /* 超出上限的老条目直接挤掉，它们的日历事件一并删掉 */
  for (const t of kept.slice(TRASH_MAX)) if (t.eventId) void Cal.remove(t.eventId);
  trash.set(kept.slice(0, TRASH_MAX));
  todos.update((list) => list.filter((t) => !ids.has(t.id)));
  expanded.update((m) => {
    const next = { ...m };
    for (const id of ids) delete next[id];
    return next;
  });
  save();
}

function removeTodo(id: string) {
  const t = todos().find((item) => item.id === id);
  if (!t) return;
  moveToTrash([t]);
  notice.set("已移入回收站：" + t.text);
}

function clearDone() {
  const done = todos().filter((t) => t.done);
  if (!done.length) {
    notice.set("没有已完成的条目");
    return;
  }
  moveToTrash(done);
  notice.set("已移入回收站 " + done.length + " 项已完成");
}

/* 从回收站捞回来：放回列表最上面（已完成的照样沉底）。 */
function restoreTodo(id: string) {
  const t = trash().find((item) => item.id === id);
  if (!t) return;
  const todo: Todo = {
    id: t.id,
    text: t.text,
    done: t.done,
    important: t.important,
    urgent: t.urgent,
    dueAt: t.dueAt,
    eventId: t.eventId,
  };
  trash.update((list) => list.filter((item) => item.id !== id));
  todos.update((list) => [todo, ...list]);
  save();
  notice.set("已恢复：" + todo.text);
}

/* 彻底删除：这一条真的没了，它写进日历的事件也跟着删。 */
function purgeTodo(id: string) {
  const t = trash().find((item) => item.id === id);
  if (!t) return;
  if (t.eventId) void Cal.remove(t.eventId);
  trash.update((list) => list.filter((item) => item.id !== id));
  save();
  notice.set("已彻底删除：" + t.text);
}

function emptyTrash() {
  const list = trash();
  if (!list.length) {
    notice.set("回收站是空的");
    return;
  }
  for (const t of list) if (t.eventId) void Cal.remove(t.eventId);
  trash.set([]);
  save();
  notice.set("已清空回收站 " + list.length + " 项");
}

function cycleQuadrant(id: string) {
  const t = todos().find((item) => item.id === id);
  if (!t) return;
  const next = QUADRANTS[(quadrantIndex(t.important, t.urgent) + 1) % 4];
  patchTodo(id, { important: next.important, urgent: next.urgent });
  notice.set(next.label);
}

function setDue(id: string, dueAt: number | null) {
  /* 改了时间，之前写进日历的事件就对不上了：解绑，让用户重新写一次 */
  patchTodo(id, { dueAt, eventId: null });
}

/* ---- macOS 日历 ---- */

const calEvents = signal<CalEvent[]>([]);
const calAccess = signal("notDetermined");

function parseEvents(raw: string): CalEvent[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is CalEvent => !!e && typeof e.title === "string" && typeof e.start === "number")
      .sort((a, b) => a.start - b.start);
  } catch (_) {
    return [];
  }
}

async function refreshCalendar() {
  if (!Cal.available()) {
    calAccess.set("unsupported");
    return;
  }
  const access = Cal.access();
  calAccess.set(access);
  if (access !== "full") return;
  const now = Date.now();
  const from = startOfDay(now) - DAY;
  const to = startOfDay(now) + 8 * DAY;
  calEvents.set(parseEvents(await Cal.events(from, to)));
}

async function connectCalendar() {
  if (!Cal.available()) {
    notice.set("这台机器没有日历可连");
    return;
  }
  if (Cal.access() === "full") {
    await refreshCalendar();
    notice.set("日历已连接");
    return;
  }
  Cal.request();
  notice.set("已请求日历权限，请在系统弹窗里允许");
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (Cal.access() !== "notDetermined") break;
  }
  await refreshCalendar();
  notice.set(
    calAccess() === "full" ? "日历已连接" : "日历没有授权：" + calAccess() + "（系统设置 › 隐私与安全性 › 日历）",
  );
}

async function syncToCalendar(id: string) {
  const t = todos().find((item) => item.id === id);
  if (!t) return;
  if (t.eventId) {
    const gone = await Cal.remove(t.eventId);
    patchTodo(id, { eventId: null });
    notice.set(gone ? "已从日历移除" : "日历里已经没有这个事件");
    return;
  }
  if (t.dueAt === null) {
    notice.set("先给它一个截止时间，再写进日历");
    return;
  }
  if (calAccess() !== "full") {
    await connectCalendar();
    if (calAccess() !== "full") return;
  }
  const end = t.dueAt;
  /* 日历事件固定占半小时，结束在截止时间上 */
  const start = end - 30 * 60000;
  const eventId = await Cal.add(t.text, start, end, "THREE 待办");
  if (!eventId) {
    notice.set("写进日历失败");
    return;
  }
  patchTodo(id, { eventId });
  notice.set("已写进日历");
  void refreshCalendar();
}

/* ---- Dock 动态图标 ---- */

/* 火爆：还有任务没做完，而最近的截止时间只剩 15 分钟以内（超时也算）。 */
const HOT_MS = 15 * 60000;

function hot(): boolean {
  const now = clock();
  return todos().some((t) => !t.done && t.dueAt !== null && t.dueAt - now <= HOT_MS);
}

/* 动画帧号：只有火爆表情在跑的时候才涨。 */
const iconFrame = signal(0);

/* 图标要画成什么样：三条条纹 = 优先的三个任务各自的象限颜色。没有未完成的
   任务时（一开始就没有，或者全做完了）是清闲的脸，有任务只剩 15 分钟以内时是
   火爆的脸。画法本身在 `icon.ts` 里。 */
function iconState(): IconState {
  const left = remaining();
  const top = priority();
  const stripes = [0, 1, 2].map((i) => {
    const task = top[i];
    if (!task || task.done) return PANEL_BORDER;
    return quadrantOf(task).color;
  });
  return {
    left,
    stripes: [stripes[0], stripes[1], stripes[2]],
    hot: hot(),
    idle: left === 0,
    frame: iconFrame(),
  };
}

/* 图标画布：128 点 × 2 倍 = 256 像素。Dock 那格最大就是 128 点（2 倍屏 256
   像素），再大只是让光栅化白跑 —— 整幅路径填充的耗时跟像素数成正比。 */
const ICON_PT = 128;
/* 画布只建一次：每帧新建一块离屏画布，光分配和首帧光栅化就够慢。 */
let iconCanvas: OffscreenCanvas | null = null;
/* 上一次真正送进 Dock 的画面：状态没变就不重新编码 PNG（时钟每 30 秒走一次，
   不该为它重画一遍图标）。 */
let iconPainted = "";
let iconBusy = false;
let iconPending = false;

function iconKey(state: IconState): string {
  return [state.hot ? "h" : "", state.idle ? "i" : "", state.left, state.frame, ...state.stripes].join("|");
}

/* 把图标重画一遍送进 Dock。`queue`：忙的时候要不要排队等下一轮。状态变了要排
   （不能丢），动画帧不排 —— 丢一帧没人看得出来，排着队只会越画越欠。 */
async function refreshDockIcon(queue = true) {
  if (!Dock.available()) return;
  if (iconBusy) {
    if (queue) iconPending = true;
    return;
  }
  iconBusy = true;
  try {
    do {
      iconPending = false;
      const state = iconState();
      const key = iconKey(state);
      if (key === iconPainted) continue;
      iconPainted = key;
      const canvas = (iconCanvas ??= new OffscreenCanvas(ICON_PT, ICON_PT));
      const cx = canvas.getContext("2d");
      if (!cx) return;
      drawIcon(cx, ICON_PT, state);
      const blob = await canvas.convertToBlob({ type: "image/png", scale: 2 });
      Dock.setIcon(await blob.bytes());
    } while (iconPending);
  } catch (_) {
    /* 无头测试等平台不渲染离屏画布：Dock 图标保持原样，不影响待办本身 */
  } finally {
    iconBusy = false;
  }
}

/* ---- 窗口的三种形态 ---- */

const mode = signal<Mode>("full");

type Win = ReturnType<typeof currentWindow>;

/* 程序自己动窗口（改尺寸、贴边、复位）也会触发 boundsChange。记下动手的时间，
   那之后一小段回声一律不认 —— 否则刚展开面板，窗口自己那次 resize 就被当成了
   "用户拖到了边缘"，凭空吸上去。只有用户在拖的才算。 */
let edgeMovedAt = 0;
const EDGE_ECHO_MS = 700;

function sizeTo(win: Win, width: number, height: number, lock: boolean) {
  try {
    win.set({ minSize: null, maxSize: null });
    edgeMovedAt = Date.now();
    win.setBounds({ size: { width, height }, animated: true });
    if (lock) {
      win.set({ minSize: { width, height }, maxSize: { width, height } });
    }
  } catch (e) {
    notice.set("调整窗口失败：" + errorMessage(e));
  }
}

/* 离开吸附形态：把 edge 状态清干净，窗口属性（阴影、尺寸锁）恢复成面板的样子。 */
function leaveEdgeState(win: Win) {
  if (mode() !== "edge") return;
  edgeSide.set(null);
  edgeOpen.set(false);
  edgeDisplay.set(null);
  cancelEdgeClose();
  try {
    win.set({ shadow: true, minSize: null, maxSize: null });
  } catch (_) {}
  persistEdge();
}

function showFull(win: Win) {
  leaveEdgeState(win);
  mode.set("full");
  sizeTo(win, FULL_W, FULL_H, true);
}

function collapseToMini(win: Win) {
  leaveEdgeState(win);
  mode.set("mini");
  sizeTo(win, MINI_W, MINI_H, false);
}

function minimizeToBar(win: Win) {
  leaveEdgeState(win);
  mode.set("bar");
  sizeTo(win, remaining() ? BAR_W : BAR_IDLE_W, BAR_H, false);
}

/* ---- 贴边吸附：屏幕左 / 右边缘的 2 像素竖条 ---- */

type EdgeSide = "left" | "right";

/* 吸在哪条边、展没展开、贴在哪块屏。display 记 id 而不是对象：屏幕拔了再插回来
   id 不变，对象得重新从 displays() 里找。 */
const edgeSide = signal<EdgeSide | null>(null);
const edgeOpen = signal(false);
const edgeDisplay = signal<string | null>(null);

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi));
}

/* 窗口压在哪块屏上：重叠面积最大的那块。`state().display` 给的是"占得最多的
   那块"，但拖动途中 state 可能还没跟上，自己算一遍更稳。 */
function displayUnder(win: Win, b?: { origin: { x: number; y: number }; size: { width: number; height: number } }): Display | null {
  const all = displays();
  if (!all.length) return null;
  const box = b ?? win.state()?.bounds;
  if (!box) return all.find((d) => d.primary) ?? all[0];
  let best: Display | null = null;
  let bestArea = 0;
  for (const d of all) {
    const ox = Math.min(box.origin.x + box.size.width, d.bounds.origin.x + d.bounds.size.width) - Math.max(box.origin.x, d.bounds.origin.x);
    const oy = Math.min(box.origin.y + box.size.height, d.bounds.origin.y + d.bounds.size.height) - Math.max(box.origin.y, d.bounds.origin.y);
    if (ox <= 0 || oy <= 0) continue;
    const area = ox * oy;
    if (area > bestArea) {
      bestArea = area;
      best = d;
    }
  }
  return best ?? all.find((d) => d.primary) ?? all[0];
}

function displayById(id: string | null): Display | null {
  if (!id) return null;
  return displays().find((d) => d.id === id) ?? null;
}

/* 贴边后的窗口框：贴可见区域的边（避开菜单栏和 Dock），垂直居中。 */
function edgeFrame(d: Display, side: EdgeSide, open: boolean) {
  const vis = d.visibleBounds;
  const width = open ? EDGE_OPEN_W : EDGE_HIT_W;
  const height = open ? EDGE_OPEN_H : EDGE_H;
  const x = side === "left" ? vis.origin.x : vis.origin.x + vis.size.width - width;
  const y = clamp(Math.round(vis.origin.y + (vis.size.height - height) / 2), vis.origin.y, vis.origin.y + vis.size.height - height);
  return { x, y, width, height };
}

/* 把窗口摆到贴边位置。展开 / 收起、换屏、屏幕改了排列都走这里。 */
function applyEdge(win: Win, animated = true) {
  const side = edgeSide();
  if (mode() !== "edge" || !side) return;
  const d = displayById(edgeDisplay()) ?? displayUnder(win);
  if (!d) return;
  const f = edgeFrame(d, side, edgeOpen());
  try {
    win.set({ minSize: null, maxSize: null, resizable: false, shadow: edgeOpen() });
    edgeMovedAt = Date.now();
    win.setBounds({ origin: { x: f.x, y: f.y }, size: { width: f.width, height: f.height }, animated });
  } catch (e) {
    notice.set("贴边失败：" + errorMessage(e));
  }
}

function persistEdge() {
  const side = edgeSide();
  const value = side ? { side, display: edgeDisplay() } : null;
  Storage.setItem(EDGE_KEY, JSON.stringify(value)).catch(() => {});
}

function enterEdge(win: Win, side: EdgeSide) {
  const d = displayUnder(win);
  mode.set("edge");
  edgeSide.set(side);
  edgeOpen.set(false);
  edgeDisplay.set(d?.id ?? null);
  cancelEdgeClose();
  applyEdge(win);
  persistEdge();
  notice.set(side === "left" ? "已吸附到左边缘，鼠标靠上去展开" : "已吸附到右边缘，鼠标靠上去展开");
}

/* 拖离边缘：回到完整面板，位置夹回屏幕里（竖条贴边时窗口可能半截在屏外）。 */
function leaveEdge(win: Win) {
  const d = displayUnder(win);
  leaveEdgeState(win);
  mode.set("full");
  try {
    win.set({ shadow: true, minSize: { width: FULL_W, height: FULL_H }, maxSize: { width: FULL_W, height: FULL_H } });
    edgeMovedAt = Date.now();
    const st = win.state();
    const vis = d?.visibleBounds;
    const origin = st && vis
      ? {
          x: clamp(st.bounds.origin.x, vis.origin.x, vis.origin.x + vis.size.width - FULL_W),
          y: clamp(st.bounds.origin.y, vis.origin.y, vis.origin.y + vis.size.height - FULL_H),
        }
      : undefined;
    win.setBounds({ origin, size: { width: FULL_W, height: FULL_H }, animated: true });
  } catch (e) {
    notice.set("恢复面板失败：" + errorMessage(e));
  }
  notice.set("已离开边缘");
}

/* 拖放手时判定：窗口外框离所在屏幕的哪条边够近。 */
function snapSide(win: Win, b: { origin: { x: number; y: number }; size: { width: number; height: number } }): EdgeSide | null {
  const d = displayUnder(win, b);
  if (!d) return null;
  const vis = d.visibleBounds;
  if (b.origin.x - vis.origin.x <= EDGE_SNAP) return "left";
  if (vis.origin.x + vis.size.width - (b.origin.x + b.size.width) <= EDGE_SNAP) return "right";
  return null;
}

/* 已经在吸附形态里、又被拖离边缘多远算脱扣。 */
function unsnapped(win: Win, b: { origin: { x: number; y: number }; size: { width: number; height: number } }): boolean {
  const side = edgeSide();
  if (!side) return true;
  const d = displayById(edgeDisplay()) ?? displayUnder(win, b);
  if (!d) return true;
  const vis = d.visibleBounds;
  const gap = side === "left" ? b.origin.x - vis.origin.x : vis.origin.x + vis.size.width - (b.origin.x + b.size.width);
  return gap > EDGE_UNSNAP;
}

let edgeCloseTimer: ReturnType<typeof setTimeout> | null = null;

function cancelEdgeClose() {
  if (edgeCloseTimer !== null) {
    clearTimeout(edgeCloseTimer);
    edgeCloseTimer = null;
  }
}

function openEdge(win: Win) {
  cancelEdgeClose();
  if (mode() !== "edge" || edgeOpen()) return;
  edgeOpen.set(true);
  applyEdge(win);
}

function scheduleCloseEdge(win: Win) {
  cancelEdgeClose();
  edgeCloseTimer = setTimeout(() => {
    edgeCloseTimer = null;
    if (mode() !== "edge" || !edgeOpen()) return;
    edgeOpen.set(false);
    applyEdge(win);
  }, EDGE_CLOSE_MS);
}

/* 竖条的颜色：最要紧的那条未完成任务有多急。没有任务就是绿色 —— 一眼看出
   "都清完了"。跟蓝条、Dock 图标说的是同一批任务（priority()）。 */
function edgeColor(): string {
  const top = priority().find((t) => !t.done);
  if (!top) return GREEN;
  return SLACK[slackOf(top, clock())].color;
}

/* 竖条本体：2 像素宽的线，贴屏幕外侧；窗口剩下的 8 像素是透明的命中区。 */
function EdgeStrip(props: { win: Win }) {
  const left = () => edgeSide() === "left";
  return (
    <View
      onMouseEnter={() => openEdge(props.win)}
      accessibilityLabel="THREE 边缘竖条，鼠标靠上去展开"
      style={{
        flex: 1,
        flexDirection: "row",
        justifyContent: left() ? "flex-start" : "flex-end",
      }}
    >
      <View
        style={{
          width: EDGE_STRIP_W,
          /* 只给宽度：高度靠外层的 stretch 撑满。不能写 flex:1 —— 横向容器里
             它会把 2 像素撑成整个窗口宽。 */
          alignSelf: "stretch",
          backgroundColor: edgeColor(),
          borderRadius: EDGE_STRIP_W / 2,
        }}
      />
    </View>
  );
}

/* 展开态：就是完整面板，外面套一层收鼠标移出事件。 */
function EdgePanel(props: { win: Win }) {
  return (
    <View
      onMouseEnter={() => cancelEdgeClose()}
      onMouseLeave={() => scheduleCloseEdge(props.win)}
      style={{ flex: 1 }}
    >
      <FullPanel win={props.win} />
    </View>
  );
}

function MiniBar(props: { win: Win }) {
  return (
    <View
      onPress={() => showFull(props.win)}
      role="button"
      accessibilityLabel="展开 THREE 待办面板"
      activeStyle={{ opacity: 0.65 }}
      hoverStyle={{ opacity: 0.85 }}
      style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9 }}
    >
      <DotText text="THREE" color={() => "#a1a1a8"} step={2.2} radius={0.9} letterGap={3} />
      {/* 剩余待办数：补零成两位，点阵宽度恒定，Canvas 不会因位数变化而错位 */}
      <DotText
        text={String(Math.min(remaining(), 99)).padStart(2, "0")}
        color={() => (remaining() > 0 ? GREEN : GREY)}
        step={2.2}
        radius={0.9}
        letterGap={3}
      />
    </View>
  );
}

function MiniPanel(props: { win: Win }) {
  return (
    <View
      desktop={{ windowDrag: true }}
      style={{
        flex: 1,
        backgroundColor: "#1c1c20",
        borderRadius: 10,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: PANEL_BORDER,
        paddingVertical: 6,
        paddingHorizontal: 10,
      }}
    >
      <MiniBar win={props.win} />
    </View>
  );
}

/* ---- 最小化后的标题蓝条 ---- */

/* 滚动位移：蓝条模式下由定时器推进，Canvas 读到它就重画。 */
const barShift = signal(0);

/* 没有未完成的任务时，蓝条不滚了，静静显示一句鼓励的话，每 25 秒随机换一句。
   句子都短，277 像素放得下。 */
const CHEERS = [
  "今天也辛苦了",
  "全部搞定，了不起",
  "可以歇一会儿了",
  "干得漂亮",
  "喝口水吧",
  "你今天很棒",
  "任务清零，心情清零",
  "休息一下再出发",
  "完美收工",
  "给自己点个赞",
  "慢慢来，比较快",
  "现在是自由时间",
  "值得庆祝一下",
  "松口气，深呼吸",
  "效率不错",
  "一切都搞定了",
  "剩下的时间归你",
  "别忘了站起来走走",
  "好样的",
  "今天的你很可靠",
  "收工，下班",
  "保持这个节奏",
  "眼睛也要休息",
  "肩膀放松一点",
  "你做到了",
  "此刻可以什么都不做",
  "奖励自己一下",
  "安静的时刻",
  "进度条已满",
  "轻松一刻",
  "伸个懒腰",
  "感谢今天的自己",
  "稳扎稳打",
  "全部划掉了",
  "现在适合发呆",
  "泡杯茶吧",
  "状态很好",
  "剩下的交给明天",
  "好好休息",
  "悠然自得",
];

const cheer = signal(CHEERS[Math.floor(Math.random() * CHEERS.length)]);

/* 换一句，不和当前这句重复。 */
function nextCheer(): string {
  const current = cheer();
  let next = current;
  while (next === current) {
    next = CHEERS[Math.floor(Math.random() * CHEERS.length)];
  }
  return next;
}

type BarSegment = { mark: string; text: string; tail: string; color: string };

/* 蓝条上滚的三段：左侧色块 = 象限（哪一类任务），文字颜色 = 时间是否充裕
   （红已超时 / 橙紧迫 / 黄偏紧 / 绿充裕 / 灰没截止），后面跟截止时间。 */
function barSegments(): BarSegment[] {
  const now = clock();
  return priority().map((t) => {
    const slack = SLACK[slackOf(t, now)];
    return {
      mark: quadrantOf(t).color,
      text: (t.done ? "✓ " : "") + t.text,
      tail: t.dueAt === null ? "" : "  " + dueLabel(t.dueAt, now),
      color: t.done ? "#c7c7cc" : slack.color,
    };
  });
}

/* 段落和量出来的字宽只跟任务、时钟有关：缓存一份，每帧只做位移和填充。
   30 帧每秒地重排任务、重量文字，是这条蓝条最贵的地方。 */
type BarLayout = {
  list: Todo[];
  now: number;
  items: BarSegment[];
  widths: { text: number; tail: number }[];
  span: number;
};
const BAR_GAP = 30;
let barMemo: BarLayout | null = null;

/* 要先设好字体再调用：字宽是按当前字体量的。 */
function barLayout(cx: CanvasRenderingContext2D): BarLayout {
  const list = todos();
  const now = clock();
  if (barMemo && barMemo.list === list && barMemo.now === now) return barMemo;
  const items = barSegments();
  const widths = items.map((s) => ({
    text: cx.measureText(s.text).width,
    tail: cx.measureText(s.tail).width,
  }));
  const span = widths.reduce((sum, w) => sum + 10 + w.text + w.tail + BAR_GAP, 0);
  barMemo = { list, now, items, widths, span };
  return barMemo;
}

/* 文字托底：玻璃是透明的，底下一张亮壁纸白字就看不见了。所以给每个字描一圈半透明
   黑边（round 连接，不会长出尖角），再填本色 —— 亮底暗底都读得清。
   不用 shadowBlur：那要每帧跑一次高斯模糊，比描边贵得多。 */
function drawRun(cx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  if (!text) return;
  cx.lineJoin = "round";
  cx.lineWidth = 3;
  cx.strokeStyle = "rgba(0,0,0,0.8)";
  cx.strokeText(text, x, y);
  cx.fillStyle = color;
  cx.fillText(text, x, y);
}

const isMac = platform.os === "macos";
/* macOS 26 起有原生 Liquid Glass；更早的 macOS 只有 NSVisualEffectView。显式的
   `macos.backdrop` 会盖掉 `glassEffect`，所以 26+ 上必须留空。 */
const liquidMac = isMac && parseInt(platform.version, 10) >= 26;
const preLiquidMac = isMac && !liquidMac;
/* 没有合成器模糊的平台：老老实实不透明，可读性永远赢过通透。 */
const noBlur = platform.os === "linux";

/* 蓝条的材质：原生玻璃那一支什么都不加 —— 不涂底色、不设染色、不描边、不投影，
   边和厚度都由 Liquid Glass 自己画。任何叠在上面的东西都会盖住它的折射和高光。 */
function barGlass(): { style: ViewStyle; macos?: { backdrop?: MacOsBackdrop } } {
  const capsule: ViewStyle = { borderRadius: RADIUS_BAR, borderCurve: "circular" };
  if (liquidMac) {
    return {
      style: {
        ...capsule,
        backgroundColor: "transparent",
        borderWidth: 0,
        glassEffect: "regular",
        backdropFilter: BAR_BLUR,
      },
    };
  }
  if (preLiquidMac) {
    return {
      style: {
        ...capsule,
        backgroundColor: BAR_WASH_PRE_GLASS,
        borderWidth: 0,
        backdropFilter: BAR_BLUR,
      },
      macos: { backdrop: { material: "underWindowBackground", blending: "behindWindow", state: "active" } },
    };
  }
  if (noBlur) {
    return { style: { ...capsule, backgroundColor: BAR_OPAQUE, borderWidth: 0 } };
  }
  return {
    style: { ...capsule, backgroundColor: BAR_WASH_OTHER, borderWidth: 0, backdropFilter: BAR_BLUR },
  };
}

function BarPanel(props: { win: Win }) {
  const idle = () => remaining() === 0;
  const glass = barGlass();
  return (
    <View
      onPress={() => showFull(props.win)}
      role="button"
      accessibilityLabel="展开 THREE 待办面板"
      desktop={{ windowDrag: true }}
      macos={glass.macos}
      hoverStyle={{ backgroundColor: BAR_HOVER_WASH }}
      activeStyle={{ backgroundColor: BAR_ACTIVE_WASH }}
      style={{
        flex: 1,
        overflow: "hidden",
        justifyContent: "center",
        ...glass.style,
      }}
    >
      <Canvas
        style={{ flex: 1 }}
        draw={(cx, size) => {
          cx.clearRect(0, 0, size.width, size.height);
          cx.font = `600 12px ${MONO}`;
          cx.textBaseline = "middle";
          cx.textAlign = "start";
          const y = size.height / 2 + 1;
          if (idle()) {
            /* 没有未完成的任务：不滚，静止显示一句鼓励的话。读到 cheer() 是为了
               换句时这里跟着重画。 */
            cx.textAlign = "center";
            drawRun(cx, cheer(), size.width / 2, y, "#ffffff");
            return;
          }
          /* 走马灯：一直向左滚，滚完一遍从右边接上 */
          const { items, widths, span } = barLayout(cx);
          const x0 = 10 - (barShift() % span);
          for (const start of [x0, x0 + span]) {
            let x = start;
            for (let i = 0; i < items.length; i++) {
              const s = items[i];
              cx.fillStyle = s.mark;
              cx.fillRect(x, y - 5, 3, 10);
              x += 10;
              drawRun(cx, s.text, x, y, s.color);
              x += widths[i].text;
              drawRun(cx, s.tail, x, y, "rgba(255,255,255,0.78)");
              x += widths[i].tail + BAR_GAP;
            }
          }
          /* 两端淡出：只在 Canvas 里把文字擦淡，玻璃材质本身不动 —— 用 maskImage
             会连玻璃的染色和边缘高光一起裁掉。 */
          cx.globalCompositeOperation = "destination-out";
          const fade = 16;
          const left = cx.createLinearGradient(0, 0, fade, 0);
          left.addColorStop(0, "rgba(0,0,0,1)");
          left.addColorStop(1, "rgba(0,0,0,0)");
          cx.fillStyle = left;
          cx.fillRect(0, 0, fade, size.height);
          const right = cx.createLinearGradient(size.width - fade, 0, size.width, 0);
          right.addColorStop(0, "rgba(0,0,0,0)");
          right.addColorStop(1, "rgba(0,0,0,1)");
          cx.fillStyle = right;
          cx.fillRect(size.width - fade, 0, fade, size.height);
          cx.globalCompositeOperation = "source-over";
        }}
      />
    </View>
  );
}

/* ---- 面板里的零件 ---- */

function Chip(props: {
  label: string;
  /* 要跟着信号变的文字（比如回收站条数）；不给就用 label */
  labelWhen?: () => string;
  color: () => string;
  active?: () => boolean;
  onPress: () => void;
  a11y: string;
}) {
  return (
    <View
      onPress={props.onPress}
      role="button"
      accessibilityLabel={props.a11y}
      activeStyle={{ opacity: 0.6 }}
      hoverStyle={{ opacity: 0.85 }}
      style={{
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: RADIUS_CHIP,
        borderCurve: "continuous",
        backgroundColor: props.active?.() ? "#2e2f36" : "transparent",
        borderWidth: 1,
        borderColor: props.active?.() ? props.color() : "transparent",
      }}
    >
      <Text style={{ fontFamily: MONO, fontSize: 10, color: props.color() }}>
        {props.labelWhen ? props.labelWhen() : props.label}
      </Text>
    </View>
  );
}

/* 截止时间：点开是系统日历 + 时间选择器。触发器自己画，颜色跟着时间充裕度。 */
/* 快捷预设：打开弹层就能一键定下时间，不必在时间字段里一位一位按。 */
function duePresets(): { label: string; value: string }[] {
  const now = new Date(clock());
  const at = (base: Date, h: number, m: number) => {
    const d = new Date(base);
    d.setHours(h, m, 0, 0);
    return isoLocal(d.getTime());
  };
  /* 一小时后，往后取整到 5 分钟 */
  const soon = new Date(now.getTime() + HOUR);
  soon.setMinutes(Math.ceil(soon.getMinutes() / 5) * 5, 0, 0);

  const out = [{ label: "1 小时后", value: isoLocal(soon.getTime()) }];
  /* 今天的 18:00 已经过了就不给 —— 给了也是一条已超时 */
  const tonight = new Date(now);
  tonight.setHours(18, 0, 0, 0);
  if (tonight.getTime() > now.getTime()) out.push({ label: "今天 18:00", value: isoLocal(tonight.getTime()) });

  const tomorrow = new Date(now.getTime() + DAY);
  out.push({ label: "明天 9:00", value: at(tomorrow, 9, 0) });

  const monday = new Date(now);
  monday.setDate(monday.getDate() + (((8 - monday.getDay()) % 7) || 7));
  out.push({ label: "下周一 9:00", value: at(monday, 9, 0) });
  return out;
}

/* 只点了一个日子、没动时间字段时用几点：一小时后，往后取整到 5 分钟。原来的
   00:00 十有八九是一条已超时。 */
function defaultDueTime(): string {
  const d = new Date(clock() + HOUR);
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function DueChip(props: { value: () => number | null; onPick: (ms: number | null) => void; a11y: string }) {
  const now = () => clock();
  const slack = () => {
    const v = props.value();
    if (v === null) return SLACK.none;
    const ms = v - now();
    if (ms < 0) return SLACK.overdue;
    if (ms < 2 * HOUR) return SLACK.tight;
    if (ms < DAY) return SLACK.soon;
    return SLACK.ample;
  };
  return (
    <DatePicker
      /* 触发器和清除按钮是 DatePicker 自己排的两个兄弟节点，默认竖着摞：清除
         按钮会掉到下一行。把它自己的根排成横排。 */
      style={{ flexDirection: "row", alignItems: "center", gap: 2 }}
      value={props.value() === null ? null : isoLocal(props.value() as number)}
      timePrecision="minute"
      defaultTime={defaultDueTime()}
      accessibilityLabel={props.a11y}
      onChange={(e) => {
        const v = e.value;
        props.onPick(typeof v === "string" ? parseIsoLocal(v) : null);
      }}
      /* 有了截止时间就带一个清除按钮：点开就能改，也能直接删掉 */
      cleanable
      clearButton={
        <Text style={{ fontFamily: MONO, fontSize: 11, color: GREY, paddingHorizontal: 3 }}>×</Text>
      }
      clearButtonClass="text-zinc-400 hover:text-zinc-100"
      clearButtonAccessibilityLabel={props.a11y + " 清除"}
      presets={duePresets()}
      /* 弹出层的样子全是应用自己的：深色底、选中日蓝底白字，等宽字 */
      popupClass="bg-zinc-900 border border-zinc-700 rounded-xl p-3"
      popupStyle={{
        backgroundColor: "#1c1c20",
        borderRadius: RADIUS_PANEL,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: PANEL_BORDER,
        padding: 12,
      }}
      contentClass="flex-row gap-3"
      presetClass="font-mono text-xs text-zinc-200 rounded-md px-2 py-1.5 hover:bg-zinc-700"
      headerClass="text-zinc-100 mb-2"
      bodyClass="text-zinc-100"
      monthClass="gap-1"
      rowClass="gap-1"
      /* 格子放大一圈：原来只有 12pt 的字，点起来总差几个像素 */
      itemClass="group rounded-md px-1 py-1 hover:bg-zinc-700 selected:bg-blue-500 focus-visible:ring-1 focus-visible:ring-blue-400"
      timeClass="mt-3 text-zinc-100"
      timeLabel={<Text style={{ fontFamily: MONO, fontSize: 11, color: MUTED }}>时间</Text>}
      timeFieldClass="font-mono text-sm text-zinc-100 gap-1"
      /* 时间字段的每一段都加大命中区，并且键盘焦点落上去要看得见 */
      segmentClass="font-mono text-sm text-zinc-100 px-1.5 py-1 rounded focus:bg-blue-500 focus:text-white"
      separatorClass="text-zinc-400"
      clearButtonStyle={{ paddingHorizontal: 2 }}
      /* 日历的每个格子自己画：星期写汉字，箭头、月份、年份按中文习惯 */
      renderItem={(item) => {
        const style = {
          fontFamily: MONO,
          fontSize: item.kind === "weekday" ? 11 : 13,
          color: item.kind === "weekday" || item.outside ? MUTED : TEXT,
        };
        if (item.kind === "weekday") {
          return <Text style={style}>{WEEKDAYS[item.value] ?? ""}</Text>;
        }
        if (item.kind === "previous") return <Text style={style}>‹</Text>;
        if (item.kind === "next") return <Text style={style}>›</Text>;
        if (item.kind === "monthToggle" || item.kind === "month") {
          return <Text style={style}>{item.month + " 月"}</Text>;
        }
        if (item.kind === "yearToggle" || item.kind === "year") {
          return <Text style={style}>{item.year}</Text>;
        }
        return <Text style={style}>{item.value}</Text>;
      }}
      trigger={
        <View
          role="button"
          accessibilityLabel={props.a11y}
          style={{
            paddingHorizontal: 7,
            paddingVertical: 3,
            borderRadius: RADIUS_CHIP,
            borderCurve: "continuous",
            backgroundColor: CELL,
          }}
          hoverStyle={{ backgroundColor: "#2e2f36" }}
          activeStyle={{ opacity: 0.7 }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 10, color: slack().color }}>
            {props.value() === null ? "定截止" : dueLabel(props.value() as number, now())}
          </Text>
        </View>
      }
    />
  );
}

function TodoRow(props: { id: string }) {
  /* 按 id 回查信号：条目内容变化时这里跟着重算，不依赖 Each 传进来的快照。 */
  const todo = () => todos().find((t) => t.id === props.id);
  const text = () => todo()?.text ?? "";
  const done = () => todo()?.done ?? false;
  const quadrant = () => {
    const t = todo();
    return t ? quadrantOf(t) : QUADRANTS[3];
  };
  const slack = () => {
    const t = todo();
    return t ? SLACK[slackOf(t, clock())] : SLACK.none;
  };
  const due = () => todo()?.dueAt ?? null;
  const synced = () => !!todo()?.eventId;

  return (
    <View
      style={{
        flexDirection: "row",
        gap: 8,
        paddingVertical: 6,
        paddingHorizontal: 8,
        borderRadius: RADIUS_CELL,
        borderCurve: "continuous",
        backgroundColor: CELL,
      }}
    >
      {/* 左侧色条：象限颜色，一眼看出紧急程度 */}
      <View
        style={{
          width: 3,
          alignSelf: "stretch",
          borderRadius: 2,
          backgroundColor: done() ? PANEL_BORDER : quadrant().color,
        }}
      />
      <View style={{ flex: 1, gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            onPress={() => toggleTodo(props.id)}
            role="button"
            accessibilityLabel={(done() ? "标为未完成 " : "标为完成 ") + text()}
            style={{
              width: 16,
              height: 16,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: done() ? GREEN : "#55555a",
              backgroundColor: done() ? GREEN : "transparent",
              alignItems: "center",
              justifyContent: "center",
            }}
            activeStyle={{ opacity: 0.6 }}
            hoverStyle={{ opacity: 0.85 }}
          >
            <If when={done()}>
              <Text style={{ fontFamily: MONO, fontSize: 9, color: "#1c1c20" }}>✓</Text>
            </If>
          </View>
          {/* 段落自己不带 role="button"：按钮会把里面的子元素压平，链接 span 就
              不再是一条可点的链接了。 */}
          <Text
            onPress={() => toggleTodo(props.id)}
            accessibilityLabel={"切换 " + text()}
            style={{
              flex: 1,
              fontFamily: MONO,
              fontSize: 12,
              /* 0 = 不限行数：点了“展示全文”才把整条撑开 */
              numberOfLines: isExpanded(props.id) ? 0 : 2,
              color: done() ? GREY : TEXT,
              textDecorationLine: done() ? "line-through" : "none",
            }}
          >
            {/* 文字里的链接是一段带按压的 span：按在链接上开浏览器，按在别处才
                是切换完成 —— 段落自己仍然响应按压。 */}
            <Each of={splitLinks(text())} key={(s, i) => i + (s.url ? "u" : "t") + s.text}>
              {(seg) =>
                seg().url ? (
                  <Text
                    onPress={() => void openLink(seg().text)}
                    role="link"
                    accessibilityLabel={"打开链接 " + seg().text}
                    hoverStyle={{ opacity: 0.8 }}
                    activeStyle={{ opacity: 0.6 }}
                    style={{ color: LINK, textDecorationLine: "underline" }}
                  >
                    {seg().text}
                  </Text>
                ) : (
                  <Text>{seg().text}</Text>
                )
              }
            </Each>
          </Text>
          <If when={isLong(text())}>
            <Text
              onPress={() => toggleExpand(props.id)}
              role="button"
              accessibilityLabel={(isExpanded(props.id) ? "收起 " : "展示全文 ") + text()}
              hoverStyle={{ opacity: 0.75 }}
              activeStyle={{ opacity: 0.5 }}
              style={{ fontFamily: MONO, fontSize: 10, color: MUTED, paddingHorizontal: 2 }}
            >
              {isExpanded(props.id) ? "收起" : "展示全文"}
            </Text>
          </If>
          <Text
            onPress={() => removeTodo(props.id)}
            role="button"
            accessibilityLabel={"删除 " + text()}
            hoverStyle={{ opacity: 0.75 }}
            activeStyle={{ opacity: 0.5 }}
            style={{ fontFamily: MONO, fontSize: 13, color: GREY, paddingHorizontal: 4 }}
          >
            ×
          </Text>
        </View>

        {/* 第二行：象限（点一下换）· 截止时间 · 写进日历 */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
          <Chip
            label={quadrant().tag}
            color={() => quadrant().color}
            onPress={() => cycleQuadrant(props.id)}
            a11y={"象限 " + quadrant().label + " " + text()}
          />
          <DueChip
            value={due}
            onPick={(ms) => setDue(props.id, ms)}
            a11y={"截止时间 " + text()}
          />
          {/* 紧迫程度只跟着截止时间走：没定截止就不必再挂一个“无截止”标签 */}
          <If when={due() !== null}>
            <Text style={{ fontFamily: MONO, fontSize: 10, color: slack().color }}>{slack().label}</Text>
          </If>
          <View style={{ flex: 1 }} />
          <Chip
            label={synced() ? "✓ 日历" : "→ 日历"}
            color={() => (synced() ? GREEN : MUTED)}
            onPress={() => void syncToCalendar(props.id)}
            a11y={synced() ? "从日历移除 " + text() : "写进日历 " + text()}
          />
        </View>
      </View>
    </View>
  );
}

function EventRow(props: { id: string }) {
  const event = () => calEvents().find((e) => e.id + "@" + e.start === props.id);
  const time = () => {
    const e = event();
    if (!e) return "";
    if (e.allDay) return "全天";
    const s = new Date(e.start);
    const t = new Date(e.end);
    return `${pad(s.getHours())}:${pad(s.getMinutes())}–${pad(t.getHours())}:${pad(t.getMinutes())}`;
  };
  const day = () => {
    const e = event();
    return e ? dueLabel(e.start, clock()).split(" ")[0] : "";
  };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 6,
        paddingHorizontal: 8,
        borderRadius: RADIUS_CELL,
        borderCurve: "continuous",
        backgroundColor: CELL,
      }}
    >
      <View style={{ width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: "#5ac8fa" }} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text
          style={{ fontFamily: MONO, fontSize: 12, color: TEXT, numberOfLines: 2 }}
          accessibilityLabel={"日历事件 " + (event()?.title ?? "")}
        >
          {event()?.title ?? ""}
        </Text>
        <Text style={{ fontFamily: MONO, fontSize: 10, color: MUTED }}>
          {day() + " " + time() + (event()?.calendar ? " · " + event()?.calendar : "")}
        </Text>
      </View>
    </View>
  );
}

function CalendarView() {
  return (
    <View style={{ gap: 5 }}>
      <If when={calAccess() !== "full"}>
        <View style={{ paddingVertical: 18, alignItems: "center", gap: 8 }}>
          <Text style={{ fontFamily: MONO, fontSize: 11, color: MUTED, textAlign: "center" }}>
            {calAccess() === "unsupported"
              ? "这台机器没有日历可连"
              : "连上 macOS 日历，就能在这里看到最近 8 天的日程"}
          </Text>
          <Chip
            label="连接日历"
            color={() => GREEN}
            active={() => true}
            onPress={() => void connectCalendar()}
            a11y="连接日历"
          />
        </View>
      </If>
      <Each of={calEvents()} key={(e) => e.id + "@" + e.start}>
        {(e) => <EventRow id={e().id + "@" + e().start} />}
      </Each>
      <If when={calAccess() === "full" && calEvents().length === 0}>
        <View style={{ paddingVertical: 18, alignItems: "center" }}>
          <Text style={{ fontFamily: MONO, fontSize: 11, color: GREY }}>最近 8 天没有日程</Text>
        </View>
      </If>
    </View>
  );
}

function TrashRow(props: { id: string }) {
  const item = () => trash().find((t) => t.id === props.id);
  const text = () => item()?.text ?? "";
  const when = () => {
    const t = item();
    return t ? dueLabel(t.clearedAt, clock()) : "";
  };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 6,
        paddingHorizontal: 8,
        borderRadius: RADIUS_CELL,
        borderCurve: "continuous",
        backgroundColor: CELL,
      }}
    >
      <View style={{ width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: PANEL_BORDER }} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text
          style={{ fontFamily: MONO, fontSize: 12, color: TEXT, numberOfLines: 2 }}
          accessibilityLabel={"回收站条目 " + text()}
        >
          {text()}
        </Text>
        <Text style={{ fontFamily: MONO, fontSize: 10, color: MUTED }}>{"清除于 " + when()}</Text>
      </View>
      <Chip label="恢复" color={() => GREEN} onPress={() => restoreTodo(props.id)} a11y={"恢复 " + text()} />
      <Chip
        label="彻底删除"
        color={() => RED}
        onPress={() => purgeTodo(props.id)}
        a11y={"彻底删除 " + text()}
      />
    </View>
  );
}

function TrashView() {
  return (
    <View style={{ gap: 5 }}>
      <Each of={trash()} key={(t) => t.id}>
        {(t) => <TrashRow id={t().id} />}
      </Each>
      <If when={trash().length === 0}>
        <View style={{ paddingVertical: 26, alignItems: "center" }}>
          <Text style={{ fontFamily: MONO, fontSize: 11, color: GREY }}>回收站是空的</Text>
        </View>
      </If>
    </View>
  );
}

function FullPanel(props: { win: Win }) {
  const win = props.win;
  return (
    <View
      desktop={{ windowDrag: true }}
      style={{
        flex: 1,
        flexDirection: "column",
        backgroundColor: "#1c1c20",
        borderRadius: RADIUS_PANEL,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: PANEL_BORDER,
        paddingHorizontal: 14,
        paddingTop: 7,
        paddingBottom: 6,
        gap: 6,
      }}
    >
      <View style={{ height: 18, flexDirection: "row", alignItems: "center" }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: MONO, fontSize: 9, letterSpacing: 2, color: GREY }}>THREE</Text>
        </View>
        {/* 缩小成迷你悬浮条（点击展开恢复） */}
        <View
          onPress={() => collapseToMini(win)}
          role="button"
          accessibilityLabel="缩小为迷你悬浮条"
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
          activeStyle={{ opacity: 0.5 }}
          hoverStyle={{ opacity: 0.75 }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 10, color: MUTED }}>▪</Text>
        </View>
        {/* 最小化：收成 277 像素的蓝色标题条，滚动显示优先的三个任务 */}
        <View
          onPress={() => minimizeToBar(win)}
          role="button"
          accessibilityLabel="最小化为标题蓝条"
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
          activeStyle={{ opacity: 0.5 }}
          hoverStyle={{ opacity: 0.75 }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 11, color: MUTED }}>—</Text>
        </View>
        <View
          onPress={() => Application.quit()}
          role="button"
          accessibilityLabel="退出 THREE"
          style={{ paddingHorizontal: 6, paddingVertical: 2 }}
          activeStyle={{ opacity: 0.5 }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 11, color: MUTED }}>×</Text>
        </View>
      </View>

      {/* 添加行 */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Input
          testID="new-todo"
          value={draft()}
          placeholder="添加待办，回车确认"
          submitBehavior="submit"
          onChange={(e) => draft.set(e.value)}
          onSubmit={(e) => addTodo(e.text)}
          style={{
            flex: 1,
            height: 32,
            borderRadius: RADIUS_CELL,
            borderCurve: "continuous",
            paddingHorizontal: 10,
            backgroundColor: CELL,
            color: TEXT,
            placeholderColor: GREY,
            caretColor: GREEN,
            fontFamily: MONO,
            fontSize: 12,
          }}
        />
        <View
          onPress={() => addTodo(draft())}
          role="button"
          accessibilityLabel="添加待办"
          style={{
            width: 32,
            height: 32,
            borderRadius: RADIUS_CELL,
            borderCurve: "continuous",
            backgroundColor: CELL,
            alignItems: "center",
            justifyContent: "center",
          }}
          activeStyle={{ opacity: 0.6 }}
          hoverStyle={{ opacity: 0.85 }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 15, color: GREEN }}>+</Text>
        </View>
      </View>

      {/* 新任务的象限 + 截止时间 */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Each of={QUADRANTS} key={(q) => q.label}>
          {(q, index) => (
            <Chip
              label={q().tag}
              color={() => q().color}
              active={() => draftQuadrant() === index()}
              onPress={() => draftQuadrant.set(index())}
              a11y={"新任务象限 " + q().label}
            />
          )}
        </Each>
        <View style={{ flex: 1 }} />
        <DueChip
          value={() => draftDue()}
          onPick={(ms) => draftDue.set(ms)}
          a11y="新任务截止时间"
        />
      </View>

      {/* 列表 */}
      <Scroll style={{ flex: 1 }} contentStyle={{ gap: 5 }}>
        <If
          when={filter() === "calendar"}
          else={
            <If
              when={filter() === "trash"}
              else={
                <View style={{ gap: 5 }}>
                  <Each of={visible()} key={(t) => t.id}>
                    {(t) => <TodoRow id={t().id} />}
                  </Each>
                  <If when={visible().length === 0}>
                    <View style={{ paddingVertical: 26, alignItems: "center" }}>
                      <Text style={{ fontFamily: MONO, fontSize: 11, color: GREY }}>
                        {todos().length === 0 ? "还没有待办，先加一条" : "这个筛选下没有条目"}
                      </Text>
                    </View>
                  </If>
                </View>
              }
            >
              <TrashView />
            </If>
          }
        >
          <CalendarView />
        </If>
      </Scroll>

      {/* 底部：统计 + 筛选 + 清除 */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: MONO, fontSize: 9, letterSpacing: 0.6, color: MUTED }}>
            {remaining() + " 项待办 / 共 " + todos().length + " 项"}
          </Text>
        </View>
        <Each of={FILTERS} key={(f) => f.id}>
          {(f) => (
            <Chip
              label={f().label}
              /* 回收站把条数带在标签上：清掉的东西一眼看得见还剩多少 */
              labelWhen={
                f().id === "trash" ? () => (trash().length ? "回收站 " + trash().length : "回收站") : undefined
              }
              color={() => (filter() === f().id ? GREEN : MUTED)}
              active={() => filter() === f().id}
              onPress={() => {
                filter.set(f().id);
                if (f().id === "calendar") void refreshCalendar();
              }}
              a11y={"筛选 " + f().label}
            />
          )}
        </Each>
        <Text
          onPress={() => (filter() === "trash" ? emptyTrash() : clearDone())}
          role="button"
          accessibilityLabel={filter() === "trash" ? "清空回收站" : "清除已完成"}
          hoverStyle={{ opacity: 0.75 }}
          activeStyle={{ opacity: 0.5 }}
          style={{ fontFamily: MONO, fontSize: 9, color: GREY, paddingHorizontal: 6, paddingVertical: 3 }}
        >
          {filter() === "trash" ? "清空" : "清除"}
        </Text>
      </View>

      <Text
        style={{
          fontFamily: MONO,
          fontSize: 8,
          letterSpacing: 0.8,
          color: MUTED,
          textAlign: "center",
        }}
      >
        {notice()}
      </Text>
    </View>
  );
}

/* ---- 菜单栏 Tray ---- */

/* 菜单栏图标是模板（macOS 按菜单栏文字颜色画），只有形状算数：一圈完成率。 */
function trayIcon(): string {
  const total = todos().length;
  const left = remaining();
  const ratio = total === 0 ? 0 : (total - left) / total;
  const r = 9;
  const c = 2 * Math.PI * r;
  const arc = c * ratio;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">` +
    `<circle cx="12" cy="12" r="${r}" fill="none" stroke="#000" stroke-opacity="0.28" stroke-width="3"/>` +
    `<circle cx="12" cy="12" r="${r}" fill="none" stroke="#000" stroke-width="3" ` +
    `stroke-dasharray="${arc.toFixed(2)} ${(c - arc).toFixed(2)}" transform="rotate(-90 12 12)"/>` +
    `<path d="M9.6 8.4h3.3a1.7 1.7 0 0 1 0 3.4h-1.1a1.8 1.8 0 0 1 0 3.6H9.4" fill="none" stroke="#000" stroke-width="1.7" stroke-linecap="round"/>` +
    `</svg>`;
  return "data:image/svg+xml;base64," + btoa(svg);
}

function App() {
  const win = currentWindow();
  load();
  void refreshCalendar();

  /* 点 Dock 图标（reopen）时把窗口捞回来：show() 会同时从最小化恢复。
     否则无边框悬浮窗最小化后就再也回不来了。 */
  Application.on("reopen", () => {
    showFull(win);
    win.show();
    win.focus();
  });

  /* 系统最小化（菜单、快捷键）也收成蓝条，而不是缩进 Dock。 */
  win.on("modeChange", (e) => {
    if (e.minimized) {
      win.restore();
      minimizeToBar(win);
    }
  });

  /* 贴边吸附：拖放手时看窗口离所在屏幕的左 / 右边缘够不够近。够近就收成 2 像素
     竖条；已经在竖条形态里又被拖远，就脱扣回完整面板。自己 setBounds 的回声
     不算 —— 那不是用户在拖。 */
  win.on("boundsChange", (e) => {
    if (Date.now() - edgeMovedAt < EDGE_ECHO_MS) return;
    if (mode() === "edge") {
      if (unsnapped(win, e.bounds)) {
        leaveEdge(win);
      } else {
        /* 还在吸附范围内但被拽歪了：像磁铁一样吸回精确的贴边位置。 */
        applyEdge(win);
      }
      return;
    }
    const side = snapSide(win, e.bounds);
    if (side) enterEdge(win, side);
  });

  /* 窗口被拖到另一块屏：重新贴那块屏的边。 */
  win.on("displayChange", () => {
    if (mode() !== "edge") return;
    const d = displayUnder(win);
    if (!d || d.id === edgeDisplay()) return;
    edgeDisplay.set(d.id);
    persistEdge();
    applyEdge(win);
  });

  /* 屏幕插拔、排列改动（displays 是响应式的）：竖条可能已经贴在不存在的边上，
     或者那块屏变小了，重新摆一次。 */
  effect(() => {
    displays();
    if (mode() !== "edge") return;
    untracked(() => applyEdge(win, false));
  });

  /* 上次退出时吸在边上：这次启动原样贴回去。 */
  void (async () => {
    try {
      const raw = await Storage.getItem(EDGE_KEY);
      if (!raw) return;
      const saved: unknown = JSON.parse(raw);
      if (!saved || typeof saved !== "object") return;
      const side = (saved as { side?: unknown }).side;
      if (side !== "left" && side !== "right") return;
      const display = (saved as { display?: unknown }).display;
      mode.set("edge");
      edgeSide.set(side);
      edgeOpen.set(false);
      edgeDisplay.set(typeof display === "string" ? display : null);
      applyEdge(win, false);
    } catch (_) {
      /* 存档坏了就不吸，正常开面板 */
    }
  })();

  /* 时钟：每 30 秒走一次，时间充裕度的颜色跟着变。 */
  effect(() => {
    const id = setInterval(() => clock.set(Date.now()), 30000);
    return () => clearInterval(id);
  });

  /* 日历：授权状态下每 5 分钟刷一次，展开面板时也刷。EventKit 一次要把所有
     日历扫一遍，一分钟一次纯属白烧。 */
  effect(() => {
    const id = setInterval(() => void refreshCalendar(), 300000);
    return () => clearInterval(id);
  });

  /* Dock：图标跟着任务重画（条纹 = 优先任务的象限颜色，右上角红底数字 =
     剩余待办数）。系统角标在这个宿主上不显示，数字直接画进图标里。
     重画本身不订阅任何信号：火爆表情的定时器自己会重画，effect 再跟着动画帧号
     跑一遍，就是每帧白画两遍。 */
  effect(() => {
    todos();
    clock();
    untracked(() => void refreshDockIcon());
  });

  /* 应用自己的图标（Command-Tab、Spotlight、Finder 画的那张）尺寸得跟别的应用
     一样：宿主隔一阵会把它换回去，所以这里慢慢补钉。5 秒一次，读一个属性，
     尺寸对得上就直接返回。 */
  effect(() => {
    if (!Dock.available()) return;
    const id = setInterval(() => Dock.pinIcon(), 5000);
    return () => clearInterval(id);
  });

  /* 火爆：只剩 15 分钟以内还有任务没做完时，图标换成一张急得冒火的脸，每秒
     重画 10 帧。没有这种任务时定时器不存在，一个像素都不动。动画帧不排队：
     上一帧还没画完就丢掉这一帧。 */
  effect(() => {
    if (!hot()) return;
    const id = setInterval(() => {
      iconFrame.update((n) => n + 1);
      void refreshDockIcon(false);
    }, 120);
    return () => clearInterval(id);
  });

  /* 蓝条模式：窗口宽度跟着有没有未完成的任务走。 */
  effect(() => {
    if (mode() !== "bar") return;
    const idle = remaining() === 0;
    try {
      edgeMovedAt = Date.now();
      win.setBounds({ size: { width: idle ? BAR_IDLE_W : BAR_W, height: BAR_H }, animated: true });
    } catch (_) {}
  });

  /* 只有真在滚动的时候才推位移：空闲的蓝条是静止的，定时器不必存在。 */
  effect(() => {
    if (mode() !== "bar" || remaining() === 0) return;
    const id = setInterval(() => barShift.update((n) => n + 1.2), 33);
    return () => clearInterval(id);
  });

  /* 空闲的蓝条：每 25 秒换一句鼓励的话，句子本身不动。 */
  effect(() => {
    if (mode() !== "bar" || remaining() > 0) return;
    const id = setInterval(() => cheer.set(nextCheer()), 25000);
    return () => clearInterval(id);
  });

  /* 菜单栏：图标是完成率环，标题是剩余待办数，点击展开面板，右键是菜单。 */
  effect(() => {
    const list = todos();
    const left = remaining();
    Tray.set({
      icon: trayIcon(),
      tooltip: "THREE · " + left + " 项待办",
      title: [
        { text: "THREE ", color: MUTED },
        { text: String(left), color: left > 0 ? GREEN : GREY },
      ],
      onClick: () => {
        showFull(win);
        win.show();
        win.focus();
      },
      menu: [
        ...priority().map((t) => ({
          label: (t.done ? "✓ " : "[" + quadrantOf(t).tag + "] ") + t.text,
          onSelect: () => toggleTodo(t.id),
        })),
        ...(list.length ? [{ type: "separator" as const }] : []),
        { label: "展开面板", onSelect: () => showFull(win) },
        { label: "清除已完成", onSelect: () => clearDone() },
        { type: "separator" as const },
        { role: "quit" as const },
      ],
    });
  });

  return (
    <If
      when={mode() === "bar"}
      else={
        <If
          when={mode() === "mini"}
          else={
            <If when={mode() === "edge"} else={<FullPanel win={win} />}>
              <If when={edgeOpen()} else={<EdgeStrip win={win} />}>
                <EdgePanel win={win} />
              </If>
            </If>
          }
        >
          <MiniPanel win={win} />
        </If>
      }
    >
      <BarPanel win={win} />
    </If>
  );
}

mount(App);
