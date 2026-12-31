// The Settings → Input lists name real controls.

import { describe, expect, it } from "vitest";
import { STANDARD_MAPPING, type VirtualButton } from "./controllerInput";
import { CONTROLLER_CONTROLS, keyboardControls } from "./controlsReference";

/** Mapped buttons that do nothing outside a story's own use of them. */
const UNLISTED: VirtualButton[] = ["BTN1", "BTN2", "RT"];

describe("controls reference", () => {
  it("lists every controller button the app uses, once", () => {
    const listed = CONTROLLER_CONTROLS.flatMap((row) => row.buttons);
    expect([...listed, ...UNLISTED].sort()).toEqual(Object.keys(STANDARD_MAPPING).sort());
  });

  it("names the shortcut keys as the keyboard prints them", () => {
    const keys = (mac: boolean) => keyboardControls(mac).flatMap((row) => row.keys);
    expect(keys(false)).toContain("Ctrl+Shift+M");
    expect(keys(true)).toContain("⇧⌘M");
    expect(keys(true).join()).not.toContain("Ctrl");
  });
});
