// SPDX-License-Identifier: MPL-2.0

/**
 * The demo world's geometry and the robot's drive through it: a walled yard with a painted lane
 * and a few crates. Cameras and lidar are ray cast against the same shapes, so what the images
 * show, the point cloud shows too.
 */

export const DURATION_SEC = 40;
export const DRIVE_START = 2;
export const DOCK_START = 30;
export const CHARGE_START = 34;
/** Radius of the painted lane the robot follows, centered on the origin. */
export const LANE_RADIUS = 6;

const YARD = { x: 12, y: 10, height: 2.2 };
const SUN = normalize([0.45, -0.35, 0.82]);

type Vec3 = [number, number, number];
type Rgb = [number, number, number];

export type Crate = { name: string; center: Vec3; size: Vec3; color: Rgb };

export const CRATES: Crate[] = [
  { name: "crate", center: [6.6, -4.4, 0.5], size: [1, 1, 1], color: [0.78, 0.3, 0.2] },
  { name: "crate", center: [9.2, 0.6, 0.7], size: [1, 1, 1.4], color: [0.22, 0.42, 0.72] },
  { name: "pallet", center: [0, 0, 0.4], size: [1.6, 1.2, 0.8], color: [0.62, 0.5, 0.32] },
  { name: "crate", center: [-7, 6, 0.6], size: [1.2, 1.2, 1.2], color: [0.3, 0.6, 0.38] },
  { name: "crate", center: [4, -8.6, 0.45], size: [0.9, 0.9, 0.9], color: [0.85, 0.66, 0.22] },
];

export type Pose = { x: number; y: number; yaw: number; speed: number; turnRate: number };

const STEP = 0.1;

/** The robot's pose every 0.1 s: idle, one lap of the lane at an uneven speed, docking, charging. */
const TRACK: Pose[] = (() => {
  let seed = 7;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  const track: Pose[] = [];
  let angle = -Math.PI / 2;
  for (let i = 0; i <= DURATION_SEC / STEP; i++) {
    const t = i * STEP;
    let speed = 0;
    if (t >= DRIVE_START && t < DOCK_START) {
      const rampUp = Math.min(1, (t - DRIVE_START) / 0.8);
      speed = rampUp * (1.4 + 0.4 * Math.sin(2 * Math.PI * 0.2 * t) + 0.06 * noise());
    } else if (t >= DOCK_START && t < CHARGE_START) {
      speed = 0.3;
    }
    track.push({
      x: LANE_RADIUS * Math.cos(angle),
      y: LANE_RADIUS * Math.sin(angle),
      yaw: angle + Math.PI / 2,
      speed,
      turnRate: speed / LANE_RADIUS,
    });
    angle += (speed * STEP) / LANE_RADIUS;
  }
  return track;
})();

export function poseAt(t: number): Pose {
  return TRACK[Math.min(TRACK.length - 1, Math.max(0, Math.round(t / STEP)))]!;
}

function normalize([x, y, z]: Vec3): Vec3 {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

type Hit = {
  distance: number;
  normal: Vec3;
  point: Vec3;
  kind: "ground" | "wall" | "crate";
  crate?: Crate;
};

/** Nearest crate a ray hits, by the slab method. */
function hitCrate(origin: Vec3, dir: Vec3, maxDistance: number): Hit | undefined {
  let best: Hit | undefined;
  for (const crate of CRATES) {
    let near = 0;
    let far = maxDistance;
    let axis = 0;
    let miss = false;
    for (let a = 0; a < 3 && !miss; a++) {
      const lo = crate.center[a]! - crate.size[a]! / 2;
      const hi = crate.center[a]! + crate.size[a]! / 2;
      if (Math.abs(dir[a]!) < 1e-9) {
        miss = origin[a]! < lo || origin[a]! > hi;
        continue;
      }
      let t0 = (lo - origin[a]!) / dir[a]!;
      let t1 = (hi - origin[a]!) / dir[a]!;
      if (t0 > t1) {
        [t0, t1] = [t1, t0];
      }
      if (t0 > near) {
        near = t0;
        axis = a;
      }
      far = Math.min(far, t1);
      miss = near > far;
    }
    if (!miss && near > 0 && (!best || near < best.distance)) {
      const normal: Vec3 = [0, 0, 0];
      normal[axis] = -Math.sign(dir[axis]!);
      const point: Vec3 = [
        origin[0] + dir[0] * near,
        origin[1] + dir[1] * near,
        origin[2] + dir[2] * near,
      ];
      best = { distance: near, normal, point, kind: "crate", crate };
    }
  }
  return best;
}

/** What a ray from inside the yard hits first, if anything within `maxDistance`. */
export function castRay(origin: Vec3, dir: Vec3, maxDistance = 60): Hit | undefined {
  let best = hitCrate(origin, dir, maxDistance);
  const consider = (distance: number, normal: Vec3, kind: Hit["kind"]) => {
    if (distance > 0 && distance < (best?.distance ?? maxDistance)) {
      const point: Vec3 = [
        origin[0] + dir[0] * distance,
        origin[1] + dir[1] * distance,
        origin[2] + dir[2] * distance,
      ];
      if (kind === "wall" && point[2] > YARD.height) {
        return;
      }
      best = { distance, normal, point, kind };
    }
  };
  if (dir[2] < 0) {
    consider(-origin[2] / dir[2], [0, 0, 1], "ground");
  }
  if (dir[0] !== 0) {
    const wall = Math.sign(dir[0]) * YARD.x;
    consider((wall - origin[0]) / dir[0], [-Math.sign(dir[0]), 0, 0], "wall");
  }
  if (dir[1] !== 0) {
    const wall = Math.sign(dir[1]) * YARD.y;
    consider((wall - origin[1]) / dir[1], [0, -Math.sign(dir[1]), 0], "wall");
  }
  return best;
}

/** Small stable per-cell variation in [-0.5, 0.5). */
function hash(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return n - Math.floor(n) - 0.5;
}

/** True on the painted, dashed lane. */
function onLane(x: number, y: number): boolean {
  const off = Math.abs(Math.hypot(x, y) - LANE_RADIUS);
  const dash = (Math.atan2(y, x) * LANE_RADIUS) / 0.6;
  return off < 0.06 && dash - Math.floor(dash) < 0.6;
}

function lambert(normal: Vec3): number {
  return 0.55 + 0.45 * Math.max(0, normal[0] * SUN[0] + normal[1] * SUN[1] + normal[2] * SUN[2]);
}

function surfaceColor(hit: Hit): Rgb {
  const [x, y, z] = hit.point;
  if (hit.kind === "ground") {
    let shade = 1 + 0.08 * hash(Math.floor(x), Math.floor(y));
    const seam = Math.min(Math.abs(x - Math.round(x)), Math.abs(y - Math.round(y)));
    if (seam < 0.015) {
      shade *= 0.82;
    }
    // Shadow of a crate toward the sun.
    if (hitCrate([x, y, 0.001], SUN, 20)) {
      shade *= 0.62;
    }
    const base: Rgb = onLane(x, y) ? [0.92, 0.74, 0.18] : [0.56, 0.55, 0.52];
    return [base[0] * shade, base[1] * shade, base[2] * shade];
  }
  if (hit.kind === "wall") {
    const along = hit.normal[0] !== 0 ? y : x;
    let shade = lambert(hit.normal) * (1 + 0.05 * hash(Math.floor(along / 2.5), 3));
    if (Math.abs(along / 2.5 - Math.round(along / 2.5)) < 0.01 || z < 0.15) {
      shade *= 0.75;
    }
    return [0.8 * shade, 0.77 * shade, 0.72 * shade];
  }
  // Crate: shaded faces with darker edges, like slats on a box.
  const crate = hit.crate!;
  let shade = lambert(hit.normal);
  const edges = [0, 1, 2].filter((a) => hit.normal[a] === 0);
  const nearEdge = edges.some((a) => {
    const local = Math.abs(hit.point[a]! - crate.center[a]!);
    return crate.size[a]! / 2 - local < 0.05;
  });
  if (nearEdge) {
    shade *= 0.6;
  } else if (hit.normal[2] === 0 && Math.abs(Math.sin(z * 18)) < 0.12) {
    shade *= 0.88;
  }
  return [crate.color[0] * shade, crate.color[1] * shade, crate.color[2] * shade];
}

const SKY_TOP: Rgb = [0.42, 0.6, 0.86];
const HORIZON: Rgb = [0.84, 0.89, 0.94];

export type CameraMount = { yaw: number; height: number; forward: number };
export const CAMERA_WIDTH = 320;
export const CAMERA_HEIGHT = 240;
const FOCAL = CAMERA_WIDTH / 2 / Math.tan((75 * Math.PI) / 360);

/** The world point a camera pixel looks along, as origin and unit direction. */
function cameraBasis(pose: Pose, mount: CameraMount) {
  const yaw = pose.yaw + mount.yaw;
  const origin: Vec3 = [
    pose.x + Math.cos(pose.yaw) * mount.forward,
    pose.y + Math.sin(pose.yaw) * mount.forward,
    mount.height,
  ];
  const forward: Vec3 = [Math.cos(yaw), Math.sin(yaw), -0.08];
  const right: Vec3 = [Math.sin(yaw), -Math.cos(yaw), 0];
  return { origin, forward, right };
}

/** An rgb8 image of what a camera on the robot sees. */
export function renderCamera(
  pose: Pose,
  mount: CameraMount,
  { upsideDown = false }: { upsideDown?: boolean } = {},
): Uint8Array {
  const data = new Uint8Array(CAMERA_WIDTH * CAMERA_HEIGHT * 3);
  const { origin, forward, right } = cameraBasis(pose, mount);
  const sample = (sx: number, sy: number): Rgb => {
    const u = (sx - CAMERA_WIDTH / 2) / FOCAL;
    const v = -(sy - CAMERA_HEIGHT / 2) / FOCAL;
    const dir = normalize([forward[0] + right[0] * u, forward[1] + right[1] * u, forward[2] + v]);
    const hit = castRay(origin, dir);
    if (!hit) {
      const up = Math.max(0, dir[2]) ** 0.6;
      return [0, 1, 2].map((c) => HORIZON[c]! + (SKY_TOP[c]! - HORIZON[c]!) * up) as Rgb;
    }
    const surface = surfaceColor(hit);
    const haze = 1 - Math.exp(-hit.distance / 45);
    return [0, 1, 2].map((c) => surface[c]! * (1 - haze) + HORIZON[c]! * haze) as Rgb;
  };
  for (let py = 0; py < CAMERA_HEIGHT; py++) {
    for (let px = 0; px < CAMERA_WIDTH; px++) {
      const color = sample(px + 0.5, py + 0.5);
      const row = upsideDown ? CAMERA_HEIGHT - 1 - py : py;
      const col = upsideDown ? CAMERA_WIDTH - 1 - px : px;
      const i = (row * CAMERA_WIDTH + col) * 3;
      data[i] = Math.min(255, color[0] * 255);
      data[i + 1] = Math.min(255, color[1] * 255);
      data[i + 2] = Math.min(255, color[2] * 255);
    }
  }
  return data;
}

/** Pixel bounding boxes of the crates a camera sees whole, nearest first. */
export function crateBoxes(
  pose: Pose,
  mount: CameraMount,
): { crate: Crate; distance: number; box: [x0: number, y0: number, x1: number, y1: number] }[] {
  const { origin, forward, right } = cameraBasis(pose, mount);
  const result = [];
  for (const crate of CRATES) {
    const corners = [-0.5, 0.5].flatMap((sx) =>
      [-0.5, 0.5].flatMap((sy) =>
        [-0.5, 0.5].map(
          (sz): Vec3 => [
            crate.center[0] + sx * crate.size[0] - origin[0],
            crate.center[1] + sy * crate.size[1] - origin[1],
            crate.center[2] + sz * crate.size[2] - origin[2],
          ],
        ),
      ),
    );
    const projected = corners.map(([x, y, z]) => {
      const depth = x * forward[0] + y * forward[1];
      const across = x * right[0] + y * right[1];
      // Undo the slight downward tilt the renderer adds to `forward`.
      const up = z - forward[2] * depth;
      return {
        depth,
        px: CAMERA_WIDTH / 2 + (across / depth) * FOCAL,
        py: CAMERA_HEIGHT / 2 - (up / depth) * FOCAL,
      };
    });
    if (projected.some((p) => p.depth < 0.5)) {
      continue;
    }
    const xs = projected.map((p) => p.px);
    const ys = projected.map((p) => p.py);
    const box: [number, number, number, number] = [
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs),
      Math.max(...ys),
    ];
    if (box[0] < 0 || box[2] > CAMERA_WIDTH || box[1] < 0 || box[3] > CAMERA_HEIGHT) {
      continue;
    }
    const distance = Math.hypot(crate.center[0] - origin[0], crate.center[1] - origin[1]);
    result.push({ crate, distance, box });
  }
  return result.sort((a, b) => a.distance - b.distance);
}

export const LIDAR_MOUNT = { forward: 0.25, height: 0.42 };
export const LIDAR_RINGS = 16;
export const LIDAR_BEAMS = 360;

/** One sweep as [x, y, z, intensity] in the lidar's own frame (x forward, z up). */
export function lidarSweep(pose: Pose): number[][] {
  const origin: Vec3 = [
    pose.x + Math.cos(pose.yaw) * LIDAR_MOUNT.forward,
    pose.y + Math.sin(pose.yaw) * LIDAR_MOUNT.forward,
    LIDAR_MOUNT.height,
  ];
  const points: number[][] = [];
  for (let ring = 0; ring < LIDAR_RINGS; ring++) {
    const elevation = ((-15 + (ring * 30) / (LIDAR_RINGS - 1)) * Math.PI) / 180;
    for (let beam = 0; beam < LIDAR_BEAMS; beam++) {
      const azimuth = (beam / LIDAR_BEAMS) * 2 * Math.PI;
      const local: Vec3 = [
        Math.cos(elevation) * Math.cos(azimuth),
        Math.cos(elevation) * Math.sin(azimuth),
        Math.sin(elevation),
      ];
      const cos = Math.cos(pose.yaw);
      const sin = Math.sin(pose.yaw);
      const dir: Vec3 = [
        cos * local[0] - sin * local[1],
        sin * local[0] + cos * local[1],
        local[2],
      ];
      const hit = castRay(origin, dir, 30);
      if (!hit) {
        continue;
      }
      const intensity =
        hit.kind === "crate"
          ? 90
          : hit.kind === "wall"
            ? 40
            : onLane(hit.point[0], hit.point[1])
              ? 70
              : 12;
      points.push([
        local[0] * hit.distance,
        local[1] * hit.distance,
        local[2] * hit.distance,
        intensity,
      ]);
    }
  }
  return points;
}
