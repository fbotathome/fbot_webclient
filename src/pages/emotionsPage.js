import { createTimers } from "../util.js";
import {
  setEmotion,
  getCurrentEmotion,
  onEmotionChange,
  initEmotionSubscriber,
} from "../controllers/emotionController.js";
import { initSpeech, destroySpeech } from "./speechPage.js";
import { watchEmotionListeners } from "../ros/connection.js";

let _cards = null;
let _applyBtn = null;
let _statusEl = null;
let _selectedEmotion = null;
let _unsubscribe = null;
let _unsubscribeRos = null;
let _abortController = null;
let _stopListenerWatch = null;
let _listenerStatus = null;
let _lastSent = "";
const _timers = createTimers();


function _highlightSelected(emotion) {
  _cards.forEach((card) => {
    card.classList.toggle("active", card.dataset.emotion === emotion);
  });
}

function _flashApplySuccess(emotion) {
  if (!_applyBtn) return;
  const labelEl = _applyBtn.querySelector(".emotions-btn-label");
  const original = labelEl ? labelEl.textContent : "";
  _applyBtn.classList.add("emotions-btn-success");
  if (labelEl) {
    labelEl.textContent = `Sent ${emotion}`;
  }
  _timers.schedule(() => {
    _applyBtn && _applyBtn.classList.remove("emotions-btn-success");
    if (labelEl) labelEl.textContent = original;
  }, 1200);
}

function _pulseSelectedCard(emotion) {
  if (!_cards) return;
  _cards.forEach((card) => {
    if (card.dataset.emotion !== emotion) return;
    card.classList.remove("emotion-card-pulse");
    void card.offsetWidth;
    card.classList.add("emotion-card-pulse");
  });
}

function _renderStatus() {
  if (!_statusEl) return;
  const unheard = _listenerStatus?.state === "inactive";
  const warning = unheard ? `No node listens on ${_listenerStatus.topic} — is the face running?` : "";
  _statusEl.textContent = [_lastSent, warning].filter(Boolean).join(" · ");
  _statusEl.classList.toggle("emotions-status--warn", unheard);
}

function _setStatus(emotion) {
  if (!_statusEl) return;
  _lastSent = `Last sent: ${emotion} at ${new Date().toLocaleTimeString()}`;
  _renderStatus();
  _statusEl.classList.add("emotions-status-flash");
  _timers.schedule(
    () => _statusEl && _statusEl.classList.remove("emotions-status-flash"),
    600,
  );
}

export function initEmotions() {
  _cards = document.querySelectorAll(".emotion-card");
  _applyBtn = document.querySelector(".emotions-apply-btn");
  _statusEl = document.getElementById("emotions-status");
  if (_statusEl && !_lastSent) _lastSent = _statusEl.textContent.trim();
  _abortController = new AbortController();

  _selectedEmotion = getCurrentEmotion();
  _highlightSelected(_selectedEmotion);

  _cards.forEach((card) => {
    card.addEventListener(
      "click",
      () => {
        _selectedEmotion = card.dataset.emotion;
        _highlightSelected(_selectedEmotion);
      },
      { signal: _abortController.signal },
    );
  });

  _applyBtn.addEventListener(
    "click",
    () => {
      if (!_selectedEmotion) return;
      setEmotion(_selectedEmotion);
      _flashApplySuccess(_selectedEmotion);
      _pulseSelectedCard(_selectedEmotion);
      _setStatus(_selectedEmotion);
    },
    { signal: _abortController.signal },
  );

  _unsubscribeRos = initEmotionSubscriber();
  _stopListenerWatch = watchEmotionListeners((status) => {
    if (status.state === _listenerStatus?.state) return;
    _listenerStatus = status;
    _renderStatus();
  });

  _unsubscribe = onEmotionChange((emotion) => {
    _selectedEmotion = emotion;
    _highlightSelected(emotion);
  });

  initSpeech();

  console.log("[Emotions] Page initialized");
}

export function destroyEmotions() {
  if (_abortController) {
    _abortController.abort();
    _abortController = null;
  }
  if (_unsubscribeRos) {
    _unsubscribeRos();
    _unsubscribeRos = null;
  }
  if (_unsubscribe) {
    _unsubscribe();
    _unsubscribe = null;
  }
  if (_stopListenerWatch) {
    _stopListenerWatch();
    _stopListenerWatch = null;
  }
  _listenerStatus = null;
  _timers.flush();
  destroySpeech();
  _cards = null;
  _applyBtn = null;
  _statusEl = null;
  _selectedEmotion = null;
  console.log("[Emotions] Page destroyed");
}
