// bun test/manual-watch-scroll.mjs: exercise live watch and manual reload in each file view.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const repo = Bun.fileURLToPath(new URL("../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "flea-watch-scroll-"));
for (
  const [key, sub] of [["HOME", "home"], ["XDG_DATA_HOME", "data"], [
    "XDG_CONFIG_HOME",
    "config",
  ], ["XDG_CACHE_HOME", "cache"]]
) {
  process.env[key] = join(dir, sub);
  mkdirSync(process.env[key]);
}
process.env.FLEA_PATH = dir;
process.env.BUNINU_BUN = process.execPath;
const { createBrowser } = await import(
  "../../buninu-browser/lib/headless-shell.js"
);
const qml = join(repo, "ui/boot/.watch-scroll-" + process.pid + ".qml");
await Bun.write(
  qml,
  `import QtQuick\nimport Quickshell\nimport ".." as Flea\nFloatingWindow {id:win;width:900;height:600;Loader{anchors.fill:parent;Component.onCompleted:setSource("${
    Bun.pathToFileURL(join(repo, "ui/WindowBody.qml")).href
  }");onLoaded:{item.host=win;globalThis.body=item}}}`,
);
const browser = await createBrowser({ spareRenderer: false });
const run = (s) => browser.context.evaluate(s);
const wait = async (s) => {
  for (let i = 0; i < 150; i++) {
    if (await run(s)) return;
    await Bun.sleep(100);
  }
  throw Error("Timeout " + s);
};
try {
  await browser.context.navigate(Bun.pathToFileURL(qml).href);
  await wait("!!globalThis.body && !body.currentPane.listInFlight");
  const path = join(dir, "entries");
  mkdirSync(path);
  for (let i = 0; i < 160; i++) await Bun.write(join(path, "entry-" + i), "x");
  await run(
    "globalThis.p=body.currentPane;p.open(" + JSON.stringify(path) + ")",
  );
  await wait("p.total===160 && !p.listInFlight");
  for (
    const [i, mode] of ["list", "grid", "columns", "dual", "dual-right"]
      .entries()
  ) {
    if (mode === "dual-right") {
      await run(
        "body.focusPane(1);globalThis.p=body.currentPane;p.open(" +
          JSON.stringify(path) + ")",
      );
      await wait("p.path===" + JSON.stringify(path) + " && !p.listInFlight");
    } else await run("p.chooseView(" + JSON.stringify(mode) + ")");
    await Bun.sleep(700);
    const state =
      "({cursor:p.rowFor(p.cursorIndex)?.n, marks:p.selectedIndices().map(i=>p.rowFor(i)?.n).sort()})";
    await run(
      "p.clearSelection();p.selection.toggle(11);p.selection.toggle(12);p.selectionVersion++;p.cursorIndex=11",
    );
    await Bun.sleep(150);
    await run(
      'globalThis.v=p.viewMode==="columns"?p.columnsArea.activeColumn().viewport:p.listArea;v.contentY=310',
    );
    await Bun.sleep(250);
    const before = await run("v.contentY");
    if (before < 200) throw Error(mode + " cannot scroll " + before);
    const expected = await run(state);
    const seen = [];
    for (let j = 0; j < 5; j++) {
      await Bun.write(join(path, "zz-" + mode + "-" + j), "x");
      for (let k = 0; k < 10; k++) {
        appendFileSync(join(path, "entry-159"), "x");
        await Bun.sleep(48);
      }
      seen.push(await run("v.contentY"));
    }
    await wait("p.total===" + (160 + 5 * (i + 1)) + " && !p.listInFlight");
    seen.push(await run("v.contentY"));
    console.log(mode, before, seen);
    if (!Bun.deepEquals(expected, await run(state))) {
      throw Error(mode + " watch lost selection");
    }
    await run('p.act("reload")');
    await wait("!p.listInFlight && !p.wire.anchor");
    seen.push(await run("v.contentY"));
    if (!Bun.deepEquals(expected, await run(state))) {
      throw Error(mode + " selection lost " + JSON.stringify(await run(state)));
    }
    const removed = expected.marks.find((n) => n !== expected.cursor);
    rmSync(join(path, removed));
    await run('p.act("reload")');
    await wait("!p.listInFlight && !p.wire.anchor && p.selectionCount()===1");
    if (
      !Bun.deepEquals(
        { cursor: expected.cursor, marks: [expected.cursor] },
        await run(state),
      )
    ) throw Error(mode + " deleted selection survived");
    rmSync(join(path, expected.cursor));
    await wait(
      "!p.listInFlight && !p.wire.anchor && p.total===" + (158 + 5 * (i + 1)),
    );
    if (await run("p.selectionCount()!==0 || !p.rowFor(p.cursorIndex)")) {
      throw Error(mode + " invalid fallback cursor or stale marks");
    }
    await Bun.write(join(path, expected.cursor), "x");
    await Bun.write(join(path, removed), "x");
    await wait("p.total===" + (160 + 5 * (i + 1)));
    if (seen.some((y) => Math.abs(y - before) > 1)) {
      throw Error(mode + " lost scroll");
    }
  }
  // Exercise a distant viewport. A first reply at zero used to replace every
  // visible icon until a second backend window put the original rows back.
  await run(
    'body.focusPane(0);globalThis.p=body.currentPane;p.chooseView("grid")',
  );
  for (let i = 160; i < 2000; i++) {
    await Bun.write(join(path, "entry-" + i), "x");
  }
  await wait("p.total>=2000 && !p.listInFlight");
  await run("p.setCursor(1500)");
  await wait("p.held>0 && !!p.rowFor(1500)");
  await run(
    "globalThis.gaps=[];globalThis.checkIcon=()=>{if(!p.rowFor(1500)?.i)gaps.push(p.held)};p.rowsChanged.connect(checkIcon)",
  );
  await Bun.write(join(path, "zz-last"), "x");
  await wait("p.total===2026 && !p.listInFlight");
  await run('p.act("reload")');
  await wait("!p.listInFlight && !p.wire.anchor");
  const gaps = await run("gaps");
  if (gaps.length) throw Error("Visible icon missing during refresh: " + gaps);
  console.log("Deep grid watch and reload kept row 1500's icon");
} finally {
  await browser.close();
  rmSync(qml, { force: true });
  rmSync(dir, { recursive: true, force: true });
}
