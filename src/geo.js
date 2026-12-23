import { config } from './config.js';

// In-memory grid index. A ping is O(1) and never touches disk.
const CELL = 0.01; // about 1.1 km
const riders = new Map(); // id -> {lat, lng, at, cell}
const cells = new Map();  // cell -> Set<id>
const key = (x, y) => `${x}:${y}`;

export function km(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function remove(id) {
  const r = riders.get(id);
  if (!r) return;
  cells.get(r.cell)?.delete(id);
  if (!cells.get(r.cell)?.size) cells.delete(r.cell);
  riders.delete(id);
}

export function ping(id, { lat, lng }, at = Date.now()) {
  remove(id);
  const cell = key(Math.floor(lat / CELL), Math.floor(lng / CELL));
  riders.set(id, { lat, lng, at, cell });
  if (!cells.has(cell)) cells.set(cell, new Set());
  cells.get(cell).add(id);
}

export function location(id) {
  const r = riders.get(id);
  return r && Date.now() - r.at <= config.riderStaleMs ? r : null;
}

export function nearby(center, radiusKm) {
  const dLat = Math.ceil(radiusKm / 1.11);
  const dLng = Math.ceil(radiusKm / (1.11 * Math.max(0.1, Math.cos(center.lat * Math.PI / 180))));
  const cx = Math.floor(center.lat / CELL);
  const cy = Math.floor(center.lng / CELL);
  const found = [];
  for (let x = cx - dLat; x <= cx + dLat; x++) {
    for (let y = cy - dLng; y <= cy + dLng; y++) {
      for (const id of cells.get(key(x, y)) || []) {
        const r = location(id);
        const distance = r && km(center, r);
        if (r && distance <= radiusKm) found.push({ id, distance });
      }
    }
  }
  return found.sort((a, b) => a.distance - b.distance);
}

export function sweepOffline() {
  for (const [id, r] of riders) if (Date.now() - r.at > config.riderStaleMs) remove(id);
}
