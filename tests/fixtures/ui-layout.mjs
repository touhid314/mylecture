import { app, BrowserWindow, protocol, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const report = process.argv[2];
app.setPath('userData', path.join(path.dirname(report), 'profile'));
const appDir = fileURLToPath(new URL('../../app/', import.meta.url));
protocol.registerSchemesAsPrivileged([{ scheme: 'mylecture', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.whenReady().then(async () => {
  protocol.handle('mylecture', request => {
    const url = new URL(request.url);
    if (url.pathname === '/layout-test') return new Response(`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="mylecture://app/css/app.css"><script src="mylecture://app/shared/timeline.js"></script><body><div id="app"><nav id="rail"></nav><main id="views"><div id="view-settings" class="view active"></div><div id="view-feedback" class="view"></div></main></div><div id="modal-root"></div><div id="toasts"></div></body>`, { headers: { 'content-type': 'text/html' } });
    return net.fetch(pathToFileURL(path.join(appDir, url.pathname.slice(1))).href);
  });
  const win = new BrowserWindow({ show: false, width: 1000, height: 640, webPreferences: { offscreen: true } });
  try {
    await win.loadURL('mylecture://app/layout-test');
    const results = [];
    for (const zoom of [1, 1.25]) {
      win.webContents.setZoomFactor(zoom);
      results.push(await win.webContents.executeJavaScript(`(async () => {
        const {SettingsView}=await import('mylecture://app/js/settings.js');
        const {FeedbackView}=await import('mylecture://app/js/feedback.js');
        const {Player}=await import('mylecture://app/js/player.js');
        const {openAddVoice}=await import('mylecture://app/js/voice-add.js');
        const {maybeShowReviewPrompt}=await import('mylecture://app/js/review-prompt.js');
        const {popMenu}=await import('mylecture://app/js/ui.js');
        const wait=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        let storeReviews=0;const feedbackMessages=[];
        window.ml={tts:{onStatus:()=>()=>{}},feedback:{claimReviewPrompt:async()=>true,openStoreReview:async()=>{storeReviews++;},send:async message=>{feedbackMessages.push(message);}}};
        const settingsRoot=document.querySelector('#view-settings'), feedbackRoot=document.querySelector('#view-feedback');
        document.querySelector('#modal-root').replaceChildren();settingsRoot.replaceChildren();feedbackRoot.replaceChildren();
        settingsRoot.classList.add('active');feedbackRoot.classList.remove('active');
        const state={settings:{voiceEngine:'kokoro',voiceSpeed:1},info:{platform:'win32'}};
        const settings=new SettingsView(settingsRoot,{state});
        const voiceChecks=[];
        const fits=(outer,inner)=>{const a=outer.getBoundingClientRect(),b=inner.getBoundingClientRect();return b.left>=a.left-1&&b.right<=a.right+1&&b.top>=a.top-1&&b.bottom<=a.bottom+1;};
        for(const engine of ['kokoro','omnivoice']) {
          state.settings.voiceEngine=engine;
          settings.wrap.replaceChildren(settings._voiceCard());await wait();
          voiceChecks.push([...settings.wrap.querySelectorAll('.voice-engines button')].every(b=>[...b.querySelectorAll('span')].every(s=>fits(b,s))));
        }
        settingsRoot.classList.remove('active');feedbackRoot.classList.add('active');
        const feedback=new FeedbackView(feedbackRoot,{state});await wait();feedback.sendBtn.scrollIntoView();await wait();
        const button=feedback.sendBtn.getBoundingClientRect();
        const sendReachable=['auto','scroll'].includes(getComputedStyle(feedbackRoot).overflowY)&&button.bottom<=innerHeight+1&&button.top>=0;
        const noPrivateStars=!feedback.form.querySelector('.fb-store-stars');
        const storeStars=[...feedbackRoot.querySelectorAll('.fb-store-stars > span')];
        for(const star of storeStars) { star.click();await wait(); }
        const isHollow=star=>getComputedStyle(star,'::before').content.includes('☆');
        const ratingGoesToStoreOnly=storeStars.length===5&&storeStars.every(isHollow)&&storeReviews===5&&feedbackMessages.length===0;
        feedback.setKind('bug');feedback.message.value='The export button needs attention.';feedback.message.dispatchEvent(new Event('input'));
        feedback.sendBtn.click();await wait();
        const privateMessage=feedbackMessages[0];
        const macRoot=document.createElement('div');new FeedbackView(macRoot,{state:{...state,info:{platform:'darwin'}}});
        const nonWindowsHasOnlyPrivate=!macRoot.querySelector('.fb-store-card')&&!!macRoot.querySelector('.fb-card');
        feedbackRoot.classList.remove('active');settingsRoot.classList.add('active');settings.wrap.replaceChildren();
        const player=new Player();player.el.style.width='220px';player.el.style.height='180px';settings.wrap.append(player.el);await wait();
        const playerControlsFit=[...player.bar.querySelectorAll('button')].every(b=>fits(player.el,b));player.destroy();
        void openAddVoice();await wait();
        const transcript=document.querySelector('textarea[aria-label="What is said in the recording"]');
        const transcriptLines=transcript.clientHeight/parseFloat(getComputedStyle(transcript).lineHeight);
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
        await maybeShowReviewPrompt({info:{platform:'win32'}});await wait();
        const modal=document.querySelector('.modal');
        const reviewActionsFit=[...modal.querySelectorAll('button')].every(b=>fits(modal,b));
        const popupStars=[...modal.querySelectorAll('.fb-store-stars > span')];
        popupStars[0]?.click();await wait();
        const popupRating=popupStars.length===5&&popupStars.every(isHollow)&&storeReviews===6&&feedbackMessages.length===1;
        const message=modal.querySelector('textarea');
        const send=modal.querySelector('.review-prompt .primary');
        const emptyDisabled=send.disabled;
        message.value='  The popup could be improved.  ';message.dispatchEvent(new Event('input'));
        send.click();await wait();
        const popupMessage=emptyDisabled&&!modal.isConnected&&feedbackMessages[1];
        const anchor=document.createElement('button');anchor.textContent='Open menu';document.body.append(anchor);
        popMenu(anchor,[{text:'One',run:()=>{}}]);
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
        const escapeClosesMenu=!document.querySelector('.menu')&&document.activeElement===anchor;anchor.remove();
        return {zoom:${zoom},voiceChecks,sendReachable,playerControlsFit,transcriptLines,reviewActionsFit,escapeClosesMenu,noPrivateStars,ratingGoesToStoreOnly,privateMessage,nonWindowsHasOnlyPrivate,popupRating,popupMessage};
      })()`));
    }
    fs.writeFileSync(report, JSON.stringify({ results }));app.exit(0);
  } catch (error) {
    fs.writeFileSync(report, JSON.stringify({ error: String(error.stack || error) }));app.exit(1);
  }
});
