import { callSaySomething } from "../ros/connection.js";

const SUPPORTED_LANGS = Object.freeze(["en", "pt"]);
const TIMEOUT_BASE_MS = 30000;
const TIMEOUT_PER_CHAR_MS = 150;

let _isSpeaking = false;
const _listeners = new Set();

export function isSpeaking() {
  return _isSpeaking;
}

function _setIsSpeaking(value) {
  if (_isSpeaking === value) return;
  _isSpeaking = value;
  _listeners.forEach((fn) => fn(value));
}

export function onSpeakingChange(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

export async function speak(text, lang = "en") {
  if (!text || !text.trim()) {
    throw new Error("Text cannot be empty");
  }

  if (!SUPPORTED_LANGS.includes(lang)) {
    throw new Error(
      `Unsupported language: ${lang}. Supported: ${SUPPORTED_LANGS.join(", ")}`,
    );
  }

  if (_isSpeaking) {
    throw new Error("Speech already in progress; please wait for it to finish");
  }

  _setIsSpeaking(true);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("No answer from the speech synthesizer")),
      TIMEOUT_BASE_MS + TIMEOUT_PER_CHAR_MS * text.length,
    );
  });
  try {
    return await Promise.race([callSaySomething(text.trim(), lang), timeout]);
  } finally {
    clearTimeout(timer);
    _setIsSpeaking(false);
  }
}
