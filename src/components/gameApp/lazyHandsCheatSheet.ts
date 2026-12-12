import { lazyWithPreload } from "../lazyComponent";

export const LazyHandsCheatSheetDrawer = lazyWithPreload(() =>
  import("./HandsCheatSheetDrawer").then((module) => module.HandsCheatSheetDrawer)
);
