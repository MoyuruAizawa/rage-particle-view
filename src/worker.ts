import type { Command, Frame, Reply } from './protocol';

type Player = {
  load(bytes: Uint8Array): string[] | string;
  frame(action: string, name: string, dt: number): Frame | string;
};
const url = new URL('../wasm/ragekit.mjs', self.location.href);
if (import.meta.env.DEV) url.pathname = new URL('./wasm/ragekit.mjs', self.location.origin + import.meta.env.BASE_URL).pathname;
const ready: Promise<Player> = (async () => {
  const module = await import(/* @vite-ignore */ url.href);
  const runtime = await module.default();
  return new runtime.Player();
})();

self.onmessage = async ({ data }: MessageEvent<Command>) => {
  try {
    const player = await ready;
    let reply: Reply;
    const transfers: ArrayBuffer[] = [];
    if (data.action === 'load') {
      const effects = player.load(new Uint8Array(data.bytes));
      if (typeof effects === 'string') throw new Error(effects);
      reply = { effects };
    } else {
      const frame = player.frame(data.action, data.name ?? '', data.dt ?? 0);
      if (typeof frame === 'string') throw new Error(frame);
      for (const batch of frame.batches) {
        transfers.push(batch.data.buffer as ArrayBuffer, batch.seeds.buffer as ArrayBuffer);
      }
      for (const asset of frame.assets) {
        if (asset.kind === 'texture' && asset.pixels) transfers.push(asset.pixels.buffer as ArrayBuffer);
        if (asset.kind === 'model') for (const mesh of asset.meshes) {
          for (const array of [mesh.positions, mesh.uv, mesh.indices, mesh.transform]) transfers.push(array.buffer as ArrayBuffer);
        }
      }
      reply = frame;
    }
    self.postMessage(reply, { transfer: transfers });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
