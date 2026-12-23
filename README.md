# Rage Particle Viewer

Preview local GTA V Legacy and Enhanced YPT files in a browser. RageKit WASM decodes the dictionaries and simulates the effects. Three.js draws sprites, model particles, and approximate trail ribbons.

https://github.com/user-attachments/assets/1ace7052-1e36-4400-9f66-db4ec4c00b9f

## Getting started

Install Node.js 22 or newer and npm. From the repository root, run:

```sh
npm ci
npm run dev
```

Open the URL printed by Vite and choose **Open YPT** to load a `.ypt` file from your device. Select an effect, then use **Play**, **Pause**, or **Restart**. Drag to orbit, right-drag to pan, and scroll to zoom. Files stay in your browser.

Development and production builds use the WASM module and JavaScript loader included in `public/wasm/`.

## Production

Run `npm run build` and serve `dist/` over HTTPS or localhost. Serve responses with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` so the worker can use shared WASM memory. Vite sets these headers for development and `npm run preview`.

Embedded textures display when RageKit can decode them. Named textures absent from the file are listed in the sidebar and use placeholders. GTA V shader effects such as refraction and soft depth intersections are outside the preview's rendering scope.

## Use your own RageKit build (optional)

The viewer ships with a prebuilt RageKit WASM module. If you prefer to use your own build, build [RageKit](https://github.com/RatPrez/ragekit) for WebAssembly with the render library, pthread support, and WASM exceptions enabled. Then use the same Emscripten SDK to link it into the viewer:

```sh
RAGEKIT_DIR=/path/to/ragekit \
RAGEKIT_WASM_DIR=/path/to/wasm-archives \
EMSDK_DIR=/path/to/emsdk \
npm run wasm
```

`RAGEKIT_WASM_DIR` must contain `libragekit.a` and `libragekit_render.a`. The command replaces the bundled module and loader in `public/wasm/` with your build.
