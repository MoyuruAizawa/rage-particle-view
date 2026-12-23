import './style.css';
import { Preview } from './renderer';
import type { Command, Reply } from './protocol';

const element = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const input = element<HTMLInputElement>('#file');
const effects = element<HTMLSelectElement>('#effects');
const status = element('#status');
const filename = element('#filename');
const empty = element('#empty');
const play = element<HTMLButtonElement>('#play');
const restart = element<HTMLButtonElement>('#restart');
const missing = element<HTMLDetailsElement>('#missing');

let preview: Preview | undefined;
try { preview = new Preview(element('canvas')); }
catch { status.textContent = 'The preview needs a browser with WebGL 2.'; input.disabled = true; }

let worker: Worker | undefined;
let active = false;
let playing = false;
let finished = false;
let busy = false;
let queued: Command | undefined;
let sent: Command['action'] | undefined;
let lastTime = 0;

function controls() {
  play.disabled = restart.disabled = !active;
  play.textContent = playing ? 'Pause' : 'Play';
}

function send(command: Command) {
  busy = true;
  sent = command.action;
  worker?.postMessage(command, command.action === 'load' ? [command.bytes] : []);
}

function begin(action: 'select' | 'restart') {
  if (effects.selectedIndex < 0) return;
  finished = false;
  playing = active = true;
  lastTime = 0;
  preview?.clearFrame();
  const command = { action, name: effects.value };
  if (busy) queued = command;
  else send(command);
  status.textContent = 'Playing';
  controls();
}

function fail(message: string) {
  playing = active = busy = false;
  queued = undefined;
  status.textContent = message;
  empty.hidden = false;
  empty.textContent = 'Open a YPT file to try again.';
  controls();
}

async function load(file: File) {
  if (!preview) return;
  worker?.terminate();
  worker = undefined;
  preview.clear();
  effects.replaceChildren();
  effects.disabled = true;
  filename.textContent = file.name;
  missing.hidden = true;
  active = playing = busy = false;
  queued = undefined;
  controls();
  if (!crossOriginIsolated) {
    fail('RageKit needs cross-origin isolation. Check the server’s COOP and COEP headers.');
    return;
  }
  status.textContent = 'Loading YPT…';
  empty.hidden = true;
  const current = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker = current;
  current.onerror = () => { if (worker === current) fail('Could not start the RageKit worker.'); };
  current.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (worker !== current) return;
    busy = false;
    if ('error' in data) {
      fail('RageKit: ' + data.error);
      return;
    }
    if ('effects' in data) {
      effects.replaceChildren(...data.effects.map(name => new Option(name || '(Unnamed effect)', name)));
      effects.disabled = !data.effects.length;
      if (data.effects.length) {
        effects.selectedIndex = 0;
        begin('select');
      } else fail('This YPT contains no effects.');
      return;
    }
    if (queued) {
      const command = queued;
      queued = undefined;
      send(command);
      return;
    }
    preview?.accept(data);
    const names = [...(preview?.missing ?? [])].sort();
    if (names.length !== Number(missing.dataset.count ?? -1) || missing.hidden) {
      missing.dataset.count = String(names.length);
      missing.hidden = !names.length;
      missing.querySelector('summary')!.textContent = 'Missing textures (' + names.length + ')';
      missing.querySelector('ul')!.replaceChildren(...names.map(name => {
        const entry = document.createElement('li');
        entry.textContent = name;
        return entry;
      }));
    }
    if (data.finished && sent === 'step') {
      finished = true;
      playing = false;
      status.textContent = 'Finished';
      controls();
    }
  };
  try {
    const bytes = await file.arrayBuffer();
    if (worker === current) send({ action: 'load', bytes });
  } catch {
    if (worker === current) fail('Could not read the selected file.');
  }
}

input.addEventListener('change', () => {
  const file = input.files?.[0];
  input.value = '';
  if (file) void load(file);
});
effects.addEventListener('change', () => begin('select'));
restart.addEventListener('click', () => begin('restart'));
element('#camera').addEventListener('click', () => preview?.resetCamera());
play.addEventListener('click', () => {
  if (finished) { begin('restart'); return; }
  playing = !playing;
  lastTime = 0;
  status.textContent = playing ? 'Playing' : 'Paused';
  controls();
});

function tick(now: number) {
  requestAnimationFrame(tick);
  if (playing && !busy && worker) {
    const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 1 / 60;
    lastTime = now;
    send({ action: 'step', dt });
  }
  preview?.draw();
}
requestAnimationFrame(tick);
