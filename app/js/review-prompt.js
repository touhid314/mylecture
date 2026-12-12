import { h, modal, toast } from './ui.js';

export function storeRatingButton({ onRated } = {}) {
  return h('button', { type: 'button', class: 'btn fb-store-review', onclick: async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await window.ml.feedback.openStoreReview();
      if (result?.rated) onRated?.();
    } catch {
      toast('Couldn’t open Microsoft Store. Please try again.', { kind: 'bad' });
    } finally {
      button.disabled = false;
    }
  } }, h('span', { class: 'fb-store-stars', 'aria-hidden': 'true' },
    Array.from({ length: 5 }, () => h('span'))), 'Rate on Microsoft Store');
}

export async function maybeShowReviewPrompt({ info }) {
  if (info.platform !== 'win32') return;
  try {
    if (!(await window.ml.feedback.claimReviewPrompt())) return;
    const message = h('textarea', { class: 'textarea', rows: 3, maxlength: 4000,
      placeholder: 'Tell us what we can improve.' });
    const status = h('div', { class: 'fb-status', role: 'status' });
    const send = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: async () => {
      const text = message.value.trim();
      if (!text || send.disabled) return;
      send.disabled = message.disabled = true;
      status.textContent = '';
      try {
        await window.ml.feedback.send({ kind: 'general', message: text });
        toast('Thanks for your feedback!', { kind: 'good' });
        await dialog.close();
      } catch (error) {
        status.textContent = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      } finally {
        message.disabled = send.disabled = false;
      }
    } }, 'Send feedback');
    message.addEventListener('input', () => { send.disabled = !message.value.trim(); });
    const dialog = modal({
      title: 'Enjoying MyLecture?',
      width: 'min(480px, 92vw)',
      body: h('div', { class: 'review-prompt' },
        storeRatingButton({ onRated: () => { if (!message.value.trim()) void dialog.close(); } }),
        h('label', { class: 'field' }, h('span', {}, 'Send private feedback to MyLecture'), message),
        status, send),
      actions: [
        { label: 'Not now' },
        { label: 'I’ve already rated', run: async () => {
          try { await window.ml.feedback.markRated(); }
          catch { toast('Couldn’t save your preference. Please try again.', { kind: 'bad' }); return false; }
        } },
      ],
    });
  } catch (error) {
    // A feedback invitation must never prevent the app from opening.
    console.warn('Could not show the feedback invitation', error.message);
  }
}
