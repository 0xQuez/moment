// Moment — the version-controlled fields of a new moment record.
//
// Pure and import-light (registry only) so plain Node can exercise it. The rule: anything a new
// record must take from the SERVER comes from the version's creation configuration
// (`getGenerationConfig(version)` in `src/engine/registry.js`) — never from the request. Today
// that is the dwell threshold: a client that sends `dwell_threshold_sec: 5` still gets stored
// with the version's configured 20 s. `device_type` and `dwell_sec` are observations the client
// genuinely owns, bounded here so a hostile value cannot enter the frozen record.

import { getGenerationConfig } from '../engine/registry.js';

export type DeviceType = 'mobile' | 'tablet' | 'desktop';

export interface VersionInputFields {
  device_type?: DeviceType;
  dwell_threshold_sec?: number;
  dwell_sec?: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toFinite(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function singleLine(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...cleaned].slice(0, maxChars).join('');
}

export function sanitizeDeviceType(value: unknown): DeviceType {
  const s = singleLine(value, 16).toLowerCase();
  return s === 'mobile' || s === 'tablet' ? s : 'desktop';
}

/**
 * The version's inputs for a new record. The dwell threshold is read from the version's server
 * configuration and any client-supplied `dwell_threshold_sec` is ignored.
 */
export function versionInputFields(raw: unknown, version: string): VersionInputFields {
  const source = asRecord(raw);
  const config = getGenerationConfig(version) as { dwellThresholdSec: number | null; deviceTypeInput: boolean };
  const fields: VersionInputFields = {};
  if (config.deviceTypeInput) {
    fields.device_type = sanitizeDeviceType(source.device_type);
  }
  if (config.dwellThresholdSec !== null) {
    fields.dwell_threshold_sec = round4(clamp(config.dwellThresholdSec, 0, 3600));
    fields.dwell_sec = round4(clamp(toFinite(source.dwell_sec, 0), 0, 86400));
  }
  return fields;
}
