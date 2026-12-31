/**
 * The controls the app answers to today, for the lists in Settings → Input.
 * Display only: nothing reads its keys from here. Change a binding in its
 * handler, then change its row.
 */

import type { VirtualButton } from "./controllerInput";

export interface ControlRow {
  /** Keys or buttons, any of which does it. */
  keys: string[];
  does: string;
  /** Only where on-device dictation is available. */
  needsSpeech?: boolean;
}

export interface ControllerRow extends ControlRow {
  /** The virtual buttons behind the row; empty for a stick. */
  buttons: VirtualButton[];
}

/** Keyboard controls. `mac` picks the names printed on that keyboard. */
export function keyboardControls(mac: boolean): ControlRow[] {
  const mod = mac ? "⌘" : "Ctrl+";
  const shiftMod = mac ? "⇧⌘" : "Ctrl+Shift+";
  return [
    { keys: ["Enter"], does: "Continue the story, or send what you typed" },
    { keys: ["Esc"], does: "Show the rest of the text at once" },
    { keys: ["Space"], does: "Hide or show the interface" },
    { keys: ["1–8"], does: "Pick a reply on the word wheel" },
    { keys: ["1–9"], does: "Press an action button in stories that have them" },
    { keys: [mac ? "⌥1–9" : "Alt+1–9"], does: "The same, while you're typing" },
    { keys: ["Arrow keys", "W A S D"], does: "Directions in quick-time events" },
    { keys: ["Space", "Enter"], does: "Confirm in quick-time events" },
    { keys: ["Right Option"], does: "Hold to talk", needsSpeech: true },
    { keys: [`${mod},`], does: "Settings" },
    { keys: [`${mod}D`], does: "Transparency Pane" },
    { keys: [`${shiftMod}M`], does: "Model Manager" },
    { keys: [`${shiftMod}D`], does: "Download All Models" },
  ];
}

export const CONTROLLER_CONTROLS: ControllerRow[] = [
  { keys: ["A", "Cross"], buttons: ["ACTION"], does: "Continue the story, or press the highlighted button" },
  { keys: ["B", "Circle"], buttons: ["CANCEL"], does: "Go back, or clear the highlight" },
  { keys: ["D-pad"], buttons: ["UP", "DOWN", "LEFT", "RIGHT"], does: "Move the highlight; directions in quick-time events" },
  { keys: ["Left stick"], buttons: [], does: "Aim the word wheel; otherwise the same as the D-pad" },
  { keys: ["LB / RB", "L1 / R1"], buttons: ["L", "R"], does: "Jump up or down a page" },
  { keys: ["LT", "L2"], buttons: ["PTT"], does: "Hold to talk", needsSpeech: true },
  { keys: ["View", "Share"], buttons: ["VIEW"], does: "Hide or show the interface" },
  { keys: ["Menu", "Options"], buttons: ["MENU"], does: "Open or close the story menu" },
];
