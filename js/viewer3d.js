/*
  X4 Builder Web - WebGL 3D station layout viewer.
  Supports two modes:
   - "simple" (default): instant 3D view built from component <part> bounding boxes and truss connectors;
   - "full": real game geometry parsed from XUMF (.xmf) LOD meshes in CatFS (zlib via DecompressionStream).
*/
'use strict';

const Viewer3D = (() => {
  const meshCache = new Map(); // macro -> Promise<MeshData> for full XMF meshes
  const simpleCache = new Map(); // macro -> Promise<MeshData> for simplified part-box meshes

  function reset() {
    meshCache.clear();
    simpleCache.clear();
  }

  // Palette matching svg.lay legend in css/app.css
  const COLORS = {
    p: [0.25, 0.65, 1.00], // production
    h: [0.37, 0.83, 0.54], // habitation
    s: [0.77, 0.60, 0.23], // storage
    d: [1.00, 0.48, 0.42], // dock / pier / buildmodule
    c: [0.69, 0.55, 1.00], // connectors
  };
  function entryColor(e) {
    if (e.connector) return COLORS.c;
    const m = Game.D.modules.get(e.macro);
    if (!m) return COLORS.p;
    if (m.class === 'dockarea' || m.class === 'pier' || m.class === 'buildmodule') return COLORS.d;
    if (m.class === 'habitation') return COLORS.h;
    if (m.class === 'storage') return COLORS.s;
    return COLORS.p;
  }

  // ---------- zlib inflate + XUMF (.xmf) binary parser ----------
  async function inflate(bytes) {
    try {
      const ds = new DecompressionStream('deflate');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) {
      // fallback if raw deflate without zlib wrapper ever occurs
      const ds = new DecompressionStream('deflate-raw');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
  }

  async function parseXmf(bytes) {
    if (!bytes || bytes.length < 64) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== 0x464d5558) return null; // 'XUMF' little-endian
    const bigEndian = bytes[5] !== 0;
    if (bigEndian) return null;
    const hsz = bytes[6], nb = bytes[8], bsz = bytes[9], nm = bytes[10], msz = bytes[11];
    const dataStart = hsz + nb * bsz + nm * msz;
    if (dataStart > bytes.length) return null;

    let vBuf = null, iBuf = null;
    for (let i = 0; i < nb; i++) {
      const off = hsz + i * bsz;
      if (off + 40 > bytes.length) break;
      const typ = dv.getUint32(off, true);
      const doff = dv.getUint32(off + 8, true);
      const cmp = dv.getUint32(off + 12, true);
      const dbytes = dv.getUint32(off + 24, true);
      const count = dv.getUint32(off + 28, true);
      const stride = dv.getUint32(off + 32, true);
      if (typ !== 0 && typ !== 30) continue;
      const start = dataStart + doff, end = start + dbytes;
      if (end > bytes.length || !count || !stride) continue;
      let slice = bytes.subarray(start, end);
      if (cmp) slice = await inflate(slice);
      if (typ === 0 && !vBuf && stride >= 12) vBuf = { raw: slice, count, stride };
      else if (typ === 30 && !iBuf && (stride === 2 || stride === 4)) iBuf = { raw: slice, count, stride };
    }
    if (!vBuf || !iBuf || iBuf.count < 3) return null;

    const pos = new Float32Array(vBuf.count * 3);
    const vdv = new DataView(vBuf.raw.buffer, vBuf.raw.byteOffset, vBuf.raw.byteLength);
    for (let i = 0; i < vBuf.count; i++) {
      const o = i * vBuf.stride;
      if (o + 12 > vBuf.raw.byteLength) break;
      pos[i * 3] = vdv.getFloat32(o, true);
      pos[i * 3 + 1] = vdv.getFloat32(o + 4, true);
      pos[i * 3 + 2] = vdv.getFloat32(o + 8, true);
    }
    const idx = new Uint32Array(iBuf.count);
    const idv = new DataView(iBuf.raw.buffer, iBuf.raw.byteOffset, iBuf.raw.byteLength);
    if (iBuf.stride === 2) {
      for (let i = 0; i < iBuf.count && i * 2 + 2 <= iBuf.raw.byteLength; i++) idx[i] = idv.getUint16(i * 2, true);
    } else {
      for (let i = 0; i < iBuf.count && i * 4 + 4 <= iBuf.raw.byteLength; i++) idx[i] = idv.getUint32(i * 4, true);
    }
    return { pos, idx };
  }

  // Append transformed geometry into flat growable buffers
  function appendPartMesh(posOut, idxOut, pos, idx, T) {
    const base = posOut.length / 3;
    const { qrot } = Layout._q;
    for (let i = 0; i < pos.length; i += 3) {
      const v = qrot(T.q, [pos[i], pos[i + 1], pos[i + 2]]);
      posOut.push(v[0] + T.p[0], v[1] + T.p[1], v[2] + T.p[2]);
    }
    for (let i = 0; i < idx.length; i++) idxOut.push(base + idx[i]);
  }

  const BOX_VERTS = [
    [-1, -1,  1], [ 1, -1,  1], [ 1,  1,  1], [-1,  1,  1],
    [ 1, -1, -1], [-1, -1, -1], [-1,  1, -1], [ 1,  1, -1],
    [-1,  1,  1], [ 1,  1,  1], [ 1,  1, -1], [-1,  1, -1],
    [-1, -1, -1], [ 1, -1, -1], [ 1, -1,  1], [-1, -1,  1],
    [ 1, -1,  1], [ 1, -1, -1], [ 1,  1, -1], [ 1,  1,  1],
    [-1, -1, -1], [-1, -1,  1], [-1,  1,  1], [-1,  1, -1],
  ];
  const BOX_IDX = [
    0, 1, 2, 0, 2, 3,   4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19, 20, 21, 22, 20, 22, 23,
  ];
  function appendBox(posOut, idxOut, box, T) {
    const base = posOut.length / 3;
    const { qrot } = Layout._q;
    const c = box.c || [0, 0, 0], h = box.h || [10, 10, 10];
    for (const bv of BOX_VERTS) {
      const lv = [c[0] + bv[0] * h[0], c[1] + bv[1] * h[1], c[2] + bv[2] * h[2]];
      const v = T ? qrot(T.q, lv) : lv;
      const p = T ? T.p : [0, 0, 0];
      posOut.push(v[0] + p[0], v[1] + p[1], v[2] + p[2]);
    }
    for (const k of BOX_IDX) idxOut.push(base + k);
  }

  // Oriented strut box from a to b with square cross-section radius r
  function appendStrut(posOut, idxOut, a, b, r) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1) return;
    const dir = [dx / len, dy / len, dz / len];
    const up = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const right = [up[1] * dir[2] - up[2] * dir[1], up[2] * dir[0] - up[0] * dir[2], up[0] * dir[1] - up[1] * dir[0]];
    const rl = Math.hypot(...right) || 1;
    const rx = right[0] / rl * r, ry = right[1] / rl * r, rz = right[2] / rl * r;
    const ux = (dir[1] * (right[2] / rl) - dir[2] * (right[1] / rl)) * r;
    const uy = (dir[2] * (right[0] / rl) - dir[0] * (right[2] / rl)) * r;
    const uz = (dir[0] * (right[1] / rl) - dir[1] * (right[0] / rl)) * r;
    const ring = (p, s1, s2) => [p[0] + s1 * rx + s2 * ux, p[1] + s1 * ry + s2 * uy, p[2] + s1 * rz + s2 * uz];
    const base = posOut.length / 3;
    const corners = [
      ring(a, -1, -1), ring(a, 1, -1), ring(a, 1, 1), ring(a, -1, 1),
      ring(b, -1, -1), ring(b, 1, -1), ring(b, 1, 1), ring(b, -1, 1),
    ];
    for (const pt of corners) posOut.push(pt[0], pt[1], pt[2]);
    const quads = [[0, 1, 2, 3], [5, 4, 7, 6], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
    for (const [q0, q1, q2, q3] of quads) idxOut.push(base + q0, base + q1, base + q2, base + q0, base + q2, base + q3);
  }

  function buildSimpleData(macro, g) {
    const pos = [], idx = [];
    if (!g) return { pos: new Float32Array(0), idx: new Uint32Array(0) };
    const isConn = Game.isConnector ? Game.isConnector(macro) : /^struct_/i.test(macro);
    if (isConn && g.snaps && g.snaps.length) {
      appendBox(pos, idx, { c: [0, 0, 0], h: [68, 68, 68] }, null);
      for (const s of g.snaps) appendStrut(pos, idx, [0, 0, 0], s.p, 38);
    } else if (g.parts && g.parts.length) {
      const archParts = g.parts.filter(p => p.box && (p.coll || /^(detail_[lm]|anim_cross)/i.test(p.name)));
      const useParts = archParts.length ? archParts : g.parts.filter(p => p.box);
      const seen = new Set();
      let count = 0;
      for (const p of useParts) {
        const key = `${Math.round(p.box.h[0])},${Math.round(p.box.h[1])},${Math.round(p.box.h[2])}@${Math.round(p.T.p[0])},${Math.round(p.T.p[1])},${Math.round(p.T.p[2])}`;
        if (seen.has(key)) continue;
        seen.add(key);
        appendBox(pos, idx, p.box, p.T);
        if (++count >= 12) break;
      }
      if (!pos.length && g.box) appendBox(pos, idx, g.box, null);
    } else if (g.box) {
      appendBox(pos, idx, g.box, null);
    }
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }

  function getSimpleMesh(macro) {
    if (!simpleCache.has(macro)) {
      simpleCache.set(macro, Layout.geometry(macro).then(g => buildSimpleData(macro, g)));
    }
    return simpleCache.get(macro);
  }

  const LOD_SUFS = ['lod3', 'lod2', 'lod1', 'lod0', 'collision'];
  async function loadPartXmf(pt) {
    if (!pt.geom) return null;
    for (const suf of LOD_SUFS) {
      const bytes = await CatFS.findBytes(`${pt.geom}/${pt.name}-${suf}.xmf`, pt.ext);
      if (!bytes || bytes.length < 64) continue;
      try {
        const mesh = await parseXmf(bytes);
        if (mesh) return mesh;
      } catch (e) { /* try next LOD */ }
    }
    return null;
  }

  function getFullMesh(macro) {
    if (!meshCache.has(macro)) {
      meshCache.set(macro, (async () => {
        const g = await Layout.geometry(macro);
        if (!g) return { pos: new Float32Array(0), idx: new Uint32Array(0) };
        const pos = [], idx = [];
        const parts = (g.parts || []).filter(p => p.geom);
        if (parts.length) {
          const loaded = await Promise.all(parts.map(p => loadPartXmf(p)));
          for (let i = 0; i < parts.length; i++) {
            const xm = loaded[i];
            if (xm) appendPartMesh(pos, idx, xm.pos, xm.idx, parts[i].T);
            else if (parts[i].coll && parts[i].box) appendBox(pos, idx, parts[i].box, parts[i].T);
          }
        }
        if (!pos.length) return buildSimpleData(macro, g);
        return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
      })());
    }
    return meshCache.get(macro);
  }

  // ---------- Matrix helpers (column-major Float32Array) ----------
  function m4Mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  function m4Transform(p, q) {
    const [x, y, z, w] = q;
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    return new Float32Array([
      1 - 2 * (yy + zz), 2 * (xy + wz),     2 * (xz - wy),     0,
      2 * (xy - wz),     1 - 2 * (xx + zz), 2 * (yz + wx),     0,
      2 * (xz + wy),     2 * (yz - wx),     1 - 2 * (xx + yy), 0,
      p[0],              p[1],              p[2],              1,
    ]);
  }
  function m4Persp(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }
  function m4LookAt(eye, ctr) {
    let zx = eye[0] - ctr[0], zy = eye[1] - ctr[1], zz = eye[2] - ctr[2];
    let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = zz, xy = 0, xz = -zx; // cross([0,1,0], z)
    l = Math.hypot(xx, xy, xz);
    if (l < 1e-4) { xx = 1; xy = 0; xz = 0; l = 1; }
    xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }

  // ---------- WebGL viewport controller ----------
  function createViewport(canvas, L) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true });
    if (!gl) return null;

    const VS = `#version 300 es
      in vec3 aPos;
      uniform mat4 uMV;
      uniform mat4 uMVP;
      out vec3 vPos;
      void main() {
        vec4 vp = uMV * vec4(aPos, 1.0);
        vPos = vp.xyz;
        gl_Position = uMVP * vec4(aPos, 1.0);
      }`;
    const FS = `#version 300 es
      precision highp float;
      in vec3 vPos;
      uniform vec3 uColor;
      uniform float uAlpha;
      out vec4 oCol;
      void main() {
        vec3 cx = cross(dFdx(vPos), dFdy(vPos));
        float len = length(cx);
        vec3 n = len > 1e-6 ? cx / len : vec3(0.0, 0.0, 1.0);
        float k1 = max(dot(n, normalize(vec3(0.55, 0.72, 0.65))), 0.0);
        float k2 = max(dot(n, normalize(vec3(-0.65, -0.35, 0.30))), 0.0);
        vec3 col = uColor * (0.30 + 0.68 * k1 + 0.22 * k2);
        oCol = vec4(col, uAlpha);
      }`;
    const LINE_VS = `#version 300 es
      in vec3 aPos;
      uniform mat4 uMVP;
      void main() { gl_Position = uMVP * vec4(aPos, 1.0); }`;
    const LINE_FS = `#version 300 es
      precision mediump float;
      uniform vec4 uColor;
      out vec4 oCol;
      void main() { oCol = uColor; }`;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const link = (vs, fs) => {
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      return p;
    };

    const prog = link(VS, FS);
    const lprog = link(LINE_VS, LINE_FS);
    const uMV = gl.getUniformLocation(prog, 'uMV');
    const uMVP = gl.getUniformLocation(prog, 'uMVP');
    const uCol = gl.getUniformLocation(prog, 'uColor');
    const uAlpha = gl.getUniformLocation(prog, 'uAlpha');
    const aPos = gl.getAttribLocation(prog, 'aPos');
    const luMVP = gl.getUniformLocation(lprog, 'uMVP');
    const luCol = gl.getUniformLocation(lprog, 'uColor');
    const laPos = gl.getAttribLocation(lprog, 'aPos');

    const gpuMeshes = new Map(); // cacheKey -> { vbo, ibo, count }
    const upload = (key, data) => {
      if (!data || !data.idx.length) return null;
      const vbo = gl.createBuffer(), ibo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data.pos, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.idx, gl.STATIC_DRAW);
      const obj = { vbo, ibo, count: data.idx.length };
      gpuMeshes.set(key, obj);
      return obj;
    };

    // Bounds & camera framing
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const e of L.entries) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], e.box.lo[i]); hi[i] = Math.max(hi[i], e.box.hi[i]); }
    const validB = lo[0] < hi[0];
    const ctr0 = validB ? [0, 1, 2].map(i => (lo[i] + hi[i]) / 2) : [0, 0, 0];
    const span = validB ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 2000;
    const radius = Math.max(300, span * 0.5);

    // Static reference XZ grid + bounding box wireframe lines
    const gridPos = [];
    const gy = validB ? lo[1] - 50 : 0;
    const gRad = Math.max(2000, Math.ceil(Math.max(...L.size, 2000) / 1000) * 1000);
    const gStep = gRad > 12000 ? 2000 : 1000;
    for (let x = -gRad; x <= gRad; x += gStep) gridPos.push(x, gy, -gRad, x, gy, gRad, -gRad, gy, x, gRad, gy, x);
    const gridVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, gridVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridPos), gl.STATIC_DRAW);
    const gridCount = gridPos.length / 3;

    const bboxEdges = [];
    const BOX_LINES = [[0,1],[1,3],[3,2],[2,0],[4,5],[5,7],[7,6],[6,4],[0,4],[1,5],[2,6],[3,7]];
    for (const e of L.entries) {
      const { lo: bl, hi: bh } = e.box;
      const pts = [];
      for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) pts.push([x ? bh[0] : bl[0], y ? bh[1] : bl[1], z ? bh[2] : bl[2]]);
      const col = entryColor(e);
      const arr = [];
      for (const [ia, ib] of BOX_LINES) arr.push(...pts[ia], ...pts[ib]);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.STATIC_DRAW);
      bboxEdges.push({ vbo, count: 24, col });
    }

    const cam = { yaw: 0.72, pitch: 0.46, dist: radius * 2.15, target: ctr0.slice() };
    const state = { mode: 'simple', showBoxes: false, showGrid: true, activeMap: new Map(), destroyed: false };

    const instanceList = L.entries.map(e => ({ e, mv: m4Transform(e.T.p, e.T.q), col: entryColor(e) }));

    function draw() {
      if (state.destroyed) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.027, 0.043, 0.063, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);

      const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
      const eye = [cam.target[0] + cam.dist * cp * sy, cam.target[1] + cam.dist * sp, cam.target[2] + cam.dist * cp * cy];
      const view = m4LookAt(eye, cam.target);
      const near = Math.max(5, cam.dist - radius * 2.4);
      const far = Math.max(near + 2000, cam.dist + radius * 3.0);
      const proj = m4Persp(45 * Math.PI / 180, w / h, near, far);
      const vp = m4Mul(proj, view);

      if (state.showGrid) {
        gl.useProgram(lprog);
        gl.uniformMatrix4fv(luMVP, false, vp);
        gl.uniform4f(luCol, 0.16, 0.22, 0.30, 1.0);
        gl.bindBuffer(gl.ARRAY_BUFFER, gridVbo);
        gl.enableVertexAttribArray(laPos);
        gl.vertexAttribPointer(laPos, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.LINES, 0, gridCount);
      }

      gl.useProgram(prog);
      gl.enableVertexAttribArray(aPos);
      gl.uniform1f(uAlpha, 1.0);
      for (const item of instanceList) {
        const key = (state.activeMap.has(item.e.macro) ? state.mode + ':' : 'simple:') + item.e.macro;
        const gm = gpuMeshes.get(key) || gpuMeshes.get('simple:' + item.e.macro);
        if (!gm) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, gm.vbo);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gm.ibo);
        gl.uniformMatrix4fv(uMV, false, m4Mul(view, item.mv));
        gl.uniformMatrix4fv(uMVP, false, m4Mul(vp, item.mv));
        gl.uniform3f(uCol, item.col[0], item.col[1], item.col[2]);
        gl.drawElements(gl.TRIANGLES, gm.count, gl.UNSIGNED_INT, 0);
      }

      if (state.showBoxes) {
        gl.useProgram(lprog);
        gl.uniformMatrix4fv(luMVP, false, vp);
        gl.enableVertexAttribArray(laPos);
        for (const b of bboxEdges) {
          gl.uniform4f(luCol, b.col[0], b.col[1], b.col[2], 1.0);
          gl.bindBuffer(gl.ARRAY_BUFFER, b.vbo);
          gl.vertexAttribPointer(laPos, 3, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.LINES, 0, b.count);
        }
      }
    }

    // Interactive orbit / pan / zoom controls
    let modePtr = null, lx = 0, ly = 0;
    const onDown = e => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      modePtr = (e.button === 2 || e.shiftKey) ? 'pan' : 'rot';
      lx = e.clientX; ly = e.clientY;
    };
    const onMove = e => {
      if (!modePtr) return;
      const dx = e.clientX - lx, dy = e.clientY - ly; lx = e.clientX; ly = e.clientY;
      if (modePtr === 'rot') {
        cam.yaw -= dx * 0.007;
        cam.pitch = Math.max(-1.55, Math.min(1.55, cam.pitch + dy * 0.007));
      } else {
        const s = cam.dist * 0.0014;
        const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
        const sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch);
        // right vector (cy, 0, -sy), screen up (-sy*sp, cp, -cy*sp)
        cam.target[0] -= (dx * cy - dy * sy * sp) * s;
        cam.target[1] += dy * cp * s;
        cam.target[2] -= (-dx * sy - dy * cy * sp) * s;
      }
      requestAnimationFrame(draw);
    };
    const onUp = () => { modePtr = null; };
    const onWheel = e => {
      e.preventDefault();
      cam.dist = Math.max(80, Math.min(radius * 12, cam.dist * Math.exp(e.deltaY * 0.0011)));
      requestAnimationFrame(draw);
    };
    const onCtx = e => e.preventDefault();
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onCtx);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => requestAnimationFrame(draw)) : null;
    if (ro) ro.observe(canvas);

    let loadSeq = 0;
    async function setMode(mode, onProgress) {
      const seq = ++loadSeq;
      state.mode = mode;
      const macros = [...new Set(L.entries.map(e => e.macro))];
      if (mode === 'simple') {
        for (const m of macros) {
          if (!gpuMeshes.has('simple:' + m)) upload('simple:' + m, await getSimpleMesh(m));
        }
        if (seq === loadSeq && !state.destroyed) draw();
        return;
      }
      let done = 0;
      for (const m of macros) {
        if (!gpuMeshes.has('simple:' + m)) upload('simple:' + m, await getSimpleMesh(m));
      }
      if (seq === loadSeq && !state.destroyed) draw();
      const queue = macros.slice();
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (queue.length && seq === loadSeq && !state.destroyed) {
          const m = queue.shift();
          if (!gpuMeshes.has('full:' + m)) {
            const data = await getFullMesh(m);
            if (seq !== loadSeq || state.destroyed) return;
            upload('full:' + m, data);
          }
          state.activeMap.set(m, true);
          done++;
          if (onProgress) onProgress(done, macros.length);
          if (done % 4 === 0 || done === macros.length) requestAnimationFrame(draw);
        }
      }));
    }

    function setCamera(preset) {
      if (preset === 'top') { cam.yaw = 0; cam.pitch = 1.55; }
      else if (preset === 'side') { cam.yaw = 0; cam.pitch = 0.0; }
      else { cam.yaw = 0.72; cam.pitch = 0.46; }
      cam.dist = radius * 2.15;
      cam.target = ctr0.slice();
      requestAnimationFrame(draw);
    }

    function destroy() {
      state.destroyed = true;
      loadSeq++;
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onCtx);
      if (ro) ro.disconnect();
      for (const gm of gpuMeshes.values()) { gl.deleteBuffer(gm.vbo); gl.deleteBuffer(gm.ibo); }
      gpuMeshes.clear();
      gl.deleteBuffer(gridVbo);
      for (const b of bboxEdges) gl.deleteBuffer(b.vbo);
    }

    return {
      setMode,
      setCamera,
      setBoxes: v => { state.showBoxes = !!v; requestAnimationFrame(draw); },
      setGrid: v => { state.showGrid = !!v; requestAnimationFrame(draw); },
      redraw: () => requestAnimationFrame(draw),
      destroy,
    };
  }

  return { createViewport, reset, _parseXmf: parseXmf, _getSimpleMesh: getSimpleMesh, _getFullMesh: getFullMesh };
})();
