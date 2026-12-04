import streamDeck, { action, type KeyDownEvent, SingletonAction } from "@elgato/streamdeck";
import { launchOrRaiseOverview } from "./overview-launcher.js";

/** Overview key: opens the overview window, or raises it when already running. */
@action({ UUID: "com.julien.claudesessions.overview" })
export class OverviewAction extends SingletonAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      const result = await launchOrRaiseOverview();
      if (!result.ok) {
        streamDeck.logger.error(`overview: ${result.error}`);
        await ev.action.showAlert();
      }
    } catch (err) {
      streamDeck.logger.error("overview key failed", err);
      await ev.action.showAlert();
    }
  }
}
