/** Pure camera math. World y points north; the screen's y points down. */

export interface Camera {
  scale: number;
  x: number;
  y: number;
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The part of the screen the map may use: left, top, width and height in pixels. */
export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function toWorld(camera: Camera, screenX: number, screenY: number): { x: number; y: number } {
  return { x: (screenX - camera.x) / camera.scale, y: (camera.y - screenY) / camera.scale };
}

/** The camera that shows a box whole, centred in the area. */
export function fitBox(box: Box, area: Area, pad = 96): Camera {
  const width = box.maxX - box.minX;
  const height = box.maxY - box.minY;
  const scale = Math.min(area.width / (width + pad), area.height / (height + pad));
  const centerX = (box.minX + box.maxX) / 2;
  const centerY = (box.minY + box.maxY) / 2;
  return {
    scale,
    x: area.left + area.width / 2 - centerX * scale,
    y: area.top + area.height / 2 + centerY * scale,
  };
}

/** Zoom about a screen point, so the world point under the finger stays put. */
export function zoomAbout(
  camera: Camera,
  screenX: number,
  screenY: number,
  factor: number,
  min: number,
  max: number,
): Camera {
  const at = toWorld(camera, screenX, screenY);
  const scale = Math.max(min, Math.min(max, camera.scale * factor));
  return { scale, x: screenX - at.x * scale, y: screenY + at.y * scale };
}

/** Keeps the middle of the area over the map, so it cannot be dragged out of sight. */
export function clampToMap(camera: Camera, area: Area, map: Box, min: number, max: number): Camera {
  const scale = Math.max(min, Math.min(max, camera.scale));
  const screenX = area.left + area.width / 2;
  const screenY = area.top + area.height / 2;
  const centerX = Math.max(map.minX, Math.min(map.maxX, (screenX - camera.x) / scale));
  const centerY = Math.max(map.minY, Math.min(map.maxY, (camera.y - screenY) / scale));
  return { scale, x: screenX - centerX * scale, y: screenY + centerY * scale };
}
