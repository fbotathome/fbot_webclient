import CONFIG from "./config.js";

export function streamUrl(topic) {
  return `${CONFIG.videoServerUrl}/stream?topic=${topic}&type=mjpeg`;
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function createTimers() {
  const active = new Map();
  return {
    schedule(fn, ms) {
      const id = setTimeout(() => {
        active.delete(id);
        fn();
      }, ms);
      active.set(id, fn);
    },
    flush() {
      active.forEach((fn, id) => {
        clearTimeout(id);
        try {
          fn();
        } catch (_) {}
      });
      active.clear();
    },
  };
}
