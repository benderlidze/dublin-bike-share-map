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
  addPoints('dublinbikes', DUBLINBIKES_COLOR, 8);
  addPoints('moby', MOBY_COLOR, 5);
  addPoints('bleeper-p', BLEEPER_P_COLOR, 5);
  addPoints('bleeper-e', BLEEPER_E_COLOR, 5);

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
        map.getSource(id).setData({ type: 'FeatureCollection', features: features });
        document.getElementById(id + '-count').textContent = features.length;
      }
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
function setClustering(on) {
  for (const id of POINT_LAYERS) {
    map.getSource(id).setClusterOptions({ cluster: on });
  }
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

    if (POINT_LAYERS.includes(id)) {
      for (const layer of [id, id + '-clusters', id + '-count']) map.setLayoutProperty(layer, 'visibility', visibility);
      return;
    }

    map.setLayoutProperty(id, 'visibility', visibility);
    // Zones are big files, so load them only the first time they are turned on
    if (checkbox.checked && id === 'bleeper-zones' && !zonesLoaded[id]) loadZones(id, BLEEPER_ZONES);
    if (checkbox.checked && id === 'moby-zones' && !zonesLoaded[id]) loadZones(id, MOBY_ZONES);
  });
});
