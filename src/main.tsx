import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { registerServiceWorker } from "./sw-register";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Root element #root not found");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// F-034: the offline app shell registers only in production builds
// (import.meta.env.PROD gates this; vitest and dev stay inert).
registerServiceWorker();
