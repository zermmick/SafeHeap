import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import CustomerSetupPage from "./components/CustomerSetupPage";
import "./styles.css";
import "./sample-ingest.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CustomerSetupPage />
  </StrictMode>,
);
