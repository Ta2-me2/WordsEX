import { render } from "preact";
import { CoveragePage } from "./CoveragePage";
import "../sidepanel/style.css";
import "../compare/style.css";

const root = document.getElementById("app");
if (root) render(<CoveragePage />, root);
