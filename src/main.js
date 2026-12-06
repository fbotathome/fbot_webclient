import { initRouter } from "./router.js";
import { onConnectionChange } from "./ros/connection.js";

onConnectionChange((up) => {
  document.body.classList.toggle("ros-offline", !up);
  document.getElementById("ros-offline-banner").hidden = up;
  for (const page of document.querySelectorAll(".page")) page.inert = !up;
});
initRouter();
