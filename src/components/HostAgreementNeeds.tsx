import { useState } from "react";
import type { Id } from "../../convex/_generated/dataModel";
import type { AgreementResult, AgreementStatus, HostAgreementNeeds as Needs, HostRoomProjection } from "../session/types";
import { useNow } from "./guestPlay/useNow";
import { useFormatCurrency } from "./CurrencyContext";
import {
  agreementSentence,
  agreementTime,
  bouncedByLine,
  closedNotice,
  waitingOnLine,
  type AgreementRequest
} from "./guestPlay/agreementText";

export function outstandingCounts(room: HostRoomProjection | null, needs = room?.needsHost) {
  return room?.outstanding ?? {
    requests: room?.guestRequests?.length ?? 0,
    answer: needs?.answer.length ?? 0,
    bounced: needs?.bounced.length ?? 0,
    waiting: needs?.waiting?.length ?? 0,
    returned: 0,
    token: null
  };
}

function elapsed(now: number, timestamp: number) {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

function GroupTitle({ title, count, shown }: { title: string; count: number; shown: number }) {
  return <div className="host-seat-heading">
    <h4>{title}</h4>
    <strong className="host-waiting-count">{count}</strong>
    {count > shown ? <small>Showing {shown} of {count}</small> : null}
  </div>;
}

const answerLabels = { self: "as you", bank: "bank buy-in" } as const;

export function HostAgreementNeeds({
  room,
  disabled = false,
  onDecide,
  needs,
  hostPlayerId,
  onAnswer,
  onResolve
}: {
  room?: HostRoomProjection;
  disabled?: boolean;
  onDecide?: (id: Id<"roomGuestRequests">, decision: "approved" | "rejected") => Promise<void>;
  needs: Needs;
  hostPlayerId: string | null;
  onAnswer?: (agreementId: Id<"roomAgreements">, answer: "confirm" | "not_right") => Promise<AgreementResult | null>;
  onResolve?: (agreementId: Id<"roomAgreements">, decision: "dismiss" | "record") => Promise<AgreementResult | null>;
}) {
  const formatCurrency = useFormatCurrency();
  const format = (cents: number) => formatCurrency(cents, { trimWholeCents: true });
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const now = useNow(true);
  const [filter, setFilter] = useState("all");
  const totals = outstandingCounts(room ?? null, needs);
  const requests = room?.guestRequests ?? [];
  const events = room?.activity?.events.slice(0, 10) ?? [];
  const groups = [
    ["requests", "Guest requests", totals.requests],
    ["answer", "Needs approval", totals.answer],
    ["waiting", "Waiting on players", totals.waiting],
    ["bounced", "Disputed", totals.bounced],
    ["recent", "Recent activity", events.length]
  ] as const;
  const visible = (key: string) => filter === "all" || filter === key;
  const answer = visible("answer") ? needs.answer : [];
  const bounced = visible("bounced") ? needs.bounced : [];
  const waiting = visible("waiting") ? needs.waiting ?? [] : [];
  const count = (visible("answer") ? totals.answer : 0) + (visible("bounced") ? totals.bounced : 0);
  const time = (timestamp: number) => <time title={agreementTime(timestamp)}> · {elapsed(now, timestamp)}</time>;
  if (!groups.some(([, , size]) => size) && !totals.returned && !notice) return null;

  async function decide(id: Id<"roomGuestRequests">, decision: "approved" | "rejected") {
    if (!onDecide || busy.has(id)) return;
    setBusy(current => new Set(current).add(id));
    try {
      await onDecide(id, decision);
    } finally {
      setBusy(current => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  async function run(
    agreementId: Id<"roomAgreements">,
    expected: AgreementStatus,
    kind: AgreementRequest,
    request: () => Promise<AgreementResult | null> | undefined
  ) {
    if (busy.has(agreementId)) return;
    setBusy((current) => new Set(current).add(agreementId));
    setNotice(null);
    const result = await request();
    setBusy((current) => {
      const next = new Set(current);
      next.delete(agreementId);
      return next;
    });
    if (result) setNotice(closedNotice(result, expected, kind));
  }

  return (
    <section className="host-action-center" aria-label="Action center">
      <div className="host-seat-heading">
        <h3>Action center</h3>
        <select aria-label="Filter actions" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">All</option>
          {groups.map(([key, label, size]) => <option key={key} value={key}>{label} ({size})</option>)}
        </select>
      </div>
      {filter === "all" && totals.returned > 0 ? (
        <p className="muted">Returned to players ({totals.returned}) · Only the sender can revise or dismiss these entries.</p>
      ) : null}
      {notice ? <div className="notice notice-warning" role="status">{notice}</div> : null}
      {groups.some(([key, , size]) => filter === key && !size) ? <p className="muted">No items in this group.</p> : null}
      {visible("requests") && requests.length > 0 ? (
        <section className="host-needs" aria-label="Guest requests">
          <GroupTitle title="Guest requests" count={totals.requests} shown={requests.length} />
          {requests.map((request) => (
            <article key={request.id} className="host-needs-item">
              <p>
                <strong>{request.displayName ?? "Guest"}</strong>{" "}
                {request.transaction.category === "food" ? <span className="category-pill category-food">Food</span> : null}{" "}
                {request.transaction.type.replace(/_/g, " ")} · {formatCurrency(request.transaction.amountCents)}
                <span className="muted">{time(request.createdAt)}</span>
              </p>
              <div className="host-needs-actions">
                <button disabled={disabled || !onDecide || busy.has(request.id)} className="text-button" type="button" onClick={() => void decide(request.id, "rejected")}>Reject</button>
                <button disabled={disabled || !onDecide || busy.has(request.id)} className="primary-button" type="button" onClick={() => void decide(request.id, "approved")}>Approve</button>
              </div>
            </article>
          ))}
        </section>
      ) : null}
      {count > 0 ? (
        <section className="host-needs" aria-labelledby="host-needs-title">
          <div className="host-seat-heading">
            <h3 id="host-needs-title">Needs you</h3>
            <strong className="notification-count">{count}</strong>
          </div>
          {answer.length ? <GroupTitle title="Needs approval" count={totals.answer} shown={answer.length} /> : null}
          {answer.map((agreement) => {
            const bank = agreement.kind === "bank";
            const label = agreement.answerAs === "seat"
              ? `for ${agreement.counterpartyName ?? "a player"} (no phone when sent)`
              : answerLabels[agreement.answerAs];
            const viewer = agreement.answerAs === "self" ? hostPlayerId : null;
            return (
              <article key={agreement.id} className="host-needs-item" aria-label={agreementSentence(agreement, viewer, format)}>
                <p>
                  <span className="host-needs-tag">{label}</span>
                  {agreement.category === "food" ? <span className="category-pill category-food">Food</span> : null}{" "}
                  <strong>{agreementSentence(agreement, viewer, format)}</strong>
                  <span className="muted">{time(agreement.createdAt)}</span>
                  {agreement.note ? <span className="muted host-needs-reason">“{agreement.note}”</span> : null}
                </p>
                <div className="host-needs-actions">
                  <button
                    className="text-button"
                    type="button"
                    disabled={disabled || !onAnswer || busy.has(agreement.id)}
                    onClick={() => void run(agreement.id, "bounced", "answer", () => onAnswer?.(agreement.id, "not_right"))}
                  >
                    {bank ? "I didn't see it" : "Not right"}
                  </button>
                  <button
                    className="primary-button"
                    type="button"
                    disabled={disabled || !onAnswer || busy.has(agreement.id)}
                    onClick={() => void run(agreement.id, "recorded", "answer", () => onAnswer?.(agreement.id, "confirm"))}
                  >
                    {bank ? "I saw it" : "Confirm"}
                  </button>
                </div>
              </article>
            );
          })}
          {bounced.length ? <GroupTitle title="Disputed" count={totals.bounced} shown={bounced.length} /> : null}
          {bounced.map((agreement) => (
            <article key={agreement.id} className="host-needs-item is-bounced" aria-label={bouncedByLine(agreement, null)}>
              <p>
                <strong>{bouncedByLine(agreement, null)}:</strong> {agreementSentence(agreement, null, format)}
                <span className="muted">{time(agreement.decidedAt ?? agreement.createdAt)}</span>
                {agreement.bounceReason ? <span className="muted host-needs-reason">“{agreement.bounceReason}”</span> : null}
              </p>
              <div className="host-needs-actions">
                <button
                  className="text-button"
                  type="button"
                  disabled={disabled || !onResolve || busy.has(agreement.id)}
                  onClick={() => void run(agreement.id, "bounced", "resolve", () => onResolve?.(agreement.id, "dismiss"))}
                >
                  Dismiss
                </button>
                <button
                  className="primary-button"
                  type="button"
                  disabled={disabled || !onResolve || busy.has(agreement.id)}
                  onClick={() => void run(agreement.id, "recorded", "resolve", () => onResolve?.(agreement.id, "record"))}
                >
                  Record anyway
                </button>
              </div>
            </article>
          ))}
        </section>
      ) : null}
      {waiting.length > 0 ? (
        <section className="host-waiting" aria-labelledby="host-waiting-title">
          <div className="host-seat-heading">
            <h3 id="host-waiting-title">Waiting on players</h3>
            <strong className="host-waiting-count">{totals.waiting}</strong>
            {totals.waiting > waiting.length ? <small>Showing {waiting.length} of {totals.waiting}</small> : null}
          </div>
          {waiting.map((agreement) => {
            const canStepIn = agreement.kind !== "bank" && agreement.kind !== "cash_out" && agreement.proposerPlayerId !== hostPlayerId;
            const sentence = agreementSentence(agreement, hostPlayerId, format);
            return (
              <article key={agreement.id} className="host-needs-item" aria-label={sentence}>
                <p>
                  <span className="host-needs-tag is-waiting">{waitingOnLine(agreement)}</span>
                  {agreement.category === "food" ? <span className="category-pill category-food">Food</span> : null}{" "}
                  <strong>{sentence}</strong>
                  <span className="muted">{time(agreement.createdAt)}</span>
                  {agreement.note ? <span className="muted host-needs-reason">“{agreement.note}”</span> : null}
                </p>
                {canStepIn ? (
                  <div className="host-needs-actions">
                    <button
                      className="text-button"
                      type="button"
                      disabled={disabled || !onAnswer || busy.has(agreement.id)}
                      onClick={() => void run(agreement.id, "bounced", "answer", () => onAnswer?.(agreement.id, "not_right"))}
                    >
                      Not right
                    </button>
                    <button
                      className="primary-button"
                      type="button"
                      disabled={disabled || !onAnswer || busy.has(agreement.id)}
                      onClick={() => void run(agreement.id, "recorded", "answer", () => onAnswer?.(agreement.id, "confirm"))}
                    >
                      Confirm
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })}
        </section>
      ) : null}
      {visible("recent") && events.length > 0 ? (
        <details className="host-waiting" open={filter === "recent"}>
          <summary>Recent activity ({events.length})</summary>
          {events.map((event) => (
            <article key={event.id} className="host-needs-item">
              <p>{event.summary} <span className="muted">{event.actorLabel}{time(event.createdAt)}</span></p>
            </article>
          ))}
        </details>
      ) : null}
    </section>
  );
}
