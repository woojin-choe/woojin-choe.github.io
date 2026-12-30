/**
 * Pohang MICE Rehearsal 3D Miniature City Viewer.
 * Reuses Three.js r147 + OrbitControls + BufferGeometryUtils & miniature architectural aesthetic
 * from Daegu Dongseongno 3D, extended with:
 * - Pohang-wide corridor arterials, coastline, Hyeongsan River & Pohang Canal
 * - On-demand per-focus-zone 3D detail tiles (POSTECH, Pohang Station, Terminal/City Hall, Jukdo, Yeongildae, Guryongpo)
 * - Exact pure-JS vehicle interpolation along real road shapes (src/transit/vehicle_state.js)
 * - Live scenario switching (baseline / shuttle / voucher / schedule_shift), time-basis filter,
 *   deterministic play/pause/speed/rewind/seek, and click inspection for buses, agents, buildings, and POIs.
 */

import { getActiveVehiclesAt } from '../src/transit/vehicle_state.js';
import { formatServiceSec } from '../src/core/clock.js';

const THREE = window.THREE;
THREE.ColorManagement.legacyMode = false;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtWon = (v) => `${Math.round(v || 0).toLocaleString('en-US')}원`;

const CAT_STYLE = {
  food: { ko: '음식점', col: '#e8613c' },
  cafe: { ko: '카페', col: '#b9733f' },
  bar: { ko: '주점', col: '#8c4fd1' },
  shop: { ko: '쇼핑', col: '#2f8f6b' },
  tourism: { ko: '관광', col: '#0284c7' },
  lodging: { ko: '숙박', col: '#475569' },
};

const AGENT_STATE_COL = {
  at_venue: '#64748b',
  walk: '#2563eb',
  walk_and_wait: '#eab308',
  public_bus: '#15803d',
  shuttle: '#ea580c',
  transit: '#15803d',
  car: '#6366f1',
  taxi: '#f59e0b',
  stay: '#e11d48',
};

const WALL_PALETTE = ['#f8fafc', '#f1f5f9', '#f5f5f4', '#eef2f6', '#f4f6f8', '#eff2f5'];
const ROOF_COL = '#bfc8d2';

function shapeOf(pts) {
  return new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], -p[1])));
}

function ribbonGeo(pts, w, y = 0, maxSegLen = Infinity) {
  const pos = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[i + 1];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const L = Math.hypot(dx, dz);
    if (L < 0.2 || L > maxSegLen) continue;
    const nx = (-dz / L) * (w / 2);
    const nz = (dx / L) * (w / 2);
    pos.push(
      x1 + nx, y, z1 + nz, x2 + nx, y, z2 + nz, x1 - nx, y, z1 - nz,
      x1 - nx, y, z1 - nz, x2 + nx, y, z2 + nz, x2 - nx, y, z2 - nz
    );
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  return g;
}

function mergeGeos(arr) {
  const valid = arr.filter(Boolean);
  if (!valid.length) return null;
  return THREE.BufferGeometryUtils.mergeBufferGeometries(valid, false);
}

async function init() {
  const [webCity, webTransit, replayBundle] = await Promise.all([
    fetch('../data/processed/web_city.json').then((r) => r.json()),
    fetch('../data/processed/web_transit.json').then((r) => r.json()),
    fetch('../data/processed/web_replay_bundle.json').then((r) => r.json()),
  ]);

  const cityCfg = webCity.city_config;

  // ── Renderer & Scene ──────────────────────────────────────
  const canvas = $('#c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputEncoding = THREE.sRGBEncoding;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#dfe8f0');
  scene.fog = new THREE.Fog('#dfe8f0', 12000, 34000);

  const camera = new THREE.PerspectiveCamera(40, 1, 5, 60000);
  camera.position.set(-1400, 4600, 5600);
  const controls = new THREE.OrbitControls(camera, canvas);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minDistance = 80;
  controls.maxDistance = 26000;
  controls.screenSpacePanning = false;
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };

  scene.add(new THREE.HemisphereLight('#ffffff', '#94a3b8', 0.65));
  const sun = new THREE.DirectionalLight('#ffffff', 0.95);
  sun.position.set(-2200, 4200, 1800);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -4500; sc.right = 4500; sc.top = 4500; sc.bottom = -4500; sc.near = 200; sc.far = 14000;
  sun.shadow.bias = -0.0005;
  scene.add(sun);

  // Ground (flat_approximation explicitly displayed)
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(60000, 60000),
    new THREE.MeshLambertMaterial({ color: '#d7dfe6' })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // ── Water, Rivers, Coastlines ─────────────────────────────
  {
    const waterGeos = [];
    for (const wl of webCity.water_lines || []) {
      const g = ribbonGeo(wl.pts, wl.width_m || 25, 0.15);
      if (g) waterGeos.push(g);
    }
    for (const wp of webCity.water_polys || []) {
      if (wp.pts.length < 3) continue;
      const g = new THREE.ShapeGeometry(shapeOf(wp.pts));
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0.14, 0);
      waterGeos.push(g);
    }
    const mg = mergeGeos(waterGeos);
    if (mg) {
      scene.add(new THREE.Mesh(mg, new THREE.MeshLambertMaterial({ color: '#8ac2e8' })));
    }
    const coastGeos = (webCity.coastlines || []).map((pts) => ribbonGeo(pts, 18, 0.22));
    const mcg = mergeGeos(coastGeos);
    if (mcg) {
      scene.add(new THREE.Mesh(mcg, new THREE.MeshBasicMaterial({ color: '#3b82f6', transparent: true, opacity: 0.7 })));
    }
  }

  // ── Overview Arterial Roads & Bridges ─────────────────────
  {
    const roadGeos = [];
    const bridgeGeos = [];
    for (const r of webCity.overview_roads || []) {
      const g = ribbonGeo(r.pts, Math.max(8, r.w * 1.15), r.bridge ? 1.4 : 0.35);
      if (!g) continue;
      if (r.bridge) bridgeGeos.push(g);
      else roadGeos.push(g);
    }
    const mg = mergeGeos(roadGeos);
    if (mg) {
      const m = new THREE.Mesh(mg, new THREE.MeshLambertMaterial({ color: '#9aa5b1' }));
      m.receiveShadow = true;
      scene.add(m);
    }
    const mb = mergeGeos(bridgeGeos);
    if (mb) {
      scene.add(new THREE.Mesh(mb, new THREE.MeshLambertMaterial({ color: '#64748b' })));
    }
  }

  // ── Focus Zone Outlines & Floating Labels ─────────────────
  const zoneMetaById = new Map();
  const zoneSprites = [];
  for (const z of cityCfg.focus_zones) {
    zoneMetaById.set(z.zone_id, z);
    const [[x0, z0], [x1, z1]] = z.bbox_xz;
    const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
    const minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
    const ring = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ], [minX, minZ]];
    const rg = ribbonGeo(ring, 12, 0.55);
    if (rg) {
      const colHex = z.role === 'venue' ? '#ea580c' : z.role === 'commercial' ? '#dc2626' : z.role === 'long_range_tourism' ? '#7c3aed' : '#2563eb';
      scene.add(new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.65 })));
    }
    // Canvas label anchored gracefully at northern edge of zone bbox & distance-scaled
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    ctx.font = '800 36px "Apple SD Gothic Neo", sans-serif';
    const tw = Math.ceil(ctx.measureText(z.name).width) + 28;
    cv.width = tw; cv.height = 56;
    ctx.fillStyle = 'rgba(15,23,42,0.80)';
    ctx.fillRect(0, 0, tw, 56);
    ctx.font = '800 32px "Apple SD Gothic Neo", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(z.name, tw / 2, 28);
    const tex = new THREE.CanvasTexture(cv);
    tex.encoding = THREE.sRGBEncoding;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, opacity: 0.92 }));
    sp.position.set(z.center_xz[0], 68, minZ - 40);
    sp.userData.aspect = tw / 56;
    sp.renderOrder = 10;
    scene.add(sp);
    zoneSprites.push(sp);
  }

  // ── Transit Route Shapes Layer (Public Bus + Dynamic Shuttle) ──
  const publicRouteGroup = new THREE.Group();
  {
    const busShapeGeos = [];
    for (const sh of webTransit.shapes || []) {
      // Skip gaps > 420m in OSM relation way chains so no diagonal jump lines appear
      const g = ribbonGeo(sh.ordered_points, 7.5, 0.65, 420);
      if (g) busShapeGeos.push(g);
    }
    const mg = mergeGeos(busShapeGeos);
    if (mg) {
      publicRouteGroup.add(new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ color: '#16a34a', transparent: true, opacity: 0.36, depthWrite: false })));
    }
  }
  scene.add(publicRouteGroup);

  const shuttleRouteGroup = new THREE.Group();
  scene.add(shuttleRouteGroup);

  // ── On-Demand Focus-Zone Detail Tiles (Buildings, Local Roads, POIs) ──
  const loadedTiles = new Map();
  const tileGroups = new Map();
  const clickableBuildings = []; // { mesh, triToB, buildings }
  const clickablePois = []; // { poi, x, y, z }
  let showPois = true;

  const bldgMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  async function loadZoneTile(zoneId) {
    if (loadedTiles.has(zoneId)) return loadedTiles.get(zoneId);
    const tile = await fetch(`../data/processed/tiles/tile_${zoneId}.json`).then((r) => r.json());
    loadedTiles.set(zoneId, tile);

    const grp = new THREE.Group();
    // Greens
    const greenGeos = [];
    for (const gr of tile.greens || []) {
      if (gr.pts.length < 3) continue;
      const g = new THREE.ShapeGeometry(shapeOf(gr.pts));
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0.2, 0);
      greenGeos.push(g);
    }
    const mgGreen = mergeGeos(greenGeos);
    if (mgGreen) grp.add(new THREE.Mesh(mgGreen, new THREE.MeshLambertMaterial({ color: '#b7d69c' })));

    // Local roads
    const locRoadGeos = [];
    for (const r of tile.roads || []) {
      const g = ribbonGeo(r.pts, Math.max(3.2, r.w), r.bridge ? 1.45 : 0.42);
      if (g) locRoadGeos.push(g);
    }
    const mgRoad = mergeGeos(locRoadGeos);
    if (mgRoad) grp.add(new THREE.Mesh(mgRoad, new THREE.MeshLambertMaterial({ color: '#b8c2cc' })));

    // Buildings (merged geometry + vertex colors + edges)
    const bGeos = [];
    const triToB = [];
    const cRoof = new THREE.Color(ROOF_COL);
    tile.buildings.forEach((b, bi) => {
      if (!b.p || b.p.length < 3) return;
      const g = new THREE.ExtrudeGeometry(shapeOf(b.p), { depth: b.h, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      const n = g.attributes.position.count;
      const colArr = new Float32Array(n * 3);
      const cw = new THREE.Color(WALL_PALETTE[bi % WALL_PALETTE.length]);
      for (const gr of g.groups) {
        const cc = gr.materialIndex === 0 ? cRoof : cw;
        for (let i = gr.start; i < gr.start + gr.count; i++) {
          colArr[i * 3] = cc.r;
          colArr[i * 3 + 1] = cc.g;
          colArr[i * 3 + 2] = cc.b;
        }
      }
      g.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      g.clearGroups();
      for (let t = 0; t < n / 3; t++) triToB.push(bi);
      bGeos.push(g);
    });
    const mergedB = mergeGeos(bGeos);
    if (mergedB) {
      const bMesh = new THREE.Mesh(mergedB, bldgMat);
      bMesh.castShadow = true;
      bMesh.receiveShadow = true;
      grp.add(bMesh);
      const eg = new THREE.EdgesGeometry(mergedB, 35);
      grp.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: '#8894a0', transparent: true, opacity: 0.45 })));
      clickableBuildings.push({ mesh: bMesh, triToB, buildings: tile.buildings, zoneId });
    }

    // POIs points
    const poiPos = [];
    const poiCol = [];
    for (const p of tile.pois || []) {
      const st = CAT_STYLE[p.c] || { col: '#64748b' };
      const cc = new THREE.Color(st.col);
      poiPos.push(p.x, 14, p.z);
      poiCol.push(cc.r, cc.g, cc.b);
      clickablePois.push({ poi: p, zoneId, x: p.x, y: 14, z: p.z });
    }
    if (poiPos.length) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.Float32BufferAttribute(poiPos, 3));
      pg.setAttribute('color', new THREE.Float32BufferAttribute(poiCol, 3));
      const pMesh = new THREE.Points(pg, new THREE.PointsMaterial({ size: 11, sizeAttenuation: false, vertexColors: true }));
      pMesh.visible = showPois;
      pMesh.userData.isPoiLayer = true;
      grp.add(pMesh);
    }

    scene.add(grp);
    tileGroups.set(zoneId, grp);
    return tile;
  }

  // Preload core MICE corridor tiles (POSTECH, Jukdo Market, Yeongildae)
  await Promise.all(['postech', 'jukdo_market', 'yeongildae'].map(loadZoneTile));

  // ── Transit Index Assembly for Pure JS Vehicle Interpolation ──
  let activeScenarioId = 'baseline';
  let activeTransitIndex = null;
  let activeVehicles = [];
  let activeGroups = [];
  let basisFilter = new Set(['published', 'observed', 'estimated', 'scenario']);

  function rebuildActiveScenario(scenarioId) {
    activeScenarioId = scenarioId;
    const sc = replayBundle.scenarios[scenarioId];
    activeGroups = sc.groups;

    // Rebuild shuttle route overlay
    while (shuttleRouteGroup.children.length) {
      const ch = shuttleRouteGroup.children.pop();
      ch.geometry?.dispose();
    }
    if (sc.shuttle.shapes.length) {
      const sGeos = sc.shuttle.shapes.map((sh) => ribbonGeo(sh.ordered_points, 15, 0.9));
      const mg = mergeGeos(sGeos);
      if (mg) {
        shuttleRouteGroup.add(new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ color: '#ea580c', transparent: true, opacity: 0.85, depthWrite: false })));
      }
    }

    // Build TransitIndex-compatible object for src/transit/vehicle_state.js
    const stopsById = new Map(webTransit.stops.map((s) => [s.stop_id, s]));
    for (const s of sc.shuttle.stops) stopsById.set(s.stop_id, s);
    const patternsById = new Map(webTransit.patterns.map((p) => [p.pattern_id, p]));
    const shapesById = new Map(webTransit.shapes.map((sh) => [sh.shape_id, sh]));
    for (const sh of sc.shuttle.shapes) shapesById.set(sh.shape_id, sh);

    const activeTrips = webTransit.trips.concat(sc.shuttle.trips);
    const tripsById = new Map(activeTrips.map((t) => [t.trip_id, t]));
    const stopTimesByTrip = new Map();
    for (const st of webTransit.stop_times) {
      if (!stopTimesByTrip.has(st.trip_id)) stopTimesByTrip.set(st.trip_id, []);
      stopTimesByTrip.get(st.trip_id).push(st);
    }
    for (const st of sc.shuttle.stop_times) {
      if (!stopTimesByTrip.has(st.trip_id)) stopTimesByTrip.set(st.trip_id, []);
      stopTimesByTrip.get(st.trip_id).push(st);
    }

    // Minimal capacityTracker adapter for vehicle_state.js
    const capState = new Map();
    for (const [tid, occ] of Object.entries(sc.trip_occupancy || {})) {
      capState.set(tid, { bgLoad: occ.bg, miceSegments: occ.segs });
    }
    activeTransitIndex = {
      stopsById,
      patternsById,
      shapesById,
      tripsById,
      activeTrips,
      stopTimesByTrip,
      capAdapter: { state: capState },
    };

    updateScenarioUI(sc);
    updateDynamicEntities(simSec);
  }

  // ── Instanced Vehicle (Bus/Shuttle) & Agent Meshes ────────
  const MAX_VEH = 300;
  const vehGeo = new THREE.BoxGeometry(26, 16, 56);
  vehGeo.translate(0, 9, 0);
  const vehMesh = new THREE.InstancedMesh(vehGeo, new THREE.MeshLambertMaterial({ color: '#ffffff' }), MAX_VEH);
  vehMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  vehMesh.castShadow = true;
  vehMesh.frustumCulled = false;
  scene.add(vehMesh);

  const MAX_AGENTS = 1000;
  const agentPos = new Float32Array(MAX_AGENTS * 3);
  const agentCol = new Float32Array(MAX_AGENTS * 3);
  const agentGeo = new THREE.BufferGeometry();
  agentGeo.setAttribute('position', new THREE.BufferAttribute(agentPos, 3));
  agentGeo.setAttribute('color', new THREE.BufferAttribute(agentCol, 3));
  const agentPts = new THREE.Points(
    agentGeo,
    new THREE.PointsMaterial({ size: 10, sizeAttenuation: false, vertexColors: true, depthTest: false })
  );
  agentPts.renderOrder = 6;
  agentPts.frustumCulled = false;
  scene.add(agentPts);

  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3(1, 1, 1);
  const _up = new THREE.Vector3(0, 1, 0);
  const _cBus = new THREE.Color('#16a34a');
  const _cShuttle = new THREE.Color('#ea580c');
  let renderedAgents = [];

  function updateDynamicEntities(tSec) {
    if (!activeTransitIndex) return;
    activeVehicles = getActiveVehiclesAt(tSec, activeTransitIndex, activeTransitIndex.capAdapter, { basisFilter });
    const vehById = new Map();
    const vCount = Math.min(MAX_VEH, activeVehicles.length);
    vehMesh.count = vCount;
    for (let i = 0; i < vCount; i++) {
      const v = activeVehicles[i];
      vehById.set(v.trip_id, v);
      _p.set(v.x, 1.5, v.z);
      _q.setFromAxisAngle(_up, v.headingRad);
      _s.set(v.mode === 'shuttle' ? 1.35 : 1.0, v.mode === 'shuttle' ? 1.35 : 1.0, v.mode === 'shuttle' ? 1.35 : 1.0);
      _m.compose(_p, _q, _s);
      vehMesh.setMatrixAt(i, _m);
      vehMesh.setColorAt(i, v.mode === 'shuttle' ? _cShuttle : _cBus);
    }
    vehMesh.instanceMatrix.needsUpdate = true;
    if (vehMesh.instanceColor) vehMesh.instanceColor.needsUpdate = true;

    // Agent group dots
    renderedAgents = [];
    const nG = Math.min(MAX_AGENTS, activeGroups.length);
    let inTransit = 0, atVenue = 0, dining = 0, returned = 0;
    for (let i = 0; i < MAX_AGENTS; i++) {
      if (i >= nG) {
        agentPos[i * 3 + 1] = -99999;
        continue;
      }
      const g = activeGroups[i];
      const segs = g.segs;
      if (!segs || !segs.length) {
        agentPos[i * 3 + 1] = -99999;
        continue;
      }
      let x = segs[0].x0;
      let z = segs[0].z0;
      let kind = 'at_venue';
      if (tSec < segs[0].t0) {
        atVenue += g.n;
      } else if (tSec >= segs[segs.length - 1].t1) {
        returned += g.n;
        agentPos[i * 3 + 1] = -99999;
        continue;
      } else {
        let seg = null;
        for (let k = 0; k < segs.length; k++) {
          if (tSec >= segs[k].t0 && tSec <= segs[k].t1) {
            seg = segs[k];
            break;
          }
        }
        if (!seg) {
          agentPos[i * 3 + 1] = -99999;
          continue;
        }
        kind = seg.k;
        if (seg.tr && vehById.has(seg.tr)) {
          const vh = vehById.get(seg.tr);
          x = vh.x;
          z = vh.z;
          inTransit += g.n;
        } else {
          const f = seg.t1 > seg.t0 ? Math.max(0, Math.min(1, (tSec - seg.t0) / (seg.t1 - seg.t0))) : 1;
          x = seg.x0 + (seg.x1 - seg.x0) * f;
          z = seg.z0 + (seg.z1 - seg.z0) * f;
          if (kind === 'stay') dining += g.n;
          else inTransit += g.n;
        }
      }
      const jitter = (i % 9) * 3.2;
      const px = x + Math.cos(i) * jitter;
      const pz = z + Math.sin(i) * jitter;
      agentPos[i * 3] = px;
      agentPos[i * 3 + 1] = 22;
      agentPos[i * 3 + 2] = pz;
      const cc = new THREE.Color(AGENT_STATE_COL[kind] || '#2563eb');
      agentCol[i * 3] = cc.r;
      agentCol[i * 3 + 1] = cc.g;
      agentCol[i * 3 + 2] = cc.b;
      renderedAgents.push({ group: g, x: px, y: 22, z: pz, kind });
    }
    agentGeo.attributes.position.needsUpdate = true;
    agentGeo.attributes.color.needsUpdate = true;

    $('#clk').textContent = formatServiceSec(tSec);
    $('#seek').value = Math.round(tSec);
    $('#sampleNote').textContent = `계산 ${replayBundle.event.total_participants.toLocaleString()}명 (${activeGroups.length}그룹) · 운행차량 ${activeVehicles.length}대 · 이동 ${inTransit}명 · 체류 ${dining}명 · 복귀 ${returned}명`;
  }

  // ── UI Wiring ─────────────────────────────────────────────
  $('#cityStat').textContent =
    `${cityCfg.city_name_ko} · 건물 ${cityCfg.summary.buildings_total.toLocaleString()}채 · POI ${cityCfg.summary.pois_total}곳 · ` +
    `버스 ${webTransit.summary.unique_route_numbers.length}개 노선(${webTransit.summary.stops_count}정류장)`;

  $('#statusBadges').innerHTML = [
    `<span class="badge real">도로·정류장·선형: OSM 실측</span>`,
    `<span class="badge est">지형: ${cityCfg.terrain_mode}</span>`,
    `<span class="badge est">버스시각: estimated</span>`,
    `<span class="badge syn">행사: 합성 샘플 (1,500명)</span>`,
  ].join('');

  const SCEN_LIST = [
    ['baseline', '기본안'],
    ['shuttle', '셔틀 변경안'],
    ['voucher', '바우처안'],
    ['schedule_shift', '17시 조기종료'],
  ];
  for (const [id, label] of SCEN_LIST) {
    const b = document.createElement('button');
    b.className = 'bt' + (id === 'shuttle' ? ' shuttle' : '') + (id === activeScenarioId ? ' on' : '');
    b.textContent = label;
    b.onclick = () => {
      $('#scenarioBtns').querySelectorAll('.bt').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      rebuildActiveScenario(id);
    };
    $('#scenarioBtns').appendChild(b);
  }

  function flyToZone(zoneId) {
    if (zoneId === 'overview') {
      controls.target.set(0, 0, 0);
      camera.position.set(-1400, 4800, 6200);
      controls.update();
      return;
    }
    const z = zoneMetaById.get(zoneId);
    if (!z) return;
    loadZoneTile(zoneId);
    const [cx, cz] = z.center_xz;
    controls.target.set(cx, 0, cz);
    camera.position.set(cx - 520, z.camera_default?.height_m || 720, cz + (z.camera_default?.distance_m || 920));
    controls.update();
  }

  {
    const ovBtn = document.createElement('button');
    ovBtn.className = 'bt on';
    ovBtn.textContent = '포항 전체';
    ovBtn.onclick = () => {
      $('#zoneBtns').querySelectorAll('.bt').forEach((x) => x.classList.remove('on'));
      ovBtn.classList.add('on');
      flyToZone('overview');
    };
    $('#zoneBtns').appendChild(ovBtn);

    for (const z of cityCfg.focus_zones) {
      const b = document.createElement('button');
      b.className = 'bt';
      b.textContent = z.name.split('·')[0].trim();
      b.onclick = () => {
        $('#zoneBtns').querySelectorAll('.bt').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        flyToZone(z.zone_id);
      };
      $('#zoneBtns').appendChild(b);
    }
  }

  const FILTERS = [
    ['estimated 버스', true, (v) => { if (v) basisFilter.add('estimated'); else basisFilter.delete('estimated'); updateDynamicEntities(simSec); }],
    ['scenario 셔틀', true, (v) => { if (v) basisFilter.add('scenario'); else basisFilter.delete('scenario'); updateDynamicEntities(simSec); }],
    ['버스 노선선형', true, (v) => { publicRouteGroup.visible = v; }],
    ['가게 POI', true, (v) => { showPois = v; tileGroups.forEach((g) => g.children.forEach((c) => { if (c.userData.isPoiLayer) c.visible = v; })); }],
    ['전 구역 건물로드', false, async (v) => { if (v) await Promise.all(cityCfg.focus_zones.map((z) => loadZoneTile(z.zone_id))); }],
  ];
  for (const [label, initOn, fn] of FILTERS) {
    const b = document.createElement('button');
    b.className = 'bt' + (initOn ? ' on' : '');
    b.textContent = label;
    let st = initOn;
    b.onclick = () => {
      st = !st;
      b.classList.toggle('on', st);
      fn(st);
    };
    $('#filterBtns').appendChild(b);
  }

  function updateScenarioUI(sc) {
    const s = sc.metrics.summary;
    const d = sc.delta_vs_baseline;
    const dTag = (val, unit = '', invert = false) => {
      if (!d || val === 0) return '';
      const good = invert ? val < 0 : val > 0;
      const cls = good ? 'delta-up' : 'delta-dn';
      const sign = val > 0 ? '+' : '';
      return ` <span class="${cls}">(${sign}${val.toLocaleString()}${unit})</span>`;
    };
    $('#kpiRow').innerHTML = `
      <div class="kpi"><b>${s.visited_local_commercial_zones.toLocaleString()}명</b><span>상권 방문${d ? dTag(d.visited_local_zones_delta, '명') : ''}</span></div>
      <div class="kpi"><b>${Math.round(s.total_commercial_spend_krw / 10000).toLocaleString()}만원</b><span>총 상권 소비${d ? dTag(Math.round(d.total_commercial_spend_delta_krw / 10000), '만') : ''}</span></div>
      <div class="kpi"><b>${s.avg_transit_wait_min}분</b><span>평균 버스 대기${d ? dTag(d.avg_transit_wait_min_delta, '분', true) : ''}</span></div>
      <div class="kpi"><b>${s.transit_full_denials}건</b><span>만차 미탑승${d ? dTag(d.transit_full_denials_delta, '', true) : ''}</span></div>
      <div class="kpi"><b>${Math.round(s.operator_costs.total_operator_cost_krw / 10000).toLocaleString()}만원</b><span>운영비(셔틀+바우처)</span></div>
    `;

    const tbody = $('#zoneTbl tbody');
    tbody.innerHTML = '';
    for (const [zid, z] of Object.entries(sc.metrics.by_zone)) {
      const zd = d?.zone_deltas?.[zid];
      const deltaStr = zd ? `${zd.total_spend_delta_krw >= 0 ? '+' : ''}${Math.round(zd.total_spend_delta_krw / 10000)}만` : '-';
      const cls = zd ? (zd.total_spend_delta_krw > 0 ? 'delta-up' : zd.total_spend_delta_krw < 0 ? 'delta-dn' : '') : '';
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(z.name.split('·')[0].trim())}</td><td>${z.visits}</td><td>${Math.round(z.total_spend_krw / 10000).toLocaleString()}</td><td class="${cls}">${deltaStr}</td>`;
      tr.style.cursor = 'pointer';
      tr.onclick = () => flyToZone(zid);
      tbody.appendChild(tr);
    }
  }

  // ── Click Inspection (Vehicle / Agent / POI / Building) ───
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const projV = new THREE.Vector3();

  function showInfo(html) {
    $('#infoBody').innerHTML = html;
    $('#info').style.display = 'block';
  }
  $('#close').onclick = () => { $('#info').style.display = 'none'; };

  let downAt = null;
  canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // 1. Check active vehicles (nearest projected screen point within 20px)
    let bestVeh = null, bestVd = 22 * 22;
    for (const v of activeVehicles) {
      projV.set(v.x, 12, v.z).project(camera);
      if (projV.z > 1) continue;
      const sx = ((projV.x + 1) / 2) * rect.width;
      const sy = ((1 - projV.y) / 2) * rect.height;
      const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
      if (d2 < bestVd) { bestVd = d2; bestVeh = v; }
    }
    if (bestVeh) {
      const badgeCls = bestVeh.time_basis === 'scenario' ? 'scen' : bestVeh.time_basis === 'published' ? 'real' : 'est';
      showInfo(`
        <h2>${bestVeh.mode === 'shuttle' ? '🚐 ' : '🚌 '}${esc(bestVeh.route_no)}번 (${esc(bestVeh.route_name)})</h2>
        <div class="meta">
          <span class="badge ${badgeCls}">시간표: ${esc(bestVeh.time_basis)}</span>
          <span class="badge real">선형: ${esc(bestVeh.geometry_basis)}</span><br>
          차편 ID: <code>${esc(bestVeh.trip_id)}</code> · 방향: ${bestVeh.direction_id}<br>
          상태: <b>${bestVeh.status === 'at_stop' ? '정류장 정차 중' : '실도로 주행 중'}</b><br>
          현재 정류장: ${esc(bestVeh.current_stop_name)}<br>
          다음 정류장: <b>${esc(bestVeh.next_stop_name)}</b> (예정 ${formatServiceSec(bestVeh.next_arrival_sec)})<br>
          탑승 현황: MICE <b>${bestVeh.mice_onboard}명</b> + 배경 ${bestVeh.bg_load}명 / 정원 ${bestVeh.capacity}명
        </div>
      `);
      return;
    }

    // 2. Check rendered agent groups
    let bestAg = null, bestAd = 14 * 14;
    for (const a of renderedAgents) {
      projV.set(a.x, a.y, a.z).project(camera);
      if (projV.z > 1) continue;
      const sx = ((projV.x + 1) / 2) * rect.width;
      const sy = ((1 - projV.y) / 2) * rect.height;
      const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
      if (d2 < bestAd) { bestAd = d2; bestAg = a; }
    }
    if (bestAg) {
      const g = bestAg.group;
      showInfo(`
        <h2>참가자 그룹 ${esc(g.id)} (${g.n}명)</h2>
        <div class="meta">
          <span class="badge syn">합성 샘플 참가자</span> ${esc(g.type)}<br>
          숙소/귀가권역: <b>${esc(g.lodging)}</b> (${g.overnight ? '숙박' : '당일 귀가'})<br>
          저녁 가용 예산: ${fmtWon(g.budget)} · 현금지출: ${fmtWon(g.cash)} · 바우처: ${fmtWon(g.voucher)}<br>
          최종 결과: <b>${esc(g.outcome)}</b>${g.abandons.length ? `<br>제약/포기 이력: <code>${esc(g.abandons.join(', '))}</code>` : ''}
        </div>
        <ul>${g.log.map((l) => `<li><span>${formatServiceSec(l.time)} ${esc(l.event)} ${esc(l.venueName || l.reason || '')}</span><b>${l.totalSpendKrw ? fmtWon(l.totalSpendKrw) : ''}</b></li>`).join('') || '<li>기록 없음</li>'}</ul>
      `);
      return;
    }

    // 3. Check POIs
    if (showPois) {
      let bestPoi = null, bestPd = 14 * 14;
      for (const item of clickablePois) {
        projV.set(item.x, item.y, item.z).project(camera);
        if (projV.z > 1) continue;
        const sx = ((projV.x + 1) / 2) * rect.width;
        const sy = ((1 - projV.y) / 2) * rect.height;
        const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
        if (d2 < bestPd) { bestPd = d2; bestPoi = item; }
      }
      if (bestPoi) {
        const p = bestPoi.poi;
        const st = CAT_STYLE[p.c] || { ko: p.c, col: '#64748b' };
        showInfo(`
          <h2>${esc(p.n)}</h2>
          <div class="meta">
            <span style="color:${st.col};font-weight:700">${st.ko}</span> · 권역: ${esc(bestPoi.zoneId)}<br>
            영업시간: ${formatServiceSec(p.oh[0])} ~ ${formatServiceSec(p.oh[1])} <span class="badge ${p.hb === 'osm_tag' ? 'real' : 'est'}">${esc(p.hb)}</span><br>
            평균 객단가(추정): ${fmtWon(p.pr)} · 좌석(추정): ${p.st}석<br>
            바우처 가맹: ${p.vp ? '예' : '아니오'} · 영어 안내: ${p.en ? '가능' : '미확인'}
          </div>
        `);
        return;
      }
    }

    // 4. Check buildings via Raycaster
    ndc.set((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    for (const cb of clickableBuildings) {
      const hit = ray.intersectObject(cb.mesh, false)[0];
      if (hit) {
        const b = cb.buildings[cb.triToB[hit.faceIndex]];
        showInfo(`
          <h2>${esc(b.n || '건물')}</h2>
          <div class="meta">
            권역: ${esc(cb.zoneId)} · 용도: ${esc(b.k)}<br>
            지상 ${b.lv}층 · 높이 약 ${b.h}m <span class="badge ${b.hm === 'osm_levels' ? 'real' : 'est'}">${esc(b.hm)}</span><br>
            바닥면적 약 ${Math.round(b.a).toLocaleString()}㎡ · 출처: ${esc(b.src)}
          </div>
        `);
        return;
      }
    }
    $('#info').style.display = 'none';
  });

  // ── Playback Clock (Play / Pause / Speed / Rewind / Seek) ─
  const Q = new URLSearchParams(window.location.search);
  let simSec = Q.has('t') ? Number(Q.get('t')) : 18 * 3600; // 18:00 start
  let playing = Q.get('play') !== '0';
  let speed = 30; // simulation seconds per real second

  $('#playBtn').textContent = playing ? '❚❚' : '▶';
  $('#playBtn').classList.toggle('on', playing);
  $('#playBtn').onclick = () => {
    playing = !playing;
    $('#playBtn').textContent = playing ? '❚❚' : '▶';
    $('#playBtn').classList.toggle('on', playing);
  };
  document.querySelectorAll('[data-spd]').forEach((b) => {
    b.onclick = () => {
      speed = Number(b.dataset.spd);
      document.querySelectorAll('[data-spd]').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
  $('#rewindBtn').onclick = () => {
    simSec = 18 * 3600;
    updateDynamicEntities(simSec);
  };
  $('#seek').oninput = (e) => {
    simSec = Number(e.target.value);
    updateDynamicEntities(simSec);
  };

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  const initScen = Q.get('scenario') && replayBundle.scenarios[Q.get('scenario')] ? Q.get('scenario') : 'baseline';
  rebuildActiveScenario(initScen);
  $('#scenarioBtns').querySelectorAll('.bt').forEach((x, idx) => {
    x.classList.toggle('on', SCEN_LIST[idx][0] === initScen);
  });
  if (Q.get('zone')) {
    await loadZoneTile(Q.get('zone'));
    flyToZone(Q.get('zone'));
  }
  if (Q.get('inspect') === 'shuttle') {
    const sh = activeVehicles.find((v) => v.mode === 'shuttle') || activeVehicles[0];
    if (sh) {
      showInfo(`
        <h2>${sh.mode === 'shuttle' ? '🚐 ' : '🚌 '}${esc(sh.route_no)}번 (${esc(sh.route_name)})</h2>
        <div class="meta">
          <span class="badge ${sh.time_basis === 'scenario' ? 'scen' : 'est'}">시간표: ${esc(sh.time_basis)}</span>
          <span class="badge real">선형: ${esc(sh.geometry_basis)}</span><br>
          차편 ID: <code>${esc(sh.trip_id)}</code> · 방향: ${sh.direction_id}<br>
          상태: <b>${sh.status === 'at_stop' ? '정류장 정차 중' : '실도로 주행 중'}</b><br>
          현재 정류장: ${esc(sh.current_stop_name)}<br>
          다음 정류장: <b>${esc(sh.next_stop_name)}</b> (예정 ${formatServiceSec(sh.next_arrival_sec)})<br>
          탑승 현황: MICE <b>${sh.mice_onboard}명</b> + 배경 ${sh.bg_load}명 / 정원 ${sh.capacity}명
        </div>
      `);
    }
  } else if (Q.get('inspect') === 'agent') {
    const ag = renderedAgents.find((a) => a.group.log.some((l) => l.zoneId === 'jukdo_market' && l.totalSpendKrw > 0)) || renderedAgents[0];
    if (ag) {
      const g = ag.group;
      showInfo(`
        <h2>참가자 그룹 ${esc(g.id)} (${g.n}명)</h2>
        <div class="meta">
          <span class="badge syn">합성 샘플 참가자</span> ${esc(g.type)}<br>
          숙소/귀가권역: <b>${esc(g.lodging)}</b> (${g.overnight ? '숙박' : '당일 귀가'})<br>
          저녁 가용 예산: ${fmtWon(g.budget)} · 현금지출: ${fmtWon(g.cash)} · 바우처: ${fmtWon(g.voucher)}<br>
          최종 결과: <b>${esc(g.outcome)}</b>
        </div>
        <ul>${g.log.map((l) => `<li><span>${formatServiceSec(l.time)} ${esc(l.event)} ${esc(l.venueName || l.reason || '')}</span><b>${l.totalSpendKrw ? fmtWon(l.totalSpendKrw) : ''}</b></li>`).join('')}</ul>
      `);
    }
  }

  // Compatibility hooks: window.PMR (new) and window.DSR (Daegu adapter)
  const api = {
    scene,
    camera,
    controls,
    renderer,
    cityConfig: cityCfg,
    replayBundle,
    flyToZone,
    setScenario: rebuildActiveScenario,
    seek: (sec) => { simSec = sec; updateDynamicEntities(simSec); },
    getActiveVehicles: () => activeVehicles,
  };
  window.PMR = api;
  window.DSR = api;
  window.__ready = true;
  $('#loading').remove();

  let lastTs = performance.now();
  function animate(now) {
    requestAnimationFrame(animate);
    const dtSec = Math.min(0.1, (now - lastTs) / 1000);
    lastTs = now;
    if (playing) {
      simSec += dtSec * speed;
      if (simSec > 23 * 3600 + 30 * 60) simSec = 17 * 3600;
      updateDynamicEntities(simSec);
    }
    controls.update();
    // Keep zone labels crisp and unobtrusive at every zoom level
    for (const sp of zoneSprites) {
      const d = camera.position.distanceTo(sp.position);
      const h = Math.max(18, Math.min(115, d * 0.022));
      sp.scale.set(h * sp.userData.aspect, h, 1);
    }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);
}

init().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading');
  if (el) el.textContent = '로딩 오류: ' + err.message;
});
