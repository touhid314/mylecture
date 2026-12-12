// Ratings go through Microsoft Store. Comments, bugs and ideas are private
// messages to MyLecture's server, sent only when the user presses Send.
import { h, icon, toast } from "./ui.js";
import { storeRatingButton } from "./review-prompt.js";

const KINDS = [
  ["general", "Share feedback", "What's working, what isn't, anything on your mind."],
  ["bug", "Report a bug", "What happened, what you expected, and the steps to make it happen again."],
  ["idea", "Suggest an idea", "A feature or change that would make MyLecture better for you."],
];
export const MAX_MESSAGE = 4000;

export class FeedbackView {
  constructor(root, { state }) {
    this.root = root;
    this.state = state;
    this.kind = "general";
    this.wrap = h("div", { class: "settings feedback" });
    root.append(this.wrap);
    this.render();
  }

  render() {
    this.kindBtns = KINDS.map(([id, label]) => h("button", { type: "button", class: id === this.kind ? "on" : "", "aria-pressed": String(id === this.kind), onclick: () => this.setKind(id) }, label));
    this.message = h("textarea", { class: "textarea fb-message", rows: "8", maxlength: String(MAX_MESSAGE), oninput: () => this._sync() });
    this.count = h("span", { class: "fb-count" });
    this.email = h("input", { class: "input fb-email", type: "email", maxlength: "254", placeholder: "you@example.com (optional)", oninput: () => this._sync() });
    this.sendBtn = h("button", { class: "btn primary", onclick: () => this.send() }, icon("send"), "Send feedback");
    this.status = h("div", { class: "fb-status", role: "status" });
    this.hint = h("div", { class: "hint" });
    this.form = h("div", { class: "card fb-card" },
      h("div", { class: "field" }, h("div", { class: "seg fb-kinds", role: "group", "aria-label": "Feedback category" }, ...this.kindBtns)),
      h("div", { class: "field" }, h("label", { for: "fb-message" }, "Your message"), this.message, h("div", { class: "fb-row" }, this.hint, this.count)),
      h("div", { class: "field" }, h("label", {}, "Email for a reply"), this.email, h("div", { class: "hint" }, "Only if you'd like us to get back to you.")),
      h("div", { class: "fb-actions" }, this.status, h("div", { class: "grow" }), this.sendBtn),
    );
    this.message.id = "fb-message";
    this.thanks = h("div", { class: "card fb-thanks", hidden: true },
      h("div", { class: "fb-thanks-icon" }, icon("check")),
      h("h3", {}, "Thank you!"),
      h("p", { class: "muted" }, "We read every message. Your feedback helps decide what we build and fix next."),
      h("button", { class: "btn", onclick: () => this.reset() }, "Send more feedback"));
    this.wrap.replaceChildren(...[
      h("h2", {}, "Feedback"),
      h("p", { class: "muted fb-intro" }, "Send a private comment, report a bug or suggest an idea to the MyLecture team."),
      this.state.info.platform === 'win32' ? h('div', { class: 'card fb-store-card' },
        h('h3', {}, 'Rate MyLecture'),
        storeRatingButton()) : null,
      this.form, this.thanks].filter(Boolean));
    this.setKind(this.kind);
  }

  setKind(id) {
    this.kind = id;
    KINDS.forEach(([k], i) => { this.kindBtns[i].classList.toggle("on", k === id); this.kindBtns[i].setAttribute("aria-pressed", String(k === id)); });
    const [, , placeholder] = KINDS.find(([k]) => k === id);
    this.message.placeholder = placeholder;
    this._sync();
  }

  _sync() {
    if (!this.sending && this.status.textContent && this.email.value.trim() !== this._statusEmail) this.status.textContent = "";
    const len = this.message.value.length;
    this.count.textContent = `${len} / ${MAX_MESSAGE}`;
    this.sendBtn.disabled = this.sending || !this.message.value.trim();
    this.hint.textContent = this.kind === "bug" ? "Tip: say which screen you were on and what you clicked." : "";
  }

  async send() {
    const message = this.message.value.trim();
    if (!message || this.sending) return;
    const email = this.email.value.trim();
    this._statusEmail = email;
    if (email && !this.email.checkValidity()) { this.status.textContent = "That email address doesn't look right."; this.email.focus(); return; }
    this.sending = true;
    this.sendBtn.lastChild.textContent = "Sending…";
    this.status.textContent = "";
    this._sync();
    try {
      await window.ml.feedback.send({ kind: this.kind, message, email });
      this.form.hidden = true;
      this.thanks.hidden = false;
    } catch (e) {
      this.status.textContent = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "") || "Couldn't send. Please try again.";
      toast("Feedback wasn't sent. Your message is still here.");
    } finally {
      this.sending = false;
      this.sendBtn.lastChild.textContent = "Send feedback";
      this._sync();
    }
  }

  reset() {
    this.message.value = "";
    this.kind = "general";
    this.status.textContent = "";
    this.form.hidden = false;
    this.thanks.hidden = true;
    this.setKind("general");
  }

  onShow() { if (!this.form.hidden) setTimeout(() => this.message.focus(), 50); }
}
