import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { renderClientScript } from "./client";
import { MAX_INPUT, type RunResult, type Tool } from "./tools";

// palette from shippit.live's landing page (geometric type, jade jewel)
const FONTS_HREF = "https://fonts.googleapis.com/css2?family=Josefin+Sans:wght@300;400;600&family=Jost:wght@300;400;500&display=swap";

const CSS = `
:root{--canvas:#070b14;--gold:#d4af37;--dim:color-mix(in srgb,var(--gold) 30%,var(--canvas));--jewel:#2fb38a;--ink:#e9e4d4;
--font-display:'Josefin Sans',system-ui,sans-serif;--font-text:'Jost',system-ui,sans-serif;--font-mono:ui-monospace,'SF Mono',Menlo,monospace;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--canvas);color:var(--ink);font:15px/1.5 var(--font-text)}
a{color:var(--gold)}a:hover{color:var(--jewel)}
main{max-width:84rem;margin:0 auto;padding:2rem 1.5rem 3rem}
h1,h2{font-family:var(--font-display);font-weight:400;letter-spacing:.12em;text-transform:uppercase;color:var(--gold);margin:0}
h1{font-size:1.6rem}
.lede{margin:.5rem 0 2rem;color:var(--ink);opacity:.8;max-width:44rem}
.crumbs{font-family:var(--font-display);letter-spacing:.1em;text-transform:uppercase;font-size:.8rem;margin-bottom:1rem}
.crumbs a{text-decoration:none}
.frame{border:3px double var(--gold);padding:1.25rem;position:relative}
.menu{list-style:none;margin:0;padding:0;display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fill,minmax(18rem,1fr))}
.menu a{display:block;height:100%;text-decoration:none;color:inherit}
.menu a:hover .frame,.menu a:focus-visible .frame{border-color:var(--jewel)}
.menu h2{font-size:1.05rem;margin-bottom:.5rem}
.menu p{margin:0;opacity:.8}
.menu .more{border-style:solid;border-width:1px;border-color:var(--dim);color:var(--dim);font-family:var(--font-display);letter-spacing:.1em;text-transform:uppercase;font-size:.8rem;display:grid;place-items:center;min-height:6rem}
.workbench{display:grid;gap:1.25rem;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:stretch}
@media (max-width:52rem){.workbench{grid-template-columns:minmax(0,1fr)}}
.panel{display:flex;flex-direction:column;gap:.75rem;min-height:32rem}
.panel header{display:flex;align-items:center;justify-content:space-between;gap:1rem;border-bottom:1px solid var(--dim);padding-bottom:.6rem}
.panel h2{font-size:.9rem}
textarea,pre{flex:1;margin:0;width:100%;min-height:24rem;background:#0b111e;color:var(--ink);border:1px solid var(--dim);border-radius:0;
padding:.9rem;font:13px/1.5 var(--font-mono);tab-size:2;white-space:pre;overflow:auto}
textarea{resize:vertical}
textarea:focus-visible{outline:1px solid var(--jewel);outline-offset:-1px}
button{font:inherit;font-family:var(--font-display);letter-spacing:.12em;text-transform:uppercase;font-size:.8rem;cursor:pointer;
background:transparent;color:var(--gold);border:1px solid var(--gold);border-radius:0;padding:.45rem 1rem}
button:hover,button:focus-visible{color:var(--canvas);background:var(--gold)}
button[aria-pressed=true]{color:var(--canvas);background:var(--jewel);border-color:var(--jewel)}
button:disabled{opacity:.5;cursor:progress}
.row{display:flex;gap:.5rem;align-items:center}
.hint{font-size:.8rem;opacity:.6}
.status{font-size:.85rem;min-height:1.3em;color:var(--gold)}
.status[data-state=error]{color:#e0707f}
.diagram{flex:1;min-height:24rem;overflow:auto;border:1px solid var(--dim);background:#0b111e;padding:.9rem;display:grid;place-items:center}
.diagram svg{max-width:100%;height:auto}
[hidden]{display:none!important}
`;

function layout(origin: string, title: string, body: HtmlEscapedString | Promise<HtmlEscapedString>, script = "") {
  return html`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <link rel="icon" href="data:," />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="stylesheet" href="${FONTS_HREF}" />
    <script src="${origin}/chrome.js" defer></script>
    <style>${raw(CSS)}</style>
  </head>
  <body>
    <shippit-chrome><a href="${origin}">← shippit.live</a></shippit-chrome>
    <main>${body}</main>
    ${script ? html`<script type="module">${raw(script)}</script>` : ""}
  </body>
</html>`;
}

export function renderMenu(origin: string, tools: Tool[]) {
  const items = tools.map(
    (tool) => html`<li><a href="/${tool.name}"><div class="frame"><h2>${tool.title}</h2><p>${tool.summary}</p></div></a></li>`,
  );
  return layout(
    origin,
    "tools · shippit.live",
    html`<h1>tools</h1>
      <p class="lede">small things i wrote because i needed them, or because someone else might. pick one.</p>
      <ul class="menu">
        ${items}
        <li aria-hidden="true"><div class="frame more">more as they get written</div></li>
      </ul>`,
  );
}

export interface ToolView {
  input?: string;
  result?: RunResult;
  error?: string;
}

// what a run printed, plus why it stopped short. no-js and js paths share this wording
export function describeResult(result: RunResult): { text: string; problem?: string } {
  if (result.killed === "timeout") return { text: result.stdout, problem: "stopped: took too long" };
  if (result.killed === "output") return { text: result.stdout, problem: "stopped: too much output" };
  if (result.code !== 0) return { text: result.stdout, problem: result.stderr.trim() || `exited with code ${result.code}` };
  return { text: result.stdout };
}

export function renderTool(origin: string, tool: Tool, view: ToolView = {}) {
  const described = view.result ? describeResult(view.result) : undefined;
  const problem = view.error ?? described?.problem;
  const mermaid = tool.output === "mermaid";

  return layout(
    origin,
    `${tool.title} · tools · shippit.live`,
    html`<nav class="crumbs"><a href="/">← tools</a></nav>
      <h1>${tool.title}</h1>
      <p class="lede">${tool.summary}</p>
      <div class="workbench">
        <form class="frame panel" method="post" action="/${tool.name}" data-tool="${tool.name}" data-output="${tool.output}">
          <header>
            <h2><label for="input">${tool.input.label}</label></h2>
            <div class="row"><span class="hint">⌘/ctrl + enter</span><button type="submit">run</button></div>
          </header>
          <textarea id="input" name="input" spellcheck="false" maxlength="${MAX_INPUT}" required>${view.input ?? tool.input.example}</textarea>
        </form>
        <section class="frame panel" aria-labelledby="output-title">
          <header>
            <h2 id="output-title">output</h2>
            <div class="row">
              ${mermaid
                ? html`<button type="button" data-view="diagram" aria-pressed="false" hidden>diagram</button><button type="button" data-view="source" aria-pressed="true" hidden>mermaid</button>`
                : ""}
              <button type="button" data-copy hidden>copy</button>
            </div>
          </header>
          <p class="status" role="status" ${problem ? raw('data-state="error"') : ""}>${problem ?? (described ? "" : "run it to see output here.")}</p>
          <pre id="output">${described?.text ?? ""}</pre>
          ${mermaid ? html`<div class="diagram" id="diagram" hidden></div>` : ""}
        </section>
      </div>`,
    renderClientScript(),
  );
}

export function renderNotFound(origin: string) {
  return layout(origin, "not found · tools · shippit.live", html`<nav class="crumbs"><a href="/">← tools</a></nav><h1>no such tool</h1>`);
}
