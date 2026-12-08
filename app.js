// Live data (public, no API key needed)
const BLEEPER_BIKES = 'https://data.smartdublin.ie/bleeperbike-api/bikes/bleeper_bikes/current/bikes.geojson';
const MOBY_BIKES = 'https://data.smartdublin.ie/mobybikes-api/bikes/mobymoby_dublin/current/bikes.geojson';
const DUBLINBIKES_STATIONS = 'https://data.smartdublin.ie/dublinbikes-api/bikes/dublin_bikes/current/stations.geojson';
const BLEEPER_ZONES = 'https://bleeper-active.rideatom.com/gbfs/v3_0/en/geofencing_zones?id=2066';
const MOBY_ZONES = 'https://moby-move.rideatom.com/gbfs/v3_0/en/geofencing_zones?id=2023';

// Bleeper e-bike vehicle type (from Bleeper's GBFS vehicle_types). All other Bleeper bikes are pedal bikes.
const BLEEPER_EBIKE_TYPE = '3688';

const BLEEPER_P_COLOR = '#f26b21';
const BLEEPER_E_COLOR = '#9a3412';
const MOBY_COLOR = '#16a34a';
const DUBLINBIKES_COLOR = '#1d4ed8';
const RED = '#dc2626';

const NAMES = { 'bleeper-p': 'Bleeper (p)', 'bleeper-e': 'Bleeper (e)', moby: 'Moby', dublinbikes: 'DublinBikes' };
const POINT_LAYERS = ['dublinbikes', 'moby', 'bleeper-p', 'bleeper-e'];

// With clustering on, these three go into one shared cluster: a ring shows the share of each one
const VEHICLES = ['bleeper-p', 'bleeper-e', 'moby'];
const VEHICLE_COLORS = { 'bleeper-p': BLEEPER_P_COLOR, 'bleeper-e': BLEEPER_E_COLOR, moby: MOBY_COLOR };
const latest = {}; // last loaded features of each layer
let clustering = false;

const zonesLoaded = {}; // remembers which zones are already downloaded

// 1. Create the map
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: [-6.26, 53.35], // Dublin
  zoom: 13,
});
map.addControl(new maplibregl.NavigationControl(), 'top-left');

// 2. When the map is ready: add layers, load data, refresh every minute
map.on('load', () => {
  addZones('bleeper-zones', BLEEPER_P_COLOR);
  addZones('moby-zones', MOBY_COLOR);
  addAreas();
  addPoints('dublinbikes', DUBLINBIKES_COLOR, 8);
  addPoints('moby', MOBY_COLOR, 5);
  addPoints('bleeper-p', BLEEPER_P_COLOR, 5);
  addPoints('bleeper-e', BLEEPER_E_COLOR, 5);
  addVehicleClusters();

  loadBikes();
  setInterval(loadBikes, 60 * 1000);
});

// Bikes and stations: a circle for each one.
// When clustering is on, nearby points of the same service become one bigger circle with a number.
function addPoints(id, color, size) {
  map.addSource(id, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: false, // turned on by the Clustering checkbox
    clusterRadius: 50,
    clusterMaxZoom: 14, // from zoom 15 every bike is shown on its own
    // DublinBikes clusters add up the bikes available at their stations
    clusterProperties: id === 'dublinbikes' ? { bikes: ['+', ['get', 'num_bikes_available']] } : {},
  });

  // Single bike or station
  map.addLayer({
    id: id,
    type: 'circle',
    source: id,
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-color': color,
      'circle-radius': size,
      'circle-stroke-color': 'white',
      'circle-stroke-width': 1,
    },
  });

  // Cluster circle (only exists when clustering is on)
  map.addLayer({
    id: id + '-clusters',
    type: 'circle',
    source: id,
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': color,
      'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 100, 24],
      'circle-stroke-color': 'white',
      'circle-stroke-width': 2,
    },
  });

  // Number of bikes in the cluster (for DublinBikes: bikes available at the stations in it)
  map.addLayer({
    id: id + '-count',
    type: 'symbol',
    source: id,
    filter: ['has', 'point_count'],
    layout: {
      'text-field': ['to-string', id === 'dublinbikes' ? ['get', 'bikes'] : ['get', 'point_count_abbreviated']],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
      'text-allow-overlap': true,
    },
    paint: { 'text-color': 'white' },
  });

  map.on('click', id, (e) => showPopup(id, e));
  map.on('click', id + '-clusters', (e) => zoomIntoCluster(id, e));
  for (const layer of [id, id + '-clusters']) {
    map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
  }
}

// Zones: orange/green = you can ride and park, red = restricted
function addZones(id, color) {
  map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: id,
    type: 'fill',
    source: id,
    layout: { visibility: 'none' }, // hidden until the checkbox is ticked
    paint: {
      'fill-color': ['case', ['get', 'allowed'], color, RED],
      'fill-opacity': 0.2,
      'fill-outline-color': ['case', ['get', 'allowed'], color, RED],
    },
  });
}

// Dublin areas (Dublin_Areas from Bleeper): hover an area to count the bikes inside it
const AREAS_URL = 'Dublin_Areas.geojson';
let areas = []; // [{ name, polys }], same order as the features (used as their ids)
let hoveredArea = null;

async function addAreas() {
  map.addSource('areas', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, generateId: true });
  map.addLayer({
    id: 'areas',
    type: 'fill',
    source: 'areas',
    paint: {
      'fill-color': '#00897b',
      'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.15, 0.02],
    },
  });
  map.addLayer({
    id: 'areas-line',
    type: 'line',
    source: 'areas',
    paint: {
      'line-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#00897b', '#1f2a30'],
      'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 3, 1.5],
      'line-opacity': 0.8,
    },
  });

  const tip = document.createElement('div');
  tip.id = 'area-tooltip';
  document.body.appendChild(tip);

  map.on('mousemove', 'areas', (e) => {
    const id = e.features[0].id;
    if (id !== hoveredArea) {
      if (hoveredArea !== null) map.setFeatureState({ source: 'areas', id: hoveredArea }, { hover: false });
      hoveredArea = id;
      map.setFeatureState({ source: 'areas', id: id }, { hover: true });
    }
    tip.innerHTML = areaTooltip(areas[id]);
    tip.style.display = 'block';
    moveTooltip(tip, e.originalEvent);
  });
  map.on('mouseleave', 'areas', () => {
    if (hoveredArea !== null) map.setFeatureState({ source: 'areas', id: hoveredArea }, { hover: false });
    hoveredArea = null;
    tip.style.display = 'none';
  });

  const geojson = await getJSON(AREAS_URL);
  // Keep each area's rings for the point-in-area test: polygons -> [outer ring, ...holes] -> [lng, lat]
  areas = geojson.features.map((f) => ({
    name: f.properties.name,
    polys: f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates],
  }));
  map.getSource('areas').setData(geojson);
}

function moveTooltip(tip, ev) {
  let x = ev.clientX + 16, y = ev.clientY + 16;
  if (x + tip.offsetWidth > window.innerWidth - 8) x = ev.clientX - tip.offsetWidth - 16;
  if (y + tip.offsetHeight > window.innerHeight - 8) y = ev.clientY - tip.offsetHeight - 16;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}

function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInArea(lng, lat, area) {
  return area.polys.some((rings) => pointInRing(lng, lat, rings[0]) && !rings.slice(1).some((hole) => pointInRing(lng, lat, hole)));
}

// Counts only the services that are ticked in the panel
function areaTooltip(area) {
  if (!area) return '';
  let html = `<b>${area.name}</b>`;
  let total = 0;
  for (const id of ['bleeper-p', 'bleeper-e', 'moby', 'dublinbikes']) {
    if (!document.getElementById(id).checked) continue;
    const inside = (latest[id] || []).filter((f) => pointInArea(...f.geometry.coordinates, area));
    if (id === 'dublinbikes') {
      const bikes = inside.reduce((sum, f) => sum + (f.properties.num_bikes_available || 0), 0);
      html += `<div><span class="dot dublinbikes"></span> DublinBikes: <b>${bikes}</b> bikes at ${inside.length} stations</div>`;
      total += bikes;
    } else {
      html += `<div><span class="dot ${id}"></span> ${NAMES[id]}: <b>${inside.length}</b></div>`;
      total += inside.length;
    }
  }
  return html + `<div class="total">Total bikes: <b>${total}</b></div>`;
}

// 3. Load the data
async function getJSON(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Load one feed and put it on one or more layers. Try up to 3 times. If it fails, the others still load.
// "layers" says which features go to which layer, e.g. { moby: (bike) => true }
async function loadOne(url, layers) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const data = await getJSON(url);
      for (const [id, keep] of Object.entries(layers)) {
        const features = data.features.filter(keep);
        latest[id] = features;
        map.getSource(id).setData({ type: 'FeatureCollection', features: features });
        document.getElementById(id + '-count').textContent = features.length;
      }
      if (Object.keys(layers).some((id) => VEHICLES.includes(id))) updateVehicles();
      return;
    } catch (error) {
      console.error('Could not load ' + url + ', attempt ' + attempt, error);
      if (attempt < 3) await wait(2000);
      else for (const id of Object.keys(layers)) document.getElementById(id + '-count').textContent = '⚠ ' + error.message;
    }
  }
}

const isEbike = (bike) => bike.properties.vehicle_type_id === BLEEPER_EBIKE_TYPE;
const all = () => true;

async function loadBikes() {
  await Promise.all([
    loadOne(BLEEPER_BIKES, { 'bleeper-p': (bike) => !isEbike(bike), 'bleeper-e': isEbike }),
    loadOne(MOBY_BIKES, { moby: all }),
    loadOne(DUBLINBIKES_STATIONS, { dublinbikes: all }),
  ]);
}

async function loadZones(id, url) {
  zonesLoaded[id] = true;
  const json = await getJSON(url);
  const zones = json.data.geofencing_zones;
  // A zone is "allowed" if you can end a ride (park) there
  zones.features.forEach((zone) => {
    zone.properties = { allowed: zone.properties.rules[0].ride_end_allowed };
  });
  map.getSource(id).setData(zones);
}

// 4. Clustering on/off
// DublinBikes clusters on its own. Bleeper (p), Bleeper (e) and Moby share one cluster with a ring.
function setClustering(on) {
  clustering = on;
  map.getSource('dublinbikes').setClusterOptions({ cluster: on });
  for (const id of VEHICLES) {
    const visible = !on && document.getElementById(id).checked;
    for (const layer of [id, id + '-clusters', id + '-count']) map.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none');
  }
  map.setLayoutProperty('vehicles', 'visibility', on ? 'visible' : 'none');
  updateRings();
}

// Shared source of the three services. Each cluster counts how many of each service it has.
function addVehicleClusters() {
  const countOf = (id) => ['+', ['case', ['==', ['get', 'service'], id], 1, 0]];
  map.addSource('vehicles', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: true,
    clusterRadius: 50,
    clusterMaxZoom: 14, // from zoom 15 every bike is shown on its own
    clusterProperties: { 'bleeper-p': countOf('bleeper-p'), 'bleeper-e': countOf('bleeper-e'), moby: countOf('moby') },
  });
  // Single bikes outside clusters (the clusters themselves are drawn as rings by updateRings)
  map.addLayer({
    id: 'vehicles',
    type: 'circle',
    source: 'vehicles',
    filter: ['!', ['has', 'point_count']],
    layout: { visibility: 'none' },
    paint: {
      'circle-color': ['match', ['get', 'service'], 'bleeper-p', BLEEPER_P_COLOR, 'bleeper-e', BLEEPER_E_COLOR, MOBY_COLOR],
      'circle-radius': 5,
      'circle-stroke-color': 'white',
      'circle-stroke-width': 1,
    },
  });
  map.on('click', 'vehicles', (e) => showPopup(e.features[0].properties.service, e));
  map.on('mouseenter', 'vehicles', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'vehicles', () => (map.getCanvas().style.cursor = ''));
  map.on('render', updateRings);
}

// Put the ticked services into the shared source
function updateVehicles() {
  const features = [];
  for (const id of VEHICLES) {
    if (!document.getElementById(id).checked) continue;
    for (const f of latest[id] || []) features.push({ ...f, properties: { ...f.properties, service: id } });
  }
  map.getSource('vehicles').setData({ type: 'FeatureCollection', features: features });
}

// Cluster rings are HTML markers: number in the middle, ring split by the share of each service
let rings = {}; // markers on screen, by cluster id
function updateRings() {
  const next = {};
  if (clustering && map.getSource('vehicles') && map.isSourceLoaded('vehicles')) {
    for (const f of map.querySourceFeatures('vehicles')) {
      const p = f.properties;
      if (!p.cluster) continue;
      // after a data refresh the same cluster id can mean another cluster, so the key includes place and counts
      const key = [p.cluster_id, ...f.geometry.coordinates, ...VEHICLES.map((id) => p[id])].join('|');
      if (!next[key]) next[key] = rings[key] || ringMarker(f);
    }
  }
  for (const id in rings) if (!next[id]) rings[id].remove();
  for (const id in next) if (!rings[id]) next[id].addTo(map);
  rings = next;
}

function ringMarker(cluster) {
  const p = cluster.properties;
  const total = p.point_count;
  const size = total >= 100 ? 52 : total >= 10 ? 44 : 36;
  const r = size / 2, inner = r - 6;
  let angle = 0, arcs = '';
  for (const id of VEHICLES) {
    const share = p[id] / total;
    if (!share) continue;
    arcs += share === 1
      ? `<circle cx="${r}" cy="${r}" r="${r - 3}" fill="none" stroke="${VEHICLE_COLORS[id]}" stroke-width="6"/>`
      : arc(r, r - 3, angle, angle + share * 2 * Math.PI, VEHICLE_COLORS[id]);
    angle += share * 2 * Math.PI;
  }
  const el = document.createElement('div');
  el.className = 'ring';
  el.title = VEHICLES.filter((id) => p[id]).map((id) => `${NAMES[id]}: ${p[id]} (${Math.round((p[id] / total) * 100)}%)`).join('\n');
  el.innerHTML = `<svg width="${size}" height="${size}">
    <circle cx="${r}" cy="${r}" r="${inner}" fill="white"/>${arcs}
    <text x="${r}" y="${r}" dominant-baseline="central" text-anchor="middle">${total}</text></svg>`;
  el.addEventListener('click', async () => {
    const zoom = await map.getSource('vehicles').getClusterExpansionZoom(p.cluster_id);
    map.easeTo({ center: cluster.geometry.coordinates, zoom: zoom });
  });
  return new maplibregl.Marker({ element: el }).setLngLat(cluster.geometry.coordinates);
}

// One coloured piece of the ring, from angle a0 to a1 (radians, starting at the top)
function arc(c, radius, a0, a1, color) {
  const x0 = c + radius * Math.sin(a0), y0 = c - radius * Math.cos(a0);
  const x1 = c + radius * Math.sin(a1), y1 = c - radius * Math.cos(a1);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `<path d="M ${x0} ${y0} A ${radius} ${radius} 0 ${large} 1 ${x1} ${y1}" fill="none" stroke="${color}" stroke-width="6"/>`;
}

async function zoomIntoCluster(id, e) {
  const cluster = e.features[0];
  const zoom = await map.getSource(id).getClusterExpansionZoom(cluster.properties.cluster_id);
  map.easeTo({ center: cluster.geometry.coordinates, zoom: zoom });
}

// 5. Popup when you click a bike or a station
function showPopup(id, e) {
  const p = e.features[0].properties;
  let text;
  if (id === 'dublinbikes') {
    text = `<b>DublinBikes</b><br>${p.name}<br>Bikes: ${p.num_bikes_available}<br>Free docks: ${p.num_docks_available}`;
  } else {
    text = `<b>${NAMES[id]}</b><br>Bike ID: ${p.bike_id}`;
    if (p.current_range_meters) text += `<br>Range: ${Math.round(p.current_range_meters / 1000)} km`;
  }
  new maplibregl.Popup().setLngLat(e.lngLat).setHTML(text).addTo(map);
}

// 6. Checkboxes: show or hide a layer
document.querySelectorAll('#panel input').forEach((checkbox) => {
  checkbox.addEventListener('change', () => {
    const id = checkbox.id;
    const visibility = checkbox.checked ? 'visible' : 'none';

    if (id === 'clustering') return setClustering(checkbox.checked);

    if (VEHICLES.includes(id)) updateVehicles();
    if (VEHICLES.includes(id) && clustering) return; // shown inside the shared clusters

    if (POINT_LAYERS.includes(id)) {
      for (const layer of [id, id + '-clusters', id + '-count']) map.setLayoutProperty(layer, 'visibility', visibility);
      return;
    }

    if (id === 'areas') {
      map.setLayoutProperty('areas-line', 'visibility', visibility);
      if (!checkbox.checked) document.getElementById('area-tooltip').style.display = 'none';
    }
    map.setLayoutProperty(id, 'visibility', visibility);
    // Zones are big files, so load them only the first time they are turned on
    if (checkbox.checked && id === 'bleeper-zones' && !zonesLoaded[id]) loadZones(id, BLEEPER_ZONES);
    if (checkbox.checked && id === 'moby-zones' && !zonesLoaded[id]) loadZones(id, MOBY_ZONES);
  });
});
