// ota.ts — WebHID transport for Cato.
//
// Commands go out as OTA feature reports and their responses come back the
// same way. Commands are queued, so callers can fire `send()` concurrently and
// each one runs after the previous finishes. Status, sensor and practice input
// reports are published as events — subscribe with `on()`, which returns an
// unsubscribe function.
//
// If Cato drops off without close() (it rebooted, or its cable or link
// dropped), it's opened again as soon as it's back — if the browser announces
// it, which it does only for a device it kept permission for. Chrome keeps
// that only for devices with a serial number, which Cato over Bluetooth
// lacks, so then the user picks it again (the waiting screen's Reconnect).

import type { Config, GlobalInfo, Profile } from "../types/config";
import type {
  CatoDevice,
  DeviceInfo,
  DeviceStatus,
  PracticeInference,
  SensorReport,
} from "../types/device";
import {
  HEARTBEAT,
  OTA_FR,
  PRACTICE,
  SENSOR_STREAM,
  STATUS,
  applyResponseChunk,
  createPracticeDecoder,
  encodeCommand,
  initialResponseState,
  normalizeGestureList,
  parseSensor,
  parseStatus,
  responseText,
  type ResponseState,
} from "./protocol";

const FILTERS = [{ vendorId: 0x1915, productId: 0x52dd }];
const MAX_PROFILES = 20;

// A response that hasn't finished arriving by then is abandoned, so one stuck
// command can't hold up the queue forever. Generous, since some commands
// (e.g. "config save") write flash before answering.
const RESPONSE_TIMEOUT_MS = 10000;

// The device's answer to "config get" on a path that doesn't exist — how the
// end of the profile list shows up.
const isMissingNode = (err: unknown) => String(err).toLowerCase().includes("found null node");

// ── Events ────────────────────────────────────────────────────────────────────

export interface OtaEvents {
  connect: CatoDevice;
  /**
   * `reconnecting`: Cato dropped off on its own and is reconnected when it's
   * back. `error`: why reconnecting to it failed (it has given up).
   */
  disconnect: { reconnecting: boolean; error?: string };
  status: DeviceStatus;
  sensor: SensorReport;
  practice: PracticeInference;
}

type Listener<K extends keyof OtaEvents> = (payload: OtaEvents[K]) => void;

const listeners: { [K in keyof OtaEvents]: Set<Listener<K>> } = {
  connect: new Set(),
  disconnect: new Set(),
  status: new Set(),
  sensor: new Set(),
  practice: new Set(),
};

export function on<K extends keyof OtaEvents>(type: K, fn: Listener<K>): () => void {
  listeners[type].add(fn);
  return () => {
    listeners[type].delete(fn);
  };
}

function emit<K extends keyof OtaEvents>(type: K, payload: OtaEvents[K]) {
  for (const fn of listeners[type]) {
    try {
      fn(payload);
    } catch (err) {
      console.error(`[ota] ${type} listener failed:`, err);
    }
  }
}

// ── Connection state ──────────────────────────────────────────────────────────

let device: HIDDevice | null = null;
let info: DeviceInfo | null = null;
/** Cato dropped off on its own: waiting for it to come back (see onHidConnect). */
let reconnecting = false;
const practiceDecoder = createPracticeDecoder();

// Logging every sensor-stream report (100/sec while streaming) would be
// noisy and could in principle add up, so instead of logging each one, just
// track when the last one arrived and warn only if a gap appears — the IMU
// reports at a steady ~10ms interval, so anything much longer signals the
// stream has stalled. 0 means "not currently armed" (see `sendNow`, below),
// so turning streaming back on after a while doesn't immediately report a
// false gap against a stale timestamp from before it was switched off.
let lastSensorReportAt = 0;
const SENSOR_GAP_WARN_MS = 300;

// Same idea for STATUS reports, which carry the heartbeat. Normal cadence
// measured at ~9150ms on a healthy connection, so the threshold needs a
// comfortable margin above that to avoid flagging routine gaps.
let lastStatusReportAt = 0;
const STATUS_GAP_WARN_MS = 15000;

// The heartbeat ack write itself should normally take a few ms at most.
const HEARTBEAT_ACK_SLOW_MS = 50;

let lastStatusBits = -1;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

const isCato = (d: HIDDevice) => FILTERS.some((f) => d.vendorId === f.vendorId && d.productId === f.productId);

export const isConnected = () => device !== null && device.opened;

// ── Input reports ─────────────────────────────────────────────────────────────

async function handleStatus(view: DataView) {
  const receivedAt = Date.now();
  if (lastStatusReportAt !== 0) {
    const gap = receivedAt - lastStatusReportAt;
    if (gap > STATUS_GAP_WARN_MS) {
      console.warn(`[ota] status report gap: ${gap}ms since previous report (at ${receivedAt})`);
    }
  }
  lastStatusReportAt = receivedAt;

  const status = parseStatus(view);
  const bits = view.getUint32(0, true);
  if (bits !== lastStatusBits) {
    console.log("OTA Status Report: ", status);
    lastStatusBits = bits;
  }

  // Ack the heartbeat before publishing the status.
  const ackSentAt = Date.now();
  await device
    ?.sendReport(HEARTBEAT, new Uint8Array([0x00]))
    .then(() => {
      const ackTook = Date.now() - ackSentAt;
      if (ackTook > HEARTBEAT_ACK_SLOW_MS) {
        console.warn(`[ota] heartbeat ack slow: took ${ackTook}ms (report received at ${receivedAt})`);
      }
    })
    .catch((err) => {
      console.error(`[ota] heartbeat ack failed at ${Date.now()} (report received at ${receivedAt}): `, String(err));
    });

  emit("status", status);
}

function onInputReport(event: HIDInputReportEvent) {
  if (event.device !== device) {
    console.warn("Received report from unknown device: ", event.device);
    return;
  }
  switch (event.reportId) {
    case SENSOR_STREAM: {
      const now = Date.now();
      if (lastSensorReportAt !== 0) {
        const gap = now - lastSensorReportAt;
        if (gap > SENSOR_GAP_WARN_MS) {
          console.warn(`[ota] sensor stream gap: ${gap}ms since previous report (at ${now})`);
        }
      }
      lastSensorReportAt = now;
      emit("sensor", parseSensor(event.data));
      break;
    }
    case STATUS:
      handleStatus(event.data);
      break;
    case PRACTICE: {
      const inference = practiceDecoder.decode(event.data, info?.gesture_list ?? []);
      if (inference) emit("practice", inference);
      break;
    }
    default:
      console.warn("Unknown Input Report ID: ", event.reportId);
      break;
  }
}

// Cato went away without close(): let it go (keeping the permission to open
// it again) and wait for it to come back.
function onHidDisconnect(event: HIDConnectionEvent) {
  console.log("HID Device disconnected: event: ", event.device, "device: ", device);
  if (event.device !== device) return;
  release();
  reconnecting = true;
  navigator.hid.addEventListener("connect", onHidConnect);
  emit("disconnect", { reconnecting: true });
}

// Tries at opening Cato once it's back, a moment apart: it can show up a
// little before it's ready.
const RECONNECT_ATTEMPTS = 3;
const RECONNECT_RETRY_MS = 1000;

async function onHidConnect(event: HIDConnectionEvent) {
  if (!reconnecting || device || !isCato(event.device)) return;
  console.log("[ota] Cato is back, reconnecting: ", event.device);
  stopWaiting();
  for (let attempt = 1; ; attempt++) {
    try {
      await open(event.device);
      return;
    } catch (err) {
      console.error(`[ota] reconnect attempt ${attempt} failed: `, err);
      release();
      await event.device.close().catch(() => {});
      if (attempt === RECONNECT_ATTEMPTS) {
        emit("disconnect", { reconnecting: false, error: message(err) });
        return;
      }
      await delay(RECONNECT_RETRY_MS);
    }
  }
}

function stopWaiting() {
  reconnecting = false;
  navigator.hid?.removeEventListener("connect", onHidConnect);
}

/** Drop the open device here (it stays permitted). Returns it. */
function release() {
  const d = device;
  device = null;
  info = null;
  inflightRead = null;
  navigator.hid?.removeEventListener("disconnect", onHidDisconnect);
  d?.removeEventListener("inputreport", onInputReport);
  return d;
}

// ── Commands ──────────────────────────────────────────────────────────────────

// A response being read, kept across reads so a retry can carry on where the
// last one stopped instead of starting the message over.
interface PendingResponse {
  state: ResponseState;
}

// A read abandoned at its deadline still finishes, and the report it brings
// back is the next piece of the response. The next read waits for that one
// instead of asking for another, so the piece isn't lost.
let inflightRead: Promise<DataView> | null = null;

function readReport(d: HIDDevice, deadline: number): Promise<DataView> {
  if (!inflightRead) {
    const started = d.receiveFeatureReport(OTA_FR.id);
    inflightRead = started;
    started.catch(() => {
      if (inflightRead === started) inflightRead = null;
    });
  }
  const read = inflightRead;
  return withDeadline(read, deadline).then((dv) => {
    if (inflightRead === read) inflightRead = null;
    return dv;
  });
}

async function receiveResponse(
  d: HIDDevice,
  response: PendingResponse = { state: initialResponseState() },
): Promise<unknown> {
  if (!d.opened) throw new Error("Device not opened");

  const deadline = Date.now() + RESPONSE_TIMEOUT_MS;
  while (response.state.remaining > 0) {
    const dv = await readReport(d, deadline).catch((err) => {
      throw new Error(`Error receiving feature report: ${String(err)}`);
    });
    response.state = applyResponseChunk(response.state, dv);
  }
  const state = response.state;
  response.state = initialResponseState();

  if (state.error) {
    if (isMissingNode(state.error)) {
      console.warn("OTA Warning: Found null node.");
    } else {
      console.error("OTA Error in report response: ", state.error);
    }
    throw new Error(state.error);
  }

  const text = responseText(state);
  if (text.length === 0) return text;
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error("Error parsing JSON response: " + String(e));
  }
}

function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No response from Cato within ${RESPONSE_TIMEOUT_MS / 1000}s`)),
      Math.max(0, deadline - Date.now()),
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function sendPackets(d: HIDDevice, command: string) {
  console.log("OTA Sending: ", command);
  for (const packet of encodeCommand(command)) {
    try {
      await d.sendFeatureReport(OTA_FR.id, packet);
    } catch (e) {
      throw new Error(`Error sending feature report: ${String(e)}`);
    }
  }
}

async function sendNow(command: string): Promise<unknown> {
  const d = device;
  if (!d) throw new Error("No connected device");
  if (!d.opened) throw new Error("Device not opened");
  if (!command) throw new Error("No data");

  // Reset the sensor-stream gap detector whenever streaming is toggled, so a
  // stale timestamp from before an "off" doesn't read as a false gap against
  // the first report of a later "on".
  if (command === "sensor_stream on" || command === "sensor_stream off") {
    lastSensorReportAt = 0;
  }

  await sendPackets(d, command);
  const res = await receiveResponse(d).catch((err) => {
    throw new Error(`Error processing feature report: ${String(err)}`);
  });
  console.log("OTA Response: ", res);
  return res;
}

let queue: Promise<unknown> = Promise.resolve();

/** Run a job after every job queued before it. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job);
  queue = result.catch(() => undefined);
  return result;
}

/**
 * Send a text command and resolve with the device's (JSON-parsed) response.
 * Calls are serialized — a send issued while another is in flight waits for
 * it rather than failing.
 */
export function send<T = unknown>(command: string): Promise<T> {
  return enqueue(() => sendNow(command)) as Promise<T>;
}

// ── Connect / disconnect ──────────────────────────────────────────────────────

// "init" plus the retries after it.
const INIT_ATTEMPTS = 16;

/**
 * Cato opened but never took "init": every write was refused. Seen when the
 * computer's Bluetooth pairing with Cato had gone stale (Cato only accepts
 * these writes over an encrypted link); pairing again fixed it.
 */
export const INIT_FAILED_MESSAGE =
  "Cato didn't respond after connecting. Reset Cato and try again. If this keeps happening, forget Cato in " +
  "your computer's Bluetooth settings and pair it again. After forgetting the connection Cato may blink " +
  "blue-red. Hold Cato's blue button until the LED turns yellow, then complete pairing.";

async function initialize(d: HIDDevice): Promise<DeviceInfo> {
  const response: PendingResponse = { state: initialResponseState() };
  let result: Partial<DeviceInfo> | null = null;
  let asked = false;
  for (let attempt = 1; attempt <= INIT_ATTEMPTS && !result?.version; attempt++) {
    try {
      // Asked once only: asking again makes Cato answer twice, and the spare
      // answer would then be read as the next command's. Unless asking
      // failed, e.g. Cato wasn't ready yet just after restarting.
      if (!asked) {
        await sendPackets(d, "init");
        asked = true;
      }
      result = (await receiveResponse(d, response)) as Partial<DeviceInfo>;
      console.log(`Initialization attempt (${attempt})`, result);
    } catch (e) {
      console.error(`Initialization attempt (${attempt}) failed: `, String(e));
      await delay(500);
    }
  }

  if (!result?.version) {
    throw new Error(INIT_FAILED_MESSAGE);
  }
  return { ...result, gesture_list: normalizeGestureList(result.gesture_list) };
}

/**
 * Prompt the user to pick a Cato and open it. Resolves with the device, or
 * null if the picker was dismissed. Emits "connect" and an initial "status".
 */
export async function connect(): Promise<CatoDevice | null> {
  const [selected] = await navigator.hid.requestDevice({ filters: FILTERS });
  if (!selected) return null; // still waiting, if Cato had dropped off

  // Picking Cato again after it dropped off: no longer waiting for it, and
  // not a disconnect (the app stays where it was).
  if (reconnecting) stopWaiting();
  await close().catch(() => {}); // drop any previous device and its listeners
  try {
    return await open(selected);
  } catch (error) {
    console.error("Error connecting to device: ", error);
    await close().catch(() => {});
    throw error;
  }
}

/** Open a permitted Cato and initialize it. Emits "connect" and an initial "status". */
async function open(selected: HIDDevice): Promise<CatoDevice> {
  device = selected;
  await selected.open();
  console.log("Device opened: ", selected);
  navigator.hid.addEventListener("disconnect", onHidDisconnect);
  selected.addEventListener("inputreport", onInputReport);

  info = await enqueue(() => initialize(selected));
  practiceDecoder.reset();

  const connected: CatoDevice = { productName: selected.productName, info };
  emit("connect", connected);
  emit("status", parseStatus(new DataView(new Uint8Array([0, 0, 0, info.conn_idx ?? 0]).buffer)));
  return connected;
}

export interface ReadConfigResult {
  config: Config;
  /**
   * Set when a profile couldn't be read (twice) for a reason other than the
   * list ending — profiles from this index on are missing from `config`.
   */
  unreadProfile?: number;
}

// Cato's answers don't say which command they're for. One left over from
// start-up (Cato can answer "init" twice) is read as global_info's, so check
// it is one: these fields are always there.
const isGlobalInfo = (answer: unknown): answer is GlobalInfo =>
  typeof answer === "object" && answer !== null && "action_list" in answer && "profile_map" in answer;

async function readGlobalInfo(): Promise<GlobalInfo> {
  let answer = await send("config get /global_info");
  for (let tries = 0; !isGlobalInfo(answer) && tries < 3; tries++) {
    console.warn("[ota] expected global_info, skipping this answer: ", answer);
    // The real answer is queued behind the spare one; failing that, ask again.
    answer = await enqueue(() => {
      const d = device;
      if (!d) throw new Error("No connected device");
      return receiveResponse(d);
    }).catch(() => send("config get /global_info"));
  }
  if (!isGlobalInfo(answer)) throw new Error("Cato didn't send its global settings. Reconnect and try again.");
  return answer;
}

/** Read global_info and every profile from the connected device. */
export async function readConfig(): Promise<ReadConfigResult> {
  const global_info = await readGlobalInfo();
  const profiles: Profile[] = [];
  for (let i = 0; i < MAX_PROFILES; i++) {
    const read = () => send<Profile>(`config get /profiles/${i}`);
    try {
      profiles.push(await read().catch((err) => (isMissingNode(err) ? Promise.reject(err) : read())));
    } catch (err) {
      if (isMissingNode(err)) {
        console.log("End of profiles at index ", i);
        break;
      }
      console.error(`Couldn't read profile ${i}:`, err);
      return { config: { global_info, profiles }, unreadProfile: i };
    }
  }
  return { config: { global_info, profiles } };
}

/**
 * Forget the device (and stop waiting for one that dropped off) and emit
 * "disconnect". Safe to call when not connected.
 */
export async function close(): Promise<void> {
  if (reconnecting) {
    stopWaiting();
    emit("disconnect", { reconnecting: false });
  }
  const d = release();
  if (!d) return;

  try {
    if (d.opened) await d.forget();
    console.log("Device closed: ", d);
  } catch (err) {
    throw new Error(`Error closing device: ${String(err)}`);
  } finally {
    emit("disconnect", { reconnecting: false });
  }
}

const ota = { connect, close, send, readConfig, isConnected, on };
export default ota;
