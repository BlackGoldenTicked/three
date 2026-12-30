import { expect, open, test } from "nsh/test";

const KEY = "three.todos";
/* 四个象限各一条、截止时间各不相同：蓝条上要能看到象限色块和充裕度颜色 */
const SEED = JSON.stringify([
  {
    id: "a",
    text: "买牛奶",
    done: false,
    important: true,
    urgent: true,
    dueAt: Date.now() - 1800000,
    estimateMin: 30,
  },
  { id: "b", text: "写周报", done: true },
  {
    id: "c",
    text: "遛狗",
    done: false,
    important: true,
    urgent: false,
    dueAt: Date.now() + 6 * 3600000,
    estimateMin: 30,
  },
  {
    id: "d",
    text: "交房租",
    done: false,
    important: false,
    urgent: true,
    dueAt: Date.now() + 3 * 86400000,
    estimateMin: 30,
  },
]);

test("minimizing shows the 277px bar and hides the panel", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  await app.press("label:最小化为标题蓝条");
  await app.setViewport(277, 28);
  // 蓝条只有 Canvas，没有普通文本：完整面板的文本应全部消失
  expect(app.texts()).toEqual([]);
  await app.screenshot(".nsh/test-out/bar.png");
});

test("the bar is fixed and cheering without any todo", async () => {
  const app = await open("./App.tsx");
  await app.press("label:最小化为标题蓝条");
  await app.setViewport(277, 28);
  expect(app.texts()).toEqual([]);
  await app.screenshot(".nsh/test-out/bar-idle.png");
});

test("the bar stops scrolling and cheers when everything is done", async () => {
  const allDone = JSON.stringify(
    [
      { id: "a", text: "买牛奶", done: true, important: true, urgent: true, dueAt: null, estimateMin: 30 },
      { id: "b", text: "写周报", done: true },
    ],
  );
  const app = await open("./App.tsx", { storage: { [KEY]: allDone } });
  await app.waitFor("text:买牛奶");
  await app.press("label:最小化为标题蓝条");
  await app.setViewport(277, 28);
  expect(app.texts()).toEqual([]);
  await app.screenshot(".nsh/test-out/bar-done.png");
});

test("pressing the bar expands the full panel again", async () => {
  const app = await open("./App.tsx", { storage: { [KEY]: SEED } });
  await app.waitFor("text:买牛奶");
  await app.press("label:最小化为标题蓝条");
  await app.press("label:展开 THREE 待办面板");
  await app.setViewport(420, 520);
  expect(app.texts()).toContain("买牛奶");
  expect(app.texts()).toContain("3 项待办 / 共 4 项");
});
