import { connectPanel } from "./connect.js";
import { showApiKeyDialog } from "./api-key.js";
import { h, icon, toast, bus } from "./ui.js";
import { showLiveLog } from "./logs.js";
import { checkForUpdates } from "./updates.js";
import { showInstaller } from "./install-dialog.js";
import { openAddVoice, removeOwnVoice, isOwnVoice } from "./voice-add.js";

const ENGINE_INFO = {
  codex: { title: "GPT", sub: "Uses your ChatGPT subscription." },
  antigravity: { title: "Gemini", sub: "Uses your Google account and Gemini plan." },
  "claude-code": { title: "Claude", sub: "Uses your Claude subscription." },
  api: { title: "Use with API key", sub: "Your own Gemini API or LiteLLM key, with Hermes Agent." },
};

export function engineLabel(s) {
  const base = ENGINE_INFO[s.engine]?.title || s.engine;
  const model = s.engine === "api" ? s.api?.model || s.api?.provider : s.models?.[s.engine];
  return model ? `${base} · ${model}` : base;
}

export class SettingsView {
  constructor(root, { state }) {
    this.root = root;
    this.state = state;
    this.statusCache = {};
    this.modelsCache = {};
    this.accountRevisions = { ...state.settings?.accountRevision };
    this.wrap = h("div", { class: "settings" });
    root.appendChild(this.wrap);
    window.ml.tts.onStatus((st) => this._ttsStatus(st));
    this.rendered = false;
  }

  async onShow() {
    this.state.settings = await window.ml.settings.get();
    if (!this.engines) this.engines = await window.ml.engines.list();
    this.voices = await window.ml.tts.voices();
    this.render();
    for (const e of this.engines.engines) this._checkEngine(e.id);
    this._ttsStatus(await window.ml.tts.status());
  }

  async save(patch) {
    this.state.settings = await window.ml.settings.set(patch);
    const full = await window.ml.settings.get();
    this.state.settings = full;
    bus.emit("settings-changed", full);
  }

  render() {
    this._syncAccountCaches();
    const s = this.state.settings;
    this.wrap.replaceChildren(
      h("h2", {}, "Settings"),
      h("div", { class: "muted" }, "MyLecture is free for non-commercial use. It runs on your computer and uses the AI engine you choose."),

      h("h3", {}, "AI engine"),
      this._connectCards(),
      this._engineDetails(),

      h("h3", {}, "Voice"),
      this.voiceCard = this._voiceCard(),

      h("h3", {}, "AI engines & voices"),
      this._componentsCard(),


      h("h3", {}, "App"),
      this._appCard(),
    );
  }

  // GPT, Gemini and Claude: connect / use, exactly as on the welcome screen;
  // plus the API-key option.
  _connectCards() {
    this._connect?.stop();
    this._connect = connectPanel(this.state, { manageAccounts: true, onChange: () => this.render() });
    const s = this.state.settings;
    const api = h("div", { class: `engine-card ${s.engine === "api" ? "on" : ""}`, style: { marginTop: "10px" }, onclick: () => showApiKeyDialog(this.state, { onDone: () => this.render() }) },
      h("div", { class: "ec-head" }, h("span", { class: "grow" }, ENGINE_INFO.api.title), s.engine === "api" ? h("span", { class: "badge good" }, "In use") : null),
      h("div", { class: "ec-sub" }, ENGINE_INFO.api.sub));
    return h("div", {}, this._connect.el, api);
  }

  _engineCards() {
    const s = this.state.settings;
    this.engineStatusEls = {};
    return h(
      "div",
      { class: "engines" },
      this.engines.engines.map((e) => {
        const info = ENGINE_INFO[e.id] || { title: e.name, sub: "" };
        const st = h("span", { class: "badge" }, h("span", { class: "spin", style: { width: "10px", height: "10px" } }), "checking");
        this.engineStatusEls[e.id] = st;
        return h(
          "div",
          { class: `engine-card ${s.engine === e.id ? "on" : ""}`, onclick: async () => {
            await this.save({ engine: e.id });
            this.render();
            for (const x of this.engines.engines) this._paintStatus(x.id);
          } },
          h("div", { class: "ec-head" }, h("span", { class: "grow" }, info.title)),
          h("div", { class: "ec-sub" }, info.sub),
          h("div", { class: "row" }, st),
        );
      }),
    );
  }

  _syncAccountCaches() {
    const revisions = this.state.settings.accountRevision || {};
    for (const id of new Set([...Object.keys(this.accountRevisions || {}), ...Object.keys(revisions)])) {
      if ((this.accountRevisions?.[id] ?? 0) !== (revisions[id] ?? 0)) {
        delete this.statusCache[id];
        delete this.modelsCache[id];
      }
    }
    this.accountRevisions = { ...revisions };
  }

  // Subscriptions: connected is what the user chose; otherwise only whether
  // the tool is installed (a file lookup). No live sign-in check: that starts
  // the provider's tool. The API key check reads settings only.
  async _checkEngine(id) {
    const revision = this.state.settings.accountRevision?.[id] ?? 0;
    const status = id === "api" ? await window.ml.engines.status(id)
      : this.state.settings.connected?.[id] ? { installed: true, ready: true, message: "Connected" }
      : { ...(await window.ml.engines.status(id, { installed: true })), ready: false };
    if (revision !== (this.state.settings.accountRevision?.[id] ?? 0)) return;
    this.statusCache[id] = status;
    this._paintStatus(id);
  }

  _paintStatus(id) {
    const el = this.engineStatusEls?.[id];
    const st = this.statusCache[id];
    if (!el || !st) return;
    el.className = `badge ${st.ready ? "good" : st.installed ? "warn" : "bad"}`;
    el.replaceChildren(st.ready ? (id === "api" ? "Ready" : "Connected") : st.installed ? (id === "api" ? "Needs setup" : "Not connected") : "Not installed");
    el.title = st.message || "";
    if (id === this.state.settings.engine && this.engineMsg) this.engineMsg.textContent = st.message + (st.version ? ` · ${st.version}` : "");
  }

  _engineDetails() {
    const s = this.state.settings;
    const id = s.engine;
    const e = this.engines.engines.find((x) => x.id === id);
    const card = h("div", { class: "card", style: { marginTop: "12px" } });
    this.engineMsg = null;
    if (!id || !e || (id !== "api" && !s.connected?.[id])) {
      const prompt = id && e && ENGINE_INFO[id] ? `Connect ${ENGINE_INFO[id].title} above to choose its model.` : "Connect GPT, Gemini or Claude, or use an API key, to choose a model.";
      card.append(h("p", { class: "small muted" }, prompt));
      return card;
    }
    this.engineMsg = h("span", { class: "small muted" }, "");
    const testOut = h("span", { class: "small muted" });
    const testBtn = h("button", { class: "btn sm", onclick: async () => {
      testBtn.disabled = true;
      testOut.replaceChildren(h("span", { class: "spin", style: { display: "inline-block", verticalAlign: "middle", marginRight: "6px" } }), "Testing…");
      try {
        const r = await window.ml.engines.test(id);
        testOut.textContent = r.ok ? `✓ Connected — first token in ${(r.firstTokenMs / 1000).toFixed(1)}s` : `Unexpected reply: ${r.text}`;
        testOut.style.color = r.ok ? "var(--good)" : "var(--warn)";
      } catch (err) {
        testOut.textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
        testOut.style.color = "var(--bad)";
      }
      testBtn.disabled = false;
    } }, icon("bolt"), "Test connection");

    if (id === "api") {
      const prov = s.api.provider;
      const P = this.engines.apiProviders;
      const keyInput = h("input", { class: "input", type: "password", placeholder: s.apiKeys?.[prov] ? "•••••••• (saved — type to replace)" : "Paste your API key" });
      const modelInput = h("input", { class: "input", value: s.api.model || "", placeholder: P[prov]?.defaultModel || "model name" });
      const baseInput = h("input", { class: "input", value: s.api.baseUrl || "", placeholder: prov === "compatible" ? "http://localhost:11434/v1" : "optional custom base URL" });
      card.append(
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Provider")), h("div", { class: "set-ctl" },
          h("select", { class: "select", onchange: async (ev) => {
            await this.save({ api: { provider: ev.target.value } });
            this.render();
          } }, Object.entries(P).map(([k, v]) => h("option", { value: k, selected: k === prov }, v.label))))),
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "API key"), h("span", {}, "Stored encrypted on this computer. ", P[prov]?.keyUrl ? h("a", { href: P[prov].keyUrl, target: "_blank" }, "Get a key") : "")),
          h("div", { class: "set-ctl" }, keyInput, h("button", { class: "btn sm", onclick: async () => {
            await window.ml.settings.setSecret(`api:${prov}`, keyInput.value.trim());
            keyInput.value = "";
            await this.save({});
            toast("API key saved", { kind: "good", timeout: 2000 });
            this.render();
            this._checkEngine("api");
          } }, "Save"))),
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Model"), h("span", {}, "Fast models give the most real-time experience.")), h("div", { class: "set-ctl" }, modelInput)),
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Base URL"), h("span", {}, "For OpenAI-compatible servers, proxies, or gateways.")), h("div", { class: "set-ctl" }, baseInput)),
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, testOut), h("div", { class: "set-ctl" }, h("button", { class: "btn sm", onclick: async () => {
          await this.save({ api: { model: modelInput.value.trim(), baseUrl: baseInput.value.trim() } });
          toast("Saved", { kind: "good", timeout: 1500 });
        } }, icon("save"), "Save"), testBtn)),
      );
    } else {
      const sel = h("select", { class: "select", onchange: (ev) => this.save({ models: { [id]: ev.target.value } }) }, h("option", { value: s.models?.[id] || "" }, s.models?.[id] || "Default model"));
      const loadModels = async () => {
        const revision = this.state.settings.accountRevision?.[id] ?? 0;
        const list = this.modelsCache[id] || await window.ml.engines.models(id);
        if (revision !== (this.state.settings.accountRevision?.[id] ?? 0)) return;
        this.modelsCache[id] = list;
        const cur = s.models?.[id] ?? "";
        sel.replaceChildren(h("option", { value: "" }, "Default model"), ...list.filter((m) => m.id).map((m) => h("option", { value: m.id, selected: m.id === cur }, m.label || m.id)));
        if (cur && !list.find((m) => m.id === cur)) sel.appendChild(h("option", { value: cur, selected: true }, cur));
      };
      loadModels().catch(error => { testOut.textContent = String(error.message || error); });
      card.append(
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Status"), this.engineMsg), h("div", { class: "set-ctl" }, h("button", { class: "btn sm ghost", onclick: () => this._checkEngine(id) }, icon("refresh"), "Re-check"))),
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Model"), h("span", {}, id === "antigravity" ? "Flash (Low) is the fastest and keeps lessons real-time. Bigger models look better but start slower." : "Smaller/faster models start playing sooner.")), h("div", { class: "set-ctl" }, sel)),
        id === "codex"
          ? h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Reasoning effort"), h("span", {}, "Low keeps latency down.")), h("div", { class: "set-ctl" },
              h("select", { class: "select", onchange: (ev) => this.save({ codexEffort: ev.target.value }) }, ["low", "medium", "high"].map((v) => h("option", { value: v, selected: s.codexEffort === v }, v)))))
          : null,
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Setup"), h("span", {}, e?.installHint || "")), h("div", { class: "set-ctl" }, testBtn)),
        h("div", { class: "set-row" }, h("div", { class: "set-label" }, testOut)),
      );
      this._paintStatus(id);
    }
    return card;
  }

  // Install any engine or voice that was unticked in the installer (or never
  // installed). Same installer code as the Windows setup and the welcome screen.
  _componentsCard() {
    const card = h("div", { class: "card" });
    const load = () => window.ml.components.status().then((list) => card.replaceChildren(...list.map((c) => {
      const p = c.progress;
      const busy = p?.state === "installing";
      const failed = p?.state === "error" && !c.installed;
      const status = c.installed ? "Installed" : busy ? (p.message || "Installing…") : failed ? p.message : "Not installed";
      return h("div", { class: "set-row" },
        h("div", { class: "set-label" }, h("b", {}, c.title), h("span", {}, `${c.detail} Download: ${c.size}.`),
          h("span", { class: "small", style: { display: "block", marginTop: "2px", color: c.installed ? "var(--good, #4ade80)" : failed ? "var(--bad)" : "var(--muted)" }, "data-comp-status": c.id }, status)),
        h("div", { class: "set-ctl" }, c.installed ? null : h("button", { class: "btn sm", onclick: async () => {
          // Running, or OmniVoice (a 6 GB download that asks first): the popup handles it.
          if (busy || c.id === "omnivoice") return showInstaller(c.id, { onDone: () => load() });
          const install = window.ml.components.install(c.id);
          void showInstaller(c.id, { onDone: () => load() });
          load();
          try {
            await install;
            toast(`${c.title} installed.`);
          } catch (e) {
            toast(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), { kind: "bad", timeout: 9000 });
          } finally {
            load();
          }
        } }, busy ? "Show progress" : failed ? "Try again" : "Install")));
    }))).catch(() => {});
    this._componentsLoad = load;
    if (!this._componentsSub) {
      this._componentsSub = window.ml.components.onProgress((p) => {
        const el = this.wrap.querySelector(`[data-comp-status="${p.id}"]`);
        if (el && p.state === "installing") el.textContent = p.message || "Installing…";
        else this._componentsLoad?.();
      });
    }
    load();
    return card;
  }

  _voiceCard() {
    const s = this.state.settings;
    const voiceEngine = s.voiceEngine === "omnivoice" ? "omnivoice" : "kokoro";
    this.ttsBar = h("i");
    this.ttsMsg = h("span", {}, "");
    const voiceSel = h(
      "select",
      { class: "select", onchange: (e) => this.save({ voice: e.target.value }) },
      (this.voices?.kokoro || []).map(([id, label]) => h("option", { value: id, selected: s.voice === id }, label)),
    );
    const current = s.omnivoiceVoice || "maruf";
    const omniSel = h("select", { class: "select", "aria-label": "OmniVoice reference voice", onchange: async (e) => {
      if (e.target.value !== "__add__") return this.save({ omnivoiceVoice: e.target.value });
      e.target.value = current;
      const added = await openAddVoice();
      if (!added) return;
      this.voices = await window.ml.tts.voices();
      await this.save({ omnivoiceVoice: added[0] });
      this.render();
    } },
      (this.voices?.omnivoice || []).map(([id, label]) => h("option", { value: id, selected: current === id }, label)),
      h("option", { value: "__add__" }, "+ Add your own voice…"));
    const ownLabel = (this.voices?.omnivoice || []).find(([id]) => id === current)?.[1];
    const removeOwn = isOwnVoice(current) ? h("button", { class: "btn sm", title: "Remove this voice", onclick: async () => {
      if (!(await removeOwnVoice(current, ownLabel || "this voice"))) return;
      this.voices = await window.ml.tts.voices();
      this.state.settings = await window.ml.settings.get();
      this.render();
    } }, icon("trash"), "Remove") : null;
    const python = h("input", { class: "input", value: s.omnivoicePython || "", placeholder: "Auto-detect Python environment", "aria-label": "OmniVoice Python executable" });
    const speed = h("input", { type: "range", min: "0.5", max: "2", step: "any", value: String(s.voiceSpeed || 1), style: { width: "160px" }, "aria-label": "Speaking speed" });
    const speedLbl = h("span", { class: "small muted", style: { width: "40px" } }, (s.voiceSpeed || 1).toFixed(2) + "×");
    speed.oninput = () => (speedLbl.textContent = Number(speed.value).toFixed(2) + "×");
    speed.onchange = () => this.save({ voiceSpeed: Number(speed.value) });
    this.voiceControls = { engine: voiceEngine, speed, speedLbl, voiceSel, omniSel };
    const preview = h("button", { class: "btn sm", onclick: async () => {
      preview.disabled = true;
      try {
        const st = this.state.settings, omni = st.voiceEngine === "omnivoice";
        const r = await window.ml.tts.demo(omni ? "omnivoice" : "kokoro", omni ? st.omnivoiceVoice || "maruf" : st.voice || "af_heart");
        const a = new Audio(r.url);
        a.play();
      } finally {
        preview.disabled = false;
      }
    } }, icon("volume"), "Preview");
    return h(
      "div",
      { class: "card" },
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Voice engine"), h("span", {}, "Kokoro and OmniVoice run locally. OmniVoice uses reference voices and supports GPU acceleration.")),
        h("div", { class: "set-ctl" }, h("div", { class: "seg voice-engines", "aria-label": "Voice engine" }, [["kokoro", "Kokoro", "Fast"], ["omnivoice", "OmniVoice", "Higher quality"]].map(([v, l, quality]) =>
          h("button", { class: voiceEngine === v ? "on" : "", "aria-pressed": String(voiceEngine === v), onclick: async () => {
            await this.save({ voiceEngine: v });
            this.render();
            this._ttsStatus(await window.ml.tts.status());
          } }, h("span", { class: "voice-engine-name" }, l), h("span", { class: "voice-engine-detail" }, `${quality} · Local`)))))),
      voiceEngine === "kokoro"
        ? h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Neural voice"), this.ttsMsg, h("div", { class: "progress", style: { marginTop: "6px", width: "260px" } }, this.ttsBar)), h("div", { class: "set-ctl" }, voiceSel))
        : h("div", {},
              h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Reference voice"), this.ttsMsg, h("div", { class: "progress", style: { marginTop: "6px", width: "260px" } }, this.ttsBar)), h("div", { class: "set-ctl" }, omniSel, removeOwn)),
              h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "OmniVoice Python"), h("span", {}, "Python environment with omnivoice and PyTorch installed. Leave blank to use the existing local setup.")), h("div", { class: "set-ctl" }, python, h("button", { class: "btn sm", onclick: () => this.save({ omnivoicePython: python.value.trim() }) }, "Save")))),
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Speaking speed")), h("div", { class: "set-ctl" }, speed, speedLbl, preview)),
    );
  }

  syncVoiceSettings(s) {
    if (!this.voiceCard?.isConnected || !this.voiceControls) return;
    const engine = s.voiceEngine === "omnivoice" ? "omnivoice" : "kokoro";
    if (engine !== this.voiceControls.engine) {
      const previous = this.voiceCard;
      this.voiceCard = this._voiceCard();
      previous.replaceWith(this.voiceCard);
      return;
    }
    const c = this.voiceControls;
    c.speed.value = String(s.voiceSpeed || 1);
    c.speedLbl.textContent = Number(s.voiceSpeed || 1).toFixed(2) + "×";
    c.voiceSel.value = s.voice || "af_heart";
    c.omniSel.value = s.omnivoiceVoice || "maruf";
  }

  _ttsStatus(st) {
    if (!this.ttsMsg || !st) return;
    const omni = this.state.settings.voiceEngine === "omnivoice";
    const k = (omni ? st.omnivoice : st.kokoro) || {};
    if (k.state === "error") {
      this.ttsMsg.replaceChildren(
        h("span", { style: { color: "var(--bad)", display: "block", marginBottom: "6px" } }, "Error: " + k.message),
        h("button", {
          class: "btn sm",
          onclick: async (e) => {
            e.target.disabled = true;
            e.target.textContent = "Retrying...";
            await window.ml.tts.retry();
          },
        }, omni ? "Retry OmniVoice" : "Retry Download")
      );
      this.ttsBar.style.width = "0%";
      return;
    }
    const label = {
      idle: "Not loaded",
      loading: "Loading...",
      downloading: k.message,
      ready: omni ? k.message : "Ready - running locally on your CPU",
    }[k.state] || k.message;
    this.ttsMsg.textContent = label || "Not loaded";
    this.ttsBar.style.width = Math.round((k.state === "ready" ? 1 : k.progress || 0) * 100) + "%";
  }

  _appCard() {
    const s = this.state.settings;
    return h(
      "div",
      { class: "card" },
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Appearance")), h("div", { class: "set-ctl" },
        h("div", { class: "seg" }, [["dark", "Dark"], ["light", "Light"]].map(([v, l]) => h("button", { class: s.uiTheme === v ? "on" : "", onclick: async () => {
          await this.save({ uiTheme: v });
          this.render();
        } }, l))))),
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Exported videos"), h("span", {}, this.state.info?.exportsDir || "")), h("div", { class: "set-ctl" }, h("button", { class: "btn sm", onclick: () => window.ml.shell.openExports() }, icon("folder"), "Open folder"))),
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "App data"), h("span", {}, this.state.info?.userData || "")), h("div", { class: "set-ctl" }, h("button", { class: "btn sm", onclick: () => window.ml.shell.openPath(this.state.info.userData) }, icon("folder"), "Open"))),
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "Diagnostics"), h("span", {}, "Live local logs for app activity and errors. Credentials and private content are redacted.")), h("div", { class: "set-ctl" },
        h("button", { class: "btn sm", onclick: () => showLiveLog() }, "View live log"),
        h("button", { class: "btn sm", onclick: async () => {
          try { await window.ml.logs.openFolder(); }
          catch { toast("Could not open the logs folder.", { kind: "bad" }); }
        } }, icon("folder"), "Open logs folder"))),
      h("div", { class: "set-row" }, h("div", { class: "set-label" }, h("b", {}, "About"), h("span", {}, `MyLecture ${this.state.info?.version || ""} · CC BY-NC 4.0 · free for non-commercial use`)), h("div", { class: "set-ctl" },
        h("button", { class: "btn sm", onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          b.textContent = "Checking…";
          try { await checkForUpdates(); } finally { b.disabled = false; b.replaceChildren(icon("refresh"), "Check for updates"); }
        } }, icon("refresh"), "Check for updates"))),
    );
  }
}
