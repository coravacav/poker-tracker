import { ConvexError } from "convex/values";
import type { CREATION_LIMITED_CODE } from "../../src/session/creationLimits";

export type RoomErrorCode =
  | "INVALID_ARGUMENT"
  | "INVALID_CAPABILITY"
  | "ROOM_NOT_FOUND"
  | "ROOM_NOT_ACTIVE"
  | "ROOM_ENDED"
  | "OUTSTANDING_TRANSACTIONS"
  | "VERSION_CONFLICT"
  | "DUPLICATE_CONTROLLER"
  | "ROOM_LIMIT_REACHED"
  | "SEAT_TAKEN"
  | typeof CREATION_LIMITED_CODE;

export function fail(code: RoomErrorCode, message: string): never {
  throw new ConvexError({ code, message });
}
