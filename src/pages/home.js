import { enablePageGestureControl } from "./pageGesture.js";

enablePageGestureControl();

document.getElementById("startBtn")?.addEventListener("click", () => {
  location.href = "../control/control.html";
});

document.getElementById("settingsBtn")?.addEventListener("click", () => {
  location.href = "./settings.html";
});
