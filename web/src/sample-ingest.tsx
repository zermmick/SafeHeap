import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import SampleIngestPage from "./components/SampleIngestPage";
import "./styles.css";
import "./sample-ingest.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SampleIngestPage />
  </StrictMode>,
);
