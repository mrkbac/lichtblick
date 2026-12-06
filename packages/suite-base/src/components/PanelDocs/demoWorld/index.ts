// SPDX-License-Identifier: MPL-2.0

/**
 * The one dataset every panel demo shows: 40 s of a small robot that waits, drives a lap of a
 * yard's painted lane, returns to its dock with a low battery and charges. Everything agrees:
 * odometry, transforms, lidar and camera images come from the same drive (./scene.ts), and
 * diagnostics, logs and topic rates tell the same story:
 *
 * - 8–12 s and 19–21 s: the lidar drops out (error diagnostics, log timeouts, a slow rate).
 * - 25 s: the rear camera driver dies (its images and transform stop, "No frames").
 * - 29 s: the battery runs low, so the robot docks at 30 s and charges from 34 s.
 * - 30 s: GPS is lost under the dock's roof.
 */

import { fromSec } from "@foxglove/rostime";
import { PointsAnnotationType } from "@foxglove/schemas";

import type { ParameterValue } from "@digitalis/suite";
import type {
  DemoConnection,
  DemoData,
} from "@digitalis/suite-base/components/PanelDocs/demoPlayer";
import type {
  LazyMessageEvent,
  MemoryRecording,
} from "@digitalis/suite-base/players/IterablePlayer/MemoryIterableSource";
import { estimateObjectSize } from "@digitalis/suite-base/players/messageMemoryEstimation";
import type { MessageEvent } from "@digitalis/suite-base/players/types";
import type { RosDatatypes } from "@digitalis/suite-base/types/RosDatatypes";
import { basicDatatypes } from "@digitalis/suite-base/util/basicDatatypes";

import {
  CAMERA_HEIGHT,
  CAMERA_WIDTH,
  CHARGE_START,
  DOCK_START,
  DRIVE_START,
  DURATION_SEC,
  LANE_RADIUS,
  LIDAR_BEAMS,
  LIDAR_MOUNT,
  LIDAR_RINGS,
  crateBoxes,
  lidarSweep,
  poseAt,
  renderCamera,
  type CameraMount,
} from "./scene";
import { WORLD } from "./topics";

const REAR_CAMERA_DIES = 25;
const LIDAR_GAPS: [number, number][] = [
  [8, 12],
  [19, 21],
];
const GPS_LOST = DOCK_START;

const lidarDown = (t: number) => LIDAR_GAPS.some(([from, to]) => t >= from && t < to);

/** Times from 0 to the end at `hz`, before `until`. */
const ticks = (hz: number, until = DURATION_SEC + 1e-6) =>
  Array.from({ length: Math.floor(DURATION_SEC * hz) + 1 }, (_, i) => i / hz).filter(
    (t) => t < until,
  );

/** Battery charge in [0, 1]: drains while moving, charges on the dock. */
function batteryAt(t: number): number {
  let charge = 0.42;
  for (let s = 0; s < t; s += 0.1) {
    charge += s >= CHARGE_START ? 0.0016 : poseAt(s).speed > 0 ? -0.00085 : -0.0001;
  }
  return Math.round(charge * 1000) / 1000;
}

function modeAt(t: number): string {
  return t < DRIVE_START
    ? "IDLE"
    : t < DOCK_START
      ? "DRIVING"
      : t < CHARGE_START
        ? "DOCKING"
        : "CHARGING";
}

const quat = (yaw: number) => ({ x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) });
const header = (t: number, frame_id = "") => ({ stamp: fromSec(t), frame_id, seq: 0 });

export const CAMERA_MOUNTS: Record<string, CameraMount> = {
  [WORLD.cameras[0]]: { yaw: 0, height: 0.55, forward: 0.3 },
  [WORLD.cameras[1]]: { yaw: Math.PI / 2, height: 0.55, forward: 0 },
  [WORLD.cameras[2]]: { yaw: -Math.PI / 2, height: 0.55, forward: 0 },
  [WORLD.cameras[3]]: { yaw: Math.PI, height: 0.55, forward: -0.3 },
};

// --- Messages, one generator per topic ---

/** `message` gets the time and its index in `times()`. */
type Generator = {
  schemaName: string;
  times: () => number[];
  message: (t: number, index: number) => unknown;
};

function transforms(t: number) {
  const pose = poseAt(t);
  const result: [parent: string, child: string, x: number, y: number, z: number, yaw: number][] = [
    ["map", "odom", 0, 0, 0, 0],
    ["odom", "base_link", pose.x, pose.y, 0, pose.yaw],
    ["base_link", "lidar", LIDAR_MOUNT.forward, 0, LIDAR_MOUNT.height, 0],
    ["base_link", "imu", 0, 0, 0.12, 0],
    ["base_link", "wheel_left", 0, 0.22, 0.05, 0],
    ["base_link", "wheel_right", 0, -0.22, 0.05, 0],
  ];
  for (const topic of WORLD.cameras) {
    const mount = CAMERA_MOUNTS[topic]!;
    // The rear camera's driver publishes its frame, so the frame goes stale when it dies.
    if (topic !== WORLD.rearCamera || t < REAR_CAMERA_DIES) {
      result.push(["base_link", cameraFrame(topic), mount.forward, 0, mount.height, mount.yaw]);
    }
  }
  // A misconfigured node publishes the IMU once under another parent.
  if (t === 0.5) {
    result.push(["odom", "imu", 0, 0, 0.12, 0]);
  }
  return {
    transforms: result.map(([parent, child, x, y, z, yaw]) => ({
      header: header(t, parent),
      child_frame_id: child,
      transform: { translation: { x, y, z }, rotation: quat(yaw) },
    })),
  };
}

const cameraFrame = (topic: string) => `camera_${topic.split("/").pop()}`;

function odom(t: number) {
  const pose = poseAt(t);
  return {
    header: header(t, "odom"),
    child_frame_id: "base_link",
    pose: {
      pose: { position: { x: pose.x, y: pose.y, z: 0 }, orientation: quat(pose.yaw) },
      covariance: new Array<number>(36).fill(0),
    },
    twist: {
      twist: {
        linear: { x: pose.speed, y: 0, z: 0 },
        angular: { x: 0, y: 0, z: pose.turnRate },
      },
      covariance: new Array<number>(36).fill(0),
    },
  };
}

function pointCloud(t: number) {
  const points = lidarSweep(poseAt(t));
  const stride = 16;
  const data = new Uint8Array(points.length * stride);
  const view = new DataView(data.buffer);
  points.forEach((point, index) => {
    point.forEach((value, field) => {
      view.setFloat32(index * stride + field * 4, value, true);
    });
  });
  return {
    timestamp: fromSec(t),
    frame_id: "lidar",
    pose: { position: { x: 0, y: 0, z: 0 }, orientation: quat(0) },
    point_stride: stride,
    fields: ["x", "y", "z", "intensity"].map((name, index) => ({
      name,
      offset: index * 4,
      type: 7,
    })),
    data,
  };
}

function image(topic: string, t: number) {
  return {
    timestamp: fromSec(t),
    frame_id: cameraFrame(topic),
    width: CAMERA_WIDTH,
    height: CAMERA_HEIGHT,
    step: CAMERA_WIDTH * 3,
    encoding: "rgb8",
    data: renderCamera(poseAt(t), CAMERA_MOUNTS[topic]!, {
      upsideDown: topic === WORLD.rearCamera,
    }),
  };
}

const DETECTION_COLOR = { r: 0.2, g: 1, b: 0.3, a: 1 };

function detections(t: number) {
  const stamp = fromSec(t);
  const boxes = crateBoxes(poseAt(t), CAMERA_MOUNTS[WORLD.frontCamera]!);
  return {
    circles: [],
    points: boxes.map(({ box: [x0, y0, x1, y1] }) => ({
      timestamp: stamp,
      type: PointsAnnotationType.LINE_LOOP,
      points: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
      outline_color: DETECTION_COLOR,
      outline_colors: [],
      fill_color: { r: 0, g: 0, b: 0, a: 0 },
      thickness: 2,
    })),
    texts: boxes.map(({ crate, distance, box: [x0, y0] }) => ({
      timestamp: stamp,
      position: { x: x0, y: y0 - 2 },
      text: `${crate.name} ${(0.97 - distance / 100).toFixed(2)}`,
      font_size: 11,
      text_color: { r: 0, g: 0, b: 0, a: 1 },
      background_color: DETECTION_COLOR,
    })),
  };
}

// diagnostic_msgs/DiagnosticStatus levels
const OK = 0;
const WARN = 1;
const ERROR = 2;

function status(
  hardware_id: string,
  name: string,
  [level, message]: [number, string],
  values: Record<string, string>,
) {
  return {
    hardware_id,
    name,
    level,
    message,
    values: Object.entries(values).map(([key, value]) => ({ key, value })),
  };
}

function diagnostics(t: number) {
  const pose = poseAt(t);
  const driven = Math.min(t, DOCK_START) - DRIVE_START;
  const leftTemp = 46 + Math.max(0, driven) * 0.75;
  const charge = batteryAt(t);
  const rearDead = t >= REAR_CAMERA_DIES;
  const camera = (rate: string) => ({ "Rate (Hz)": rate, "Temperature (°C)": "41" });
  return {
    header: header(t),
    status: [
      status(
        "motor_driver",
        "Left motor",
        leftTemp > 60 ? [WARN, "Temperature high"] : [OK, "OK"],
        {
          "Temperature (°C)": leftTemp.toFixed(1),
          "Current (A)": (0.4 + pose.speed * 2.1).toFixed(2),
        },
      ),
      status("motor_driver", "Right motor", [OK, "OK"], {
        "Temperature (°C)": (45 + Math.max(0, driven) * 0.3).toFixed(1),
        "Current (A)": (0.4 + pose.speed * 2).toFixed(2),
      }),
      status(
        "power",
        "Battery",
        t >= CHARGE_START ? [OK, "Charging"] : charge < 0.25 ? [WARN, "Low charge"] : [OK, "OK"],
        {
          "Charge (%)": (charge * 100).toFixed(1),
          "Voltage (V)": (23.1 + charge * 2).toFixed(2),
          "Temperature (°C)": "31",
        },
      ),
      status("lidar", "Scan rate", lidarDown(t) ? [ERROR, "No scans received"] : [OK, "OK"], {
        "Rate (Hz)": lidarDown(t) ? "0" : "2.0",
        "Temperature (°C)": "39",
      }),
      status("camera_front", "Frame rate", [OK, "OK"], camera("1.0")),
      status("camera_left", "Frame rate", [OK, "OK"], camera("1.0")),
      status("camera_right", "Frame rate", [OK, "OK"], camera("1.0")),
      status(
        "camera_rear",
        "Frame rate",
        rearDead ? [ERROR, "No frames"] : [OK, "OK"],
        camera(rearDead ? "0" : "1.0"),
      ),
      status("gps", "Fix", t >= GPS_LOST ? [WARN, "No fix"] : [OK, "OK"], {
        Satellites: t >= GPS_LOST ? "0" : "11",
        "Temperature (°C)": "30",
      }),
      status("imu", "Orientation", [OK, "OK"], { "Rate (Hz)": "10.0", "Temperature (°C)": "33" }),
      status("computer", "CPU", pose.speed > 1.7 ? [WARN, "High load"] : [OK, "OK"], {
        "Load (%)": (35 + pose.speed * 25).toFixed(0),
        "Temperature (°C)": (52 + pose.speed * 10).toFixed(0),
      }),
      status("computer", "Disk", [OK, "OK"], { "Free (GB)": "212", "Temperature (°C)": "34" }),
    ],
  };
}

// rosgraph_msgs/Log levels
const LOG = { DEBUG: 1, INFO: 2, WARN: 4, ERROR: 8 };

function logLines(): [sec: number, level: number, name: string, msg: string][] {
  const lines: [number, number, string, string][] = [];
  for (let t = 0; t < DURATION_SEC; t++) {
    lines.push([t + 0.05, LOG.INFO, "/camera_driver", `Published frame ${t}, 1.0 fps`]);
  }
  for (let t = 0; t < DURATION_SEC; t += 5) {
    lines.push([
      t + 0.3,
      LOG.DEBUG,
      "/localization",
      `Pose covariance ${(0.02 + t / 1000).toFixed(3)}`,
    ]);
  }
  for (const [from, to] of LIDAR_GAPS) {
    lines.push(
      [from + 0.2, LOG.WARN, "/lidar_driver", "Scan timeout after 200 ms, retrying"],
      [from + 0.5, LOG.ERROR, "/lidar_driver", "Scan timeout: no data for 500 ms"],
      [to, LOG.INFO, "/lidar_driver", "Scans received again"],
    );
  }
  lines.push(
    [DRIVE_START - 0.6, LOG.INFO, "/planner", `Following lane, radius ${LANE_RADIUS.toFixed(1)} m`],
    [DRIVE_START - 0.3, LOG.INFO, "/planner", "Path found: 63 waypoints"],
    [12.3, LOG.WARN, "/planner", "Lane blocked by obstacle, replanning"],
    [12.6, LOG.INFO, "/planner", "Path found: 41 waypoints"],
    [REAR_CAMERA_DIES, LOG.ERROR, "/camera_rear", "Device lost, stopping stream"],
    [
      29,
      LOG.WARN,
      "/battery_monitor",
      `Battery at ${Math.round(batteryAt(29) * 100)} %, returning to dock`,
    ],
    [DOCK_START, LOG.INFO, "/planner", "Docking"],
    [GPS_LOST + 0.4, LOG.WARN, "/gps_driver", "Fix lost"],
    [CHARGE_START, LOG.INFO, "/battery_monitor", "Charging"],
  );
  return lines.sort((a, b) => a[0] - b[0]);
}

const LOG_LINES = logLines();

const SAMPLE_RATE = 16000;

/** The docking beeper: three rising beeps, 2 s in all. */
function beeps(): Uint8Array {
  const samples = new Int16Array(SAMPLE_RATE * 2);
  samples.forEach((_, i) => {
    const sec = i / SAMPLE_RATE;
    const beep = Math.floor(sec / 0.6);
    const inBeep = sec - beep * 0.6;
    if (beep > 2 || inBeep > 0.4) {
      return;
    }
    const fade = Math.min(1, inBeep / 0.02, (0.4 - inBeep) / 0.02);
    samples[i] = Math.round(Math.sin(2 * Math.PI * (440 + beep * 220) * sec) * 9000 * fade);
  });
  return new Uint8Array(samples.buffer);
}

const METERS_PER_DEGREE = 111_320;
const ORIGIN = { lat: 40.7812, lon: -73.9665 };

const GENERATORS: Record<string, Generator> = {
  [WORLD.odom]: { schemaName: "nav_msgs/Odometry", times: () => ticks(10), message: odom },
  [WORLD.tf]: { schemaName: "tf2_msgs/TFMessage", times: () => ticks(10), message: transforms },
  [WORLD.cmdVel]: {
    schemaName: "geometry_msgs/Twist",
    times: () => ticks(10),
    message: (t) => ({
      linear: { x: poseAt(t).speed, y: 0, z: 0 },
      angular: { x: 0, y: 0, z: poseAt(t).turnRate },
    }),
  },
  [WORLD.lidar]: {
    schemaName: "foxglove.PointCloud",
    times: () => ticks(2).filter((t) => !lidarDown(t)),
    message: pointCloud,
  },
  ...Object.fromEntries(
    WORLD.cameras.map((topic) => [
      topic,
      {
        schemaName: "foxglove.RawImage",
        times: () => ticks(1, topic === WORLD.rearCamera ? REAR_CAMERA_DIES : undefined),
        message: (t: number) => image(topic, t),
      },
    ]),
  ),
  [WORLD.detections]: {
    schemaName: "foxglove.ImageAnnotations",
    times: () => ticks(1),
    message: detections,
  },
  [WORLD.battery]: {
    schemaName: "sensor_msgs/BatteryState",
    times: () => ticks(1),
    message: (t) => {
      const charge = batteryAt(t);
      return {
        header: header(t),
        voltage: 23.1 + charge * 2,
        current: t >= CHARGE_START ? 4.2 : -(0.8 + poseAt(t).speed * 4),
        percentage: charge,
        // sensor_msgs/BatteryState: 1 charging, 2 discharging
        power_supply_status: t >= CHARGE_START ? 1 : 2,
      };
    },
  },
  [WORLD.power]: {
    schemaName: "demo_msgs/PowerUsage",
    times: () => ticks(1),
    message: (t) => ({
      // Drive motors, computer, sensors, lights.
      watts: new Float32Array([8 + 70 * poseAt(t).speed, 45, t >= REAR_CAMERA_DIES ? 18 : 21, 8]),
    }),
  },
  [WORLD.tilt]: {
    schemaName: "demo_msgs/Tilt",
    times: () => ticks(10),
    message: (t) => {
      // Leans out of the curve, more at higher speed.
      const { speed } = poseAt(t);
      const roll = ((Math.atan((speed * speed) / LANE_RADIUS / 9.81) * 180) / Math.PI) * 4;
      return {
        roll: Math.round(roll * 10) / 10,
        pitch: Math.round(Math.sin(t * 3) * speed * 10) / 10,
      };
    },
  },
  [WORLD.state]: {
    schemaName: "demo_msgs/RobotState",
    times: () => ticks(2),
    message: (t) => ({ mode: modeAt(t), battery: batteryAt(t) }),
  },
  [WORLD.gps]: {
    schemaName: "sensor_msgs/NavSatFix",
    times: () => ticks(1, GPS_LOST),
    message: (t) => {
      const pose = poseAt(t);
      const cosLat = Math.cos((ORIGIN.lat * Math.PI) / 180);
      return {
        header: header(t, "gps"),
        latitude: ORIGIN.lat + pose.y / METERS_PER_DEGREE,
        longitude: ORIGIN.lon + pose.x / (METERS_PER_DEGREE * cosLat),
        altitude: 30,
        // sensor_msgs/NavSatStatus: STATUS_FIX, SERVICE_GPS
        status: { status: 0, service: 1 },
        position_covariance: [0.25, 0, 0, 0, 0.25, 0, 0, 0, 1],
        position_covariance_type: 2,
      };
    },
  },
  [WORLD.diagnostics]: {
    schemaName: "diagnostic_msgs/DiagnosticArray",
    times: () => ticks(1),
    message: diagnostics,
  },
  [WORLD.rosout]: {
    schemaName: "rosgraph_msgs/Log",
    times: () => LOG_LINES.map(([t]) => t),
    message: (t, index) => {
      const [, level, name, msg] = LOG_LINES[index]!;
      return { header: header(t), level, name, msg, file: "", function: "", line: 0, topics: [] };
    },
  },
  [WORLD.microphone]: {
    schemaName: "foxglove.RawAudio",
    times: () => [DOCK_START],
    message: (t) => ({
      timestamp: fromSec(t),
      data: beeps(),
      format: "pcm-s16",
      sample_rate: SAMPLE_RATE,
      number_of_channels: 1,
    }),
  },
};

/**
 * Topics built when read, with their message size: a camera frame takes ~10 ms to render and a
 * lidar sweep casts ~6000 rays, so a demo that doesn't show them never builds them.
 */
const LAZY_SIZES = new Map<string, number>([
  ...WORLD.cameras.map((topic): [string, number] => [topic, CAMERA_WIDTH * CAMERA_HEIGHT * 3]),
  // At most one 16-byte point per ray.
  [WORLD.lidar, LIDAR_RINGS * LIDAR_BEAMS * 16],
]);

/** A topic's whole series. */
function series(topic: string): (MessageEvent | LazyMessageEvent)[] {
  const { schemaName, times, message } = GENERATORS[topic]!;
  const lazySize = LAZY_SIZES.get(topic);
  return times().map((t, index) => {
    const base = { topic, schemaName, receiveTime: fromSec(t) };
    if (lazySize != undefined) {
      return { ...base, sizeInBytes: lazySize, load: () => message(t, index) };
    }
    const msg = message(t, index);
    return { ...base, sizeInBytes: estimateObjectSize(msg), message: msg };
  });
}

// --- Connection-level parts: datatypes, nodes, parameters, services ---

const field = (name: string, type: string) => ({ name, type, isArray: false });

const datatypes: RosDatatypes = new Map([
  ...basicDatatypes,
  ["demo_msgs/PowerUsage", { definitions: [{ ...field("watts", "float32"), isArray: true }] }],
  ["demo_msgs/Tilt", { definitions: [field("roll", "float64"), field("pitch", "float64")] }],
  ["demo_msgs/RobotState", { definitions: [field("mode", "string"), field("battery", "float64")] }],
  ["std_srvs/SetBool_Request", { definitions: [field("data", "bool")] }],
]);

// node -> [publishes, subscribes]
const NODES: Record<string, [string[], string[]]> = {
  "/lidar_driver": [[WORLD.lidar], []],
  "/camera_driver": [WORLD.cameras.filter((topic) => topic !== WORLD.rearCamera), []],
  "/camera_rear": [[WORLD.rearCamera, WORLD.tf], []],
  "/detector": [[WORLD.detections], [WORLD.frontCamera]],
  "/base_controller": [[WORLD.odom, WORLD.tf], [WORLD.cmdVel]],
  "/localization": [[], [WORLD.lidar, WORLD.odom, WORLD.gps]],
  // Loose ends: nobody reads /debug_markers, nobody publishes /map.
  "/planner": [
    [WORLD.cmdVel, "/debug_markers"],
    [WORLD.lidar, WORLD.detections, "/map"],
  ],
  "/battery_monitor": [[WORLD.battery, WORLD.power], []],
  "/state_machine": [[WORLD.state], [WORLD.battery]],
  "/imu_driver": [[WORLD.tilt], []],
  "/gps_driver": [[WORLD.gps], []],
  "/diagnostic_aggregator": [[WORLD.diagnostics], []],
};

function graph(index: 0 | 1): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const [node, edges] of Object.entries(NODES)) {
    for (const topic of edges[index]) {
      result.set(topic, (result.get(topic) ?? new Set()).add(node));
    }
  }
  return result;
}

const parameters = new Map<string, ParameterValue>([
  ["/controller/max_speed", 2],
  ["/controller/max_turn_rate", 0.8],
  ["/controller/use_obstacle_stop", true],
  ["/camera_driver/exposure_us", 8000],
  ["/camera_driver/frame_rate", 1],
  ["/planner/lane_radius", LANE_RADIUS],
  ["/planner/goal_tolerance", 0.1],
  ["/battery_monitor/dock_below", 0.2],
]);

async function callService(service: string, request: unknown): Promise<unknown> {
  if (service !== WORLD.lightsService) {
    throw new Error(`Service "${service}" does not exist`);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  const on = (request as { data?: unknown }).data === true;
  return { success: true, message: on ? "Lights on" : "Lights off" };
}

let recording: MemoryRecording | undefined;

/** The world as a 40 s recording, built once per page. */
export function worldRecording(): MemoryRecording {
  recording ??= {
    datatypes,
    topics: Object.entries(GENERATORS).map(([name, { schemaName }]) => ({ name, schemaName })),
    messages: Object.keys(GENERATORS).flatMap(series),
    start: fromSec(0),
    end: fromSec(DURATION_SEC),
  };
  return recording;
}

/** The demo robot as a live connection: its parameters, a service, and its ROS graph. */
export const WORLD_CONNECTION: DemoConnection = {
  parameters,
  callService,
  publishedTopics: graph(0),
  subscribedTopics: graph(1),
};

/**
 * A demo's data: the world's recording, open at `at` seconds (its end by default), or with `live`,
 * the robot's connection, for panels that talk to one.
 */
export function world({ at = DURATION_SEC, live = false } = {}): DemoData {
  return {
    ...worldRecording(),
    currentTime: fromSec(at),
    ...(live && { connection: WORLD_CONNECTION }),
  };
}
