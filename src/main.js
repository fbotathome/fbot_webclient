import { initRouter } from "./router.js";
import {
  onConnectionChange,
  publishSimEstop,
  subscribeEmergencyButton,
  watchSimEstop,
  callCancelNavigation,
} from "./ros/connection.js";

onConnectionChange((up) => {
  document.body.classList.toggle("ros-offline", !up);
  document.getElementById("ros-offline-banner").hidden = up;
  for (const page of document.querySelectorAll(".page")) page.inert = !up;
});
initRouter();

const simStop = document.getElementById("sim-stop");
let released = true;
const renderSimStop = () => {
  simStop.textContent = released ? "Stop robot" : "Release stop";
  simStop.classList.toggle("sim-stop--pressed", !released);
  simStop.setAttribute("aria-pressed", String(!released));
};
watchSimEstop(({ state }) => (simStop.hidden = state !== "active"));
subscribeEmergencyButton((value) => {
  released = value;
  renderSimStop();
});
simStop.addEventListener("click", () => {
  publishSimEstop(!released);
  if (released) callCancelNavigation().catch(() => {});
});
renderSimStop();
