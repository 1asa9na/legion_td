import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("root element is missing");
}

// Pixi owns the canvas and its own loop, so the app is mounted once without
// StrictMode: its double effect would dispose the canvas the game is drawing to.
createRoot(root).render(<App />);
