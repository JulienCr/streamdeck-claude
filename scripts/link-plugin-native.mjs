// Native-Windows counterpart of link-plugin.sh: links this repo's .sdPlugin folder
// into %APPDATA%\Elgato\StreamDeck\Plugins as a directory junction. A junction
// needs neither Developer Mode nor admin rights, unlike `mklink /D`.
//
// Usage: pnpm sd:link:native             (create / recreate)
//        pnpm sd:link:native --unlink    (remove the link only, never its target)
import { existsSync, lstatSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_NAME = "com.julien.claudesessions.sdPlugin";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, PLUGIN_NAME);

if (process.platform !== "win32") {
  console.error("error: sd:link:native is for Windows; use pnpm sd:link on macOS / WSL.");
  process.exit(2);
}
if (!process.env.APPDATA) {
  console.error("error: APPDATA is not set");
  process.exit(1);
}

const pluginsDir = join(process.env.APPDATA, "Elgato", "StreamDeck", "Plugins");
const link = join(pluginsDir, PLUGIN_NAME);

function removeLink() {
  let st;
  try { st = lstatSync(link); } catch { return false; }
  if (!st.isSymbolicLink()) {
    console.error(`error: ${link} is a real folder, not a link; leaving it alone.`);
    process.exit(1);
  }
  rmSync(link); // removes the junction itself, not what it points to
  return true;
}

if (process.argv.includes("--unlink")) {
  console.log(removeLink() ? `✓ removed ${link}` : `nothing to remove at ${link}`);
  process.exit(0);
}

if (!existsSync(join(target, "manifest.json"))) {
  console.error(`error: ${target}\\manifest.json missing; run from a checked-out repo`);
  process.exit(1);
}
if (!existsSync(pluginsDir)) {
  console.error(`error: ${pluginsDir} not found; is the Stream Deck app installed?`);
  process.exit(1);
}

removeLink();
symlinkSync(target, link, "junction");
readFileSync(join(link, "manifest.json")); // throws if the link doesn't resolve
console.log(`✓ junction: ${link} → ${target}`);
console.log("Quit + relaunch the Stream Deck app (tray icon → Quit) to load the plugin.");
