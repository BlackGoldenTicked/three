import { expect, open, test } from "nsh/test";

const KEY = "three.todos";
const TRASH = "three.trash";
const SEED = JSON.stringify([
  { id: "a", text: "买牛奶", done: false },
  { id: "b", text: "写周报", done: true },
]);

test("renders the seeded todos and the counter", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  const texts = app.texts();
  expect(texts).toContain("THREE");
  expect(texts).toContain("买牛奶");
  expect(texts).toContain("写周报");
  expect(texts).toContain("1 项待办 / 共 2 项");
});

test("shows the empty state without any todo", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("还没有待办，先加一条");
});

test("adds a todo on return and keeps it in storage", async () => {
  const app = await open("./App.tsx");
  await app.type("id:new-todo", "遛狗");
  await app.submit("id:new-todo");
  await app.waitFor("text:遛狗");
  expect(app.texts()).toContain("已添加：遛狗");
  expect(app.value("id:new-todo")).toBe("");
  const saved = JSON.parse(app.storage()[KEY]);
  expect(saved).toHaveLength(1);
  expect(saved[0].text).toBe("遛狗");
  expect(saved[0].done).toBe(false);
});

test("toggles and deletes a todo", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  await app.press("text:买牛奶");
  expect(app.texts()).toContain("0 项待办 / 共 2 项");
  expect(JSON.parse(app.storage()[KEY])[0].done).toBe(true);
  await app.press("label:删除 买牛奶");
  expect(app.texts()).not.toContain("买牛奶");
  expect(JSON.parse(app.storage()[KEY])).toHaveLength(1);
});

test("filters the list", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  await app.press("label:筛选 已完成");
  expect(app.texts()).not.toContain("买牛奶");
  expect(app.texts()).toContain("写周报");
  await app.press("label:筛选 待办");
  expect(app.texts()).toContain("买牛奶");
  expect(app.texts()).not.toContain("写周报");
  await app.press("label:筛选 全部");
  expect(app.texts()).toContain("买牛奶");
  expect(app.texts()).toContain("写周报");
});

test("clears the done todos into the trash", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:写周报");
  await app.press("label:清除已完成");
  expect(app.texts()).not.toContain("写周报");
  expect(app.texts()).toContain("已移入回收站 1 项已完成");
  expect(JSON.parse(app.storage()[KEY])).toHaveLength(1);
  /* 没真删：进了回收站，标签上带着条数 */
  const bin = JSON.parse(app.storage()[TRASH]);
  expect(bin).toHaveLength(1);
  expect(bin[0].text).toBe("写周报");
  expect(typeof bin[0].clearedAt).toBe("number");
  expect(app.texts()).toContain("回收站 1");
});

test("a trashed todo can be restored", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:写周报");
  await app.press("label:清除已完成");
  await app.press("label:筛选 回收站");
  await app.waitFor("label:恢复 写周报");
  await app.press("label:恢复 写周报");
  expect(JSON.parse(app.storage()[TRASH])).toHaveLength(0);
  const saved = JSON.parse(app.storage()[KEY]);
  expect(saved.map((t: { text: string }) => t.text)).toContain("写周报");
  /* 恢复回来仍然是已完成 */
  expect(saved.find((t: { text: string }) => t.text === "写周报").done).toBe(true);
  await app.press("label:筛选 全部");
  expect(app.texts()).toContain("写周报");
});

test("the trash can be emptied for good", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  /* 单条删除也是进回收站 */
  await app.press("label:删除 买牛奶");
  expect(JSON.parse(app.storage()[KEY])).toHaveLength(1);
  expect(JSON.parse(app.storage()[TRASH])).toHaveLength(1);
  await app.press("label:筛选 回收站");
  await app.press("label:彻底删除 买牛奶");
  expect(JSON.parse(app.storage()[TRASH])).toHaveLength(0);
  expect(app.texts()).toContain("回收站是空的");
});

test("emptying the trash clears every trashed todo", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  await app.press("label:删除 买牛奶");
  await app.press("label:清除已完成");
  expect(JSON.parse(app.storage()[TRASH])).toHaveLength(2);
  await app.press("label:筛选 回收站");
  await app.press("label:清空回收站");
  expect(JSON.parse(app.storage()[TRASH])).toHaveLength(0);
  expect(JSON.parse(app.storage()[KEY])).toHaveLength(0);
  expect(app.texts()).toContain("回收站是空的");
});

test("a todo without flags lands in the fourth quadrant and cycles", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  expect(app.texts()).toContain("闲");
  await app.press("label:象限 既不紧急也不重要 买牛奶");
  expect(app.texts()).toContain("又紧急又重要");
  const saved = JSON.parse(app.storage()[KEY])[0];
  expect(saved.important).toBe(true);
  expect(saved.urgent).toBe(true);
});

test("a todo without a deadline only offers to set one", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  /* 只留一个入口：不再同时挂一个“无截止” */
  expect(app.texts()).toContain("定截止");
  expect(app.texts()).not.toContain("无截止");
  /* 预计耗时的选项已经拿掉 */
  expect(app.texts().some((t) => t.endsWith(" 分钟"))).toBe(false);
});

test("a deadline shows, and a preset sets it", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  const before = app.texts().filter((t) => t === "定截止").length;
  await app.press("label:截止时间 买牛奶");
  await app.waitFor("text:1 小时后");
  await app.press("text:1 小时后");
  const saved = JSON.parse(app.storage()[KEY])[0];
  expect(typeof saved.dueAt).toBe("number");
  expect(saved.dueAt).toBeGreaterThan(Date.now());
  /* 定了截止，这条任务的入口换成时间本身，别处没定的还留着 */
  expect(app.texts().filter((t) => t === "定截止")).toHaveLength(before - 1);
  expect(app.texts()).toContain("紧迫");
});

test("a set deadline can be cleared", async () => {
  const withDue = JSON.stringify([
    { id: "a", text: "买牛奶", done: false, dueAt: Date.now() + 3600000 },
  ]);
  const app = await open("./App.tsx", { storage: { [KEY]: withDue } });
  await app.waitFor("text:买牛奶");
  expect(app.texts().filter((t) => t === "定截止")).toHaveLength(1);
  await app.press("label:截止时间 买牛奶 清除");
  expect(JSON.parse(app.storage()[KEY])[0].dueAt).toBeNull();
  expect(app.texts().filter((t) => t === "定截止")).toHaveLength(2);
});

test("an overdue todo reads as overdue", async () => {
  const overdue = JSON.stringify([
    { id: "a", text: "买牛奶", done: false, dueAt: Date.now() - 3600000, estimateMin: 30 },
  ]);
  const app = await open("./App.tsx", { storage: { [KEY]: overdue } });
  await app.waitFor("text:买牛奶");
  expect(app.texts()).toContain("已超时");
});

test("the calendar filter offers to connect the system calendar", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  await app.press("label:筛选 日历");
  await app.waitFor("text:连接日历");
  expect(app.texts()).toContain("连接日历");
  expect(app.texts()).not.toContain("买牛奶");
});

const LONG =
  "HH50-165876 【3DAA】【阿里云】【L4】【融合环境】【台架】发话：不用了/算了，云端返回结果为空，端侧未退出对话页面 https://ones.hynex.com.cn:8443/project/#/team/RZjGR4Yv/issue/HH50-165876";
const LONG_URL = "https://ones.hynex.com.cn:8443/project/#/team/RZjGR4Yv/issue/HH50-165876";

test("opens a link in the text and expands the full text", async () => {
  const app = await open("./App.tsx", {
    storage: { [KEY]: JSON.stringify([{ id: "a", text: LONG, done: false }]) },
  });
  /* 两行封顶时链接被截掉，先展开全文 */
  await app.waitFor("text:展示全文");
  await app.press("label:展示全文 " + LONG);
  expect(app.texts()).toContain("收起");

  /* 链接是段落里的一段 span，无障碍树里不单独成项，所以按坐标点在链接上 */
  const box = await app.layout("text:" + LONG);
  expect(box).not.toBeNull();
  await app.press("text:" + LONG, { position: { x: 100, y: (box as { height: number }).height - 8 } });
  expect(app.openedUrls()).toEqual([LONG_URL]);
  /* 按在链接上只开浏览器，不该把任务勾掉 */
  expect(JSON.parse(app.storage()[KEY])[0].done).toBe(false);

  await app.press("label:收起 " + LONG);
  expect(app.texts()).toContain("展示全文");
  expect(JSON.parse(app.storage()[KEY])[0].done).toBe(false);
});

test("done todos sink below the ones still open", async () => {
  /* 存档里已完成的那条排在前面：不排序的话它会显示在最上面 */
  const mixed = JSON.stringify([
    { id: "b", text: "写周报", done: true },
    { id: "a", text: "买牛奶", done: false },
  ]);
  const app = await open("./App.tsx", { storage: { [KEY]: mixed } });
  await app.waitFor("text:买牛奶");
  expect(app.texts().indexOf("买牛奶")).toBeLessThan(app.texts().indexOf("写周报"));

  /* 勾掉：两条都完成了，组内保持存档里的先后 */
  await app.press("text:买牛奶");
  expect(app.texts().indexOf("写周报")).toBeLessThan(app.texts().indexOf("买牛奶"));

  /* 取消勾选：它又回到上面 */
  await app.press("text:买牛奶");
  expect(app.texts().indexOf("买牛奶")).toBeLessThan(app.texts().indexOf("写周报"));
});

/* ---- 贴边吸附：2 像素竖条，鼠标靠上去展开 ---- */

const EDGE = "three.edge";
const STRIP = "label:THREE 边缘竖条，鼠标靠上去展开";

test("上次吸在边上：这次启动就是竖条，不显示面板", async () => {
  const app = await open("./App.tsx", {
    storage: { [KEY]: SEED, [EDGE]: JSON.stringify({ side: "left", display: null }) },
  });
  await app.waitFor(STRIP);
  expect(app.texts()).not.toContain("买牛奶");
  expect(app.texts()).not.toContain("1 项待办 / 共 2 项");
});

test("右边也能吸", async () => {
  const app = await open("./App.tsx", {
    storage: { [KEY]: SEED, [EDGE]: JSON.stringify({ side: "right", display: null }) },
  });
  await app.waitFor(STRIP);
  expect(app.texts()).not.toContain("买牛奶");
});

test("鼠标靠上去竖条就展开成完整面板", async () => {
  const app = await open("./App.tsx", {
    storage: { [KEY]: SEED, [EDGE]: JSON.stringify({ side: "left", display: null }) },
  });
  await app.waitFor(STRIP);
  await app.hover(STRIP);
  await app.waitFor("text:买牛奶");
  expect(app.texts()).toContain("1 项待办 / 共 2 项");
  expect(app.texts()).toContain("写周报");
});

test("没吸过边：照常开完整面板", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  expect(app.texts()).toContain("1 项待办 / 共 2 项");
});

test("吸附存档坏了就当没吸过", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED, [EDGE]: "{不是 json" } });
  await app.waitFor("text:买牛奶");
  expect(app.texts()).toContain("1 项待办 / 共 2 项");
});
