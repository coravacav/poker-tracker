import { describe, expect, it } from "vitest";
import {
  MAX_CINEMATIC_USER_ZOOM,
  MIN_CINEMATIC_USER_ZOOM,
  clampCinematicUserZoom,
  computeCinematicLayout
} from "../domain/cinematicLayout";
import { createDefaultSeatPlacements, getSeatSlots } from "../domain/tableLayout";

describe("cinematic layout zoom solver", () => {
  it("scales up generously on a 1080p display without overlapping any seats", () => {
    const cases: Array<{
      playerCount: number;
      tableShape: "rectangle" | "oval" | "round";
      expectZoomedAbove1: boolean;
    }> = [
      { playerCount: 4, tableShape: "rectangle", expectZoomedAbove1: true },
      { playerCount: 4, tableShape: "oval", expectZoomedAbove1: true },
      { playerCount: 4, tableShape: "round", expectZoomedAbove1: true },
      { playerCount: 6, tableShape: "rectangle", expectZoomedAbove1: true },
      { playerCount: 6, tableShape: "oval", expectZoomedAbove1: true },
      { playerCount: 6, tableShape: "round", expectZoomedAbove1: false },
      { playerCount: 8, tableShape: "rectangle", expectZoomedAbove1: true },
      { playerCount: 8, tableShape: "oval", expectZoomedAbove1: true },
      { playerCount: 10, tableShape: "rectangle", expectZoomedAbove1: true }
    ];

    for (const { playerCount, tableShape, expectZoomedAbove1 } of cases) {
      const placements = createDefaultSeatPlacements(playerCount, tableShape);
      const seatSlots = getSeatSlots(tableShape, placements);
      const result = computeCinematicLayout({
        containerWidth: 1860,
        containerHeight: 930,
        seatSlots,
        tableShape
      });

      if (expectZoomedAbove1) {
        expect(result.scale).toBeGreaterThan(1.0);
      }
      if (tableShape === "round") {
        expect(result.tableWidth).toBe(result.tableHeight);
      }

      // Verify pairwise non-overlap with the computed scale.
      const seatW = 152 * result.scale;
      const seatH = 82 * result.scale;
      for (let i = 0; i < seatSlots.length; i += 1) {
        for (let j = i + 1; j < seatSlots.length; j += 1) {
          const dx = Math.abs(seatSlots[i]!.leftPercent - seatSlots[j]!.leftPercent) * (result.tableWidth / 100);
          const dy = Math.abs(seatSlots[i]!.topPercent - seatSlots[j]!.topPercent) * (result.tableHeight / 100);
          expect(dx >= seatW || dy >= seatH).toBe(true);
        }
      }
    }
  });

  it("applies and clamps user zoom multipliers cleanly", () => {
    const placements = createDefaultSeatPlacements(6, "oval");
    const seatSlots = getSeatSlots("oval", placements);
    const fit = computeCinematicLayout({
      containerWidth: 1440,
      containerHeight: 820,
      seatSlots,
      tableShape: "oval",
      userZoom: 1
    });
    const zoomedIn = computeCinematicLayout({
      containerWidth: 1440,
      containerHeight: 820,
      seatSlots,
      tableShape: "oval",
      userZoom: 1.2
    });
    const zoomedOut = computeCinematicLayout({
      containerWidth: 1440,
      containerHeight: 820,
      seatSlots,
      tableShape: "oval",
      userZoom: 0.85
    });

    expect(zoomedIn.scale).toBeGreaterThan(fit.scale);
    expect(zoomedOut.scale).toBeLessThan(fit.scale);
    expect(clampCinematicUserZoom(0.2)).toBe(MIN_CINEMATIC_USER_ZOOM);
    expect(clampCinematicUserZoom(5)).toBe(MAX_CINEMATIC_USER_ZOOM);
    expect(clampCinematicUserZoom(Number.NaN)).toBe(1);
  });
});
