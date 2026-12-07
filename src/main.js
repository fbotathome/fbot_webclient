import { initRouter } from "./router.js";
import {
  onConnectionChange,
  publishSimEstop,
  subscribeEmergencyButton,
  watchSimEstop,
  cancelAllMotion,
} from "./ros/connection.js";

onConnectionChange((up) => {
  document.body.classList.toggle("ros-offline", !up);
  document.getElementById("ros-offline-banner").hidden = up;
  for (const page of document.querySelectorAll(".page")) page.inert = !up;
});
initRouter();

const STOP_REPEAT_MS = 500;
const simStop = document.getElementById("sim-stop");
let released = true;
let holdTimer = null;
const renderSimStop = () => {
  simStop.textContent = released ? "Stop robot" : "Release stop";
  simStop.classList.toggle("sim-stop--pressed", !released);
  simStop.setAttribute("aria-pressed", String(!released));
  simStop.title = released ? "Simulation e-stop: stops the wheels, the arm and the gripper" : "Release the simulation e-stop";
};
watchSimEstop(({ state }) => (simStop.hidden = state !== "active"));
subscribeEmergencyButton((value) => {
  released = value;
  clearInterval(holdTimer);
  holdTimer = released || simStop.hidden ? null : setInterval(cancelAllMotion, STOP_REPEAT_MS);
  renderSimStop();
});
simStop.addEventListener("click", () => {
  publishSimEstop(!released);
  if (released) cancelAllMotion();
});
renderSimStop();
