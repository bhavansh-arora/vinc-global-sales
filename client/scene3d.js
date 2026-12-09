// 3D scenes for the landing page, built on three.js.
// Bundled and minified into public/js/scene3d.js with: npm run build:3d
//
// Hero: a low-poly globe with glowing city pins, orbit rings, floating "lab kit" blocks and a
// particle field, with pointer parallax.
// Call to action: a slowly turning network of cities, linked where they are close.
//
// Everything is decoration (the canvases are aria-hidden). Without WebGL, or with Save-Data on,
// nothing is drawn and the page looks as it did. With reduced motion, one still frame is drawn.

import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, Points, LineSegments,
  IcosahedronGeometry, CylinderGeometry, TorusGeometry, OctahedronGeometry, SphereGeometry,
  EdgesGeometry, BufferGeometry, Float32BufferAttribute,
  MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial, LineBasicMaterial, PointsMaterial,
  HemisphereLight, DirectionalLight, PointLight, Color, CanvasTexture, SRGBColorSpace,
  ACESFilmicToneMapping, PMREMGenerator, MathUtils, Timer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const saveData = navigator.connection && navigator.connection.saveData;
const small = () => innerWidth < 700;

/** A colour from the site's design tokens, so the scene follows light and dark mode. */
function token(name, fallback) {
  const v = getComputedStyle(root).getPropertyValue(name).trim();
  return new Color(v || fallback);
}

/** A soft round dot, drawn once, for point sprites. */
function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,.85)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function makeRenderer(canvas) {
  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (e) {
    return null;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, small() ? 1.5 : 2));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  return renderer;
}

/** Runs a scene's frame function while it is on screen; one still frame with reduced motion. */
function run(el, renderer, scene, camera, frame, resize) {
  let visible = true;
  let raf = 0;
  const timer = new Timer();
  const size = () => {
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (resize) resize(w, h);
    if (reduced.matches) draw(0);
  };
  const draw = (now) => {
    timer.update(now);
    frame(reduced.matches ? 1.2 : timer.getElapsed(), Math.min(timer.getDelta(), 0.05));
    renderer.render(scene, camera);
  };
  const loop = (now) => {
    raf = 0;
    draw(now);
    if (visible && !reduced.matches) raf = requestAnimationFrame(loop);
  };
  const start = () => { if (!raf && visible) raf = requestAnimationFrame(loop); };
  new ResizeObserver(size).observe(el);
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) start();
  }, { rootMargin: '80px' }).observe(el);
  reduced.addEventListener('change', start);
  size();
  start();
}

/* ------------------------------------------------------------------ Hero */

function hero(canvas) {
  const host = canvas.parentElement;
  const renderer = makeRenderer(canvas);
  if (!renderer) return false;

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const camera = new PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.set(0, 0, 11);

  const hemi = new HemisphereLight(0xfff1dc, 0x5a3a24, 1.15);
  const key = new DirectionalLight(0xfff0d4, 2.4);
  key.position.set(4, 6, 7);
  const rim = new PointLight(0x2a8378, 30, 0, 2);
  rim.position.set(-3.5, -1.5, 3);
  const warm = new PointLight(0xf0b44c, 18, 0, 2);
  warm.position.set(3, 2.5, 2.5);
  scene.add(hemi, key, rim, warm);

  // The rig carries everything, so pointer parallax and scroll move the whole composition.
  const rig = new Group();
  scene.add(rig);

  // Globe with a wireframe shell, district pins and two orbit rings.
  const globeGroup = new Group();
  rig.add(globeGroup);
  const globeMat = new MeshPhysicalMaterial({ color: token('--teal', '#1F6F66'), roughness: 0.42, metalness: 0.12, flatShading: true, clearcoat: 0.6, clearcoatRoughness: 0.35 });
  const globe = new Mesh(new IcosahedronGeometry(1.08, 2), globeMat);
  globeGroup.add(globe);
  const shellMat = new LineBasicMaterial({ color: token('--amber', '#D98A1C'), transparent: true, opacity: 0.5 });
  const shell = new LineSegments(new EdgesGeometry(new IcosahedronGeometry(1.36, 1)), shellMat);
  globeGroup.add(shell);

  const pins = [];
  const pinMat = new MeshStandardMaterial({ color: 0xffc45c, emissive: 0xf0a030, emissiveIntensity: 1.6, roughness: 0.3 });
  const beamMat = new MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.55 });
  const pinGeo = new SphereGeometry(0.055, 16, 12);
  const beamGeo = new CylinderGeometry(0.012, 0.012, 0.36, 8);
  beamGeo.translate(0, 0.18, 0);
  const spots = [[0.35, 1.2], [0.15, 1.9], [-0.2, 1.55], [0.6, 2.4], [0.05, 2.9], [-0.45, 0.8], [0.8, 0.4], [-0.1, 3.6]];
  spots.forEach(([lat, lon], i) => {
    const p = new Group();
    const dir = { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.sin(lon) };
    p.position.set(dir.x * 1.08, dir.y * 1.08, dir.z * 1.08);
    p.lookAt(dir.x * 3, dir.y * 3, dir.z * 3);
    p.rotateX(Math.PI / 2);
    p.add(new Mesh(pinGeo, pinMat), new Mesh(beamGeo, beamMat));
    p.userData.phase = i * 0.9;
    globe.add(p);
    pins.push(p);
  });

  const ringA = new Mesh(new TorusGeometry(1.85, 0.016, 12, 220), new MeshStandardMaterial({ color: 0xe9a93a, metalness: 0.9, roughness: 0.25 }));
  ringA.rotation.set(1.18, 0.2, 0.3);
  const ringB = new Mesh(new TorusGeometry(2.2, 0.01, 10, 220), new MeshStandardMaterial({ color: token('--plum', '#8C3557'), metalness: 0.6, roughness: 0.35 }));
  ringB.rotation.set(1.42, -0.45, -0.2);
  globeGroup.add(ringA, ringB);

  // Floating lab kits: rounded blocks and small gems in the brand colours.
  const kitColours = ['--amber', '--rust', '--plum', '--olive', '--teal-2'];
  const kits = [];
  const boxGeo = new RoundedBoxGeometry(0.46, 0.46, 0.46, 4, 0.09);
  const gemGeo = new OctahedronGeometry(0.2, 0);
  const kitSpots = [[-2.7, 2.2, -0.6], [-3.1, -1.9, 0.4], [3.1, -1.5, -0.4], [-0.4, 2.75, -1.2], [3.5, 2.6, -1.4], [-3.6, 0.4, -1.6], [1.6, -2.55, 0.2]];
  kitSpots.forEach((pos, i) => {
    const gem = i >= 5;
    const mat = new MeshPhysicalMaterial({ color: token(kitColours[i % kitColours.length], '#D98A1C'), roughness: gem ? 0.12 : 0.34, metalness: gem ? 0.2 : 0.05, clearcoat: 0.8, clearcoatRoughness: 0.2 });
    const m = new Mesh(gem ? gemGeo : boxGeo, mat);
    m.position.set(...pos);
    m.scale.setScalar(gem ? 1.2 : 0.78 + (i % 3) * 0.16);
    m.rotation.set(i * 0.7, i * 1.1, i * 0.4);
    m.userData = { base: m.position.clone(), phase: i * 1.3, colour: kitColours[i % kitColours.length] };
    rig.add(m);
    kits.push(m);
  });

  // Particle field.
  const n = small() ? 160 : 320;
  const pts = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = 2.4 + Math.random() * 3.2;
    const a = Math.random() * Math.PI * 2;
    const b = Math.acos(2 * Math.random() - 1);
    pts.set([r * Math.sin(b) * Math.cos(a), r * Math.cos(b) * 0.7, r * Math.sin(b) * Math.sin(a) - 1], i * 3);
  }
  const pg = new BufferGeometry();
  pg.setAttribute('position', new Float32BufferAttribute(pts, 3));
  const dustMat = new PointsMaterial({ color: token('--amber', '#D98A1C'), size: 0.035, transparent: true, opacity: 0.75, depthWrite: false });
  const dust = new Points(pg, dustMat);
  rig.add(dust);

  // Keep the globe clear of the earnings card: to the right on wide screens, above it on narrow ones.
  let layout = { gx: 1.3, gy: 0.35, scale: 1 };
  const resize = (w, h) => {
    const wide = w / h > 0.95;
    layout = wide ? { gx: 1.85, gy: 1.15, scale: 1.08 } : { gx: 0, gy: 1.6, scale: 0.82 };
    globeGroup.position.set(layout.gx, layout.gy, 0);
    rig.scale.setScalar(layout.scale);
  };

  // Pointer parallax over the whole hero; scroll lifts the scene a little.
  const pointer = { x: 0, y: 0 };
  const heroEl = canvas.closest('.hero') || host;
  heroEl.addEventListener('pointermove', (e) => {
    const r = heroEl.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = ((e.clientY - r.top) / r.height) * 2 - 1;
  }, { passive: true });
  heroEl.addEventListener('pointerleave', () => { pointer.x = 0; pointer.y = 0; });

  // Follow light / dark mode.
  const recolour = () => {
    globeMat.color.copy(token('--teal', '#1F6F66'));
    shellMat.color.copy(token('--amber', '#D98A1C'));
    dustMat.color.copy(token('--amber', '#D98A1C'));
    kits.forEach((k) => k.material.color.copy(token(k.userData.colour, '#D98A1C')));
  };
  new MutationObserver(recolour).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);

  const easeOutBack = (x) => { const c = 1.5; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; };

  const frame = (t, dt) => {
    const intro = reduced.matches ? 1 : easeOutBack(MathUtils.clamp(t / 1.6, 0, 1));
    globeGroup.scale.setScalar(Math.max(0.001, intro));
    globe.rotation.y = t * 0.22;
    globe.rotation.x = 0.35 + Math.sin(t * 0.3) * 0.05;
    shell.rotation.y = -t * 0.12;
    shell.rotation.z = t * 0.05;
    ringA.rotation.z = 0.3 + t * 0.25;
    ringB.rotation.z = -0.2 - t * 0.18;
    pins.forEach((p) => { const s = 1 + Math.sin(t * 2.4 + p.userData.phase) * 0.25; p.scale.set(s, s, s); });

    kits.forEach((k) => {
      const u = k.userData;
      k.position.y = u.base.y + Math.sin(t * 0.8 + u.phase) * 0.16;
      k.position.x = u.base.x + Math.cos(t * 0.5 + u.phase) * 0.06;
      k.rotation.x += dt * 0.25;
      k.rotation.y += dt * 0.35;
    });
    dust.rotation.y = t * 0.03;

    // Ease toward the pointer and scroll position.
    const scrollLift = Math.min(1, scrollY / (innerHeight || 1)) * 0.9;
    rig.rotation.y += ((pointer.x * 0.22) - rig.rotation.y) * 0.05;
    rig.rotation.x += ((pointer.y * 0.12) - rig.rotation.x) * 0.05;
    rig.position.y += (scrollLift - rig.position.y) * 0.08;
  };

  run(host, renderer, scene, camera, frame, resize);
  (canvas.closest('.hero-art') || host).classList.add('has-3d');
  return true;
}

/* ------------------------------------------------------------------ City network */

function network(canvas) {
  const host = canvas.parentElement;
  const renderer = makeRenderer(canvas);
  if (!renderer) return false;
  renderer.toneMapping = 0;
  const scene = new Scene();
  const camera = new PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0, 13);
  const rig = new Group();
  scene.add(rig);

  // Cities sit in two loose clouds, left and right, so the headline in the middle stays clear.
  const n = small() ? 46 : 90;
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const side = i % 2 ? 1 : -1;
    const x = side * (3.2 + Math.random() * 6.2);
    const y = (Math.random() * 2 - 1) * 4.2;
    const z = (Math.random() * 2 - 1) * 3;
    nodes.push({ base: [x, y, z], p: [x, y, z], phase: Math.random() * Math.PI * 2, speed: 0.25 + Math.random() * 0.4, hot: Math.random() < 0.22 });
  }
  const tex = dotTexture();
  const mkPoints = (list, size) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(new Float32Array(list.length * 3), 3));
    const m = new PointsMaterial({ map: tex, size, transparent: true, depthWrite: false, sizeAttenuation: true, opacity: 0.95 });
    return { pts: new Points(g, m), list };
  };
  const calm = mkPoints(nodes.filter((d) => !d.hot), 0.32);
  const hot = mkPoints(nodes.filter((d) => d.hot), 0.6);
  rig.add(calm.pts, hot.pts);

  // Links between nearby cities, rebuilt each frame as the cities drift.
  const maxLinks = n * 6;
  const lineGeo = new BufferGeometry();
  lineGeo.setAttribute('position', new Float32BufferAttribute(new Float32Array(maxLinks * 6), 3));
  const lineMat = new LineBasicMaterial({ transparent: true, opacity: 0.32, depthWrite: false });
  const lines = new LineSegments(lineGeo, lineMat);
  rig.add(lines);

  // A few bright signals travelling along links.
  const sig = mkPoints(Array.from({ length: small() ? 5 : 10 }, () => ({ a: 0, b: 1, t: Math.random() })), 0.42);
  rig.add(sig.pts);

  const recolour = () => {
    calm.pts.material.color.copy(token('--band-accent', '#F0B44C'));
    hot.pts.material.color.copy(token('--amber', '#D98A1C'));
    sig.pts.material.color.copy(token('--teal-2', '#2A8378'));
    lineMat.color.copy(token('--band-accent', '#F0B44C'));
  };
  recolour();
  new MutationObserver(recolour).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);

  const pointer = { x: 0, y: 0 };
  const band = canvas.closest('section') || host;
  band.addEventListener('pointermove', (e) => {
    const r = band.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = ((e.clientY - r.top) / r.height) * 2 - 1;
  }, { passive: true });

  const LINK = 2.7;
  let links = [];
  const write = (set) => {
    const a = set.pts.geometry.attributes.position;
    set.list.forEach((d, i) => a.setXYZ(i, d.p[0], d.p[1], d.p[2]));
    a.needsUpdate = true;
  };
  const frame = (t, dt) => {
    nodes.forEach((d) => {
      d.p[0] = d.base[0] + Math.sin(t * d.speed + d.phase) * 0.35;
      d.p[1] = d.base[1] + Math.cos(t * d.speed * 0.8 + d.phase) * 0.3;
      d.p[2] = d.base[2] + Math.sin(t * d.speed * 0.6 + d.phase * 2) * 0.3;
    });
    write(calm); write(hot);

    const pos = lineGeo.attributes.position;
    links = [];
    for (let i = 0; i < n && links.length < maxLinks; i++) {
      for (let j = i + 1; j < n && links.length < maxLinks; j++) {
        const a = nodes[i].p; const b = nodes[j].p;
        const dx = a[0] - b[0]; const dy = a[1] - b[1]; const dz = a[2] - b[2];
        if (dx * dx + dy * dy + dz * dz < LINK * LINK) {
          pos.setXYZ(links.length * 2, a[0], a[1], a[2]);
          pos.setXYZ(links.length * 2 + 1, b[0], b[1], b[2]);
          links.push([i, j]);
        }
      }
    }
    lineGeo.setDrawRange(0, links.length * 2);
    pos.needsUpdate = true;

    sig.list.forEach((s) => {
      s.t += dt * 0.6;
      if (s.t >= 1 || !links.length || !nodes[s.a] || !nodes[s.b]) {
        const l = links[Math.floor(Math.random() * links.length)] || [0, 1];
        [s.a, s.b] = Math.random() < 0.5 ? l : [l[1], l[0]];
        s.t = 0;
      }
      const a = nodes[s.a].p; const b = nodes[s.b].p;
      s.p = [a[0] + (b[0] - a[0]) * s.t, a[1] + (b[1] - a[1]) * s.t, a[2] + (b[2] - a[2]) * s.t];
    });
    write(sig);

    rig.rotation.y += ((pointer.x * 0.12 + Math.sin(t * 0.08) * 0.1) - rig.rotation.y) * 0.04;
    rig.rotation.x += ((pointer.y * 0.08) - rig.rotation.x) * 0.04;
  };
  run(host, renderer, scene, camera, frame);
  return true;
}

/* ------------------------------------------------------------------ Start */

function init() {
  if (saveData) return;
  const h = document.querySelector('[data-hero-3d]');
  if (h && !hero(h)) h.remove();
  const c = document.querySelector('[data-net-3d]');
  if (c && !network(c)) c.remove();
}

init();
