// Internal action that delivers Web Push notifications and prunes expired subscriptions.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { env, internalAction } from "./_generated/server";
import {
  isValidP256PublicKey,
  isValidVapidPrivateKey,
  isValidVapidSubject,
  sendWebPushNotification,
  type VapidConfig
} from "./lib/webPush";

const DEFAULT_VAPID_SUBJECT = "https://poker.stefanbt.com";

function readVapidConfig(): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  if (!isValidP256PublicKey(publicKey) || !isValidVapidPrivateKey(privateKey)) return null;
  const rawSubject = env.VAPID_SUBJECT?.trim();
  const subject = rawSubject && isValidVapidSubject(rawSubject) ? rawSubject : DEFAULT_VAPID_SUBJECT;
  return { publicKey, privateKey, subject };
}

export const deliverBatch = internalAction({
  args: {
    deliveries: v.array(
      v.object({
        subscriptionId: v.id("roomPushSubscriptions"),
        endpoint: v.string(),
        p256dh: v.string(),
        auth: v.string(),
        payload: v.object({
          title: v.string(),
          body: v.string(),
          tag: v.string(),
          url: v.string(),
          roomId: v.string(),
          kind: v.union(
            v.literal("transaction"),
            v.literal("agreement_open"),
            v.literal("agreement_bounced")
          )
        })
      })
    )
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const vapid = readVapidConfig();
    if (!vapid || args.deliveries.length === 0) return null;

    const goneIds: Id<"roomPushSubscriptions">[] = [];
    const results = await Promise.allSettled(
      args.deliveries.map(async (item) => {
        const outcome = await sendWebPushNotification(
          { endpoint: item.endpoint, p256dh: item.p256dh, auth: item.auth },
          item.payload,
          vapid
        );
        return { subscriptionId: item.subscriptionId, outcome };
      })
    );

    for (const result of results) {
      if (result.status === "fulfilled" && result.value.outcome.gone) {
        goneIds.push(result.value.subscriptionId);
      }
    }

    if (goneIds.length > 0) {
      await ctx.runMutation(internal.rooms.prunePushSubscriptions, {
        subscriptionIds: goneIds
      });
    }
    return null;
  }
});
