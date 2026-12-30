import { expect, open, test } from "nsh/test";

const KEY = "three.todos";

test("mini bar renders without overlap at 148x44", async () => {
  const app = await open("./App.tsx", {
    storage: { [KEY]: JSON.stringify([{ id: "a", text: "买牛奶", done: false }]) },
  });
  await app.press("label:缩小为迷你悬浮条");
  await app.setViewport(148, 44);
  // 迷你条只有 Canvas 点阵，没有普通文本：完整面板的文本应全部消失
  expect(app.texts()).toEqual([]);
  await app.screenshot(".nsh/test-out/mini.png");
});

test("expand restores the full panel", async () => {
  const app = await open("./App.tsx");
  await app.press("label:缩小为迷你悬浮条");
  await app.press("label:展开 THREE 待办面板");
  await app.setViewport(420, 520);
  expect(app.texts()).toContain("输入任务后按回车添加；点条目切换完成");
  await app.screenshot(".nsh/test-out/expanded.png");
});
