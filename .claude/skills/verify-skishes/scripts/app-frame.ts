// Drives the page inside an open app's sandboxed frame with real input events over CDP. The
// browser commands in cdp.ts cannot reach into the frame, because it has an opaque origin.
// Usage, with SKISHES_VERIFY_RUN set and `$V browser` showing an app tab:
//   bun app-frame.ts text | eval <js> | click <selector> | type <selector> <text>
//   bun app-frame.ts drag <from selector> <to selector> | phone <screenshot path>
import { readFileSync } from "node:fs";
import { join } from "node:path";

const RUN_DIR = process.env.SKISHES_VERIFY_RUN;
if (!RUN_DIR) throw new Error("Set SKISHES_VERIFY_RUN to the run folder first.");
const port = readFileSync(join(RUN_DIR, "chrome-profile", "DevToolsActivePort"), "utf8").split("\n")[0];
const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as any[];
const page = targets.find((t) => t.type === "page" && /^https?:/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise<void>((ok) => (ws.onopen = () => ok()));
let nextId = 1;
const pending = new Map<number, (m: any) => void>();
ws.onmessage = (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id) pending.get(message.id)?.(message);
};
async function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  const message: any = await new Promise((ok) => pending.set(id, ok));
  if (message.error) throw new Error(`${method}: ${message.error.message}`);
  return message.result;
}

// The frame may run in its own process (an out-of-process iframe), so evaluate in whichever
// target owns it: a child target when there is one, or an isolated world in the page.
async function frameEvaluator(): Promise<(expression: string) => Promise<any>> {
  const { targetInfos } = await send("Target.getTargets");
  const child = (targetInfos as any[]).find((t) => t.type === "iframe" && t.url.includes("/apps/"));
  if (child) {
    const { sessionId } = await send("Target.attachToTarget", { targetId: child.targetId, flatten: true });
    return async (expression) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluation failed");
      return r.result.value;
    };
  }
  const { frameTree } = await send("Page.getFrameTree");
  const frame = (frameTree.childFrames ?? []).map((f: any) => f.frame).find((f: any) => f.url.includes("/apps/"));
  if (!frame) throw new Error("no app frame");
  const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: frame.id });
  return async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, contextId: executionContextId });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluation failed");
    return r.result.value;
  };
}

async function pageEval(expression: string): Promise<any> {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  return r.result.value;
}

const inFrame = await frameEvaluator();

/** The middle of an element inside the frame, in the page's coordinates. */
async function point(selector: string): Promise<{ x: number; y: number }> {
  const inner = await inFrame(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({block: "center"}); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!inner) throw new Error(`no element ${selector} in the frame`);
  const outer = await pageEval(`(() => { const r = document.querySelector("iframe.app-frame").getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  return { x: outer.x + inner.x, y: outer.y + inner.y };
}

async function click(selector: string) {
  const { x, y } = await point(selector);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case "text":
    console.log(await inFrame("document.body.innerText"));
    break;
  case "eval":
    console.log(JSON.stringify(await inFrame(args[0]!)));
    break;
  case "click":
    await click(args[0]!);
    console.log(`clicked ${args[0]}`);
    break;
  case "type":
    await click(args[0]!);
    await send("Input.insertText", { text: args[1]! });
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    console.log(`typed ${JSON.stringify(args[1])} and Enter`);
    break;
  case "phone": {
    // The override lasts only as long as this session, so measure and capture within it.
    await send("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await Bun.sleep(1500);
    const sizes = await pageEval("({ innerWidth, scrollWidth: document.documentElement.scrollWidth })");
    const frameSizes = await inFrame("({ innerWidth, scrollWidth: document.documentElement.scrollWidth })");
    console.log(JSON.stringify({ page: sizes, frame: frameSizes }));
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await Bun.write(args[0]!, Buffer.from(data, "base64"));
    await send("Emulation.clearDeviceMetricsOverride");
    console.log(`wrote ${args[0]}`);
    break;
  }
  case "drag": {
    // A real mouse drag. Chrome hands HTML drag and drop to the page when drags are not intercepted.
    const from = await point(args[0]!);
    const to = await point(args[1]!);
    await send("Input.setInterceptDrags", { enabled: true });
    let drag: any = null;
    const original = ws.onmessage!;
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Input.dragIntercepted") drag = message.params.data;
      original.call(ws, event);
    };
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10, button: "left", buttons: 1 });
    }
    await Bun.sleep(100);
    if (!drag) throw new Error("the drag did not start");
    await send("Input.dispatchDragEvent", { type: "dragEnter", x: to.x, y: to.y, data: drag });
    await send("Input.dispatchDragEvent", { type: "dragOver", x: to.x, y: to.y, data: drag });
    await send("Input.dispatchDragEvent", { type: "drop", x: to.x, y: to.y, data: drag });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
    await send("Input.setInterceptDrags", { enabled: false });
    console.log(`dragged ${args[0]} to ${args[1]}`);
    break;
  }
}
ws.close();
process.exit(0);
