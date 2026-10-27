import { render } from "preact";
import { Compare } from "./Compare";
import "../sidepanel/style.css";
import "./style.css";

const root = document.getElementById("app");
if (root) render(<Compare />, root);
