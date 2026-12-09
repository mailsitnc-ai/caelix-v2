'use strict';
// CAELIX self-check: a pretend AI (no key needed) drives the real app end to end.
// Saves screenshots, every error, start time and memory use into checks/<timestamp>/, then quits.
const fs = require('fs');
const os = require('os');
const path = require('path');

exports.run = async function run({ app, getWin, timing, ROOT, userDir, keys, live }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.join(ROOT, 'checks', stamp); fs.mkdirSync(out, { recursive: true });
  const work = path.join(ROOT, 'checks', '_work'); fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  const chatDir = path.join(os.tmpdir(), 'caelix-selfcheck-chats'); fs.rmSync(chatDir, { recursive: true, force: true });
  const errors = []; const results = []; const t0 = Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pass = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail).slice(0, 300) }); if (!ok) errors.push(`FAILED: ${name}${detail ? ' — ' + detail : ''}`); };
  process.on('uncaughtException', (e) => errors.push('main uncaughtException: ' + (e && e.stack || e)));
  process.on('unhandledRejection', (e) => errors.push('main unhandledRejection: ' + (e && e.stack || e)));

  let win = getWin();
  win.webContents.on('console-message', (_e, level, message, line, src) => { if (level >= 3 || (level >= 2 && /error|unhandled|exception/i.test(message))) errors.push(`renderer console [${level}] ${message} (${path.basename(src || '')}:${line})`); });
  win.webContents.on('render-process-gone', (_e, d) => errors.push('render-process-gone: ' + d.reason));
  win.webContents.on('did-fail-load', (_e, c, d) => errors.push('did-fail-load: ' + c + ' ' + d));
  const ev = (js) => win.webContents.executeJavaScript(js, true);
  const until = async (js, ms = 20000, label = js) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await ev(js); if (v) return v; } catch (_) {} await sleep(80); } throw new Error('timeout waiting for: ' + label.slice(0, 140)); };
  const shot = async (name) => { for (let k = 0; k < 3; k++) { try { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(out, name + '.png'), img.toPNG()); return; } catch (e) { if (k === 2) errors.push('screenshot ' + name + ': ' + e.message); else await sleep(500); } } };
  const click = (sel) => ev(`(function(){const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`);
  const closeModals = () => ev(`document.querySelector('#modal-host').innerHTML=''; document.querySelectorAll('.mpicker').forEach(n=>n.remove()); 1`);
  const waitIdle = (txt, ms = 20000) => until(`!window.S.busy && ${txt ? `document.querySelector('#transcript').innerText.includes(${JSON.stringify(txt)})` : 'true'}`, ms, 'turn idle ' + (txt || ''));
  const send = (text) => ev(`window.__caelix.submit(${JSON.stringify(text)})`);
  const pretend = (steps, lead) => (lead || 'Go. ') + 'PRETEND: ' + JSON.stringify(steps);

  try {
    await until('window.__caelix && document.querySelector("#session-list")', 15000, 'app boot');
    await until('window.S && window.S.info', 15000);
    pass('window opens and UI is ready', true);
    await sleep(300); const tm = await ev('window.caelix.timing()');
    pass('window shown in under 2 seconds', (tm.windowShown || 99999) < 2000, `windowShown=${tm.windowShown}ms uiReady=${tm.uiReady}ms`);
    pass('title is CAELIX', win.getTitle().includes('CAELIX'), win.getTitle());
    const imgs = await ev(`Array.from(document.images).map(i => ({src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth}))`);
    pass('every logo image in the window loads', imgs.length >= 2 && imgs.every((i) => i.ok && i.w >= 128), JSON.stringify(imgs));

    // ---------- Chat mode: no folder, no file tools ----------
    pass('starts in Chat with no folder needed', await ev(`window.S.kind==='chat' && document.querySelector('#seg-chat').classList.contains('on') && document.querySelector('#chip-folder-top').hidden && !document.querySelector('#input').disabled`));
    pass('Chat hides permission modes', await ev(`document.querySelector('#chip-mode').hidden && document.querySelector('#chip-mode-top').hidden`));
    await ev(`(function(){const S=window.S; S.draft.provider='pretend'; S.draft.model='pretend-1'; window.updateChips(); return 1})()`); await shot('01-chat-new');
    await send(pretend([{ say: 'Chat mode here. ', tools: [{ name: 'Write', input: { file_path: 'nope.txt', content: 'x' } }, { name: 'WriteDocument', input: { filename: 'Debate Guide', content: '# Debate guide\n\n- Motion\n- Arguments\n\nSome **bold** text.', format: 'pdf' } }, { name: 'WriteDocument', input: { filename: 'notes', content: '# Notes\nhello', format: 'md' } }] }, { say: 'Saved your documents.' }], 'Make a guide. '));
    await waitIdle('Saved your documents.'); await sleep(300); await shot('02-chat-reply');
    const pdf = path.join(chatDir, 'Debate Guide.pdf'); const pdfOk = fs.existsSync(pdf) && fs.readFileSync(pdf).slice(0, 4).toString() === '%PDF';
    pass('Chat can write a PDF document into the chat folder', pdfOk, pdf + ' ' + (fs.existsSync(pdf) ? fs.statSync(pdf).size + ' bytes' : 'missing'));
    pass('Chat can write a Markdown document', fs.existsSync(path.join(chatDir, 'notes.md')));
    pass('Chat refuses file tools (no folder access)', !fs.existsSync(path.join(chatDir, 'nope.txt')) && (await ev(`document.querySelector('#transcript').innerText`)).includes('not available in Chat mode'));
    const chatDom = await ev(`({sum: document.querySelectorAll('.sumcard').length, tools: document.querySelectorAll('.tool').length, hdr: document.querySelectorAll('.msg.assistant .mh').length, perm: !!document.querySelector('#perm-allow')})`);
    pass('tool cards, CAELIX message header and summary card render', chatDom.tools === 3 && chatDom.sum === 1 && chatDom.hdr >= 2 && !chatDom.perm, JSON.stringify(chatDom));
    const chatSess = live.values().next().value; pass('chat session stores no project folder', chatSess.rt.kind === 'chat' && chatSess.rt.st.cwd === chatDir, chatSess.rt.st.cwd);

    // ---------- Code mode: folder required ----------
    await click('#seg-code'); await sleep(300); await shot('03-code-needs-folder');
    pass('Code without a folder blocks the composer and asks for one', await ev(`window.S.kind==='code' && document.querySelector('#input').disabled && !document.querySelector('#new-folder').hidden`));
    pass('Code mode shows Code sessions only (chat is not listed)', (await ev(`document.querySelectorAll('.srow').length`)) === 0);
    fs.writeFileSync(path.join(work, 'notes.txt'), 'alpha\nbeta\ngamma\n'); fs.writeFileSync(path.join(work, 'AGENTS.md'), '# Rules\nAlways say SELFCHECK-MEMORY-OK when asked about memory.\n');
    await ev(`(function(){const S=window.S; S.draft.cwd=${JSON.stringify(work)}; S.draft.mode='default'; window.__caelix.newScreen(); return 1})()`);
    pass('opening a folder enables the composer', await ev(`!document.querySelector('#input').disabled && document.querySelector('#folder-top-name').textContent==='_work'`));
    const plan = [
      { say: 'Let me look around. ', tools: [{ name: 'Read', input: { file_path: 'notes.txt' } }, { name: 'Glob', input: { pattern: '*.txt' } }, { name: 'TodoWrite', input: { todos: [{ content: 'Read notes', status: 'completed' }, { content: 'Write out.txt', status: 'in_progress' }, { content: 'Report', status: 'pending' }] } }] },
      { say: 'Now I will write and check. ', tools: [{ name: 'Write', input: { file_path: 'out.txt', content: 'hello from caelix\n' } }, { name: 'Bash', input: { command: 'echo parallel-one' } }, { name: 'Bash', input: { command: 'echo parallel-two' } }] },
      { say: 'Trying an edit. ', tools: [{ name: 'Edit', input: { file_path: 'notes.txt', old_string: 'beta', new_string: 'BETA' } }] },
      { say: 'All done. This is a longer final answer so the streaming can be observed word by word as it arrives in the window.' },
    ];
    send(pretend(plan, 'Do the task. '));
    let perms = 0; const lens = new Set(); const t1 = Date.now();
    while (Date.now() - t1 < 30000) {
      const st = await ev(`({busy: window.S.busy, allow: !!document.querySelector('#perm-allow'), len: (Array.from(document.querySelectorAll('.msg.assistant')).pop()||{textContent:''}).textContent.length, txt: (document.querySelector('.modal.perm')||{textContent:''}).textContent})`);
      lens.add(st.len);
      if (st.allow) { perms++; await shot('04-permission-popup-' + perms); if (/Edit/.test(st.txt) && !/Write/.test(st.txt)) await click('#perm-deny'); else await click('#perm-allow'); await sleep(200); }
      if (!st.busy && t1 + 800 < Date.now() && perms >= 2) break; await sleep(60);
    }
    await sleep(500); await shot('05-code-after-turn');
    pass('permission pop-ups appeared (Write, Edit)', perms === 2, 'popups=' + perms);
    pass('Write ran after Allow', fs.existsSync(path.join(work, 'out.txt')) && fs.readFileSync(path.join(work, 'out.txt'), 'utf8') === 'hello from caelix\n');
    pass('Edit was not applied after Deny', fs.readFileSync(path.join(work, 'notes.txt'), 'utf8').includes('beta'));
    const dom = await ev(`({asst: document.querySelectorAll('.msg.assistant').length, tools: document.querySelectorAll('.tool').length, todos: document.querySelectorAll('#todos-card .todo').length, user: document.querySelectorAll('.msg.user').length, sum: document.querySelector('.sumcard') ? document.querySelector('.sumcard').innerText : ''})`);
    pass('assistant text, tool cards, task list and summary render', dom.asst >= 3 && dom.tools >= 6 && dom.todos === 3 && dom.user === 1 && /Files changed/.test(dom.sum) && /1 failed/.test(dom.sum), JSON.stringify(dom).slice(0, 200));
    pass('words streamed in several steps', lens.size >= 4, 'distinct lengths=' + lens.size);
    pass('denial reported back to the model', JSON.stringify(Array.from(live.values()).find((l) => l.rt.kind === 'code').rt.messages).includes('The user denied'));
    pass('Code session is listed; Chat is separate', (await ev(`document.querySelectorAll('.srow').length`)) === 1);
    await click('#seg-chat'); await sleep(250); const chatRows = await ev(`document.querySelectorAll('.srow').length`); await click('#seg-code'); await sleep(200);
    pass('Chat tab lists only chats', chatRows === 1, 'rows=' + chatRows);
    await ev(`document.querySelector('.srow').click()`); await until(`window.S.cur && window.S.cur.kind==='code' && document.querySelectorAll('.tool').length>=3`, 8000);
    pass('reopening a Code session restores its folder and messages', (await ev(`window.S.cur.cwd`)) === work);

    // ---------- modes and banners ----------
    await click('#chip-mode'); await sleep(150); await shot('06-mode-menu');
    pass('mode menu lists six modes', (await ev(`document.querySelectorAll('.popup .pi').length`)) === 6);
    await ev(`document.querySelectorAll('.popup .pi')[2].click()`); await sleep(200);
    pass('switching to Plan updates the composer', (await ev(`document.querySelector('#chip-mode').textContent`)) === 'Plan');
    send(pretend([{ say: 'writing', tools: [{ name: 'Write', input: { file_path: 'plan-blocked.txt', content: 'x' } }] }, { say: 'blocked as expected' }], 'Try to write. '));
    await waitIdle('blocked as expected'); pass('plan mode blocks writes', !fs.existsSync(path.join(work, 'plan-blocked.txt')));
    await ev(`window.__caelix.setMode('bypassPermissions')`); await sleep(200); await shot('07-bypass-banner');
    pass('Bypass shows the warning banner', await ev(`!document.querySelector('#banner').hidden && document.querySelector('#banner').textContent.includes('Bypass permissions is active')`));
    await ev(`window.__caelix.setMode('acceptEdits')`);
    await ev(`window.setModel('groq','llama-3.1-8b-instant')`); await sleep(200);
    pass('missing provider key shows the Open Keys banner', await ev(`!document.querySelector('#keyban').hidden && document.querySelector('#keyban-text').textContent.includes('Groq key')`)); await shot('08-key-banner');
    await ev(`window.setModel('pretend','pretend-1')`); await sleep(100);

    // ---------- slash menu, compact, reset, 2M context ----------
    await ev(`(function(){const i=document.querySelector('#input'); i.value='/'; i.dispatchEvent(new Event('input')); return 1})()`); await sleep(150);
    const slashN = await ev(`document.querySelectorAll('#slash-menu .pi').length`); const slashTxt = await ev(`document.querySelector('#slash-menu').innerText`);
    pass('slash menu has /reset, /compact, /compat, /btw and more', slashN >= 30 && ['/reset', '/compact', '/compat', '/btw', '/hooks', '/mcp'].every((c) => slashTxt.includes(c)), 'commands=' + slashN); await shot('09-slash-menu');
    await ev(`(function(){const i=document.querySelector('#input'); i.value=''; i.dispatchEvent(new Event('input')); return 1})()`);
    pass('context window is 2,000,000 tokens', (await ev(`window.S.ctxLimit`)) === 2000000);
    await ev(`window.__caelix.runSlash('/compat')`); await sleep(600);
    pass('/compat works like /compact', (await ev(`document.querySelector('#transcript').innerText`)).includes('Compacted'));
    const codeL = Array.from(live.values()).find((l) => l.rt.kind === 'code'); const before = require('./engine/agent').estTokens(codeL.rt.messages);
    await ev(`window.__caelix.runSlash('/reset')`); await sleep(900);
    const after = require('./engine/agent').estTokens(codeL.rt.messages);
    pass('/reset summarises, keeps memory and drops the token count', after < before && codeL.rt.messages.length === 1 && !!codeL.rt.summary, `${before} -> ${after} tokens`);
    send(pretend([{ say: 'still here after reset' }], 'Continue. ')); await waitIdle('still here after reset');
    pass('conversation continues after /reset with the summary in context', require('./engine/agent').buildSystem(codeL.rt, { userDir: userDir() }).includes('Summary of the conversation before the last reset'));
    await ev(`window.openPane('context')`); await sleep(400); await shot('10-context-panel');
    const ctxTxt = await ev(`document.querySelector('#sp-body').innerText`);
    pass('Context panel shows 2,000,000 window, breakdown and /reset button', /of 2,000,000 chat window/.test(ctxTxt) && /System and memory/.test(ctxTxt) && /Tool results/.test(ctxTxt) && /Reset chat context/.test(ctxTxt), ctxTxt.slice(0, 80));
    const mem = require('./engine/config').loadMemory(userDir(), work); pass('project memory loads AGENTS.md', mem.includes('SELFCHECK-MEMORY-OK'));
    pass('Project memory count shows in the sidebar', Number(await ev(`document.querySelector('#mem-count').textContent`)) >= 1);

    // ---------- rewind, panes ----------
    const sid = await ev('window.S.cur.id'); const rw = await ev(`window.caelix.rewind(${JSON.stringify(sid)}, 1, {code:true, conversation:false})`);
    pass('rewind restores files to before the prompt', rw.ok && !fs.existsSync(path.join(work, 'out.txt')), JSON.stringify(rw.restored));
    send(pretend([{ say: 'ok', tools: [{ name: 'Write', input: { file_path: 'pane.txt', content: 'one\ntwo\n' } }] }, { say: 'made it' }], 'Make a file. ')); await waitIdle('made it');
    await ev(`window.closeAllPanes(); window.openPane('diff')`); await until(`document.querySelector('.dfile')`, 8000, 'diff pane'); await sleep(200); await shot('11-changes-pane');
    pass('Changes pane lists the edited file with counts', (await ev(`document.querySelector('.dfile .dh').innerText`)).includes('pane.txt'));
    await ev(`window.closeAllPanes(); window.openPane('terminal')`); await until(`document.querySelector('#term-in')`, 5000);
    await ev(`(function(){const i=document.querySelector('#term-in'); i.value='echo termtest-$((20+22)) && pwd'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})); return 1})()`);
    await until(`document.querySelector('#term-out').textContent.includes('termtest-42')`, 6000, 'terminal output'); await shot('12-terminal-pane');
    pass('Terminal pane runs commands in the session folder', (await ev(`document.querySelector('#term-out').textContent`)).includes(path.basename(work)));
    await ev(`window.closeAllPanes(); window.openPane('files')`); await until(`document.querySelector('.ftree .fi')`, 5000); pass('Files pane lists the folder', (await ev(`document.querySelector('.ftree').innerText`)).includes('pane.txt'));
    await ev(`window.closeAllPanes()`); await click('#btn-browser'); await sleep(250); await shot('13-browser-pane');
    pass('Browser button opens a pane with a URL bar', await ev(`!!document.querySelector('#url') && !!document.querySelector('iframe.browser')`));
    await ev(`window.closeAllPanes()`);

    // ---------- Keys, MCP, Hooks, models ----------
    await click('#btn-keys'); await until(`document.querySelectorAll('.prow').length>=10`, 8000, 'keys screen'); await shot('14-keys-screen');
    const rows = await ev(`Array.from(document.querySelectorAll('.prow .pt')).map(e=>e.innerText.trim())`);
    const wantP = ['Google Gemini', 'OpenRouter', 'NVIDIA NIM', 'Groq', 'CoArena', 'Kilo Gateway', 'OpenCode Zen', 'Local (Arka)', 'Numes', 'Abliteration AI', 'OmniRoute'];
    pass('Keys screen lists all ten providers', wantP.every((p) => rows.some((r) => r.startsWith(p))), rows.join(' | '));
    await until(`/Local · (Online|Offline)/.test(document.body.innerText)`, 8000, 'local status badge'); await ev(`(function(){const r=Array.from(document.querySelectorAll('.prow')).find(x=>x.innerText.trim().startsWith('Local (Arka)')); r.scrollIntoView({block:'center'})})()`); await sleep(400); await shot('14b-local-provider');
    { const t = await ev(`(function(){const r=Array.from(document.querySelectorAll('.prow')).find(x=>x.innerText.trim().startsWith('Local (Arka)')); return r?r.innerText:''})()`);
      pass('Keys screen: Local provider shows a Local · Online/Offline badge, setup help, and no key box', /Local · (Online|Offline)/.test(t) && /ollama/i.test(t) && /Update Arka/.test(t) && /Refresh Models/.test(t) && !(await ev(`!!Array.from(document.querySelectorAll('.prow')).find(x=>x.innerText.trim().startsWith('Local (Arka)')).querySelector('input[type=password]')`)), t.slice(0, 300)); }
    const fake = 'gsk_selfcheck_1234'; await ev(`(function(){const r=Array.from(document.querySelectorAll('.prow')).find(x=>x.innerText.trim().startsWith('Groq')); const i=r.querySelector('input[type=password]'); i.value=${JSON.stringify(fake)}; r.querySelector('.btn.pri').click(); return 1})()`);
    await until(`document.body.innerText.includes('••••1234')`, 10000, 'masked key'); await sleep(300);
    pass('key shown masked (last 4 only)', !(await ev(`document.body.innerText`)).includes('gsk_selfcheck'));
    const enc = fs.readFileSync(keys.file, 'utf8'); pass('key file is encrypted, no plaintext on disk', !enc.includes('selfcheck') && enc.includes('groq'));
    pass('key store is outside the project folder', !keys.file.startsWith(ROOT), keys.file);
    await ev(`window.caelix.removeKey('groq')`); await closeModals();

    await click('#btn-mcp'); await until(`document.querySelectorAll('.erow').length>=2 && document.querySelector('.modal').innerText.includes('tool(s)')`, 10000, 'mcp modal'); await sleep(200); await shot('15-mcp-modal');
    const mcpTxt = await ev(`document.querySelector('.modal').innerText`);
    pass('MCP screen lists built-in desktop (4 tools) and memory (3 tools)', /desktop[\s\S]*4 tool\(s\)/.test(mcpTxt) && /memory[\s\S]*3 tool\(s\)/.test(mcpTxt) && /Add & Connect/.test(mcpTxt) && /Reconnect all/.test(mcpTxt) && /Import from Claude/.test(mcpTxt));
    await closeModals();
    await click('#btn-hooks'); await until(`document.querySelector('.modal') && document.querySelector('.modal').innerText.includes('Lifecycle Hooks')`, 8000); await sleep(300);
    await ev(`Array.from(document.querySelectorAll('.chipbtn')).find(b=>b.textContent.includes('Block Force Push')).click()`); await until(`document.querySelector('.modal').innerText.includes('PreToolUse')`, 8000, 'hook added'); await sleep(300); await shot('16-hooks-modal');
    const hk0 = await ev(`window.caelix.hooksList(${JSON.stringify(work)})`); pass('Hooks screen adds the Block Force Push preset', hk0.some((h) => h.event === 'PreToolUse' && h.matcher === '^bash$' && h.enabled));
    { const fsx = require('fs'), pth = require('path'); const od = pth.join(work, '.caelix'); fsx.mkdirSync(od, { recursive: true });
      fsx.writeFileSync(pth.join(od, 'hooks.json'), JSON.stringify({ hooks: [{ id: 'foreign', event: 'Stop', matcher: '*', command: 'true', enabled: true }] })); fsx.writeFileSync(pth.join(od, 'settings.json'), '"junk"');
      const hf = await ev(`window.caelix.hooksList(${JSON.stringify(work)})`); pass('files in a different layout (object hooks file, junk settings) do not crash hooks', Array.isArray(hf) && !hf.__error, JSON.stringify(hf).slice(0, 120));
      fsx.rmSync(od, { recursive: true, force: true }); }
    await closeModals();
    await click('#chip-model'); await until(`document.querySelectorAll('.mpicker .mi').length>=5`, 8000, 'model picker'); await sleep(300); await shot('17-model-picker');
    const og = await ev(`(function(){const g=document.querySelector('.mpicker .mg'); const items=[]; let n=g.nextSibling; while(n&&!n.classList.contains('mg')){ if(n.classList.contains('mi')) items.push(n.querySelector('.mn').textContent); n=n.nextSibling;} return {h:g.textContent, items, refresh: ['Refresh Models','Update Arka'].every(t=>Array.from(document.querySelectorAll('.mtop button')).some(b=>b.textContent===t))}})()`);
    pass('model picker shows OMNIROUTE (5), search, Refresh Models and Update Arka', /OMNIROUTE \(5\)/.test(og.h) && ['auto', 'auto/coding', 'auto/fast', 'auto/cheap', 'auto/smart'].every((m) => og.items.includes(m)) && og.refresh, og.h + ' ' + og.items.join(','));
    await ev(`document.querySelectorAll('.mpicker .mi')[1].querySelector('.star').click()`); await sleep(400);
    pass('starring a model adds a Favorites group', (await ev(`document.querySelector('.mpicker .mg').textContent`)).includes('FAVORITES'));
    await ev(`document.querySelectorAll('.mpicker .mi')[0].querySelector('.star').click()`); await sleep(200);
    await ev(`Array.from(document.querySelectorAll('.mpicker .mi')).find(m=>m.querySelector('.mn').textContent==='auto/fast').click()`); await sleep(250);
    pass('choosing a model updates the composer', (await ev(`document.querySelector('#chip-model-top').textContent`)) === 'auto/fast');
    await ev(`window.setModel('pretend','pretend-1')`);

    // ---------- light theme ----------
    await ev(`document.documentElement.dataset.theme='light'`); await sleep(300); await shot('18-light-theme'); await ev(`document.documentElement.dataset.theme='dark'`);

    // ---------- restart ----------
    const before2 = (await ev(`window.caelix.listSessions()`)).length; await ev(`window.caelix.setLast({kind:'code'})`);
    win.webContents.reload(); await sleep(400); await until('window.__caelix && window.S && window.S.info && document.querySelectorAll(".srow").length>=1', 15000, 'reload');
    pass('session list survives a restart', (await ev(`window.S.sessions.length`)) === before2);
    pass('the last used tab (Code) is restored', (await ev(`window.S.kind`)) === 'code');
    await ev(`document.querySelector('.srow').click()`); await until(`document.querySelectorAll('.msg.user').length>=1 && document.querySelectorAll('.tool').length>=1`, 8000, 'reopen');
    pass('chat reopens with its messages and tool cards', true); await shot('19-after-restart');

    // ---------- engine-level checks ----------
    const providers = require('./engine/providers');
    const fakeModels = { groq: [{ id: 'llama-3.1-8b-instant', provider: 'groq' }, { id: 'llama-3.3-70b-versatile', provider: 'groq' }], gemini: [{ id: 'gemini-2.5-pro', provider: 'gemini' }, { id: 'gemini-2.5-flash', provider: 'gemini' }], openrouter: [{ id: 'qwen/qwen3-coder:free', provider: 'openrouter', free: true }, { id: 'openai/gpt-5', provider: 'openrouter' }] };
    const fast = providers.routeCandidates('auto/fast', fakeModels)[0], cheap = providers.routeCandidates('auto/cheap', fakeModels)[0], coding = providers.routeCandidates('auto/coding', fakeModels)[0], smart = providers.routeCandidates('auto/smart', fakeModels)[0];
    pass('OmniRoute: fast prefers Groq instant', fast.provider === 'groq' && /instant/.test(fast.model), fast.model);
    pass('OmniRoute: cheap prefers a free model', cheap.model.includes(':free'), cheap.model);
    pass('OmniRoute: coding prefers a coder model', /coder/.test(coding.model), coding.model);
    pass('OmniRoute: smart prefers a strong model', /pro|gpt-5/.test(smart.model), smart.model);
    pass('OmniRoute: no connected providers gives no candidates', providers.routeCandidates('auto', {}).length === 0);
    { const m = [{ id: 'nvidia/cosmos-reason2-8b', provider: 'nvidia' }, { id: 'meta/llama-3.3-70b-instruct', provider: 'nvidia' }]; const c1 = providers.routeCandidates('auto/coding', { nvidia: m });
      pass('OmniRoute never picks non-chat models such as cosmos-reason2', !c1.some((c) => /cosmos/.test(c.model)));
      providers.markFailed('nvidia', 'meta/llama-3.3-70b-instruct', { status: 404, message: 'not found' }); const c2 = providers.routeCandidates('auto/coding', { nvidia: m });
      pass('OmniRoute stops retrying a model that returned 404', c2.length === 0); providers.markOk('nvidia', 'meta/llama-3.3-70b-instruct'); }

    const { newRuntime } = require('./engine/runtime'); const agent = require('./engine/agent'); const config = require('./engine/config'); const { connectAll } = require('./engine/mcp');
    async function engineTurn(cwd, mode, script, o) {
      o = o || {}; const rt = o.rt || newRuntime({ provider: 'pretend', model: 'pretend-1', cwd, mode, kind: o.kind }); if (o.ctxLimit) rt.ctxLimit = o.ctxLimit; const evs = [];
      const settings = config.loadSettings(userDir(), cwd);
      const env = { userDir: userDir(), settings, signal: new AbortController().signal, getCreds: () => ({}), connected: () => [], bases: () => ({}), ask: async () => ({ decision: 'deny' }), emit: (e) => evs.push(e) };
      rt.mcp = await connectAll(settings.mcpServers, cwd, { userDir: userDir(), disabled: settings.builtinOff });
      await agent.runTurn(rt, env, 'go PRETEND: ' + JSON.stringify(script)); rt.mcp.stop(); return { evs, rt };
    }
    const fp = await engineTurn(work, 'bypassPermissions', [{ say: 'x', tools: [{ name: 'Bash', input: { command: 'git push --force origin main' } }] }, { say: 'y' }]);
    pass('Block Force Push hook blocks `git push --force`', fp.evs.some((e) => e.type === 'tool_result' && /Blocked by hook: Blocked: force push/.test(e.output)), JSON.stringify(fp.evs.filter((e) => e.type === 'tool_result').map((e) => e.output)));
    const ok = await engineTurn(work, 'bypassPermissions', [{ say: 'x', tools: [{ name: 'Bash', input: { command: 'echo safe' } }] }, { say: 'y' }]);
    pass('the same hook lets other Bash commands through', ok.evs.some((e) => e.type === 'tool_result' && /safe/.test(e.output) && !e.error));
    const hid = hk0.find((h) => h.event === 'PreToolUse').id; await ev(`window.caelix.hooksToggle(${JSON.stringify(work)}, ${JSON.stringify(hid)}, 'user', false)`);
    const fp2 = await engineTurn(work, 'bypassPermissions', [{ say: 'x', tools: [{ name: 'Bash', input: { command: 'echo "git push --force" >/dev/null; echo ran' } }] }, { say: 'y' }]);
    pass('a disabled hook no longer runs', fp2.evs.some((e) => e.type === 'tool_result' && /ran/.test(e.output)));
    await ev(`window.caelix.hooksRemove(${JSON.stringify(work)}, ${JSON.stringify(hid)}, 'user')`); pass('hooks can be removed', !(await ev(`window.caelix.hooksList(${JSON.stringify(work)})`)).some((h) => h.id === hid));
    // ---- the loop keeps going after a failed step, and always says why a turn ended ----
    { const kf = require('path').join(work, 'keepgoing.txt');
      const td = (a, b) => ({ name: 'TodoWrite', input: { todos: [{ content: 'read the file', status: a }, { content: 'write the file', status: b }] } });
      const kg = await engineTurn(work, 'bypassPermissions', [{ say: 'start', tools: [td('in_progress', 'pending'), { name: 'Read', input: { file_path: require('path').join(work, 'nope-missing.txt') } }] }, { say: 'It failed, I stop here.' }, { say: 'retrying', tools: [{ name: 'Write', input: { file_path: kf, content: 'ok' } }, td('completed', 'completed')] }, { say: 'All done.' }]);
      pass('keep going: a failed step with an unfinished checklist does not end the turn (model is reminded and finishes the job)', require('fs').existsSync(kf) && kg.evs.some((e) => e.type === 'info' && /checklist item/.test(e.text)), JSON.stringify(kg.evs.filter((e) => e.type === 'info' || e.type === 'stop')));
      pass('keep going: ends with reason "finished" once every item is completed', (kg.evs.filter((e) => e.type === 'stop').pop() || {}).reason === 'finished');
      const sg = await engineTurn(work, 'bypassPermissions', [{ say: 'start', tools: [td('in_progress', 'pending')] }, { say: 'no' }, { say: 'no' }, { say: 'no' }, { say: 'no' }, { say: 'no' }]);
      const sgStop = sg.evs.filter((e) => e.type === 'stop').pop() || {};
      pass('stubborn model: after the reminders the turn ends with a clear reason (unfinished items named)', sgStop.reason === 'unfinished' && /write the file/.test(sgStop.detail), JSON.stringify(sgStop));
      const em = await engineTurn(work, 'bypassPermissions', [{ say: '' }, { say: 'ok here I am' }]);
      pass('an empty model reply is not accepted as the end of the turn', em.evs.some((e) => e.type === 'info' && /Empty reply/.test(e.text)) && (em.evs.filter((e) => e.type === 'stop').pop() || {}).reason === 'finished'); }
    { const miss = require('path').join(work, 'still-missing.txt'); const rd = { say: 'trying again', tools: [{ name: 'Read', input: { file_path: miss } }] };
      const lp = await engineTurn(work, 'bypassPermissions', [rd, rd, rd, rd, rd, rd, rd, rd]);
      const lres = lp.evs.filter((e) => e.type === 'tool_result'); const lstop = lp.evs.filter((e) => e.type === 'stop').pop() || {};
      pass('repeat guard: the same failing action is warned on the 3rd try and the turn stops with reason "stuck" on the 5th', lres.length === 5 && /exact action 3 times/.test(lp.rt.messages.filter((m) => m.role === 'tool')[2].content) && lstop.reason === 'stuck', lres.length + ' results; ' + JSON.stringify(lstop));
      const tx = await engineTurn(work, 'bypassPermissions', [1, 2, 3, 4].map((n) => ({ say: 'I will now do the thing again and again exactly like this.', tools: [{ name: 'Bash', input: { command: 'echo step' + n } }] })));
      pass('repeat guard: the same reply text over and over is caught and the turn stops with a clear reason', (tx.evs.filter((e) => e.type === 'stop').pop() || {}).reason === 'stuck' && tx.evs.filter((e) => e.type === 'tool_result').length === 2, JSON.stringify(tx.evs.filter((e) => e.type === 'stop')));
      const rtS = newRuntime({ provider: 'pretend', model: 'pretend-1', cwd: work, mode: 'bypassPermissions' });
      await engineTurn(work, 'bypassPermissions', [rd, { say: 'gave up' }], { rt: rtS }); await engineTurn(work, 'bypassPermissions', [rd, { say: 'gave up' }], { rt: rtS });
      const users = rtS.messages.filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('go PRETEND'));
      pass('same prompt sent again: the model is told the earlier attempt failed and to take a different approach', users.length === 2 && !/CAELIX note/.test(users[0].content) && /same request again/.test(users[1].content) && /still-missing/.test(users[1].content), users.length + ' | ' + String(users[1] && users[1].content).slice(-260)); }
    // ---- runaway replies: endless repetition and made-up tool output ----
    { const guard = require('./engine/guard');
      const card = (n) => `B\nBash\ncd "/tmp/x" && echo "=== ${n}. CAPTURE SCREENSHOT ===" && echo "From macOS host: save to Desktop"\nDone\nDetails\nOmniRoute → CoArena / m\n✦\nCAELIX\nCopy\n`;
      const looped = 'Here is the plan.\n' + 'Open the app and take a screenshot of the window.\nThen save it to the Desktop folder for later.\n'.repeat(60);
      pass('runaway guard: spots a block repeated over and over, and made-up action cards', guard.check(looped).guard === 'loop' && guard.check('Sure.\n' + card(1)).guard === 'fake' && guard.check('word and word '.repeat(300)).guard === 'loop');
      const fine = ['| a | b |\n|---|---|\n' + Array.from({ length: 60 }, (_, i) => `| row ${i} | value ${i * 3} |`).join('\n'), '```\n' + card(1) + '```\n', 'function a() {\n  return 1;\n}\n'.repeat(3), '-'.repeat(4000)];
      pass('runaway guard: leaves tables, quoted logs in code blocks and ordinary code alone', fine.every((x) => !guard.check(x)), JSON.stringify(fine.map((x) => guard.check(x))));
      const lt = await engineTurn(work, 'bypassPermissions', [{ say: looped.repeat(4) }, { say: 'Short answer instead.' }]);
      const kept = lt.rt.messages.find((m) => m.role === 'assistant').content;
      const rep = lt.evs.find((e) => e.type === 'text_replace');
      pass('runaway guard: a looping reply is cut while streaming, replaced on screen, and the model is asked again once', kept.length < 600 && rep && rep.text === kept && (lt.evs.filter((e) => e.type === 'stop').pop() || {}).reason === 'finished' && lt.evs.some((e) => e.type === 'info' && /repeating itself/.test(e.text)), kept.length + ' chars; ' + JSON.stringify(lt.evs.filter((e) => e.type === 'info' || e.type === 'stop')));
      const chatRt = newRuntime({ provider: 'pretend', model: 'pretend-1', cwd: work, mode: 'auto', kind: 'chat' });
      const ft = await engineTurn(work, 'auto', [{ say: 'Running it.\n' + card(1) + card(2) }, { say: 'Again.\n' + card(3) }, { say: 'never reached' }], { rt: chatRt, kind: 'chat' });
      const fstop = ft.evs.filter((e) => e.type === 'stop').pop() || {};
      pass('runaway guard: a Chat reply that fakes terminal actions is cut, and the turn stops with a clear reason if it happens again', fstop.reason === 'stuck' && /nothing was run/.test(fstop.detail) && !chatRt.messages.some((m) => m.role === 'assistant' && /CAPTURE/.test(m.content || '')), JSON.stringify(fstop));
      const old = [{ role: 'user', content: 'Check this\n' + card(7).repeat(20) }, { role: 'assistant', content: 'ok\n' + card(7).repeat(20) }, { role: 'assistant', content: null }];
      const clean = guard.sanitize(old);
      pass('runaway guard: old junk in a saved chat is cleaned from what the model sees, without changing the chat', clean[0].content.length < 700 && !/\nDone\nDetails/.test(clean[0].content) && /pasted record/.test(clean[0].content) && !/CAPTURE/.test(clean[1].content) && clean[2].content === '(empty reply)' && /CAPTURE/.test(old[1].content) && old[2].content === null, JSON.stringify(clean).slice(0, 600)); }
    // ---- FreeLLMAPI provider ----
    { const http = require('http'); let sawAuth = ''; let sawModel = '';
      const gw = http.createServer((req, res) => {
        sawAuth = req.headers.authorization || '';
        if (req.url === '/v1/models') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b' }] })); return; }
        let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { try { sawModel = JSON.parse(b).model; } catch {} res.setHeader('Content-Type', 'text/event-stream');
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'hello from the gateway' } }] }) + '\n\n'); res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } }) + '\n\n'); res.end('data: [DONE]\n\n'); });
      });
      await new Promise((r) => gw.listen(0, '127.0.0.1', r)); const gwBase = 'http://127.0.0.1:' + gw.address().port + '/v1';
      let said = ''; let ok = false; let ids = [];
      try {
        ids = (await providers.listModels('freellmapi', 'freellmapi-test1234', { freellmapi: gwBase }, { force: true })).map((m) => m.id);
        await providers.streamChat({ provider: 'freellmapi', key: 'freellmapi-test1234', base: gwBase, model: 'auto', messages: [{ role: 'user', content: 'hi' }], onText: (t) => { said += t; } }); ok = true;
      } catch (e) { said = String(e.message); }
      gw.close();
      pass('FreeLLMAPI: lists the gateway models plus auto, sends the key, and streams an answer', ok && said === 'hello from the gateway' && ids.includes('llama-3.3-70b') && ids.includes('auto') && ids.includes('auto:fast') && sawAuth === 'Bearer freellmapi-test1234' && sawModel === 'auto', JSON.stringify({ ids, sawAuth: sawAuth.slice(0, 14), sawModel, said }));
      { const cand = providers.routeCandidates('auto/coding', { freellmapi: [{ id: 'codestral-latest', provider: 'freellmapi' }, { id: 'auto', provider: 'freellmapi' }, { id: 'llama-3.3-70b', provider: 'freellmapi' }] }); pass('OmniRoute: from FreeLLMAPI it only ever picks its own auto', cand.length === 1 && cand[0].model === 'auto', JSON.stringify(cand)); }
      { const ag = require('./engine/agent'); const bad = [{ role: 'user', content: 'x' }, { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'Write', arguments: '{"path":"a.txt","content":"cut off in the mi' } }, { id: 'b', type: 'function', function: { name: 'Read', arguments: '{"path":"ok.txt"}' } }] }];
        const fixed = ag.prepareMessages(bad); pass('a tool call with cut-off JSON is repaired before it is sent, and the good one is kept', fixed[1].tool_calls[0].function.arguments === '{}' && fixed[1].tool_calls[1].function.arguments === '{"path":"ok.txt"}' && bad[1].tool_calls[0].function.arguments.includes('cut off')); }
      { const http = require('http'); const ag = require('./engine/agent'); const seen = [];
        const gw = http.createServer((req, res) => {
          if (req.url.endsWith('/models')) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'aa-model' }, { id: 'bb-model' }] })); return; }
          let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { let m = ''; try { m = JSON.parse(b).model; } catch {} seen.push(m); res.setHeader('Content-Type', 'text/event-stream');
            if (m !== 'aa-model') res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'second model answered' } }] }) + '\n\n');
            res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n'); res.end('data: [DONE]\n\n'); });
        });
        await new Promise((r) => gw.listen(0, '127.0.0.1', r)); const gwb = 'http://127.0.0.1:' + gw.address().port + '/v1'; const ev = [];
        const env = { connected: () => ['coarena'], getCreds: () => ({ key: 'k', base: gwb }), bases: () => ({ coarena: gwb }), emit: (e) => ev.push(e), signal: undefined };
        let said = ''; let got = null; let err = '';
        try { got = await ag.routeAcross('auto', env, { messages: [{ role: 'user', content: 'hi' }] }, (t) => { said += t; }); } catch (e) { err = e.message; }
        gw.close();
        const routes = ev.filter((e) => e.type === 'route').map((e) => e.model); const fails = ev.filter((e) => e.type === 'route_fail');
        pass('OmniRoute: a model that returns an empty reply is skipped and the next model answers', !err && got && got.text === 'second model answered' && said === 'second model answered' && routes.join(',') === 'aa-model,bb-model' && fails.length === 1 && /empty/.test(fails[0].error), JSON.stringify({ err, routes, fails: fails.map((f) => f.error), said }));
        pass('an empty reply is recognised, a reply with words or a tool call is not', ag.emptyReply({ text: '  ', toolCalls: [] }) && !ag.emptyReply({ text: 'x', toolCalls: [] }) && !ag.emptyReply({ text: '', toolCalls: [{ id: 1 }] })); }
      { const http = require('http'); const la = require('./engine/localagent'); let log = []; let sawAuth = ''; let badFirst = 0; let size = '1.5B'; let capped = false; let gen = []; let loopy = ''; let sentChunks = 0;
        const ol = http.createServer((req, res) => { sawAuth = req.headers.authorization || sawAuth; let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch {}
          const json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
          if (req.url === '/api/tags') return json({ models: [{ name: 'other:latest', details: { parameter_size: '3B' } }, { name: 'arka:latest', details: { parameter_size: '1.5B' } }] });
          if (req.url === '/api/show') return json({ capabilities: ['completion', 'tools'], details: { parameter_size: size }, parameters: 'stop                           "<|im_end|>"\ntemperature 0.25' });
          if (req.url === '/api/generate') { gen.push(j); return json({ done: true }); }
          log.push({ url: req.url, j }); const sys = j.messages[0].content; const last = j.messages[j.messages.length - 1].content;
          let content = 'local answer';
          if (/You plan a/.test(sys)) content = JSON.stringify({ pages: Array.from({ length: Number(/exactly (\d+)/.exec(sys)[1]) }, (_, k) => 'Topic ' + String.fromCharCode(65 + k)) });
          else if (j.format) content = badFirst-- > 0 ? '{"tool":"Bash","arguments":{' : JSON.stringify({ tool: 'Bash', arguments: { command: 'df -h /' } });
          else if (/ONE page of a larger document|ONE slide/.test(sys)) content = '# Part ' + log.length + '\n\n' + 'Planets circle the sun at different distances. Their moons differ in size and age. Gravity keeps each of them in place over time.';
          else if (/complete, working code/.test(sys)) content = '```html\n<!DOCTYPE html>\n<html><head></head><body></body></html>\n```\n```css\nbody{color:red}\n```';
          else if (/report what was done/.test(sys)) content = 'It worked.';
          else if (/You edit a file/.test(sys)) content = '```python\ndef add(a, b):\n    return a + b\n```';
          if (loopy) { res.setHeader('Content-Type', 'application/x-ndjson'); let n = 0; const t = setInterval(() => { res.write(JSON.stringify({ message: { content: loopy } }) + '\n'); if (++n > 400) { clearInterval(t); res.end(); } }, 1); res.on('close', () => { sentChunks = n; clearInterval(t); }); return; }
          if (j.stream) { res.setHeader('Content-Type', 'application/x-ndjson'); res.write(JSON.stringify({ message: { content } }) + '\n'); res.end(JSON.stringify({ done: true, done_reason: capped ? 'length' : 'stop', prompt_eval_count: 5, eval_count: 3, message: { content: '' } }) + '\n'); }
          else json({ done: true, done_reason: 'stop', message: { content } }); }); });
        await new Promise((r) => ol.listen(0, '127.0.0.1', r)); const root = 'http://127.0.0.1:' + ol.address().port;
        const fn = (name, props, required) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: props, required } } });
        const S = { type: 'string' };
        const defs = [fn('Read', { file_path: S }, ['file_path']), fn('Bash', { command: S }, ['command']), fn('Write', { file_path: S, content: S }, ['file_path', 'content']), fn('WriteDocument', { filename: S, content: S, format: { type: 'string', enum: ['md', 'txt', 'html', 'pdf'] } }, ['filename', 'content'])];
        const long = 'You are CAELIX in Code mode. ' + 'Many rules. '.repeat(300) + '\nWorking directory: /tmp\nPlatform: darwin';
        const ask = async (text, extra) => { let shown = ''; log = []; const out = await providers.streamChat({ provider: 'local', key: '', base: root + '/v1', model: 'arka', messages: [{ role: 'system', content: long }, { role: 'user', content: text }, ...(extra || [])], tools: defs, onText: (t) => { shown += t; } }); return { out, shown, log }; };
        const st = await providers.localStatus(root + '/v1'); const lm = await providers.listModels('local', '', { local: root + '/v1' }, { force: true });
        pass('Local provider: arka on localhost:11434 is the default, discovered first from /api/tags, no key', providers.byId('local').defaultModel === 'arka' && providers.byId('local').base === 'http://localhost:11434/v1' && st.online && st.hasDefault && lm[0].id === 'arka' && lm.every((m) => m.local), JSON.stringify(lm.map((m) => m.id)));
        const c = await ask('tell me a fun fact'); const o = c.log[0].j.options;
        pass('Local provider: chat uses the native API with Arka v2 sampling (0.15 / 1.08 / 64 / 4096 / 2048), no added stop words, and the Arka prompt', c.log[0].url === '/api/chat' && o.temperature === 0.15 && o.repeat_penalty === 1.08 && o.repeat_last_n === 64 && o.num_ctx === 4096 && o.num_predict === 2048 && !('stop' in o) && c.log[0].j.messages[0].content.startsWith('You are Arka, a sharp local AI coding and reasoning assistant built by Shivam, running inside the CAELIX agent app') && c.log[0].j.messages.length === 2 && c.out.text === 'local answer' && c.shown === 'local answer' && !c.out.toolCalls.length && sawAuth === '', JSON.stringify(o));
        badFirst = 1; const a = await ask('how much disk space is free?');
        pass('Local provider: malformed tool JSON is sent back once for correction, then runs as one checked call', a.log.length === 2 && /rejected/.test(a.log[1].j.messages.slice(-1)[0].content) && !!a.log[0].j.format && a.out.toolCalls.length === 1 && a.out.toolCalls[0].name === 'Bash' && JSON.parse(a.out.toolCalls[0].args).command === 'df -h /', JSON.stringify(a.out.toolCalls));
        badFirst = 9; const a2 = await ask('how much disk space is free?'); badFirst = 0;
        pass('Local provider: it retries only once, then says so instead of running a broken call', a2.log.length === 2 && !a2.out.toolCalls.length && /valid tool call/.test(a2.out.text), a2.out.text);
        const d = await ask('make a 3 page pdf about the solar system'); const da = d.out.toolCalls[0] ? JSON.parse(d.out.toolCalls[0].args) : {};
        pass('Local provider: a multi-page PDF is planned first (strict outline, 250 tokens), then written one page per request (280 tokens, kept loaded 30m), and becomes ONE WriteDocument call with exactly that many distinct pages', d.out.toolCalls.length === 1 && d.log.length === 4 && /exactly 3/.test(d.log[0].j.messages[0].content) && d.log[0].j.format.properties.pages.minItems === 3 && d.log[0].j.options.num_predict === 250 && d.log.slice(1).every((x) => x.j.options.num_predict === 280 && x.j.keep_alive === '30m') && da.format === 'pdf' && da.filename === 'solar-system' && da.content.split(la.PAGE_BREAK).length === 3 && ['Topic A', 'Topic B', 'Topic C'].every((t, k) => da.content.split(la.PAGE_BREAK)[k].includes('## ' + t)) && !/contents/i.test(da.content), JSON.stringify({ n: d.out.toolCalls.length, f: da.filename, reqs: d.log.length }));
        { const five = await ask("Create a 5-page PDF guide titled 'Beginner's Guide to Python'"); const fa = five.out.toolCalls[0] ? JSON.parse(five.out.toolCalls[0].args) : {}; const pg = (fa.content || '').split(la.PAGE_BREAK);
          pass('Local provider: a titled 5-page guide has exactly 5 pages, the title only once (page 1), and no table of contents', pg.length === 5 && fa.filename === 'beginner-s-guide-to-python' && (fa.content.match(/Beginner's Guide to Python/g) || []).length === 1 && pg[0].trim().startsWith("# Beginner's Guide to Python") && !/contents/i.test(fa.content), JSON.stringify([pg.length, fa.filename]));
          const dirty = "# Beginner's Guide to Python\n\n## Table of Contents\n- One\n- Two\n\nPython is a language people use every day.\n\n```python\n# a comment\nx = 1\n```";
          pass('Local provider: a page that repeats the title or a contents list is cleaned, code comments are kept, and a cut-off page ends on a complete line', la.cleanPage(dirty, "Beginner's Guide to Python") === 'Python is a language people use every day.\n\n```python\n# a comment\nx = 1\n```' && la.cleanPage('## Intro\nText.', '') === 'Text.' && la.endCleanly('First idea.\nSecond is half writt') === 'First idea.' && la.endCleanly('Try:\n```python\nx = 1\ny = 2 +') === 'Try:\n```python\nx = 1\n```');
          const { fixFences } = require('./engine/mdfix'); const mdr = require('../renderer/md.js'); const lit = '- Example:\n  ```python\n  for i in range(3):\n      print(i)\n  ```\n- next\n\nIntro: ```js\nlet a=1\n```\n';
          pass('PDF Markdown: fences indented inside lists or glued to text become real code boxes, not literal backticks', mdr.render(lit).includes('```') && !mdr.render(fixFences(lit)).includes('```') && (mdr.render(fixFences(lit)).match(/<pre/g) || []).length === 2 && fixFences('plain `code` stays\n') === 'plain `code` stays\n'); }
        { const cap = await ask('can you write pdfs'); const cap2 = await ask('Can you make a ppt?'); const sl = await ask('make a ppt on the solar system'); const sa = sl.out.toolCalls[0] ? JSON.parse(sl.out.toolCalls[0].args) : {}; const dd = await ask('make a 3-page PDF summary of Python basics'); const sm = await ask('hello');
          pass('Local provider: "can you write pdfs" is answered yes by CAELIX without calling the model or making a file; a real request still makes the PDF', cap.log.length === 0 && !cap.out.toolCalls.length && /^Yes\. I can create PDFs/.test(cap.out.text) && /PowerPoint files are not supported/.test(cap2.out.text) && cap2.log.length === 0 && dd.out.toolCalls.length === 1 && JSON.parse(dd.out.toolCalls[0].args).format === 'pdf', JSON.stringify([cap.out.text, dd.out.toolCalls.length]));
          pass('Local provider: "make a ppt" becomes one WriteDocument call of slide pages (PDF) with a plain note that PowerPoint is not supported', sl.out.toolCalls.length === 1 && sa.format === 'pdf' && sa.filename === 'solar-system' && sa.content.split(la.PAGE_BREAK).length === 5 && /cannot write PowerPoint/.test(sl.out.text) && /slide/.test(sl.log[1].j.messages[0].content), JSON.stringify([sa.filename, sl.out.text]));
          pass('Local provider: the chat prompt tells Arka it runs inside CAELIX and can create PDFs, slides and files, and a plain greeting is not turned into a tool call', /inside the CAELIX agent app/.test(sm.log[0].j.messages[0].content) && /CAN create PDFs/.test(sm.log[0].j.messages[0].content) && !sm.out.toolCalls.length && la.ARKA_SYSTEM === sm.log[0].j.messages[0].content, sm.out.text); }
        const w = await ask('build me a to-do tracker app'); const wa = w.out.toolCalls[0] ? JSON.parse(w.out.toolCalls[0].args) : {};
        pass('Local provider: a build request becomes one Write call with the whole page', w.out.toolCalls.length === 1 && wa.file_path === 'todo.html' && /<style>\s*body\{color:red\}/.test(wa.content), JSON.stringify(wa));
        const after = await ask('how much disk space is free?', [{ role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'Bash', arguments: '{"command":"df -h /"}' } }] }, { role: 'tool', tool_call_id: 't1', content: '10Gi free' }]);
        pass('Local provider: after the tool runs it reports the real result itself and does not call again', /Ran `df -h \/`/.test(after.out.text) && /10Gi free/.test(after.out.text) && !after.out.toolCalls.length && after.log.length === 0, after.out.text);
        { const asked = 'read calc.py, then fix the bug in add, then run it'; const call = (id, name, args, result) => [{ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, { role: 'tool', tool_call_id: id, content: result }];
          const s1 = await ask(asked); const h1 = call('a', 'Read', { file_path: 'calc.py' }, '     1\tdef add(a, b):\n     2\t    return a - b');
          const s2 = await ask(asked, h1); const h2 = [...h1, ...call('b', 'Write', { file_path: 'calc.py', content: 'x' }, 'Updated calc.py (2 lines)')];
          const s3 = await ask(asked, h2); const s4 = await ask(asked, [...h2, ...call('c', 'Bash', { command: "python3 'calc.py'" }, '(no output)')]);
          const one = (x) => (x.out.toolCalls.length === 1 ? [x.out.toolCalls[0].name, JSON.parse(x.out.toolCalls[0].args)] : ['none', {}]);
          pass('Local provider: chains up to three steps (read, then edit, then run), one call at a time, then reports', one(s1)[0] === 'Read' && one(s2)[0] === 'Write' && one(s2)[1].content === 'def add(a, b):\n    return a + b' && s2.log[0].j.options.repeat_penalty === 1 && s2.log[0].j.options.temperature === 0.15 && one(s3)[0] === 'Bash' && one(s3)[1].command === "python3 'calc.py'" && !s4.out.toolCalls.length && /Read calc\.py\./.test(s4.out.text) && /Updated calc\.py/.test(s4.out.text) && /Ran `python3/.test(s4.out.text) && s4.log.length === 0, JSON.stringify([one(s1), one(s2), one(s3), s4.out.text]));
          const big = await ask(asked, call('a', 'Read', { file_path: 'calc.py' }, '     1\t' + 'x = 1; '.repeat(900))); const er = await ask(asked, call('a', 'Read', { file_path: 'calc.py' }, 'Error: ENOENT'));
          pass('Local provider: never rewrites a file too large for it, and stops the chain when a step fails', !big.out.toolCalls.length && /too large/.test(big.out.text) && !er.out.toolCalls.length, big.out.text); }
        { const ag = require('./engine/agent'); const { newRuntime } = require('./engine/runtime'); const cfg = require('./engine/config'); const os2 = require('os'); const tmpd = require('fs').mkdtempSync(require('path').join(os2.tmpdir(), 'lc-'));
          const rt = newRuntime({ provider: 'local', model: 'arka', cwd: tmpd, mode: 'default', kind: 'chat' }); const events = []; log = []; capped = true;
          await ag.runTurn(rt, { userDir: tmpd, docsDir: tmpd, settings: cfg.loadSettings(tmpd, tmpd), signal: new AbortController().signal, getCreds: () => ({ key: '', base: root + '/v1' }), connected: () => [], bases: () => ({}), ask: async () => ({ decision: 'deny' }), emit: (e) => events.push(e) }, 'Tell me a short science joke'); capped = false;
          pass('Local provider: a reply that hits the length cap is kept as is, never continued', log.length === 1 && events.filter((e) => e.type === 'stop').map((e) => e.reason).join() === 'finished' && !events.some((e) => e.type === 'info'), JSON.stringify({ calls: log.length, ev: events.filter((e) => e.type === 'stop' || e.type === 'info') })); }
        { const run = async (chunk) => { loopy = chunk; sentChunks = 0; const x = await ask('tell me about the sun'); await new Promise((r) => setTimeout(r, 60)); loopy = ''; return { ...x, sent: sentChunks }; };
          const lines = await run('Hello there friend\n'); const para = await run('The sun is a star at the centre of our system.\n\n'); const sent = await run('I am here to help you today. ');
          pass('Local provider: a looping reply is aborted mid-stream and trimmed at the first repeat (lines, paragraphs, sentences)', lines.out.text === 'Hello there friend' && lines.shown.trim() === 'Hello there friend' && para.out.text === 'The sun is a star at the centre of our system.' && para.shown.trim() === para.out.text && sent.out.text === 'I am here to help you today.' && [lines, para, sent].every((x) => x.sent > 0 && x.sent < 100), JSON.stringify([lines.out.text, para.shown, sent.out.text, lines.sent, para.sent, sent.sent]));
          const clean = 'def f(a):\n    if a:\n        return 1\n    return 0\n\ndef g(a):\n    if a:\n        return 1\n    return 0\n\nx = {\n  }\n  }\n  }\n';
          pass('Local provider: normal code and normal prose are not treated as loops', la.repeatCut(clean, true) === -1 && la.repeatCut('One idea.\n\nAnother idea.\n\n- a\n- b\n- c\n', false) === -1 && la.repeatCut('print(1)\nprint(2)\nprint(2)\n', true) === -1);
          const w2 = await ask('write hello.py that prints hi'); const wo = w2.log[0].j.options; log = []; gen = [];
          await providers.localReload(root + '/v1');
          pass('Local provider: code uses Arka v2 sampling, and Update Arka unloads then reloads the model', wo.repeat_penalty === 1.08 && !('stop' in wo) && wo.repeat_last_n === 64 && wo.temperature === 0.15 && wo.num_predict === 2048 && gen.length === 2 && gen[0].keep_alive === 0 && gen[1].model === 'arka' && gen[1].keep_alive === '30m', JSON.stringify({ wo, gen })); }
        pass('Local provider: tool calls are checked strictly against their schema', /missing/.test(la.validate({ name: 'Bash', args: {} }, defs)) && /must be a string/.test(la.validate({ name: 'Bash', args: { command: 3 } }, defs)) && /one of/.test(la.validate({ name: 'WriteDocument', args: { filename: 'a', content: 'b', format: 'exe' } }, defs)) && /unknown argument/.test(la.validate({ name: 'Bash', args: { command: 'ls', x: 1 } }, defs)) && /no tool/.test(la.validate({ name: 'Nope', args: {} }, defs)) && la.validate({ name: 'Bash', args: { command: 'ls' } }, defs) === '');
        ol.close(); const off = await providers.localStatus(root + '/v1'); let offErr = ''; try { await providers.streamChat({ provider: 'local', key: '', base: root + '/v1', model: 'arka', messages: [{ role: 'user', content: 'hi' }] }); } catch (e) { offErr = e.message; }
        pass('Local provider: when the server is off it explains how to start it instead of crashing', !off.online && /ollama serve/.test(offErr) && /ollama run arka/.test(offErr), offErr);
        let bad = ''; try { await providers.streamChat({ provider: 'local', key: '', base: 'https://example.com/v1', model: 'arka', messages: [{ role: 'user', content: 'hi' }] }); } catch (e) { bad = e.message; }
        const badSt = await providers.localStatus('https://example.com');
        pass('Local provider: refuses any address that is not this computer (nothing leaves localhost)', /only talks to this computer/.test(bad) && !badSt.online && providers.isLoopback('http://[::1]:11434') && !providers.isLoopback('http://localhost.evil.com/v1') && !providers.isLoopback('http://10.0.0.5:11434'), bad);
        pass('Local provider: OmniRoute never routes to it', providers.routeCandidates('auto', { local: [{ id: 'arka', provider: 'local', free: true }] }).length === 0); }
      const fp = providers.byId('freellmapi'); pass('FreeLLMAPI: provider defaults to the local gateway and its address can be changed', fp && fp.base === 'http://localhost:3001/v1' && fp.editableBase === true);
    }
    // ---- stop really stops, and keyless routing only offers free models ----
    { const kept = [{ id: 'a/b:free' }, { id: 'x-free' }, { id: 'paid/model' }, { id: 'priced', free: true }, { id: 'google/lyria-3', free: true }].filter(providers.usableWithoutKey).map((m) => m.id);
      pass('OmniRoute: with no key, only free chat models are tried', kept.join(',') === 'a/b:free,x-free,priced', kept.join(','));
      if (process.platform !== 'win32') {
        const { IMPL, tasks } = require('./engine/tools'); const pidF = require('path').join(work, 'child.pid'); const ac = new AbortController();
        const alive = () => { try { process.kill(Number(require('fs').readFileSync(pidF, 'utf8')), 0); return true; } catch (_) { return false; } };
        const nap = (ms) => new Promise((r) => setTimeout(r, ms));
        const cmd = `sleep 30 & echo $! > "${pidF}"; wait`;
        const t0 = Date.now(); const run = IMPL.Bash({ cwd: work, signal: ac.signal }, { command: cmd }); await nap(800); const before = alive(); ac.abort(); await run; await nap(300);
        pass('Stop ends a running command and everything it started', before && !alive() && Date.now() - t0 < 10000, `before ${before}, alive after ${alive()}, ${Date.now() - t0} ms`);
        require('fs').unlinkSync(pidF);
        const started = await IMPL.Bash({ cwd: work }, { command: cmd, run_in_background: true }); const id = /bg\d+/.exec(started)[0]; await nap(800); const up = alive(); await IMPL.TaskStop({}, { task_id: id }); await nap(300);
        pass('stopping a background task ends everything it started', up && !alive() && tasks.get(id).status !== 'running', `up ${up}, alive after ${alive()}`);
      } }
    // ---- seeing without a vision model: render pages and read images as text ----
    { const fsv = require('fs'), pthv = require('path'); const see = require('./engine/see');
      fsv.writeFileSync(pthv.join(work, 'look.html'), '<!doctype html><title>Look test</title><body style="margin:0;background:#101830;color:#fff;font:32px sans-serif"><h1>PIXEL SCORE BOARD</h1><button id="go" onclick="document.querySelector(\'h1\').textContent=\'GAME STARTED\'">Start</button><canvas width="300" height="200" style="display:block"></canvas><img src="missing.png" alt="hero"><script>undefinedThing()</script></body>');
      const lk = await engineTurn(work, 'default', [{ say: 'looking', tools: [{ name: 'LookAtPage', input: { target: 'look.html', clicks: ['Start'] } }] }, { say: 'seen' }]);
      const out = (lk.evs.find((e) => e.type === 'tool_result') || {}).output || '';
      pass('LookAtPage runs without a permission prompt for a local file and reports the title and elements', /Title: Look test/.test(out) && /button#go/.test(out), out.slice(0, 300));
      pass('LookAtPage reports the script error, the broken image and the blank canvas', /undefinedThing/.test(out) && /Broken image: missing\.png/.test(out) && /nothing seems to be drawn/.test(out), out.slice(0, 900));
      const full = await see.lookAtPage({ target: 'look.html', cwd: work, clicks: ['Start'] });
      const shot = (/Screenshot saved: (.*)/.exec(full) || [])[1];
      pass('LookAtPage clicks buttons and reads the screenshot text with the computer\'s own OCR', /click "Start": done/.test(full) && /GAME STARTED/.test(full.split('Text actually readable on the screenshot:')[1] || ''), full.slice(-400));
      const rd = shot ? await see.describeImage(shot) : '';
      pass('an image file is described as text (size, colours, words) for models without vision', /Image size: \d+x\d+/.test(rd) && /GAME STARTED/.test(rd), rd.slice(0, 300));
      const du = shot ? await see.describeDataUrl('data:image/png;base64,' + fsv.readFileSync(shot).toString('base64')) : '';
      pass('an attached screenshot is turned into text the same way', /GAME STARTED/.test(du), du.slice(0, 200)); }
    // ---- web search falls back when a source blocks or returns nothing (offline: stand-in sources) ----
    { const sr = require('./engine/search');
      const blocked = { name: 'A', run: async () => { throw new Error('bot check'); } }, empty = { name: 'B', run: async () => [] };
      const good = { name: 'C', run: async () => [{ title: 'Real <b>result</b>', url: '//duckduckgo.com/l/?uddg=' + encodeURIComponent('https://example.org/page'), snippet: 'x &amp; y' }, { title: 'Ad', url: 'https://duckduckgo.com/y.js?ad_domain=z', snippet: '' }] };
      const out = await sr.webSearch('hello', { only: [blocked, empty, good] });
      pass('web search moves past a blocked or empty source, unwraps links and drops ads', /^Results from C:/.test(out) && out.includes('https://example.org/page') && out.includes('Real result') && out.includes('x & y') && !/\nAd\n/.test(out), out);
      const none = await sr.webSearch('hello', { only: [blocked, empty] });
      pass('web search says why when every source fails', /^Error: web search found nothing/.test(none) && /A: bot check; B: no results/.test(none), none); }
    // ---- team mode (coder + reviewer), images, auto-naming ----
    { const wfile = require('path').join(work, 'team-out.txt');
      const rtT = newRuntime({ provider: 'pretend', model: 'pretend-1', cwd: work, mode: 'bypassPermissions', kind: 'code' }); rtT.team = true; rtT.coder = { provider: 'pretend', model: 'coder-x' }; rtT.reviewer = { provider: 'pretend', model: 'reviewer-y' };
      const evsT = []; const stT = config.loadSettings(userDir(), work);
      const envT = { userDir: userDir(), settings: stT, signal: new AbortController().signal, getCreds: () => ({}), connected: () => [], bases: () => ({}), ask: async () => ({ decision: 'deny' }), emit: (e) => evsT.push(e) };
      rtT.mcp = await connectAll(stT.mcpServers, work, { userDir: userDir(), disabled: stT.builtinOff });
      await agent.runTurn(rtT, envT, 'go PRETEND: ' + JSON.stringify([{ say: 'writing', tools: [{ name: 'Write', input: { file_path: wfile, content: 'hello' } }] }, { say: 'done coding' }]) + ' PRETEND_REVIEW: CHANGES NEEDED'); rtT.mcp.stop();
      const infos = evsT.filter((e) => e.type === 'info').map((e) => e.text).join(' | ');
      pass('Team mode: coder model runs the work and the reviewer model reviews it', /coder is pretend \/ coder-x/.test(infos) && /reviewer is pretend \/ reviewer-y/.test(infos), infos);
      const txt = evsT.filter((e) => e.type === 'text').map((e) => e.delta).join('');
      pass('Team mode: reviewer verdict is shown and CHANGES NEEDED sends the coder back for a fix pass', /Reviewer \(reviewer-y\)/.test(txt) && /CHANGES NEEDED/.test(txt) && rtT.messages.some((m) => m.role === 'user' && /reviewer checked your work/.test(String(m.content))), txt.slice(0, 160));
      pass('Team mode: the main model selection is restored after the turn', rtT.model === 'pretend-1');
      const evsA = []; const rtA = newRuntime({ provider: 'pretend', model: 'pretend-1', cwd: work, mode: 'bypassPermissions', kind: 'code' }); rtA.team = true; rtA.coder = { provider: 'pretend', model: 'c' }; rtA.reviewer = { provider: 'pretend', model: 'r' };
      rtA.mcp = await connectAll(stT.mcpServers, work, { userDir: userDir(), disabled: stT.builtinOff });
      await agent.runTurn(rtA, { ...envT, emit: (e) => evsA.push(e) }, 'go PRETEND: ' + JSON.stringify([{ say: 'writing', tools: [{ name: 'Write', input: { file_path: wfile + '.2', content: 'hello2' } }] }, { say: 'done' }])); rtA.mcp.stop();
      pass('Team mode: APPROVED ends the turn with no fix pass', evsA.some((e) => e.type === 'text' && /APPROVED/.test(e.delta)) && !rtA.messages.some((m) => m.role === 'user' && /reviewer checked your work/.test(String(m.content)))); }
    { const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const rtI = newRuntime({ provider: 'pretend', model: 'pretend-1', cwd: work, mode: 'bypassPermissions', kind: 'code' }); const evI = [];
      const envI = { userDir: userDir(), settings: config.loadSettings(userDir(), work), signal: new AbortController().signal, getCreds: () => ({}), connected: () => [], bases: () => ({}), ask: async () => ({ decision: 'deny' }), emit: (e) => evI.push(e) };
      rtI.mcp = await connectAll(envI.settings.mcpServers, work, { userDir: userDir(), disabled: envI.settings.builtinOff });
      await agent.runTurn(rtI, envI, 'what is in this picture?', ['data:image/png;base64,' + png]); rtI.mcp.stop();
      const um = rtI.messages.find((m) => m.role === 'user');
      pass('Images: the message carries the picture in the standard image_url format', Array.isArray(um.content) && um.content[0].type === 'text' && um.content[1].type === 'image_url' && um.content[1].image_url.url.startsWith('data:image/png;base64,'));
      pass('Images: a picture counts about 1,500 tokens, not its base64 length', agent.estTokens([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(400000) } }] }]) < 3000); }
    { const t1 = agent.fallbackTitle('Can you please help me fix the login bug in the settings page of my app'); const t2 = agent.fallbackTitle('   ');
      pass('Auto-naming: fallback title is short and tidy', t1.length > 3 && t1.length <= 48 && !/^can you/i.test(t1) && t2 === 'New chat', t1); }
    const stub = path.join(work, 'mcp-stub.js');
    fs.writeFileSync(stub, `let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;const m=JSON.parse(l);const r=(x)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:x})+'\\n');if(m.method==='initialize')r({protocolVersion:'2024-11-05',capabilities:{},serverInfo:{name:'stub',version:'1'}});else if(m.method==='tools/list')r({tools:[{name:'echo',description:'echo',inputSchema:{type:'object',properties:{t:{type:'string'}}}}]});else if(m.method==='tools/call')r({content:[{type:'text',text:'stub says '+m.params.arguments.t}]});}});`);
    process.env.ELECTRON_RUN_AS_NODE = '1';
    await ev(`window.caelix.mcpAdd(${JSON.stringify(work)}, {name:'stub', scope:'project', command:${JSON.stringify('"' + process.execPath + '" "' + stub + '"')}})`);
    const ml = await ev(`window.caelix.mcpList('', ${JSON.stringify(work)}, true)`);
    pass('MCP: added server connects and reports its tools', ml.some((e) => e.name === 'stub' && e.tools === 1), JSON.stringify(ml.map((e) => e.name + ':' + e.tools + (e.error ? ' ' + e.error : ''))));
    pass('MCP: built-in desktop has 4 tools and memory has 3', ml.find((e) => e.name === 'desktop').tools === 4 && ml.find((e) => e.name === 'memory').tools === 3);
    const mc = await engineTurn(work, 'bypassPermissions', [{ say: 'calling', tools: [{ name: 'mcp__stub__echo', input: { t: 'hi' } }] }, { say: 'done' }]);
    pass('MCP: stdio tool is callable', mc.evs.some((e) => e.type === 'tool_result' && /stub says hi/.test(e.output)), JSON.stringify(mc.evs.filter((e) => e.type === 'tool_result').map((e) => e.output)));
    await ev(`window.caelix.mcpToggle(${JSON.stringify(work)}, 'stub', 'project', true, false)`);
    pass('MCP: a server can be disabled', (await ev(`window.caelix.mcpList('', ${JSON.stringify(work)}, true)`)).find((e) => e.name === 'stub').disabled === true);
    await ev(`window.caelix.mcpRemove(${JSON.stringify(work)}, 'stub', 'project')`); pass('MCP: a server can be removed', !(await ev(`window.caelix.mcpList('', ${JSON.stringify(work)}, true)`)).some((e) => e.name === 'stub'));
    delete process.env.ELECTRON_RUN_AS_NODE; // only the stub server needs it; windows opened later would crash with it set
    const bt = await engineTurn(work, 'bypassPermissions', [{ say: 'a', tools: [{ name: 'mcp__desktop__system_info', input: {} }, { name: 'mcp__desktop__git_summary', input: {} }, { name: 'mcp__memory__memory_save', input: { text: 'The user likes blue.' } }] }, { say: 'b', tools: [{ name: 'mcp__memory__memory_search', input: { query: 'blue' } }] }, { say: 'c' }]);
    const bo = bt.evs.filter((e) => e.type === 'tool_result').map((e) => e.output);
    pass('built-in desktop tools work', /Memory:/.test(bo[0]) && bo[1] !== undefined, (bo[0] || '').slice(0, 60));
    pass('built-in memory saves and finds across chats', /Saved/.test(bo[2]) && /likes blue/.test(bo[3]), bo.slice(2).join(' | ').slice(0, 100));
    pass('saved memories are placed in the system prompt', agent.buildSystem(newRuntime({ provider: 'pretend', model: 'p', cwd: work }), { userDir: userDir() }).includes('The user likes blue.'));
    const rt80 = newRuntime({ provider: 'pretend', model: 'pretend-1', cwd: work, mode: 'bypassPermissions' });
    await engineTurn(work, 'bypassPermissions', [{ say: 'x'.repeat(6000) }], { rt: rt80, ctxLimit: 2400 });
    const t80 = await engineTurn(work, 'bypassPermissions', [{ say: 'after' }], { rt: rt80, ctxLimit: 2400 });
    pass('auto-reset triggers at 80% of the window', t80.evs.some((e) => e.type === 'reset' && e.why === 'auto') && rt80.summary.length > 0, JSON.stringify(t80.evs.filter((e) => e.type === 'reset')));
    const sa = await engineTurn(work, 'bypassPermissions', [{ say: 'delegating', tools: [{ name: 'Agent', input: { prompt: 'list files', subagent_type: 'explore' } }] }, { say: 'sub done' }]);
    pass('sub-agent runs and returns a report', sa.evs.some((e) => e.type === 'tool_result' && e.name === 'Agent' && !e.error));
    const sk = path.join(work, '.caelix', 'skills', 'demo'); fs.mkdirSync(sk, { recursive: true }); fs.writeFileSync(path.join(sk, 'SKILL.md'), 'Say SKILL-LOADED');
    const sr = await engineTurn(work, 'default', [{ say: 'skill', tools: [{ name: 'Skill', input: { name: 'demo' } }] }, { say: 'ok' }]);
    pass('Skill tool loads a skill file', sr.evs.some((e) => e.type === 'tool_result' && /SKILL-LOADED/.test(e.output)));
    const bg = await engineTurn(work, 'bypassPermissions', [{ say: 'bg', tools: [{ name: 'Bash', input: { command: 'sleep 0.3; echo bgdone', run_in_background: true } }] }, { say: 'ok' }]);
    pass('Bash can run in the background', bg.evs.some((e) => e.type === 'bg_start'));
    const ed = await engineTurn(work, 'bypassPermissions', [{ say: 'e', tools: [{ name: 'Edit', input: { file_path: 'notes.txt', old_string: 'beta', new_string: 'B' } }] }, { say: 'e2', tools: [{ name: 'Read', input: { file_path: 'notes.txt' } }] }, { say: 'e3', tools: [{ name: 'Edit', input: { file_path: 'notes.txt', old_string: 'a', new_string: 'Z' } }] }, { say: 'fin' }]);
    const edRes = ed.evs.filter((e) => e.type === 'tool_result' && e.name === 'Edit').map((e) => e.output);
    pass('Edit requires Read first and rejects ambiguous matches', /Read the file first/.test(edRes[0]) && /matches \d+ places/.test(edRes[1]), edRes.join(' | '));
    const ct = await engineTurn(chatDir, 'auto', [{ say: 'x', tools: [{ name: 'Bash', input: { command: 'echo hi' } }] }, { say: 'y' }], { kind: 'chat' });
    pass('engine: Chat mode rejects Bash', ct.evs.some((e) => e.type === 'tool_result' && /not available in Chat mode/.test(e.output)));
    const code = require('./engine/tools').toolDefs([], { kind: 'chat' }).map((d) => d.function.name);
    pass('Chat tool set has no file or shell tools', !['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep'].some((n) => code.includes(n)), code.join(','));
    // ---- UI: attach an image, send it, chat gets a name ----
    await click('#seg-chat'); await sleep(300); await click('#btn-new'); await sleep(300); await ev(`window.setModel('pretend','pretend-1')`);
    await ev(`(async()=>{const b=atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');const a=new Uint8Array(b.length);for(let i=0;i<b.length;i++)a[i]=b.charCodeAt(i);await window.addImageFile(new File([a],'t.png',{type:'image/png'}));return 1})()`);
    pass('Images: attaching shows a thumbnail above the message box', await ev(`document.querySelectorAll('#attach-strip .thumb').length===1 && !document.querySelector('#attach-strip').hidden`)); await shot('30-image-attached');
    await ev(`window.submit('Can you please help me plan a birthday party for my sister')`);
    await until(`document.querySelector('.msg.user img')`, 15000, 'image in sent message'); await until(`!window.S.busy`, 20000, 'idle');
    pass('Images: the sent message shows the picture and the strip is cleared', await ev(`document.querySelectorAll('.msg.user img').length===1 && document.querySelector('#attach-strip').hidden`));
    const ttl = await ev(`window.S.cur.title`); pass('Auto-naming: a new chat gets a short name from its first message', ttl !== 'New chat' && ttl.length <= 48 && /birthday/i.test(ttl), ttl);
    pass('Auto-naming: the sidebar shows the name', await ev(`Array.from(document.querySelectorAll('.srow')).some(r=>/birthday/i.test(r.textContent))`)); await shot('31-auto-named');
    // rename through the in-app dialog (the old prompt() does not exist in Electron)
    await click('#title-btn'); await until(`document.querySelector('.modal input[type=text]')`, 8000, 'rename dialog');
    await ev(`(()=>{const i=document.querySelector('.modal input[type=text]'); i.value='Party plan'; document.querySelector('.modal footer .pri').click(); return 1})()`); await sleep(500);
    pass('Renaming a chat works from the title (dialog, then saved)', (await ev(`window.S.cur.title`)) === 'Party plan' && (await ev(`document.querySelector('#title-text').textContent`)) === 'Party plan'); await shot('33-renamed');
    const sidRn = await ev(`window.S.cur.id`); const rn = await ev(`window.caelix.listSessions()`); pass('The new name is saved on disk', rn.some((s) => s.id === sidRn && s.title === 'Party plan'));
    await click('#seg-code'); await sleep(300);
    await click('#btn-new'); await sleep(300);
    pass('Code: New session asks for a folder again instead of reusing the last one', await ev(`window.S.kind==='code' && !window.S.draft.cwd && !document.querySelector('#new-folder').hidden && document.querySelector('#input').disabled`));
    await ev(`window.lazy('modals').then(()=>window.Modals.team())`); await until(`document.querySelector('.modal') && document.querySelector('.modal').innerText.includes('Team mode')`, 8000, 'team dialog');
    await ev(`document.querySelector('.modal input[type=checkbox]').click()`); await sleep(200);
    pass('Team dialog asks for a coder and a reviewer model', await ev(`(()=>{const t=document.querySelector('.modal').innerText;return t.includes('Coder')&&t.includes('Reviewer')})()`)); await shot('32-team-dialog');
    { const pick = async (row, model) => { await ev(`document.querySelectorAll('.modal .teamrow')[${row}].querySelector('button').click()`); await until(`Array.from(document.querySelectorAll('.mpicker .mi .mn')).some(n=>n.textContent==='${model}')`, 8000, 'team model picker'); await ev(`Array.from(document.querySelectorAll('.mpicker .mi')).find(m=>m.querySelector('.mn').textContent==='${model}').click()`); await sleep(250); };
      const rowText = (i) => ev(`(document.querySelectorAll('.modal .teamrow')[${i}]||{innerText:''}).innerText`);
      await pick(1, 'auto/coding'); const first = await rowText(1);
      pass('Team mode: choosing the first (coder) model keeps the dialog open and shows the choice', /omniroute \/ auto\/coding/.test(first), first);
      await pick(2, 'auto/smart'); const second = await rowText(2);
      pass('Team mode: the second (reviewer) model can be chosen too', /omniroute \/ auto\/smart/.test(second), second); await shot('32b-team-chosen');
      await ev(`Array.from(document.querySelectorAll('.modal footer button')).find(b=>b.textContent==='Save').click()`); await sleep(300);
      pass('Team mode: Save keeps both models', await ev(`(()=>{const c=window.S.cur||window.S.draft;return !!c.team && c.coder.model==='auto/coding' && c.reviewer.model==='auto/smart' && !document.querySelector('.modal') && !document.querySelector('.mpicker')})()`)); }
    // ---- several windows, each working on its own task ----
    { const { BrowserWindow } = require('electron'); const appWins = () => BrowserWindow.getAllWindows().filter((w) => /renderer\/index\.html/.test(w.webContents.getURL()));
      const before = appWins(); await click('#btn-window'); for (let i = 0; i < 60 && appWins().length < before.length + 1; i++) await sleep(100);
      await ev(`window.caelix.newWindow()`); for (let i = 0; i < 80 && (appWins().length < before.length + 2 || appWins().some((w) => w.webContents.isLoading())); i++) await sleep(100); await sleep(700);
      const extra = appWins().filter((w) => !before.includes(w));
      pass('windows: the button opens a new window, as many times as wanted', extra.length === 2, 'extra windows: ' + extra.length);
      if (extra.length === 2) {
        const run = (w, word) => w.webContents.executeJavaScript(`(async()=>{ const got=[]; window.caelix.onEvent(x=>got.push(x)); const s=await window.caelix.newSession({provider:'pretend',model:'pretend-1',kind:'chat'}); await window.caelix.send(s.meta.id,'hello from ${word}'); for(let i=0;i<150;i++){ await new Promise(r=>setTimeout(r,50)); if(got.some(g=>g.sid===s.meta.id&&g.e.type==='idle')) break; } const o=await window.caelix.openSession(s.meta.id); return o.items.filter(i=>i.type==='assistant').map(i=>i.text).join(' '); })()`, true);
        const [a, b] = await Promise.all([run(extra[0], 'window-one'), run(extra[1], 'window-two')]);
        pass('windows: two windows work on different tasks at the same time', /window-one/.test(a) && /window-two/.test(b), a + ' | ' + b);
        extra.forEach((w) => w.close()); await sleep(400);
        pass('windows: closing the extra windows leaves the first one running', appWins().length === before.length && (await ev('!!window.S')));
      } }
    // ---- updater ----
    { const upd = require('./updater'); const fsx = require('fs'), pth = require('path'), osx = require('os'), cp = require('child_process');
      const mk = (name, files) => { const d = fsx.mkdtempSync(pth.join(osx.tmpdir(), 'upd-src-')); const top = pth.join(d, 'caelix-x'); for (const [f, c] of Object.entries(files)) { fsx.mkdirSync(pth.dirname(pth.join(top, f)), { recursive: true }); fsx.writeFileSync(pth.join(top, f), c); } const tarf = pth.join(d, name + '.tar.gz'); cp.execFileSync('tar', ['-czf', tarf, '-C', d, 'caelix-x']); return tarf; };
      const good = { 'main.js': '//', 'preload.js': '//', 'boot.js': '//', 'package.json': JSON.stringify({ name: 'caelix', version: '9.9.9' }), 'renderer/index.html': '<html></html>', 'src/engine/agent.js': '//' };
      const base = fsx.mkdtempSync(pth.join(osx.tmpdir(), 'upd-base-')); const sha = 'a'.repeat(40);
      await upd.installFromTar(mk('good', good), { sha, date: '2026-12-01T00:00:00Z' }, base);
      const cur = JSON.parse(fsx.readFileSync(pth.join(base, 'current.json'), 'utf8'));
      pass('Updater: a valid download is unpacked and recorded as the code to run', cur.sha === sha && fsx.existsSync(pth.join(base, cur.dir, 'main.js')) && JSON.parse(fsx.readFileSync(pth.join(base, cur.dir, 'build-info.json'), 'utf8')).sha === sha);
      pass('Updater: newer downloaded code is chosen over an older installer', upd.chooseRootFor(base, { commitTime: '2026-11-01T00:00:00Z' }) === 'downloaded');
      pass('Updater: a newer installer wins over older downloaded code', upd.chooseRootFor(base, { commitTime: '2027-01-01T00:00:00Z' }) === 'bundled');
      let e1 = ''; try { await upd.installFromTar(mk('other', { ...good, 'package.json': JSON.stringify({ name: 'not-caelix' }) }), { sha: 'b'.repeat(40), date: '2026-12-02T00:00:00Z' }, base); } catch (e) { e1 = e.message; }
      let e2 = ''; try { const bad = { ...good }; delete bad['main.js']; await upd.installFromTar(mk('missing', bad), { sha: 'c'.repeat(40), date: '2026-12-02T00:00:00Z' }, base); } catch (e) { e2 = e.message; }
      pass('Updater: refuses a download that is not CAELIX or is incomplete, and keeps the working copy', /not CAELIX/.test(e1) && /missing main.js/.test(e2) && JSON.parse(fsx.readFileSync(pth.join(base, 'current.json'), 'utf8')).sha === sha, e1 + ' | ' + e2);
      const bi = pth.join(ROOT, 'build-info.json'); fsx.writeFileSync(bi, JSON.stringify({ sha: 'd'.repeat(40), commitTime: '2026-11-01T00:00:00Z' }));
      try {
        upd.setFetch(async () => ({ ok: true, status: 200, json: async () => ({ sha: 'e'.repeat(40), commit: { committer: { date: '2026-12-05T00:00:00Z' }, message: 'Add a thing\n\nmore' } }) }));
        const r1 = await upd.check(); pass('Updater: reports an update when GitHub has a newer commit', r1.available === true && r1.latest.short === 'eeeeeee' && r1.latest.message === 'Add a thing');
        upd.setFetch(async () => ({ ok: true, status: 200, json: async () => ({ sha: 'd'.repeat(40), commit: { committer: { date: '2026-11-01T00:00:00Z' }, message: 'same' } }) }));
        pass('Updater: reports up to date when the commit is the same', (await upd.check()).available === false);
        upd.setFetch(async () => ({ ok: false, status: 403, json: async () => ({}) })); let e3 = ''; try { await upd.check(); } catch (e) { e3 = e.message; } pass('Updater: a GitHub rate limit gives a plain message', /limiting/.test(e3));
        upd.setFetch(async () => ({ ok: true, status: 200, json: async () => ({ sha: 'e'.repeat(40), commit: { committer: { date: '2026-12-05T00:00:00Z' }, message: 'Add a thing' } }) }));
        await click('#btn-update'); await until(`document.querySelector('.modal') && document.querySelector('.modal').innerText.includes('Updates')`, 8000, 'updates dialog');
        await ev(`Array.from(document.querySelectorAll('.modal footer button')).find(b=>b.textContent.includes('Check for updates')).click()`); await until(`document.querySelector('.modal').innerText.includes('newer version is available')`, 8000, 'update available text');
        pass('Update button: opens the Updates dialog, shows the newer version and an Update now button', await ev(`Array.from(document.querySelectorAll('.modal footer button')).some(b=>b.textContent.includes('Update now') && b.style.display!=='none')`) && await ev(`document.querySelector('#btn-update').classList.contains('has')`)); await shot('34-updates');
        await ev(`document.querySelector('#modal-host').innerHTML=''`);
      } finally { try { fsx.unlinkSync(bi); } catch (_) {} upd.setFetch((...a) => fetch(...a)); } }
  } catch (e) { errors.push('self-check aborted: ' + (e && e.stack || e)); }

  const metrics = app.getAppMetrics(); const mem = { rss_main_mb: Math.round(process.memoryUsage().rss / 1048576), total_working_set_mb: Math.round(metrics.reduce((a, m) => a + (m.memory.workingSetSize || 0), 0) / 1024), processes: metrics.map((m) => ({ type: m.type, mb: Math.round((m.memory.workingSetSize || 0) / 1024) })) };
  const report = { when: new Date().toISOString(), ok: errors.length === 0, startup: { windowShownMs: timing.windowShown, uiReadyMs: timing.uiReady, under2s: (timing.windowShown || 99999) < 2000 }, memory: mem, checks: results, passed: results.filter((r) => r.ok).length, total: results.length, errors, durationMs: Date.now() - t0 };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); fs.writeFileSync(path.join(ROOT, 'checks', 'latest.json'), JSON.stringify(report, null, 2)); fs.writeFileSync(path.join(out, 'errors.txt'), errors.join('\n') || '(none)\n');
  console.log(`SELFCHECK ${report.ok ? 'PASS' : 'FAIL'}: ${report.passed}/${report.total} checks, ${errors.length} errors, windowShown=${timing.windowShown}ms, mem=${mem.total_working_set_mb}MB -> ${out}`);
  if (errors.length) console.log(errors.join('\n'));
  app.exit(report.ok ? 0 : 1);
};
