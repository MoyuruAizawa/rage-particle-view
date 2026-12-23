export type Command = { action: 'load'; bytes: ArrayBuffer } |
  { action: 'select' | 'restart' | 'step'; name?: string; dt?: number };
export type MeshAsset = { texture: string; positions: Float32Array; uv: Float32Array; indices: Uint16Array; transform: Float32Array };
export type Asset = { kind: 'texture'; key: string; pixels?: Uint8Array; width?: number; height?: number; alphaMask?: boolean } |
  { kind: 'model'; key: string; meshes: MeshAsset[] };
export type Batch = {
  id: number; type: number; models: string[]; texture: string; columns: number; rows: number;
  alignment: number; axis: number[]; frameBlend: boolean; rgbOnly: boolean;
  blend: 'none' | 'alpha' | 'additive'; depthWrite: boolean; depthTest: boolean; data: Float32Array; seeds: Uint32Array;
};
export type Frame = { assets: Asset[]; batches: Batch[]; finished: boolean };
export type Reply = { effects: string[] } | Frame | { error: string };

export const stride = 24;
