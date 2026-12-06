import * as VisionView from "../views/visionView.js";
import { initNeck, destroyNeck } from "./neckPage.js";
import { loadCameras, startCameraMonitor } from "../controllers/visionController.js";
import { watchTopicNodes } from "../ros/connection.js";

const CAMERA_STORAGE_KEY = "fbot-webclient.vision.camera";
const DETECTION_CAMERA_STORAGE_KEY = "fbot-webclient.vision.detection-camera";
const RENDER_PERIOD_MS = 500;

let _cameras = [];
let _camera = null;
let _session = 0; // bumped on destroy: a config load that finishes after it is ignored
let _stats = null;
let _detectionCamera = null;
let _detectionStats = null;
let _detection = null;
let _stopMonitors = [];
let _stopDetectionMonitors = [];
let _abortController = null;
let _renderTimer = null;

function _loadCameraId(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    if (_cameras.some((c) => c.id === saved)) return saved;
  } catch (_) {}
  return fallback;
}

function _saveCameraId(key, id) {
  try {
    localStorage.setItem(key, id);
  } catch (_) {}
}

function _render() {
  if (_camera && _detectionCamera) {
    VisionView.render(_camera, _stats, _detectionCamera, _detectionStats, _detection);
  }
}

function _selectCamera(cameraId) {
  _stopMonitors.forEach((stop) => stop());
  _camera = _cameras.find((c) => c.id === cameraId) || _cameras[0];
  _stats = null;
  _saveCameraId(CAMERA_STORAGE_KEY, _camera.id);
  VisionView.showCamera(_camera);
  _stopMonitors = [
    startCameraMonitor(_camera, (stats) => {
      _stats = stats;
      _render();
    }),
  ];
  _render();
}

function _selectDetectionCamera(cameraId) {
  _stopDetectionMonitors.forEach((stop) => stop());
  _detectionCamera = _cameras.find((c) => c.id === cameraId) || _cameras[0];
  _detectionStats = null;
  _detection = null;
  _saveCameraId(DETECTION_CAMERA_STORAGE_KEY, _detectionCamera.id);
  VisionView.showDetection(_detectionCamera);
  _stopDetectionMonitors = [
    startCameraMonitor(_detectionCamera, (stats) => {
      _detectionStats = stats;
      _render();
    }),
    watchTopicNodes(_detectionCamera.detectionTopic, "publishers", (detection) => {
      _detection = detection;
      _render();
    }),
  ];
  _render();
}

export async function initVision() {
  const session = ++_session;
  initNeck();
  _abortController = new AbortController();
  const cameras = await loadCameras();
  if (session !== _session) return; // the page was left while loading
  _cameras = cameras;
  const cameraId = _loadCameraId(CAMERA_STORAGE_KEY, _cameras[0].id);
  const detectionCameraId = _loadCameraId(DETECTION_CAMERA_STORAGE_KEY, cameraId);
  VisionView.initView(_cameras, { rgb: cameraId, detection: detectionCameraId },
    { rgb: _selectCamera, detection: _selectDetectionCamera }, _abortController.signal);
  _selectDetectionCamera(detectionCameraId);
  _selectCamera(cameraId);
  // Also on a timer: a stream error (<img> onerror) doesn't trigger a render.
  _renderTimer = setInterval(_render, RENDER_PERIOD_MS);
  console.log("[vision] Page initialized.");
}

export function destroyVision() {
  _session++;
  destroyNeck();
  clearInterval(_renderTimer);
  _renderTimer = null;
  _stopMonitors.forEach((stop) => stop());
  _stopMonitors = [];
  _stopDetectionMonitors.forEach((stop) => stop());
  _stopDetectionMonitors = [];
  if (_abortController) {
    _abortController.abort();
    _abortController = null;
  }
  _cameras = [];
  _camera = null;
  _stats = null;
  _detectionCamera = null;
  _detectionStats = null;
  _detection = null;
  VisionView.destroyView();
  console.log("[vision] Page destroyed.");
}
