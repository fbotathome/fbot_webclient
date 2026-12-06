import { initDashboard, destroyDashboard } from "./pages/dashboardPage.js";
import {
  initManipulator,
  destroyManipulator,
} from "./pages/manipulatorPage.js";
import { initVision, destroyVision } from "./pages/visionPage.js";
import { initEmotions, destroyEmotions } from "./pages/emotionsPage.js";
import {
  initNavigation,
  destroyNavigation,
} from "./pages/navigationPage.js";
import { initRosbag, destroyRosbag } from "./pages/rosbagPage.js";
import { initTasks, destroyTasks } from "./pages/tasksPage.js";
import { initLabeler, destroyLabeler } from "./pages/labelerPage.js";

const pageHandlers = {
  dashboard: { init: initDashboard, destroy: destroyDashboard },
  navigation: { init: initNavigation, destroy: destroyNavigation },
  manipulator: { init: initManipulator, destroy: destroyManipulator },
  vision: { init: initVision, destroy: destroyVision },
  emotions: { init: initEmotions, destroy: destroyEmotions },
  rosbag: { init: initRosbag, destroy: destroyRosbag },
  tasks: { init: initTasks, destroy: destroyTasks },
  labeler: { init: initLabeler, destroy: destroyLabeler },
};

const PAGE_ALIASES = { speech: "emotions" };

let currentPage = null;

function navigate(pageId) {
  if (currentPage === pageId) return;

  if (currentPage && pageHandlers[currentPage]?.destroy) {
    pageHandlers[currentPage].destroy();
  }

  const pages = document.querySelectorAll(".page");
  pages.forEach((p) => p.classList.remove("active"));

  const target = document.getElementById("page-" + pageId);
  if (target) {
    target.classList.add("active");
  }

  const links = document.querySelectorAll(".menu a");
  links.forEach((link) => {
    link.classList.toggle("active", link.dataset.page === pageId);
  });

  const title = document.getElementById("page-title");
  const label = document.querySelector(`.menu a[data-page="${pageId}"] span`);
  if (title && label) {
    title.textContent = label.textContent;
    document.title = `${label.textContent} · FBOT`;
  }

  if (pageHandlers[pageId]?.init) {
    pageHandlers[pageId].init();
  }

  currentPage = pageId;
}

export function initRouter() {
  const menu = document.querySelector(".menu");
  if (!menu) return;

  menu.addEventListener("click", (e) => {
    const link = e.target.closest("a[data-page]");
    if (!link) return;

    e.preventDefault();
    location.hash = link.dataset.page;
  });

  const fromHash = () => {
    const page = PAGE_ALIASES[location.hash.slice(1)] ?? location.hash.slice(1);
    return Object.hasOwn(pageHandlers, page) ? page : null;
  };
  window.addEventListener("hashchange", () => navigate(fromHash() || "dashboard"));

  const firstActiveLink = document.querySelector(".menu a.active");
  navigate(fromHash() || firstActiveLink?.dataset.page || "dashboard");
}
