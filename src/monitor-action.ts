import streamDeck, {
  action,
  DialDownEvent,
  DialRotateEvent,
  SingletonAction,
  TouchTapEvent,
  WillAppearEvent,
  WillDisappearEvent,
  type DialAction,
} from "@elgato/streamdeck";
import { moveSelection, selectedIndex } from "./monitor-model.js";
import { renderMonitorSvg } from "./monitor-render.js";
import { focusTerminalForSession } from "./terminal-focus.js";
import type { DisplayEntry } from "./state-tracker.js";

interface MonitorInstance {
  action: DialAction;
  /** Session the dial is pointing at. Kept by sessionId so it follows the session. */
  selectedId?: string;
  lastSvg?: string;
}

/**
 * Touch-strip session monitor (Stream Deck+). Each dial shows a 200x100 window
 * listing live sessions with their status. Turning the dial moves the selection;
 * pressing the dial or tapping the strip brings that session's terminal forward.
 */
@action({ UUID: "com.julien.claudesessions.monitor" })
export class MonitorAction extends SingletonAction {
  private readonly instances = new Map<string, MonitorInstance>();

  constructor(private readonly getEntries: () => DisplayEntry[]) {
    super();
  }

  override onWillAppear(ev: WillAppearEvent): void | Promise<void> {
    if (!ev.action.isDial()) {
      streamDeck.logger.warn(`monitor willAppear: not a dial, id=${ev.action.id}`);
      return;
    }
    const inst: MonitorInstance = { action: ev.action };
    this.instances.set(ev.action.id, inst);
    return this.paint(inst);
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    this.instances.delete(ev.action.id);
  }

  override onDialRotate(ev: DialRotateEvent): void | Promise<void> {
    const inst = this.instances.get(ev.action.id);
    if (!inst) return;
    inst.selectedId = moveSelection(this.getEntries(), inst.selectedId, ev.payload.ticks);
    return this.paint(inst);
  }

  override onDialDown(ev: DialDownEvent): void | Promise<void> {
    return this.focusSelected(ev.action.id);
  }

  override onTouchTap(ev: TouchTapEvent): void | Promise<void> {
    return this.focusSelected(ev.action.id);
  }

  /** Re-draw every monitor; called from the slow tick so statuses stay live. */
  renderAll(): Promise<void> {
    return Promise.all([...this.instances.values()].map((inst) => this.paint(inst))).then(() => undefined);
  }

  private async focusSelected(id: string): Promise<void> {
    const inst = this.instances.get(id);
    if (!inst) return;
    const entries = this.getEntries();
    const entry = entries[selectedIndex(entries, inst.selectedId)];
    if (!entry) {
      streamDeck.logger.info("monitor press: no sessions to focus");
      return;
    }
    const s = entry.session;
    const res = await focusTerminalForSession({
      cwd: s.cwd,
      label: s.label,
      pid: s.pid,
      terminal: s.terminal,
      origin: s.origin,
    });
    streamDeck.logger.info(`monitor focus(${s.terminal}): ${res.reason} for session=${s.label}`);
  }

  private async paint(inst: MonitorInstance): Promise<void> {
    const svg = renderMonitorSvg({ entries: this.getEntries(), selectedId: inst.selectedId });
    const dataUrl = "data:image/svg+xml;base64," + Buffer.from(svg, "utf8").toString("base64");
    if (inst.lastSvg === dataUrl) return;
    inst.lastSvg = dataUrl;
    try {
      // "canvas" is the key of the pixmap item in layouts/sessions-strip.json.
      await inst.action.setFeedback({ canvas: dataUrl });
    } catch (err) {
      streamDeck.logger.error("monitor setFeedback failed", err);
    }
  }
}
