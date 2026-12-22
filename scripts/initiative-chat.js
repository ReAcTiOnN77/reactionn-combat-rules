import { getSetting } from "./config.js";

/* -------------------------------------------------- */
/*  Initiative rolls in chat                           */
/* -------------------------------------------------- */

// Runs only for the user creating the message. Returning false stops it being created.
export function onPreCreateChatMessage(message) {
  if (!message.getFlag("core", "initiativeRoll")) return;

  const mode = getSetting("initiativeChat");
  if (mode === "show") return;
  if (mode === "hideAll") return false;

  if (mode === "hideNpc" || mode === "whisperNpc") {
    const actor = ChatMessage.implementation.getSpeakerActor(message.speaker);
    if (actor?.hasPlayerOwner) return;
    if (mode === "hideNpc") return false;
  }

  // Leave rolls that are already private as they are
  if (message.whisper.length) return;
  message.updateSource({ whisper: game.users.filter((u) => u.isGM).map((u) => u.id) });
}
