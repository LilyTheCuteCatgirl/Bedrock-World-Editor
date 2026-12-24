import type { ParsedLilyMoneyEvent, LilyMoneyEventEffect } from "./LilyMoneyEvents";
import type { BalancePoint } from "./LilyMoneyViewUtils";

/**
 *
 */
export interface HistoryTimeline {
    segments: BalancePoint[][];
    pointCount: number;
    partial: boolean;
    gapCount: number;
}

/**
 *
 */
export interface OfflineInterval {
    start: number;
    end: number;
}

function isBoundary(event: ParsedLilyMoneyEvent, previousId: number | null): boolean {
    return !event.valid || (previousId !== null && event.record.id !== previousId + 1);
}

/**
 * Replay observations and recorded deltas in canonical record order. Unknown or
 * unlogged history breaks the graph rather than suggesting an invented transaction.
 */
export function buildBalanceHistory(events: readonly ParsedLilyMoneyEvent[], identityId: string, netFlow: boolean): HistoryTimeline {
    const all = identityId === "all";
    const segments: BalancePoint[][] = [];
    let segment: BalancePoint[] = [];
    let pointCount = 0;
    let gapCount = 0;
    let partial = false;
    let complete = false;
    let trusted = true;
    let previousId: number | null = null;
    let previousTime: number | null = null;
    const balances = new Map<string, number>();
    let total = 0;
    let flow = 0;

    function close(): void {
        if (segment.length) {
            segments.push(segment);
            segment = [];
            gapCount++;
        }
    }

    function resetBalances(): void {
        balances.clear();
        total = 0;
        complete = false;
    }

    function append(event: ParsedLilyMoneyEvent, balanceCents: number): void {
        if (!Number.isSafeInteger(balanceCents)) {
            close();
            return;
        }
        const point = { recordId: event.record.id, timestamp: event.record.timestamp, balanceCents };
        const last = segment[segment.length - 1];
        if (last && last.timestamp > point.timestamp) close();
        if (!last || !segment.length || last.recordId !== point.recordId || last.balanceCents !== point.balanceCents) {
            segment.push(point);
            pointCount++;
        }
    }

    function update(key: string, value: number): void {
        const before = balances.get(key) ?? 0;
        balances.set(key, value);
        total += value - before;
    }

    for (const event of events) {
        const discontinuity = isBoundary(event, previousId);
        if (discontinuity) {
            close();
            resetBalances();
            // A missing enable record can leave subsequent valid activity.
            // Restart with a fresh baseline rather than hiding those records.
            if (previousId !== null && event.record.id !== previousId + 1) trusted = true;
        } else if (previousTime !== null && event.record.timestamp < previousTime) {
            close();
        }
        previousId = event.record.id;
        previousTime = event.record.timestamp;
        if (!event.valid) continue;

        if (event.type === "LOGGING_DISABLED" || event.type === "LOGGING_ENABLED") {
            close();
            resetBalances();
            trusted = event.type === "LOGGING_ENABLED";
            continue;
        }
        if (!trusted) continue;

        const effects = event.effects.filter((effect): boolean => all || effect.identityId === identityId);

        if (netFlow) {
            // Sum only explicit logged wallet deltas. Escrow transfers affect
            // wallets, while PAY/AH transfers cancel out in the all-player view.
            // Absolute assignments and observations are never counted as income.
            const movement = effects.filter((effect): boolean => !effect.assignment && effect.deltaCents !== null);
            if (!movement.length) continue;
            const delta = movement.reduce((sum, effect): number => sum + (effect.deltaCents ?? 0), 0);
            if (!segment.length) append(event, flow);
            flow += delta;
            append(event, flow);
            continue;
        }

        if (all && event.type === "FULL_BALANCE_CHECKPOINT") {
            const fresh = new Map<string, number>();
            for (const row of event.fullCheckpointRows) {
                if (row.identityId && row.balanceCents !== null) fresh.set(row.identityId, row.balanceCents);
            }

            // A checkpoint is a new exact wallet snapshot, not a transaction.
            // If it disagrees with reconstruction, don't make the correction
            // look like a logged gain/loss.
            const checkpointTotal = [...fresh.values()].reduce((sum, value): number => sum + value, 0);
            if (!complete || checkpointTotal !== total || fresh.size !== balances.size ||
                [...fresh].some(([id, value]): boolean => balances.get(id) !== value)) close();
            resetBalances();
            for (const [id, value] of fresh) update(id, value);
            complete = event.fullCheckpointRows.every(row => row.balanceCents !== null);
            if (!complete) partial = true;
            append(event, total);
            continue;
        }

        if (!effects.length) continue;
        let observed = false;
        let correction = false;
        let newCoverage = false;
        // A two-sided transaction is applied atomically before plotting.
        for (const effect of effects) {
            const key = effect.identityId;
            if (!key) {
                if (effect.deltaCents !== null || effect.balanceAfterCents !== null || effect.assignment) {
                    correction = true;
                    complete = false;
                }
                continue;
            }
            const before = balances.get(key);
            const expected = before !== undefined && effect.deltaCents !== null ? before + effect.deltaCents : null;
            const after = effect.balanceAfterCents ?? expected;
            if (after === null || !Number.isSafeInteger(after)) {
                if (effect.deltaCents !== null || effect.assignment) {
                    correction = true;
                    complete = false;
                    if (before !== undefined) {
                        balances.delete(key);
                        total -= before;
                    }
                }
                continue;
            }
            observed = true;
            if (before === undefined) {
                newCoverage = true;
                // The first recorded movement with an exact after-balance can
                // establish the immediately preceding balance for this player.
                if (!all && effect.deltaCents !== null && !effect.assignment) {
                    const initial = after - effect.deltaCents;
                    if (Number.isSafeInteger(initial)) append(event, initial);
                }
            } else if (!effect.assignment && after !== (expected ?? before)) {
                correction = true;
            }
            update(key, after);
        }
        if (!observed) {
            if (correction) close();
            continue;
        }
        if (correction || (all && newCoverage && segment.length > 0)) close();
        if (all) {
            if (!complete) partial = true;
            append(event, total);
        } else {
            const value = balances.get(identityId);
            if (value !== undefined) append(event, value);
        }
    }
    if (segment.length) segments.push(segment);
    return { segments, pointCount, partial, gapCount };
}

/**
 * Only confirmed leave-to-join intervals in uninterrupted logs are removed.
 * Offline money movements remain present and are plotted at the collapsed time.
 */
export function findOfflineIntervals(events: readonly ParsedLilyMoneyEvent[], identityId: string): OfflineInterval[] {
    if (identityId === "all") return [];
    const ranges: OfflineInterval[] = [];
    let leftAt: number | null = null;
    let previousId: number | null = null;
    let previousTime: number | null = null;
    let trusted = true;
    for (const event of events) {
        if (isBoundary(event, previousId) || (previousTime !== null && event.record.timestamp < previousTime)) leftAt = null;
        if (previousId !== null && event.record.id !== previousId + 1) trusted = true;
        previousId = event.record.id;
        previousTime = event.record.timestamp;
        if (!event.valid) continue;
        if (event.type === "LOGGING_DISABLED" || event.type === "LOGGING_ENABLED") {
            leftAt = null;
            trusted = event.type === "LOGGING_ENABLED";
            continue;
        }
        if (!trusted || !event.effects.some((effect: LilyMoneyEventEffect): boolean => effect.identityId === identityId)) continue;
        if (event.type === "PLAYER_LEAVE") leftAt = event.record.timestamp;
        else if (event.type === "PLAYER_JOIN") {
            if (leftAt !== null && event.record.timestamp > leftAt) ranges.push({ start: leftAt, end: event.record.timestamp });
            leftAt = null;
        }
    }
    ranges.sort((a, b): number => a.start - b.start);
    const merged: OfflineInterval[] = [];
    for (const range of ranges) {
        const last = merged[merged.length - 1];
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else merged.push({ ...range });
    }
    return merged;
}

/** Monotone real-time to active-time mapping, with O(log n) lookups. */
export function makeActiveTimeMapper(intervals: readonly OfflineInterval[]): (timestamp: number) => number {
    const removedBefore: number[] = [];
    let duration = 0;
    for (const interval of intervals) {
        removedBefore.push(duration);
        duration += interval.end - interval.start;
    }
    return (timestamp: number): number => {
        let low = 0;
        let high = intervals.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (intervals[middle]!.start <= timestamp) low = middle + 1;
            else high = middle;
        }
        if (low === 0) return timestamp;
        const interval = intervals[low - 1]!;
        return timestamp - removedBefore[low - 1]! - Math.min(timestamp - interval.start, interval.end - interval.start);
    };
}
