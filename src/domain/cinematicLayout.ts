import type { TableShape } from "./pokerTypes";
import type { TableSeatSlot } from "./tableLayout";

export type CinematicLayoutResult = {
  /** Computed scale multiplier for seat cards, typography, and centerpiece. */
  scale: number;
  /** Target width of the poker table surface in pixels. */
  tableWidth: number;
  /** Target height of the poker table surface in pixels. */
  tableHeight: number;
};

export const MIN_CINEMATIC_USER_ZOOM = 0.8;
export const MAX_CINEMATIC_USER_ZOOM = 1.4;
export const CINEMATIC_ZOOM_STEP = 0.1;

/** Base seat card dimensions at scale 1.0 in cinematic mode (no action buttons). */
const BASE_SEAT_WIDTH_PX = 152;
const BASE_SEAT_HEIGHT_PX = 82;
const BASE_SEAT_GAP_PX = 16;
const EDGE_MARGIN_PX = 8;

const MIN_AUTO_SCALE = 0.75;
const MAX_AUTO_SCALE = 1.9;
const MAX_WIDESCREEN_ASPECT = 2.1;
const MIN_TABLE_ASPECT = 1.15;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clampCinematicUserZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.round(clamp(zoom, MIN_CINEMATIC_USER_ZOOM, MAX_CINEMATIC_USER_ZOOM) * 100) / 100;
}

/**
 * Computes the table dimensions and maximum non-overlapping seat scale that fills
 * the available cinematic stage cleanly for any table shape and seat count.
 */
export function computeCinematicLayout({
  containerWidth,
  containerHeight,
  seatSlots,
  tableShape,
  userZoom = 1
}: {
  containerWidth: number;
  containerHeight: number;
  seatSlots: TableSeatSlot[];
  tableShape: TableShape;
  userZoom?: number;
}): CinematicLayoutResult {
  const safeW = Math.max(320, Math.floor(containerWidth));
  const safeH = Math.max(240, Math.floor(containerHeight));

  let tableWidth: number;
  let tableHeight: number;

  if (tableShape === "round") {
    const side = Math.min(safeW, safeH);
    tableWidth = side;
    tableHeight = side;
  } else {
    tableWidth = Math.min(safeW, safeH * MAX_WIDESCREEN_ASPECT);
    tableHeight = Math.min(safeH, tableWidth / MIN_TABLE_ASPECT);
  }

  let maxScale = Math.min(tableWidth / 720, tableHeight / 470);

  const positions = seatSlots.map((slot) => ({
    x: (slot.leftPercent / 100) * tableWidth,
    y: (slot.topPercent / 100) * tableHeight
  }));

  // Keep every seat comfortably within the table's footprint.
  for (const pos of positions) {
    const halfX = Math.max(20, Math.min(pos.x, tableWidth - pos.x) - EDGE_MARGIN_PX);
    const halfY = Math.max(20, Math.min(pos.y, tableHeight - pos.y) - EDGE_MARGIN_PX);
    maxScale = Math.min(maxScale, (halfX * 2) / BASE_SEAT_WIDTH_PX, (halfY * 2) / BASE_SEAT_HEIGHT_PX);
  }

  // Prevent any two seat cards from colliding.
  const pitchX = BASE_SEAT_WIDTH_PX + BASE_SEAT_GAP_PX;
  const pitchY = BASE_SEAT_HEIGHT_PX + BASE_SEAT_GAP_PX;
  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const dx = Math.abs(positions[i]!.x - positions[j]!.x);
      const dy = Math.abs(positions[i]!.y - positions[j]!.y);
      const pairLimit = Math.max(dx / pitchX, dy / pitchY);
      if (pairLimit > 0) {
        maxScale = Math.min(maxScale, pairLimit);
      }
    }
  }

  const autoScale = clamp(maxScale, MIN_AUTO_SCALE, MAX_AUTO_SCALE);
  const safeZoom = clampCinematicUserZoom(userZoom);
  const scale = Math.round(clamp(autoScale * safeZoom, 0.75, 2.35) * 100) / 100;

  return {
    scale,
    tableWidth: Math.round(tableWidth),
    tableHeight: Math.round(tableHeight)
  };
}
