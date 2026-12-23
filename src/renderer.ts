import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { stride, type Frame, type Batch } from './protocol';

type Point = { position: T.Vector3; width: number; colour: number[]; age: number };
type ModelPart = { geometry: T.BufferGeometry; material: T.MeshBasicMaterial };

const radians = Math.PI / 180;
const blank = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
blank.needsUpdate = true;
function placeholder() {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const index = (y * size + x) * 4;
    data.fill(255, index, index + 3);
    data[index + 3] = 255 * Math.max(0, 1 - Math.hypot(x - 31.5, y - 31.5) / 31.5) ** 1.5;
  }
  const map = new T.DataTexture(data, size, size);
  map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export class Preview {
  private readonly renderer: T.WebGLRenderer;
  private readonly scene = new T.Scene();
  private readonly camera = new T.PerspectiveCamera(48, 1, 0.01, 10000);
  private readonly controls: OrbitControls;
  private readonly particles = new T.Group();
  private readonly maps = new Map<string, T.DataTexture>();
  private readonly alphaMasks = new Set<string>();
  private readonly models = new Map<string, ModelPart[]>();
  private readonly history = new Map<string, Point[]>();
  private readonly fallback = placeholder();
  private frame?: Frame;
  readonly missing = new Set<string>();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene.background = new T.Color(0x14191c);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.resetCamera();
    const grid = new T.GridHelper(80, 80, 0x424b50, 0x252d32);
    grid.rotation.x = Math.PI / 2;
    this.scene.add(grid, this.particles);
    new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (width && height) {
        this.renderer.setSize(width, height, false);
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
      }
    }).observe(canvas);
  }

  resetCamera() {
    this.camera.position.set(8, -13, 8);
    this.controls.target.set(0, 0, 1);
    this.controls.update();
  }

  clearFrame() {
    this.frame = undefined;
    this.history.clear();
    this.clearMeshes();
  }

  clear() {
    this.clearFrame();
    for (const parts of this.models.values()) for (const part of parts) {
      part.geometry.dispose();
      part.material.dispose();
    }
    for (const map of this.maps.values()) map.dispose();
    this.models.clear();
    this.maps.clear();
    this.alphaMasks.clear();
    this.missing.clear();
  }

  accept(frame: Frame) {
    for (const asset of frame.assets) {
      if (asset.kind === 'texture') {
        if (!asset.pixels) {
          this.missing.add(asset.key);
          continue;
        }
        const texture = new T.DataTexture(asset.pixels, asset.width, asset.height);
        texture.magFilter = T.LinearFilter;
        texture.minFilter = T.LinearFilter;
        texture.needsUpdate = true;
        this.maps.set(asset.key, texture);
        if (asset.alphaMask) this.alphaMasks.add(asset.key);
      } else {
        this.models.set(asset.key, asset.meshes.map(mesh => {
          const geometry = new T.BufferGeometry();
          geometry.setAttribute('position', new T.BufferAttribute(mesh.positions, 3));
          geometry.setAttribute('uv', new T.BufferAttribute(mesh.uv, 2));
          geometry.setIndex(new T.BufferAttribute(mesh.indices, 1));
          geometry.applyMatrix4(new T.Matrix4().fromArray(mesh.transform));
          const material = new T.MeshBasicMaterial({
            map: this.maps.get(mesh.texture), side: T.DoubleSide, color: this.maps.has(mesh.texture) ? 0xffffff : 0xa9a39b,
            alphaTest: 0.1,
          });
          return { geometry, material };
        }));
      }
    }
    const alive = new Set<string>();
    for (const batch of frame.batches) if (batch.type === 2) {
      for (let i = 0; i < batch.seeds.length; i++) {
        const key = this.key(batch, i);
        const offset = i * stride;
        const point = {
          position: new T.Vector3().fromArray(batch.data, offset),
          width: batch.data[offset + 6],
          colour: Array.from(batch.data.subarray(offset + 9, offset + 13)),
          age: batch.data[offset + 23],
        };
        let points = this.history.get(key);
        if (!points || point.age < points[points.length - 1].age) {
          points = [];
          this.history.set(key, points);
        }
        if (!points.length || points[points.length - 1].position.distanceToSquared(point.position) > 1e-8) {
          points.push(point);
          if (points.length > 24) points.shift();
        }
        alive.add(key);
      }
    }
    for (const key of this.history.keys()) if (!alive.has(key)) this.history.delete(key);
    this.frame = frame;
  }

  private key(batch: Batch, index: number) { return batch.id + '/' + batch.seeds[index]; }

  private clearMeshes() {
    for (const child of [...this.particles.children]) {
      this.particles.remove(child);
      if (child instanceof T.InstancedMesh) child.dispose();
      else if (child instanceof T.Mesh) {
        child.geometry.dispose();
        child.material.dispose();
      }
    }
  }

  private modelsFor(batch: Batch) {
    const groups = new Map<string, number[]>();
    if (!batch.models.length) return;
    for (let i = 0; i < batch.seeds.length; i++) {
      const name = batch.models[batch.seeds[i] % batch.models.length];
      const list = groups.get(name) ?? [];
      list.push(i * stride);
      groups.set(name, list);
    }
    const object = new T.Object3D();
    const colour = new T.Color();
    for (const [name, offsets] of groups) {
      for (const part of this.models.get(name) ?? []) {
        const mesh = new T.InstancedMesh(part.geometry, part.material, offsets.length);
        mesh.frustumCulled = false;
        for (const [index, offset] of offsets.entries()) {
          const d = batch.data;
          object.position.fromArray(d, offset);
          object.scale.fromArray(d, offset + 6);
          object.rotation.set(d[offset + 13] * radians, d[offset + 14] * radians, d[offset + 15] * radians);
          object.updateMatrix();
          mesh.setMatrixAt(index, object.matrix);
          mesh.setColorAt(index, colour.setRGB(d[offset + 9], d[offset + 10], d[offset + 11]));
        }
        this.particles.add(mesh);
      }
    }
  }

  private quads(batch: Batch) {
    const positions: number[] = [], uv: number[] = [], uvNext: number[] = [], colours: number[] = [], fractions: number[] = [];
    const indices: number[] = [];
    const quad = (corners: T.Vector3[], colour: number[][], frame: number, flipU: boolean, flipV: boolean, trailV?: number[]) => {
      const base = positions.length / 3;
      const columns = Math.max(1, batch.columns), rows = Math.max(1, batch.rows);
      const last = columns * rows - 1;
      const cell = Math.max(0, Math.min(Math.floor(frame), last));
      const next = Math.min(cell + 1, last);
      for (const [j, p] of corners.entries()) {
        positions.push(p.x, p.y, p.z);
        colours.push(...colour[j]);
        const u = (Boolean(j % 2) !== flipU) ? 1 : 0;
        const v = trailV?.[j] ?? (((j < 2) !== flipV) ? 1 : 0);
        uv.push((cell % columns + u) / columns, (Math.floor(cell / columns) + v) / rows);
        uvNext.push((next % columns + u) / columns, (Math.floor(next / columns) + v) / rows);
        fractions.push(batch.frameBlend ? Math.max(0, frame - cell) : 0);
      }
      indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
    };
    const right = new T.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new T.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const toward = new T.Vector3(0, 0, 1).applyQuaternion(this.camera.quaternion);
    const d = batch.data;
    const offsets = Array.from(batch.seeds, (_, i) => i * stride);
    if (batch.blend === 'alpha') offsets.sort((a, b) => (
      (d[a] - d[b]) * toward.x + (d[a + 1] - d[b + 1]) * toward.y + (d[a + 2] - d[b + 2]) * toward.z
    ));
    for (const offset of offsets) {
      if (batch.type === 2) {
        const points = this.history.get(this.key(batch, offset / stride));
        if (!points || points.length < 2) continue;
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1], b = points[i];
          const side = b.position.clone().sub(a.position).cross(toward).normalize();
          const t = (i - 1) / (points.length - 1), s = i / (points.length - 1);
          const ca = [...a.colour.slice(0, 3), a.colour[3] * t], cb = [...b.colour.slice(0, 3), b.colour[3] * s];
          quad([a.position.clone().addScaledVector(side, -a.width / 2), a.position.clone().addScaledVector(side, a.width / 2),
            b.position.clone().addScaledVector(side, -b.width / 2), b.position.clone().addScaledVector(side, b.width / 2)],
          [ca, ca, cb, cb], d[offset + 16], false, false, [t, t, s, s]);
        }
        continue;
      }
      const p = new T.Vector3().fromArray(d, offset);
      const h = right.clone(), v = up.clone();
      if (batch.alignment !== 0) {
        const axis = batch.alignment === 1 || batch.alignment === 4
          ? new T.Vector3().fromArray(d, offset + 3) : new T.Vector3().fromArray(batch.axis);
        if (axis.lengthSq() > 1e-8) {
          const cross = axis.clone().cross(toward);
          if (cross.lengthSq() > 1e-8) {
            h.copy(cross.normalize());
            v.copy(axis.normalize());
          }
        }
      }
      const a = d[offset + 13] * radians;
      const x = h.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
      const y = v.clone().multiplyScalar(Math.cos(a)).addScaledVector(h, -Math.sin(a));
      const w = d[offset + 6] / 2, ht = d[offset + 7] / 2;
      const left = -w * d[offset + 21], r = w * d[offset + 22];
      const bottom = -ht * d[offset + 20], top = ht * d[offset + 19];
      const at = (u: number, v: number) => p.clone().addScaledVector(x, u).addScaledVector(y, v);
      const c = Array.from(d.subarray(offset + 9, offset + 13));
      quad([at(left,bottom), at(r,bottom), at(left,top), at(r,top)],
        [c,c,c,c], d[offset + 16], !!d[offset + 17], !!d[offset + 18]);
    }
    if (!indices.length) return;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    geometry.setAttribute('uvNext', new T.Float32BufferAttribute(uvNext, 2));
    geometry.setAttribute('rgba', new T.Float32BufferAttribute(colours, 4));
    geometry.setAttribute('fraction', new T.Float32BufferAttribute(fractions, 1));
    geometry.setIndex(indices);
    const map = this.maps.get(batch.texture);
    const additive = batch.blend === 'additive';
    const material = new T.ShaderMaterial({
      transparent: batch.blend !== 'none', side: T.DoubleSide, forceSinglePass: true,
      depthTest: batch.depthTest, depthWrite: !additive && batch.depthWrite,
      premultipliedAlpha: false,
      blending: additive ? T.AdditiveBlending : batch.blend === 'alpha' ? T.NormalBlending : T.NoBlending,
      uniforms: {
        atlas: { value: map ?? (batch.texture ? this.fallback : blank) },
        rgbOnly: { value: batch.rgbOnly && !!map && !this.alphaMasks.has(batch.texture) },
        rgbCoverage: { value: batch.blend === 'alpha' },
      },
      vertexShader: `attribute vec2 uvNext; attribute vec4 rgba; attribute float fraction;
        varying vec2 a,b; varying vec4 tint; varying float f;
        void main(){a=uv;b=uvNext;tint=rgba;f=fraction;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `uniform sampler2D atlas; uniform bool rgbOnly; uniform bool rgbCoverage;
        varying vec2 a,b; varying vec4 tint; varying float f;
        void main(){vec4 tex=mix(texture2D(atlas,a),texture2D(atlas,b),f);
        if(rgbOnly){
          tex.a=1.0;
          // In the preview, treat black-backed RGB art as colour already
          // weighted by coverage, then pass straight colour to alpha blending.
          if(rgbCoverage){
            tex.a=max(tex.r,max(tex.g,tex.b));
            tex.rgb/=max(tex.a,0.0001);
          }
        }
        gl_FragColor=tex*tint; if(gl_FragColor.a<0.003) discard;
        #include <colorspace_fragment>
        }`,
    });
    this.particles.add(new T.Mesh(geometry, material));
  }

  draw() {
    const cameraMoved = this.controls.update();
    if (cameraMoved || this.lastDrawn !== this.frame) {
      this.clearMeshes();
      for (const batch of this.frame?.batches ?? []) {
        if (batch.type === 1) this.modelsFor(batch);
        else if (batch.type === 0 || batch.type === 2) this.quads(batch);
      }
      this.lastDrawn = this.frame;
    }
    this.renderer.render(this.scene, this.camera);
  }

  private lastDrawn?: Frame;
}
