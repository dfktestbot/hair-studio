# Hair Studio

A lightweight, mobile-friendly 3D web application for previewing custom hair dye designs on a 3D head bust directly in the browser—no Blender installation or backend server required.

## Features

* **Interactive 3D Bust Viewer:** Orbit, zoom, and inspect a custom Blender-exported `.glb` head model with touch or mouse controls.
* **Real-Time Scalp Projection:** Upload any pattern or dye image from desktop or mobile and adjust scale, rotation, and X/Y placement live onto the isolated scalp material (`Scalp_Dye`).
* **Mobile-First Performance:** Uses lightweight compressed `.glb` textures, automatic client-side image downscaling, and render-on-demand updates for smooth performance on mobile browsers.
* **Zero-Backend Static Hosting:** Runs entirely client-side and deploys cleanly to static hosts like Vercel.

## Tech Stack

* **Build Tool:** Vite
* **3D Rendering:** Three.js (`GLTFLoader`, `OrbitControls`, `CanvasTexture`)
* **Frontend:** Vanilla JavaScript, HTML5 `<canvas>`, CSS

## Project Structure

```text
hair-studio/
├── index.html              # App shell and mobile bottom-sheet UI
├── package.json            # Dependencies and Vite scripts
├── public/
│   └── models/             # Optimized 3D bust assets (.glb)
└── src/
    ├── main.js             # Scene setup, camera framing, UI bindings
    ├── style.css           # Mobile-friendly layout and controls
    ├── editor/
    │   ├── projection.js   # UV-space scalp projection logic
    │   ├── texture.js      # Dynamic CanvasTexture compositing
    │   └── upload.js       # Image upload and mobile downscaling
    └── viewer/
        └── model.js        # GLB loading and material/mesh isolation
