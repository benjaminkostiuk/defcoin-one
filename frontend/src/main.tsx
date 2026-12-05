import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApp } from "@/createApp";
import "@/index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(<StrictMode>{createApp().element}</StrictMode>);
