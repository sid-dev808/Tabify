  import { createRoot } from "react-dom/client";
  import App from "./app/App.tsx";
  import "./styles/index.css";
  import { wakeBackend } from "./api";

  // start the transcription server waking up right away (see wakeBackend)
  wakeBackend();

  createRoot(document.getElementById("root")!).render(<App />);
  