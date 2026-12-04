import { createRoot } from "react-dom/client"

import "./index.css"
import { bootstrap } from "@/app/bootstrap"

void bootstrap(
  createRoot(document.getElementById("root")!),
  import.meta.env.VITE_API_URL
)
