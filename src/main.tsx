import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { captureSetupLink } from "./setup";
import { applyColors, getColors } from "./colors";
import { applyTheme, getTheme } from "./theme";

// Before anything reads the address, and before the app's own hashchange listeners (#150).
captureSetupLink();
window.addEventListener("hashchange", () => captureSetupLink());

applyTheme(getTheme());
applyColors(getColors());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
