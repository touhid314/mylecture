// Video themes: a sample-slide preview of a theme's look, and the theme
// manager where users edit any theme (built-in ones can be reset) or add their own.
import { h, icon, toast, modal, confirmBox } from "./ui.js";
import { FEATURES } from "./features.js";

const FONTS = ["Lato", "Roboto", "Inter", "Helvetica Neue", "Arial", "Open Sans", "Montserrat", "Poppins", "Georgia",
  "Playfair Display", "Merriweather", "Times New Roman", "JetBrains Mono", "Fira Code", "Consolas", "Architects Daughter", "Caveat", "Comic Neue"];
const BLANK_LOOK = { background: "#121212", text: "#f4f4f5", muted: "#a1a1aa", accents: ["#38bdf8", "#facc15", "#f472b6"], font: "Lato" };
const NEW_INSTRUCTIONS = `# Theme

# Background
Solid background, no grid.

# Font
Use the theme font for all text. Titles bold.

# Colors
Use the accent colors for highlights, one color per concept, kept consistent across the video.

# Style
Clean and uncluttered. Describe the mood, layout and animation style you want here.`;

// A generic family close to the font, for when it is not installed here.
function fontStack(font) {
  const f = String(font || "");
  const generic = /mono|code|consolas|courier/i.test(f) ? "monospace"
    : /hand|daughter|marker|caveat|script|comic|indie/i.test(f) ? "cursive"
    : /serif|times|georgia|playfair|merriweather|garamond|cmu|computer modern/i.test(f) && !/sans/i.test(f) ? "serif" : "sans-serif";
  return `'${f.replace(/'/g, "")}', ${generic}`;
}

// A sample slide in the theme's colors and font: title, text, a highlighted
// equation, and a small chart in the accent colors. Scales with its width.
export function themePreview(look = BLANK_LOOK, { compact = false } = {}) {
  const l = { ...BLANK_LOOK, ...look, accents: [...(look.accents || BLANK_LOOK.accents)] };
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 200 120");
  svg.setAttribute("class", "tp-chart");
  svg.setAttribute("aria-hidden", "true");
  const add = (tag, attrs) => { const n = document.createElementNS(ns, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.append(n); return n; };
  add("line", { x1: 12, y1: 108, x2: 196, y2: 108, stroke: l.muted, "stroke-width": 1.5 });
  add("line", { x1: 12, y1: 108, x2: 12, y2: 6, stroke: l.muted, "stroke-width": 1.5 });
  [40, 68, 54, 88].forEach((v, i) => add("rect", { x: 26 + i * 26, y: 108 - v, width: 16, height: v, rx: 2, fill: l.accents[i % 3], opacity: 0.9 }));
  add("path", { d: "M 14 100 C 70 98, 120 70, 194 12", fill: "none", stroke: l.accents[1], "stroke-width": 3, "stroke-linecap": "round" });
  add("circle", { cx: 194, cy: 12, r: 4, fill: l.accents[1] });
  const el = h("div", { class: "tp" + (compact ? " compact" : ""), style: { background: l.background, color: l.text, fontFamily: fontStack(l.font) } },
    h("div", { class: "tp-text" },
      h("div", { class: "tp-title" }, "How things grow"),
      h("div", { class: "tp-sub", style: { color: l.muted } }, "A first look at rates of change"),
      compact ? null : h("div", { class: "tp-eq" }, "speed = ", h("span", { style: { color: l.accents[0] } }, "distance"), " ÷ ", h("span", { style: { color: l.accents[1] } }, "time")),
      compact ? null : h("ul", { class: "tp-list" },
        h("li", {}, h("span", { class: "tp-dot", style: { background: l.accents[0] } }), "Start with what we know"),
        h("li", {}, h("span", { class: "tp-dot", style: { background: l.accents[2] } }), "Watch how it changes"))),
    svg);
  return el;
}

// Built-in themes ship a 5-second silent demo video made with the theme itself
// (app/assets/theme-previews/<id>.mp4). Edited and user themes fall back to the sample slide.
const DEMO_VIDEOS = new Set(["default", "light", "3b1b", "reel", "hand-drawn", "thin-line", "stickman-compare"]);
export const themeVideoSrc = (t) => (t && t.builtin && !t.edited && DEMO_VIDEOS.has(t.id) ? `assets/theme-previews/${t.id}.mp4` : null);
// Poster frame for paused demos: the finished picture, shortly before the loop fades out.
const POSTER_TIME = 4.2;

// A theme's demo: its video when it has one, else the sample slide in its look.
// autoplay: loop from the start. Otherwise it rests on the poster frame;
// call el.play() / el.stop() (for example on hover).
export function themeDemo(theme, { compact = false, autoplay = false } = {}) {
  const src = themeVideoSrc(theme);
  if (!src) {
    const el = themePreview(theme?.look, { compact });
    el.play = el.stop = () => {};
    return el;
  }
  const video = h("video", { src, muted: "", loop: "", playsinline: "", preload: "auto", disablepictureinpicture: "", "aria-hidden": "true" });
  video.muted = true;
  const el = h("div", { class: "tp tp-video" + (compact ? " compact" : ""), style: { background: theme.look?.background || "#000" } }, video);
  const rest = () => { try { video.currentTime = POSTER_TIME; } catch {} };
  el.play = () => { el.classList.add("playing"); try { video.currentTime = 0; } catch {} video.play().catch(() => {}); };
  el.stop = () => { el.classList.remove("playing"); video.pause(); rest(); };
  if (autoplay) { video.autoplay = true; el.classList.add("playing"); video.addEventListener("loadeddata", () => video.play().catch(() => {}), { once: true }); }
  else video.addEventListener("loadedmetadata", rest, { once: true });
  return el;
}

const clone = (t) => JSON.parse(JSON.stringify(t));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Opens the manager. selected: theme id to open on. onChange(themes) runs after
// any save or delete; onUse(id) when the user picks "Use for new videos".
export async function openThemeManager({ selected, onChange, onUse, start } = {}) {
  let themes = (await window.ml.themes.list()).filter((t) => t.id !== "auto");
  let current = null; // full theme being edited (unsaved edits live in draft)
  let draft = null;

  // Two views: a grid of theme thumbnails, and the editor for one theme.
  const list = h("div", { class: "tm-grid", role: "list", "aria-label": "Themes" });
  let inUse = selected;
  const bigPreview = h("div", { class: "tm-preview" });
  const note = h("p", { class: "tm-note muted small" });
  const nameIn = h("input", { class: "input", maxlength: "60", "aria-label": "Theme name", placeholder: "Theme name" });
  const descIn = h("input", { class: "input", maxlength: "160", "aria-label": "Short description", placeholder: "One line about the look (optional)" });
  const fontIn = h("input", { class: "input", list: "tm-fonts", maxlength: "60", "aria-label": "Font", placeholder: "Font family" });
  const fontList = h("datalist", { id: "tm-fonts" }, FONTS.map((f) => h("option", { value: f })));
  const colorKeys = [["background", "Background"], ["text", "Text"], ["muted", "Secondary text"], ["accent0", "Accent 1"], ["accent1", "Accent 2"], ["accent2", "Accent 3"]];
  const colors = Object.fromEntries(colorKeys.map(([k]) => [k, h("input", { type: "color", class: "tm-color-input" })]));
  const instructions = h("textarea", { class: "input tm-instructions", spellcheck: "false", "aria-label": "Theme instructions for the video agent" });
  const badge = h("span", { class: "badge" });
  const resetBtn = h("button", { class: "btn sm", onclick: () => removeCurrent() });
  const dupBtn = h("button", { class: "btn sm", title: "Copy this theme into a new one of your own", onclick: () => duplicate() }, icon("plus"), "Duplicate");
  const saveBtn = h("button", { class: "btn sm primary", onclick: () => save() }, "Save");
  const shareBtn = h("button", { class: "btn sm", onclick: () => shareCurrent() });
  let sharedId = null, fromCommunity = false;
  const useBtn = h("button", { class: "btn sm", title: "Select this theme for new videos", onclick: async () => { if (await save({ quiet: true }) !== false) { onUse?.(current.id); m.close(); } } }, "Use for new videos");

  const look = () => ({
    background: colors.background.value, text: colors.text.value, muted: colors.muted.value,
    accents: [colors.accent0.value, colors.accent1.value, colors.accent2.value], font: fontIn.value.trim() || "Lato",
  });
  const read = () => ({ id: current?.id, name: nameIn.value.trim(), description: descIn.value.trim(), look: look(), instructions: instructions.value });
  const fields = (t) => ({ id: t.id, name: t.name, description: t.description, look: t.look, instructions: t.instructions });
  const dirty = () => current && !same(fields(read()), fields(draft));

  // The theme's own demo video until its colors or font are changed; then the sample slide in the new look.
  function paintPreview() {
    const lookChanged = current && !same(look(), draft.look);
    const video = current && !current.isNew && !lookChanged && themeVideoSrc(current);
    const kind = video ? `video:${current.id}` : "slide";
    if (kind === "slide") bigPreview.replaceChildren(themePreview(look()));
    else if (bigPreview.dataset.kind !== kind) bigPreview.replaceChildren(themeDemo(current, { autoplay: true }));
    bigPreview.dataset.kind = kind;
    note.textContent = video ? "A 5-second demo made with this theme."
      : "Preview of the colors and font. Fonts that aren’t installed on this computer show as a similar font here; videos load them from the web.";
  }
  function paintButtons() {
    const d = dirty();
    saveBtn.disabled = !d && !current?.isNew;
    badge.textContent = current?.isNew ? "New" : current?.builtin ? (current.edited ? "Built-in · edited" : "Built-in") : "Yours";
    resetBtn.style.display = current?.isNew || (current?.builtin && !current.edited) ? "none" : "";
    resetBtn.replaceChildren(current?.builtin ? icon("refresh") : icon("trash"), current?.builtin ? "Reset to original" : "Delete");
    resetBtn.classList.toggle("danger", !current?.builtin);
    dupBtn.style.display = current?.isNew ? "none" : "";
    // Your own themes (and edited built-ins) can be shared with the community.
    const shareable = FEATURES.communityThemes && current && !current.isNew && !(current.builtin && !current.edited) && !fromCommunity;
    shareBtn.style.display = shareable ? "" : "none";
    shareBtn.replaceChildren(icon("share"), sharedId ? "Shared · Stop sharing" : "Share to community");
    shareBtn.title = sharedId ? "Remove this theme from the community themes" : "Let other MyLecture users find and use this theme";
  }
  async function refreshShared() {
    if (!FEATURES.communityThemes) return;
    const id = current?.id;
    sharedId = null; fromCommunity = false;
    if (id && !current.isNew) { try { const st = await window.ml.themes.market.status(id); if (current?.id === id) { sharedId = st.shared; fromCommunity = st.installed; } } catch {} }
    paintButtons();
  }
  async function shareCurrent() {
    if (!FEATURES.communityThemes) return;
    if (dirty() && (await save({ quiet: true })) === false) return;
    const id = current.id;
    try {
      if (sharedId) {
        if (!(await confirmBox("Stop sharing?", `“${current.name}” will be removed from the community themes. People who already installed it keep their copy.`, "Stop sharing"))) return;
        await window.ml.themes.market.unshare(id);
        toast(`“${current.name}” is no longer shared.`);
      } else {
        const { author } = await window.ml.themes.market.status(id).catch(() => ({ author: "" }));
        const name = await askAuthor(current.name, author);
        if (name === null) return;
        await window.ml.themes.market.share(id, name);
        toast(`“${current.name}” is now in the community themes.`);
      }
    } catch (e) { toast(errText(e), { kind: "bad" }); }
    await refreshShared();
    void community?.reload();
  }
  function paintList() {
    list.replaceChildren(...themes.map((t) => {
      const using = t.id === inUse;
      const demo = themeDemo(t, { compact: true });
      const edit = h("button", { class: "btn sm tm-card-edit", title: `Edit “${t.name}”`, onclick: (e) => { e.stopPropagation(); select(t.id); } }, icon("edit"), "Edit");
      // The thumbnail moves while the mouse is over it.
      return h("div", { class: "tm-card" + (using ? " in-use" : ""), role: "listitem", tabindex: "0", title: t.description || t.name,
        onclick: () => use(t.id), onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); use(t.id); } },
        onmouseenter: () => demo.play(), onmouseleave: () => demo.stop(), onfocus: () => demo.play(), onblur: () => demo.stop() },
        h("div", { class: "tm-thumb" }, demo, using ? h("span", { class: "tm-inuse" }, icon("check"), "In use") : null, edit),
        h("div", { class: "tm-card-meta" },
          h("span", { class: "tm-item-name" }, t.name),
          h("span", { class: "tm-item-kind" }, t.builtin ? (t.edited ? "Edited" : "Built-in") : "Yours")));
    }));
  }
  function use(id) {
    inUse = id;
    onUse?.(id);
    m.close();
  }
  function showGrid() {
    current = null; draft = null;
    gridView.hidden = false; editorView.hidden = true;
    paintList();
  }
  async function back() {
    if (!(await leave())) return;
    showGrid();
  }
  function load(t) {
    gridView.hidden = true; editorView.hidden = false;
    current = t; draft = clone(t);
    nameIn.value = t.name; descIn.value = t.description || ""; fontIn.value = t.look.font; instructions.value = t.instructions;
    colors.background.value = t.look.background; colors.text.value = t.look.text; colors.muted.value = t.look.muted;
    t.look.accents.forEach((c, i) => { colors[`accent${i}`].value = c; });
    advanced.open = !!t.isNew;
    paintPreview(); paintButtons(); void refreshShared();
  }
  async function leave() {
    if (!current || !dirty()) return true;
    return confirmBox("Discard changes?", `Your changes to “${current.name || "this theme"}” are not saved.`, "Discard");
  }
  async function select(id) {
    if (current?.id === id && !current.isNew) return;
    if (!(await leave())) return;
    try { load(await window.ml.themes.get(id)); } catch (e) { toast(String(e.message || e), { kind: "bad" }); }
  }
  async function create(from, { keepName = false } = {}) {
    if (!(await leave())) return false;
    const base = from || { name: "", description: "", look: BLANK_LOOK, instructions: NEW_INSTRUCTIONS };
    load({ ...clone(base), id: undefined, name: from ? (keepName ? from.name : `${from.name} copy`) : "", builtin: false, edited: false, isNew: true });
    nameIn.focus();
    return true;
  }
  function cloneFromVideo() {
    openCloneDialog({ onDone: async (draft) => {
      const { sources, ...theme } = draft;
      const unheard = sources?.some((x) => x.unheard);
      if (await create(theme, { keepName: true })) toast(unheard
        ? "Theme drafted from the video's pictures. Speech recognition isn't set up yet, so the narration style is a best guess. Review it, then Save."
        : "Theme drafted from your video. Check the preview, edit anything, then Save.");
    } });
  }
  async function duplicate() {
    const src = { ...read(), name: nameIn.value.trim() || current.name };
    if (dirty() && !(await confirmBox("Duplicate with your changes?", "The copy will include your unsaved changes; the original stays as it was saved.", "Duplicate"))) return;
    draft = clone(read()); // the copy carries the edits; don't ask again
    await create(src);
  }
  async function refresh() {
    themes = (await window.ml.themes.list()).filter((t) => t.id !== "auto");
    onChange?.(themes);
    paintList();
  }
  async function save({ quiet = false } = {}) {
    if (!dirty() && !current.isNew) return true;
    try {
      const saved = await window.ml.themes.save(read());
      await refresh();
      load(saved);
      if (!quiet) toast(`Saved “${saved.name}”.`);
      return true;
    } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), { kind: "bad" }); return false; }
  }
  async function removeCurrent() {
    const builtin = current.builtin;
    const ok = await confirmBox(builtin ? "Reset theme?" : "Delete theme?",
      builtin ? `“${current.name}” goes back to its original look and instructions. Your edits are lost.` : `“${current.name}” will be deleted. Videos already made with it are not changed.`,
      builtin ? "Reset" : "Delete");
    if (!ok) return;
    try {
      const r = await window.ml.themes.remove(current.id);
      await refresh();
      draft = clone(read()); // nothing left to discard
      if (r.restored) load(r.restored); else showGrid();
    } catch (e) { toast(String(e.message || e), { kind: "bad" }); }
  }

  for (const input of [nameIn, descIn, fontIn, instructions, ...Object.values(colors)]) {
    input.addEventListener("input", () => { paintPreview(); paintButtons(); });
  }

  const colorGrid = h("div", { class: "tm-colors" }, colorKeys.map(([k, label]) => h("label", { class: "tm-color" }, colors[k], h("span", {}, label))));
  const advanced = h("details", { class: "tm-advanced" },
    h("summary", {}, "Advanced: instructions for the video agent"),
    h("label", { class: "tm-field" }, instructions,
      h("span", { class: "muted small" }, "Layout, text sizes, mood, animation style, narration, anything the videos should follow. The colors and font above are added automatically.")));
  const editor = h("div", { class: "tm-editor" },
    h("div", { class: "tm-editor-head" }, nameIn, badge),
    bigPreview,
    note,
    h("div", { class: "tm-field" }, h("span", { class: "tm-label" }, "Colors"), colorGrid),
    h("label", { class: "tm-field" }, h("span", { class: "tm-label" }, "Font"), fontIn, fontList),
    h("label", { class: "tm-field" }, h("span", { class: "tm-label" }, "Description"), descIn),
    advanced,
    h("div", { class: "tm-actions" }, resetBtn, dupBtn, shareBtn, h("div", { class: "grow" }), useBtn, saveBtn));

  const tools = h("div", { class: "tm-tool-btns" },
    h("button", { class: "btn sm", title: "Start a new theme from scratch", onclick: () => create() }, icon("plus"), "New theme"),
    h("button", { class: "btn sm", title: "Make a theme that looks and sounds like a video you like", onclick: () => cloneFromVideo() }, icon("film"), "Clone from a video"),
    FEATURES.communityThemes ? h("button", { class: "btn sm", title: "Browse themes shared by other MyLecture users", onclick: () => community.el.scrollIntoView({ block: "start", behavior: "smooth" }) }, icon("sparkles"), "Community themes") : null);
  const community = FEATURES.communityThemes ? communityThemes({ onInstalled: () => refresh() }) : null;
  const gridView = h("div", { class: "tm-gridview" }, h("div", { class: "tm-tools" }, tools, h("span", { class: "muted small tm-hint" }, "Hover to play a theme · click to use it for new videos")),
    h("div", { class: "tm-all" }, h("h3", {}, "Your themes"), list, community?.el));
  const editorView = h("div", { class: "tm-editorview", hidden: true }, h("button", { class: "btn ghost sm tm-back", onclick: () => back() }, icon("up"), "All themes"), editor);
  const m = modal({
    title: "Themes",
    width: "min(1040px, 94vw)",
    body: h("div", { class: "tm" }, gridView, editorView),
    actions: [{ label: "Done" }],
    // Ask before closing with unsaved edits (Escape, backdrop, or Done).
    beforeClose: leave,
    onClose: () => offChanges?.(),
  });
  const offChanges = window.ml.appTools?.onChanged(event => { if (event.kind === "themes") void refresh(); });
  showGrid();
  if (start === "new") create();
  else if (start === "clone") cloneFromVideo();
  else if (start === "community") community?.el.scrollIntoView({ block: "start" });
  return m;
}

const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

// Clone a theme: paste a link (Instagram, TikTok, YouTube, Facebook…) and/or
// attach videos, say what you want, and the connected AI agent studies the
// video and drafts a theme. onDone(draft) gets the unsaved draft.
const LINK = /https?:\/\/[^\s<>"'()]+/gi;
const linksIn = (text) => [...new Set((String(text).match(LINK) || []).map((l) => l.replace(/[.,;:!?]+$/, "")))];
const shortLink = (l) => { try { const u = new URL(l); return (u.hostname.replace(/^www\.|^m\./, "") + u.pathname).slice(0, 48); } catch { return l.slice(0, 48); } };

export function openCloneDialog({ onDone } = {}) {
  let files = [], running = false;
  const prompt = h("textarea", { class: "textarea tc-prompt", rows: "4", maxlength: "2000",
    placeholder: "Paste a video link (Instagram, TikTok, YouTube, Facebook…) and say what you want.\nFor example: “Clone this style, but with a white background.”",
    oninput: () => paint(), onkeydown: (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) go(); } });
  const chips = h("div", { class: "tc-files" });
  const log = h("div", { class: "tc-log", role: "status", "aria-live": "polite" });
  const attach = h("button", { class: "btn sm", title: "Attach a video file from your computer", onclick: async () => {
    let picked = [];
    try { picked = await window.ml.themes.pickVideos(); }
    catch (e) { say(errText(e), true); return; }
    for (const f of picked) if (!files.some((x) => x.path === f.path)) files.push(f);
    paint();
  } }, icon("plus"), "Attach video");
  const goBtn = h("button", { class: "btn primary", onclick: () => go() }, icon("sparkles"), "Clone theme");
  const cancelBtn = h("button", { class: "btn", onclick: () => m.close() }, "Cancel");
  const lines = [];
  function say(text, bad = false) {
    if (lines[lines.length - 1]?.text === text) return;
    lines.push({ text, bad });
    log.replaceChildren(...lines.slice(-6).map((l, i, arr) => h("div", { class: "tc-line" + (l.bad ? " tc-error" : "") + (i === arr.length - 1 && running && !l.bad ? " now" : "") },
      i === arr.length - 1 && running && !l.bad ? h("span", { class: "spinner" }) : h("span", { class: "tc-dot" }), l.text)));
  }
  const off = window.ml.themes.onCloneProgress?.((p) => { if (running && p?.message) say(p.message); });
  const sources = () => [...linksIn(prompt.value).map((l) => ({ link: l })), ...files.map((f) => ({ file: f }))];
  function paint() {
    const all = sources();
    chips.replaceChildren(...all.map((s, i) => h("div", { class: "tc-file" + (i >= 2 ? " over" : "") },
      icon(s.link ? "share" : "film"),
      h("span", { class: "grow tc-name", title: s.link || s.file.path }, s.link ? shortLink(s.link) : s.file.name),
      s.file ? h("span", { class: "muted small" }, fmtSize(s.file.size)) : h("span", { class: "muted small" }, "link"),
      s.file ? h("button", { class: "btn ghost sm icon", title: "Remove", disabled: running, onclick: () => { files = files.filter((x) => x !== s.file); paint(); } }, icon("x")) : null)));
    const tooMany = all.length > 2;
    goBtn.disabled = running || !all.length || tooMany;
    goBtn.lastChild.textContent = running ? "Cloning…" : "Clone theme";
    attach.disabled = running || all.length >= 2;
    prompt.disabled = running;
    hint.textContent = tooMany ? "Use one or two videos at most." : !all.length ? "Paste a link or attach a video to start." : "";
  }
  const hint = h("span", { class: "muted small" });
  async function go() {
    const all = sources();
    if (running || !all.length || all.length > 2) return;
    running = true; lines.length = 0; paint();
    say("Starting…");
    try {
      const draft = await window.ml.themes.clone({ files: files.map((f) => f.path), links: linksIn(prompt.value), request: prompt.value.replace(LINK, " ").replace(/\s+/g, " ").trim() });
      running = false;
      off?.();
      m.close();
      onDone?.(draft);
    } catch (e) {
      running = false;
      const msg = errText(e);
      say(/cancel/i.test(msg) ? "Stopped." : msg, !/cancel/i.test(msg));
      paint();
    }
  }
  const body = h("div", { class: "tc" },
    h("p", {}, "The AI agent watches the video, listens to its narration and drafts a theme with the same look, narration style and way of telling the content. You can edit it before saving."),
    prompt,
    h("div", { class: "tc-pick" }, attach, hint),
    chips,
    h("p", { class: "muted small tc-hint" }, "Uses the AI selected in Settings: one agent studies your reference and follows your prompt. If a link needs a sign-in or can't be downloaded, attach the saved video instead."),
    log,
    h("div", { class: "tc-actions" }, h("div", { class: "grow" }), cancelBtn, goBtn));
  const m = modal({
    title: "Clone a theme from a video",
    width: "min(640px, 94vw)",
    body,
    actions: [],
    onClose: () => { off?.(); if (running) window.ml.themes.cancelClone(); },
  });
  m.el.querySelector(".modal-foot")?.remove();
  paint();
  setTimeout(() => prompt.focus(), 40);
  return m;
}

const errText = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

// Asks for the name shown as the theme's author. -> name ("" for anonymous), or null if cancelled.
function askAuthor(themeName, author = "") {
  return new Promise((resolve) => {
    let result = null;
    const input = h("input", { class: "input", maxlength: "40", placeholder: "Your name or handle (optional)", value: author });
    modal({
      title: "Share to community themes",
      width: "min(520px, 94vw)",
      body: h("div", { class: "tc" },
        h("p", {}, `“${themeName}” will be public: anyone using MyLecture can see it, install it and make videos with it. You can stop sharing any time.`),
        h("div", { class: "field" }, h("label", {}, "Shown as"), input),
        h("p", { class: "muted small" }, "Shared: the theme's name, description, colors, font and instructions. Nothing else from your computer. Don't share themes that copy someone else's brand.")),
      actions: [{ label: "Cancel" }, { label: "Share", primary: true, run: () => { result = input.value.trim(); } }],
      onClose: () => resolve(result),
    });
  });
}

// Community themes: what other users shared. onInstalled(savedTheme) after an install.
function communityThemes({ onInstalled } = {}) {
  let data = null, sort = "popular", query = "";
  const grid = h("div", { class: "mk-grid" });
  const state = h("div", { class: "mk-state" });
  const search = h("input", { class: "input mk-search", type: "search", placeholder: "Search themes", oninput: () => { query = search.value.trim().toLowerCase(); paint(); } });
  const sorts = [["popular", "Popular"], ["newest", "New"]];
  const sortBtns = sorts.map(([k, label]) => h("button", { type: "button", class: k === sort ? "on" : "", onclick: () => { sort = k; sortBtns.forEach((b, i) => b.classList.toggle("on", sorts[i][0] === k)); paint(); } }, label));
  const installed = new Set();
  const paint = () => {
    if (!data) return;
    const all = data[sort] || [];
    const list = all.filter((t) => !query || `${t.name} ${t.description} ${t.author}`.toLowerCase().includes(query));
    state.textContent = !all.length ? "No community themes yet. Be the first: open one of your themes and press “Share to community”." : !list.length ? "No themes match your search." : "";
    grid.replaceChildren(...list.map((t) => {
      const btn = h("button", { class: "btn sm primary", disabled: installed.has(t.id), onclick: async () => {
        btn.disabled = true; btn.textContent = "Installing…";
        try {
          const saved = await window.ml.themes.market.install(t.id);
          installed.add(t.id);
          btn.textContent = "Installed ✓";
          toast(`Installed “${saved.name}”. It's in your themes now.`);
          await onInstalled?.(saved);
        } catch (e) { btn.disabled = false; btn.textContent = "Install"; toast(errText(e), { kind: "bad" }); }
      } }, installed.has(t.id) ? "Installed ✓" : "Install");
      const report = h("button", { class: "btn ghost sm mk-report", title: "Report this theme (spam, offensive, or copies a brand)", onclick: async () => {
        if (!(await confirmBox("Report this theme?", `Report “${t.name}” to the MyLecture team as spam, offensive, or copying a brand? Themes reported by several people are hidden until reviewed.`, "Report"))) return;
        try { await window.ml.themes.market.report(t.id); toast("Thanks, the theme was reported."); report.disabled = true; }
        catch (e) { toast(errText(e), { kind: "bad" }); }
      } }, "Report");
      return h("div", { class: "mk-card" },
        themePreview(t.look, { compact: true }),
        h("div", { class: "mk-meta" },
          h("div", { class: "mk-name", title: t.name }, t.name),
          h("div", { class: "mk-by muted small" }, `${t.author ? `by ${t.author} · ` : ""}${t.installs} install${t.installs === 1 ? "" : "s"}`),
          t.description ? h("div", { class: "mk-desc small", title: t.description }, t.description) : null),
        h("div", { class: "mk-actions" }, report, h("div", { class: "grow" }), btn));
    }));
  };
  const load = async () => {
    state.replaceChildren(h("span", { class: "spinner" }), "Loading community themes…");
    try { data = await window.ml.themes.market.list(); paint(); }
    catch (e) { state.replaceChildren(h("span", { class: "tc-error" }, errText(e)), " ", h("button", { class: "btn sm", onclick: load }, "Try again")); }
  };
  const el = h("section", { class: "mk tm-community", "aria-label": "Community themes" },
    h("h3", {}, "Community themes"),
    h("div", { class: "mk-bar" }, search, h("div", { class: "seg" }, ...sortBtns)), state, grid);
  void load();
  return { el, reload: load };
}
