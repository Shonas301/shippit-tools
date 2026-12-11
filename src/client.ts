// browser code is a string, not a .toString()'d function: wrangler's keep_names
// injects __name() calls into Function.toString() output. no backticks inside
export const MERMAID_SRC = "https://cdn.jsdelivr.net/npm/mermaid@12.4.1/dist/mermaid.esm.min.mjs";

const SCRIPT = String.raw`
const form = document.querySelector("form[data-tool]");
const input = document.getElementById("input");
const output = document.getElementById("output");
const diagram = document.getElementById("diagram");
const status = document.querySelector(".status");
const run = form.querySelector("button[type=submit]");
const copy = document.querySelector("[data-copy]");
const views = [...document.querySelectorAll("[data-view]")];
const tool = form.dataset.tool;
let mermaid;
let renders = 0;

function say(text, error) {
  status.textContent = text;
  if (error) status.dataset.state = "error";
  else delete status.dataset.state;
}

function show(view) {
  for (const b of views) b.setAttribute("aria-pressed", String(b.dataset.view === view));
  output.hidden = view === "diagram";
  if (diagram) diagram.hidden = view !== "diagram";
}

async function loadMermaid() {
  if (mermaid) return mermaid;
  mermaid = (await import("__MERMAID_SRC__")).default;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: {
      darkMode: true,
      background: "#0b111e",
      primaryColor: "#0b111e",
      primaryBorderColor: "#d4af37",
      primaryTextColor: "#e9e4d4",
      lineColor: "#d4af37",
      tertiaryColor: "#101828",
      rowOdd: "#0b111e",
      rowEven: "#101828",
      fontFamily: "Jost, system-ui, sans-serif",
    },
  });
  return mermaid;
}

async function draw(text) {
  if (!diagram) return;
  if (!text.trim()) {
    diagram.replaceChildren();
    return;
  }
  try {
    const m = await loadMermaid();
    const { svg } = await m.render("erd-" + ++renders, text);
    // securityLevel strict: mermaid runs its svg through dompurify and drops click handlers
    diagram.innerHTML = svg;
    for (const b of views) b.hidden = false;
    show("diagram");
  } catch (err) {
    console.error("diagram render failed:", err);
    diagram.replaceChildren();
    for (const b of views) b.hidden = true;
    show("source");
    say("got output, but the diagram would not render. the source is below.", true);
  }
}

async function submit() {
  run.disabled = true;
  const slow = setTimeout(() => say("waking the runner up, a few seconds on the first run..."), 1200);
  say("running...");
  try {
    const res = await fetch("/api/run/" + tool, { method: "POST", body: input.value });
    const body = await res.json().catch(() => ({ error: "bad response (" + res.status + ")" }));
    if (!res.ok) throw new Error(body.error || "failed (" + res.status + ")");
    output.textContent = body.text;
    copy.hidden = !body.text;
    if (body.problem) say(body.problem, true);
    else say("");
    if (form.dataset.output === "mermaid" && !body.problem) await draw(body.text);
    else show("source");
  } catch (err) {
    console.error("run failed:", err);
    say(err.message || "run failed", true);
  } finally {
    clearTimeout(slow);
    run.disabled = false;
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  submit();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    submit();
  }
});
for (const b of views) b.addEventListener("click", () => show(b.dataset.view));
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(output.textContent);
    copy.textContent = "copied";
    setTimeout(() => (copy.textContent = "copy"), 1200);
  } catch (err) {
    console.error("copy failed:", err);
    say("copy failed, select the text instead", true);
  }
});

// a no-js post rendered output server side; draw it now that js is here
if (output.textContent) {
  copy.hidden = false;
  if (form.dataset.output === "mermaid" && !status.dataset.state) draw(output.textContent);
}
`;

export function renderClientScript(): string {
  return SCRIPT.replace("__MERMAID_SRC__", () => MERMAID_SRC);
}
