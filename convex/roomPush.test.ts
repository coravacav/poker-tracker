// @vitest-environment edge-runtime
/// <reference types="vite/client" />

import presenceTest from "@convex-dev/presence/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultGameState } from "../src/state/seedGame";
import { api, internal } from "./_generated/api";
import {
  base64UrlDecode,
  base64UrlEncode,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  isValidPushEndpoint
} from "./lib/webPush";
import { ENDED_DETAIL_RETENTION_MS } from "./lib/roomLifecycle";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.*s", "!./**/*.*.*"]);
const publicId = "room_push_test_1234567890";
const hostSecret = "host_abcdefghijklmnopqrstuvwxyz0123456789AB";
const pairedHostSecret = "host_paired_abcdefghijklmnopqrstuvwxyz012345";
const inviteSecret = "invite_abcdefghijklmnopqrstuvwxyz0123456789";
const guestASecret = "guest_a_abcdefghijklmnopqrstuvwxyz0123456789";
const guestBSecret = "guest_b_abcdefghijklmnopqrstuvwxyz0123456789";
const guestCSecret = "guest_c_abcdefghijklmnopqrstuvwxyz0123456789";
const controllerId = "controller_primary_12345678";
const pairedControllerId = "controller_paired_123456789";

type TestKeyPair = {
  publicKeyBase64Url: string;
  privateKeyBase64Url: string;
  keyPair: CryptoKeyPair;
};

async function generateP256KeyPair(usage: "ECDH" | "ECDSA"): Promise<TestKeyPair> {
  const keyPair = await crypto.subtle.generateKey(
    { name: usage, namedCurve: "P-256" },
    true,
    usage === "ECDH" ? ["deriveBits"] : ["sign", "verify"]
  );
  const rawPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const jwkPrivate = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
  return {
    publicKeyBase64Url: base64UrlEncode(rawPublic),
    privateKeyBase64Url: jwkPrivate.d!,
    keyPair
  };
}

function randomAuthSecret(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

async function hmacSha256(keyBytes: Uint8Array, message: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);
  const msgCopy = new Uint8Array(message.byteLength);
  msgCopy.set(message);
  const key = await crypto.subtle.importKey(
    "raw",
    keyCopy,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, msgCopy));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Independently decrypts RFC 8291 aes128gcm ciphertext using the subscriber's private key. */
async function decryptAes128Gcm(
  body: Uint8Array,
  subscriberKeyPair: CryptoKeyPair,
  authSecretBase64Url: string
): Promise<Uint8Array> {
  const salt = body.subarray(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
  expect(rs).toBe(4096);
  const idlen = body[20]!;
  expect(idlen).toBe(65);
  const asPublicBytes = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);

  const asPublicCopy = new Uint8Array(asPublicBytes.byteLength);
  asPublicCopy.set(asPublicBytes);
  const asPublicKey = await crypto.subtle.importKey(
    "raw",
    asPublicCopy,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: asPublicKey },
      subscriberKeyPair.privateKey,
      256
    )
  );
  const uaPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey("raw", subscriberKeyPair.publicKey)
  );
  const authSecret = base64UrlDecode(authSecretBase64Url)!;
  const encoder = new TextEncoder();
  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPublicBytes, asPublicBytes);
  const prkKey = await hmacSha256(authSecret, ecdhSecret);
  const ikm = await hmacSha256(prkKey, concatBytes(keyInfo, new Uint8Array([0x01])));
  const prk = await hmacSha256(salt, ikm);
  const cek = (
    await hmacSha256(prk, concatBytes(encoder.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([0x01])))
  ).subarray(0, 16);
  const nonce = (
    await hmacSha256(prk, concatBytes(encoder.encode("Content-Encoding: nonce\0"), new Uint8Array([0x01])))
  ).subarray(0, 12);

  const cekCopy = new Uint8Array(cek.byteLength);
  cekCopy.set(cek);
  const nonceCopy = new Uint8Array(nonce.byteLength);
  nonceCopy.set(nonce);
  const cipherCopy = new Uint8Array(ciphertext.byteLength);
  cipherCopy.set(ciphertext);
  const aesKey = await crypto.subtle.importKey("raw", cekCopy, { name: "AES-GCM" }, false, [
    "decrypt"
  ]);
  const padded = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonceCopy }, aesKey, cipherCopy)
  );
  // Strip RFC 8188 final delimiter (0x02)
  expect(padded[padded.byteLength - 1]).toBe(0x02);
  return padded.subarray(0, padded.byteLength - 1);
}

function setup() {
  const test = convexTest(schema, modules);
  presenceTest.register(test);
  rateLimiterTest.register(test);
  return test;
}

describe("Web Push crypto & endpoint validation", () => {
  it("builds verifiable RFC 8292 ES256 VAPID authorization headers", async () => {
    const vapid = await generateP256KeyPair("ECDSA");
    const header = await buildVapidAuthHeader({
      endpoint: "https://fcm.googleapis.com/fcm/send/example-token",
      publicKey: vapid.publicKeyBase64Url,
      privateKey: vapid.privateKeyBase64Url,
      subject: "mailto:alerts@poker.example",
      nowSeconds: 1_700_000_000
    });
    expect(header.startsWith("vapid t=")).toBe(true);
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, jwt, keyPart] = match!;
    expect(keyPart).toBe(vapid.publicKeyBase64Url);

    const [h, p, s] = jwt.split(".");
    const parsedHeader = JSON.parse(new TextDecoder().decode(base64UrlDecode(h!)!));
    const parsedPayload = JSON.parse(new TextDecoder().decode(base64UrlDecode(p!)!));
    expect(parsedHeader).toEqual({ typ: "JWT", alg: "ES256" });
    expect(parsedPayload).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_700_000_000 + 12 * 3600,
      sub: "mailto:alerts@poker.example"
    });
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapid.keyPair.publicKey,
      base64UrlDecode(s!)!,
      new TextEncoder().encode(`${h}.${p}`)
    );
    expect(verified).toBe(true);
  });

  it("encrypts RFC 8291 aes128gcm payloads that decrypt cleanly with subscriber keys", async () => {
    const subscriber = await generateP256KeyPair("ECDH");
    const auth = randomAuthSecret();
    const payload = JSON.stringify({
      title: "Poker Night · Transaction recorded",
      body: "Maya gave Jon $20",
      tag: "event:1",
      url: "/#room=room_1",
      roomId: "room_1",
      kind: "transaction"
    });
    const encrypted = await encryptWebPushPayload(
      new TextEncoder().encode(payload),
      subscriber.publicKeyBase64Url,
      auth
    );
    const decrypted = await decryptAes128Gcm(encrypted, subscriber.keyPair, auth);
    expect(new TextDecoder().decode(decrypted)).toBe(payload);
  });

  it("validates public HTTPS push endpoints and rejects local/private/unsafe URLs", () => {
    expect(isValidPushEndpoint("https://fcm.googleapis.com/fcm/send/abc123")).toBe(true);
    expect(isValidPushEndpoint("https://web.push.apple.com/Q12345")).toBe(true);
    expect(isValidPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/xyz")).toBe(true);
    expect(isValidPushEndpoint("http://fcm.googleapis.com/fcm/send/abc123")).toBe(false);
    expect(isValidPushEndpoint("https://localhost/push")).toBe(false);
    expect(isValidPushEndpoint("https://127.0.0.1/push")).toBe(false);
    expect(isValidPushEndpoint("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isValidPushEndpoint("https://10.0.0.5/push")).toBe(false);
    expect(isValidPushEndpoint("https://192.168.1.1/push")).toBe(false);
    expect(isValidPushEndpoint("https://[::1]/push")).toBe(false);
    expect(isValidPushEndpoint("https://metadata/push")).toBe(false);
    expect(isValidPushEndpoint("https://user:pass@fcm.googleapis.com/push")).toBe(false);
  });
});

describe("room push subscriptions & transaction notifications", () => {
  const originalEnv = {
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: process.env.VAPID_SUBJECT
  };
  let vapidKeys: TestKeyPair;
  let capturedRequests: Array<{ url: string; body: Uint8Array; authorization: string }>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vapidKeys = await generateP256KeyPair("ECDSA");
    process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKeyBase64Url;
    process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKeyBase64Url;
    process.env.VAPID_SUBJECT = "mailto:alerts@poker.example";
    capturedRequests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        const bodyBytes =
          init?.body instanceof Uint8Array
            ? init.body
            : new Uint8Array(init?.body as ArrayBuffer);
        capturedRequests.push({
          url,
          body: new Uint8Array(bodyBytes),
          authorization: headers.get("Authorization") ?? ""
        });
        return new Response(null, { status: 201 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function createPeerRoom() {
    const test = setup();
    const snapshot = createDefaultGameState();
    snapshot.players[0] = { ...snapshot.players[0], name: "Maya" };
    snapshot.players[1] = { ...snapshot.players[1], name: "Jon" };
    snapshot.players[2] = { ...snapshot.players[2], name: "Priya" };
    await test.mutation(api.rooms.create, {
      publicId,
      localGameId: snapshot.localGameId,
      snapshot,
      hostSecret,
      inviteSecret,
      controllerId,
      peerConfirm: true
    });
    return { test, snapshot, maya: snapshot.players[0], jon: snapshot.players[1], priya: snapshot.players[2] };
  }

  async function flushImmediateScheduled(test: ReturnType<typeof setup>) {
    vi.advanceTimersByTime(10);
    await test.finishInProgressScheduledFunctions();
  }

  it("delivers Web Push only to opted-in involved seats and skips the acting device", async () => {
    const { test, maya, jon, priya } = await createPeerRoom();

    // Seat Maya (guest A), Jon (guest B), Priya (guest C)
    await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: guestASecret, playerId: maya.id });
    await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: guestBSecret, playerId: jon.id });
    await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: guestCSecret, playerId: priya.id });

    const subMaya = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/maya" };
    const subJon = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/jon" };
    const subPriya = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/priya" };

    // Maya, Jon, and Priya all opt in
    await test.mutation(api.rooms.registerGuestPushSubscription, {
      publicId,
      guestSecret: guestASecret,
      endpoint: subMaya.endpoint,
      p256dh: subMaya.keys.publicKeyBase64Url,
      auth: subMaya.auth
    });
    await test.mutation(api.rooms.registerGuestPushSubscription, {
      publicId,
      guestSecret: guestBSecret,
      endpoint: subJon.endpoint,
      p256dh: subJon.keys.publicKeyBase64Url,
      auth: subJon.auth
    });
    await test.mutation(api.rooms.registerGuestPushSubscription, {
      publicId,
      guestSecret: guestCSecret,
      endpoint: subPriya.endpoint,
      p256dh: subPriya.keys.publicKeyBase64Url,
      auth: subPriya.auth
    });

    const viewA = await test.query(api.rooms.guestView, { publicId, guestSecret: guestASecret });
    expect(viewA.pushPublicKey).toBe(vapidKeys.publicKeyBase64Url);
    expect(viewA.pushSubscribed).toBe(true);

    // 1. Host records Maya gave Jon $20 -> Maya and Jon receive push, Priya does NOT.
    await test.mutation(api.rooms.applyAction, {
      publicId,
      hostSecret,
      controllerId,
      expectedVersion: 0,
      clientActionId: "action_transfer_12345678",
      action: {
        type: "add_transaction",
        transaction: {
          id: "tx_1",
          type: "player_gave",
          createdAt: new Date().toISOString(),
          amountCents: 2000,
          fromPlayerId: maya.id,
          toPlayerId: jon.id
        }
      }
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests.map((req) => req.url).sort()).toEqual([
      subJon.endpoint,
      subMaya.endpoint
    ]);
    const mayaPayload = JSON.parse(
      new TextDecoder().decode(
        await decryptAes128Gcm(
          capturedRequests.find((req) => req.url === subMaya.endpoint)!.body,
          subMaya.keys.keyPair,
          subMaya.auth
        )
      )
    );
    expect(mayaPayload.body).toBe("Maya gave Jon $20.00");
    expect(mayaPayload.kind).toBe("transaction");

    // 2. Maya proposes giving Jon $15 -> Only Jon gets notified (confirmation needed), not Maya or Priya.
    capturedRequests = [];
    const agreementId = await test.mutation(api.rooms.proposeAgreement, {
      publicId,
      guestSecret: guestASecret,
      kind: "give",
      amountCents: 1500,
      counterpartyPlayerId: jon.id,
      clientRequestId: "proposal_give_1234567890"
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests.map((req) => req.url)).toEqual([subJon.endpoint]);
    const jonPromptPayload = JSON.parse(
      new TextDecoder().decode(
        await decryptAes128Gcm(capturedRequests[0]!.body, subJon.keys.keyPair, subJon.auth)
      )
    );
    expect(jonPromptPayload.kind).toBe("agreement_open");
    expect(jonPromptPayload.body).toContain("Maya says they gave you $15.00");

    // 3. Jon confirms -> Only Maya receives the recorded notification; Jon's device is skipped!
    capturedRequests = [];
    await test.mutation(api.rooms.confirmAgreement, {
      publicId,
      guestSecret: guestBSecret,
      agreementId
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests.map((req) => req.url)).toEqual([subMaya.endpoint]);

    // Also verify authoredByMe flag in activity notifications (Jon = true, Maya = false)
    const jonView = await test.query(api.rooms.guestView, { publicId, guestSecret: guestBSecret });
    const mayaView = await test.query(api.rooms.guestView, { publicId, guestSecret: guestASecret });
    expect(jonView.activity.notifications[0]?.authoredByMe).toBe(true);
    expect(mayaView.activity.notifications[0]?.authoredByMe).toBe(false);

    // 4. Unregistering stops future pushes for Maya
    await test.mutation(api.rooms.unregisterGuestPushSubscription, {
      publicId,
      guestSecret: guestASecret
    });
    const afterUnreg = await test.query(api.rooms.guestView, { publicId, guestSecret: guestASecret });
    expect(afterUnreg.pushSubscribed).toBe(false);

    // 5. Maya buys in from the bank -> records immediately with no witness push to anyone.
    capturedRequests = [];
    await test.mutation(api.rooms.proposeAgreement, {
      publicId,
      guestSecret: guestASecret,
      kind: "bank",
      amountCents: 5000,
      clientRequestId: "proposal_bank_1234567890"
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests).toEqual([]);

    // 6. Maya proposes a buy from Priya -> Priya gets pushed; Priya bounces -> Maya gets bounced push once opted back in.
    capturedRequests = [];
    const priyaAgreementId = await test.mutation(api.rooms.proposeAgreement, {
      publicId,
      guestSecret: guestASecret,
      kind: "buy",
      amountCents: 5000,
      counterpartyPlayerId: priya.id,
      clientRequestId: "proposal_buy_priya_123456"
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests.map((req) => req.url)).toEqual([subPriya.endpoint]);

    capturedRequests = [];
    await test.mutation(api.rooms.registerGuestPushSubscription, {
      publicId,
      guestSecret: guestASecret,
      endpoint: subMaya.endpoint,
      p256dh: subMaya.keys.publicKeyBase64Url,
      auth: subMaya.auth
    });
    await test.mutation(api.rooms.bounceAgreement, {
      publicId,
      guestSecret: guestCSecret,
      agreementId: priyaAgreementId,
      reason: "Only gave $25"
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests.map((req) => req.url)).toEqual([subMaya.endpoint]);
    const bouncePayload = JSON.parse(
      new TextDecoder().decode(
        await decryptAes128Gcm(capturedRequests[0]!.body, subMaya.keys.keyPair, subMaya.auth)
      )
    );
    expect(bouncePayload.kind).toBe("agreement_bounced");
    expect(bouncePayload.body).toContain("Only gave $25");
  });

  it("suppresses host self-authored transactions on the acting host device while notifying other host devices", async () => {
    const { test, maya } = await createPeerRoom();
    await test.mutation(api.rooms.setHostPlayer, {
      publicId,
      hostSecret,
      controllerId,
      playerId: maya.id
    });

    // Pair a second host device
    const linkSecret = "hostlink_abcdefghijklmnopqrstuvwxyz012345";
    await test.mutation(api.rooms.createHostDeviceLink, { publicId, hostSecret, linkSecret });
    const joined = await test.mutation(api.rooms.joinHostDevice, {
      publicId,
      linkSecret,
      hostSecret: pairedHostSecret,
      controllerId: pairedControllerId,
      label: "Host Phone"
    });

    const primarySub = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/host-laptop" };
    const pairedSub = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/host-phone" };

    await test.mutation(api.rooms.registerHostPushSubscription, {
      publicId,
      hostSecret,
      endpoint: primarySub.endpoint,
      p256dh: primarySub.keys.publicKeyBase64Url,
      auth: primarySub.auth
    });
    await test.mutation(api.rooms.registerHostPushSubscription, {
      publicId,
      hostSecret: pairedHostSecret,
      endpoint: pairedSub.endpoint,
      p256dh: pairedSub.keys.publicKeyBase64Url,
      auth: pairedSub.auth
    });

    // Primary host records Maya's buy-in -> Laptop is excluded, Host Phone gets notified!
    await test.mutation(api.rooms.applyAction, {
      publicId,
      hostSecret,
      controllerId,
      expectedVersion: 0,
      clientActionId: "action_host_buyin_123456",
      action: {
        type: "add_transaction",
        transaction: {
          id: "tx_host_1",
          type: "bank_buy_in",
          createdAt: new Date().toISOString(),
          amountCents: 2000,
          toPlayerId: maya.id
        }
      }
    });
    await flushImmediateScheduled(test);
    expect(capturedRequests.map((req) => req.url)).toEqual([pairedSub.endpoint]);

    // Check authoredByMe per host device
    const laptopView = await test.query(api.rooms.hostView, { publicId, hostSecret, controllerId });
    const phoneView = await test.query(api.rooms.hostView, {
      publicId,
      hostSecret: pairedHostSecret,
      controllerId: pairedControllerId
    });
    expect(laptopView.activity.notifications[0]?.authoredByMe).toBe(true);
    expect(phoneView.activity.notifications[0]?.authoredByMe).toBe(false);

    // Revoking the paired host device deletes its push subscription
    await test.mutation(api.rooms.revokeHostDevice, {
      publicId,
      hostSecret,
      hostDeviceId: joined.hostDeviceId
    });
    const remaining = await test.run(async (ctx) =>
      await ctx.db.query("roomPushSubscriptions").collect()
    );
    expect(remaining.map((row) => row.endpoint)).toEqual([primarySub.endpoint]);
  });

  it("prunes 410 Gone push subscriptions automatically and cleans up on guest revoke and room lifecycle", async () => {
    const { test, maya, jon } = await createPeerRoom();
    await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: guestASecret, playerId: maya.id });
    await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: guestBSecret, playerId: jon.id });

    const subMaya = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/expired-maya" };
    const subJon = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/active-jon" };

    await test.mutation(api.rooms.registerGuestPushSubscription, {
      publicId,
      guestSecret: guestASecret,
      endpoint: subMaya.endpoint,
      p256dh: subMaya.keys.publicKeyBase64Url,
      auth: subMaya.auth
    });
    await test.mutation(api.rooms.registerGuestPushSubscription, {
      publicId,
      guestSecret: guestBSecret,
      endpoint: subJon.endpoint,
      p256dh: subJon.keys.publicKeyBase64Url,
      auth: subJon.auth
    });

    // Simulate push service returning 410 Gone for Maya's expired subscription
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        return new Response(null, { status: url === subMaya.endpoint ? 410 : 201 });
      })
    );

    await test.mutation(api.rooms.applyAction, {
      publicId,
      hostSecret,
      controllerId,
      expectedVersion: 0,
      clientActionId: "action_prune_410_1234567",
      action: {
        type: "add_transaction",
        transaction: {
          id: "tx_410",
          type: "player_gave",
          createdAt: new Date().toISOString(),
          amountCents: 1000,
          fromPlayerId: maya.id,
          toPlayerId: jon.id
        }
      }
    });
    await flushImmediateScheduled(test);

    const after410 = await test.run(async (ctx) =>
      await ctx.db.query("roomPushSubscriptions").collect()
    );
    expect(after410.map((row) => row.endpoint)).toEqual([subJon.endpoint]);

    // Revoking Jon deletes Jon's subscription immediately
    const hostView = await test.query(api.rooms.hostView, { publicId, hostSecret, controllerId });
    const jonGuest = hostView.guests.find((guest) => guest.displayName === "Jon")!;
    await test.mutation(api.rooms.revokeGuest, {
      publicId,
      hostSecret,
      controllerId,
      guestId: jonGuest.id
    });
    const afterRevoke = await test.run(async (ctx) =>
      await ctx.db.query("roomPushSubscriptions").collect()
    );
    expect(afterRevoke).toEqual([]);

    // Re-register host subscription, end room, advance past retention, verify lifecycle prunes it
    const hostSub = { keys: await generateP256KeyPair("ECDH"), auth: randomAuthSecret(), endpoint: "https://push.example/host-prune" };
    await test.mutation(api.rooms.registerHostPushSubscription, {
      publicId,
      hostSecret,
      endpoint: hostSub.endpoint,
      p256dh: hostSub.keys.publicKeyBase64Url,
      auth: hostSub.auth
    });
    await test.mutation(api.rooms.end, {
      publicId,
      hostSecret,
      controllerId,
      expectedVersion: 1,
      clientActionId: "action_end_room_12345678"
    });
    vi.advanceTimersByTime(ENDED_DETAIL_RETENTION_MS + 60_000);
    await test.mutation(internal.rooms.runRoomLifecycle, {});
    const afterLifecycle = await test.run(async (ctx) =>
      await ctx.db.query("roomPushSubscriptions").collect()
    );
    expect(afterLifecycle).toEqual([]);
  });
});
